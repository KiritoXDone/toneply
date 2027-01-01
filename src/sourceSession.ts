import { signal } from "nsh";
import { notices, readStream, SourceError, type Issue, type Stream } from "./audioSource";
import { trackSource, type Track } from "./media";
import { permissionFor, requested, sourceResult, sourceTrack, type Grant, type SourcePolicy } from "./sourceData";
import { SourceRuntime, sourceTask } from "./sourceRuntime";
import type { MusicSource, SourceIO, SourceOperation, SourceProfile, SourceServices } from "./source";

// Translate foreign exceptions by code only. Signed extensions have their own
// module graphs and may not share the host's SourceError constructor.
export function sourceError(error: unknown) {
  try {
    const reason = (error as { reason?: unknown } | null)?.reason;
    if (typeof reason === "string" && Object.hasOwn(notices, reason)) return new SourceError(reason as Issue);
  } catch {}
  return new SourceError("network");
}

export class SourceSession {
  readonly profile = signal<SourceProfile | undefined>();
  readonly policy = signal<SourcePolicy>({ build: 0, grants: [] });
  readonly enabled = signal(false);
  private writes = new AbortController();
  private accountVersion = 0;
  private stopped = true;
  private released = false;

  constructor(readonly source: MusicSource, readonly runtime: SourceRuntime, readonly digest?: string) {
    runtime.pause();
    runtime.onReset(() => this.accountChanged());
  }
  get key() { return this.source.key; }
  get portable() { return !!this.digest; }

  restore(build: number, record?: SourcePolicy) {
    const valid = record && record.build === build && record.digest === this.digest;
    const requestedGrants = requested(this.source);
    this.policy.set({ build, digest: this.digest,
      grants: valid ? record.grants.filter(k => requestedGrants.includes(k)) : [],
      quality: valid ? this.source.qualities?.find(q => q.id === record.quality)?.id : undefined });
    this.refreshAccess();
  }
  accountChanged() {
    this.accountVersion++;
    this.profile.set(undefined);
  }
  connected() {
    try { return !!this.profile() || !!this.source.account?.connected(); }
    catch { return false; }
  }
  needs(op: SourceOperation | "stream" | "cover" | "lyrics") {
    return !!this.source.requiresAccount?.includes(op) && !this.connected();
  }
  allows(grant: Grant) { return this.policy().grants.includes(grant); }
  private refreshAccess() {
    this.runtime.update({
      storage: this.allows("storage") && !!this.source.permissions?.storage,
      network: this.allows("network") ? this.source.permissions?.network : undefined,
    });
  }
  grant(key: Grant, enabled: boolean) {
    if (!requested(this.source).includes(key) || this.allows(key) === enabled) return;
    this.policy.update(old => ({ ...old, grants: enabled ? [...old.grants, key] : old.grants.filter(x => x !== key) }));
    if (!enabled) {
      this.writes.abort();
      this.writes = new AbortController();
    }
    if (key === "network" || key === "storage") {
      if (this.portable) this.profile.set(undefined);
      this.refreshAccess();
    }
  }
  quality(id?: string) {
    if (id && !this.source.qualities?.some(q => q.id === id)) return;
    this.policy.update(old => ({ ...old, quality: id }));
  }

  // Full-trust NSH packages may choose this helper too. The object is not a
  // security boundary for code running in NSH's own extension context.
  services(): SourceServices {
    const runtime = this.runtime;
    return Object.freeze<SourceServices>({
      get: name => runtime.get(name),
      set: (name, value) => runtime.set(name, value),
      remove: name => runtime.remove(name),
      request: (input, signal) => runtime.request(input, signal),
    });
  }

  resume() {
    this.stopped = this.released = false;
    this.runtime.resume();
  }
  pause() {
    if (this.released) return;
    this.stopped = this.released = true;
    this.runtime.pause();
    this.profile.set(undefined);
    // Each hook is independent. A failure must not interrupt another source.
    try { this.source.account?.disconnect(); } catch {}
    try { this.source.deactivate?.(); } catch {}
  }
  dispose() {
    this.pause();
    this.runtime.dispose();
    this.writes.abort();
  }

  async invoke<T>(signal: AbortSignal, job: (signal: AbortSignal) => Promise<T>, guarded = false): Promise<T> {
    if (!this.enabled()) throw new SourceError("missing");
    if (this.stopped) throw new SourceError("offline");
    const result = await sourceTask([signal, this.runtime.signal, guarded ? this.writes.signal : undefined],
      20_000, async task => {
        try { return { ok: true as const, value: await job(task) }; }
        catch (error) { return { ok: false as const, error: sourceError(error) }; }
      });
    if (!result.ok) throw result.error;
    return result.value;
  }

  async run<K extends SourceOperation>(op: K, input: SourceIO[K][0], signal: AbortSignal, userAction: boolean) {
    const action = this.source.actions?.[op];
    if (!action) throw new SourceError("unavailable");
    const grant = permissionFor(op);
    if (grant && (!userAction || !this.allows(grant))) throw new SourceError("denied");
    if (!userAction && (op === "signIn" || op === "signOut" || op === "setSetting")) throw new SourceError("denied");
    if (this.needs(op)) throw new SourceError("signIn");
    const params = input as Record<string, unknown>;
    const trackId = op === "like" || op === "likeEpisode" ? params.id : params.trackId;
    if (trackId !== undefined && trackSource({ id: trackId } as Track) !== this.key) throw new SourceError("unmatched");
    const accountVersion = this.accountVersion;
    const data = await this.invoke(signal, async task => {
      const raw = await action(input, task);
      return sourceResult(this.key, op, raw);
    }, !!grant);
    if (op === "profile" && accountVersion !== this.accountVersion) throw new SourceError("interrupted");
    if (op === "signOut" || op === "signIn") this.accountChanged();
    if (op === "profile" || op === "signIn") this.profile.set((data ?? undefined) as SourceProfile | undefined);
    return data;
  }

  async resolve(track: Track, signal: AbortSignal, quality?: string): Promise<Stream> {
    const source = this.source;
    if (!source.resolve) throw new SourceError("catalog");
    if (this.needs("stream")) throw new SourceError("signIn");
    if (quality && !source.qualities?.some(q => q.id === quality)) throw new SourceError("unavailable");
    const raw = await this.invoke(signal, task => source.resolve!(sourceTrack(this.key, track), task, quality));
    const { url, preview, ...fields } = normalizeStream(raw);
    if (url !== "toneply:sample") {
      if (this.portable && !this.runtime.allows(url)) throw new SourceError("denied");
      try {
        const parsed = new URL(url);
        if (url.length > 8192 || !url.startsWith("https://") || parsed.protocol !== "https:" ||
          parsed.username || parsed.password || parsed.port || parsed.hash || /[\s\\]/.test(url)) throw Error();
      } catch { throw new SourceError("format"); }
    }
    return { url, ...(preview && { preview }), ...fields };
  }
}
function normalizeStream(raw: Stream): Stream {
  const { url, excerpt, info } = readStream(raw);
  return { url, preview: excerpt, ...info };
}
