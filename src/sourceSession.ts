import { signal } from "nsh";
import { notices, readStream, SourceError, type Issue, type Stream } from "./audioSource";
import { trackSource, type Track } from "./media";
import { permissionFor, requested, sourceResult, sourceTrack, type Grant, type SourcePolicy } from "./sourceData";
import { SourceRuntime, sourceTask, validSourceHost } from "./sourceRuntime";
import type { MediaQuery, MusicSource, SourceIO, SourceOperation, SourceProfile, SourceServices } from "./source";

const maxArtworkBlobs = 128;
const maxArtworkQueue = 128;
const maxArtworkConcurrent = 3;
const maxArtworkFailures = 128;
const maxArtworkEvicted = 512;
const artworkFailureTTL = 30_000;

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
  private readonly artEpoch = signal(0);
  private writes = new AbortController();
  private accountVersion = 0;
  private stopped = true;
  private released = false;
  private readonly artBlobs = new Map<string, string>();
  private readonly artSlots = new Map<string, ReturnType<typeof signal<string>>>();
  private readonly artPending = new Map<string, symbol>();
  private readonly artQueue: string[] = [];
  private readonly artQueued = new Set<string>();
  private readonly artEvicted = new Set<string>();
  private readonly artFailed = new Map<string, number>();
  private artInFlight = 0;
  private readonly audioReleases = new Set<() => void>();

  constructor(readonly source: MusicSource, readonly runtime: SourceRuntime, readonly digest?: string) {
    runtime.pause();
    runtime.onReset(() => this.accountChanged());
    runtime.onInvalidate(() => this.clearMediaBlobs());
    runtime.onImageSlotFree(() => {
      if (this.enabled() && !this.stopped) this.drainArtworkQueue();
    });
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
    this.artEvicted.clear();
    this.artEpoch.update(n => n + 1);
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
  private artSlot(url: string) {
    let slot = this.artSlots.get(url);
    if (!slot) {
      slot = signal(this.artBlobs.get(url) ?? "");
      this.artSlots.set(url, slot);
    }
    return slot;
  }

  private clearMediaBlobs() {
    for (const blob of this.artBlobs.values()) {
      try { URL.revokeObjectURL(blob); } catch {}
    }
    this.artBlobs.clear();
    for (const slot of this.artSlots.values()) slot.set("");
    this.artSlots.clear();
    this.artPending.clear();
    this.artQueue.length = 0;
    this.artQueued.clear();
    this.artEvicted.clear();
    this.artFailed.clear();
    for (const release of [...this.audioReleases]) {
      try { release(); } catch {}
    }
    this.audioReleases.clear();
    this.artEpoch.update(n => n + 1);
  }

  private enqueueArtwork(url: string) {
    if (this.artQueued.has(url) || this.artPending.has(url) || this.artBlobs.has(url)) return;
    if (this.artQueue.length >= maxArtworkQueue) {
      const dropped = this.artQueue.shift()!;
      this.artQueued.delete(dropped);
    }
    this.artQueue.push(url);
    this.artQueued.add(url);
  }

  private drainArtworkQueue() {
    while (this.artInFlight < maxArtworkConcurrent && this.artQueue.length > 0) {
      const url = this.artQueue.shift()!;
      this.artQueued.delete(url);
      if (!this.portable || !this.enabled() || this.stopped || !this.runtime.allows(url, "GET")) continue;
      if (this.artBlobs.has(url) || this.artPending.has(url)) continue;
      const token = Symbol("art");
      const epoch = this.runtime.signal;
      this.artPending.set(url, token);
      this.artInFlight++;
      void this.runtime.fetchMedia(url, "image").then(({ bytes, type }) => {
        if (epoch.aborted || this.artPending.get(url) !== token ||
            !this.enabled() || this.stopped || !this.runtime.allows(url, "GET")) return;
        const blob = URL.createObjectURL(new Blob([bytes], { type }));
        if (epoch.aborted || this.artPending.get(url) !== token ||
            !this.enabled() || this.stopped || !this.runtime.allows(url, "GET")) {
          try { URL.revokeObjectURL(blob); } catch {}
          return;
        }
        const existing = this.artBlobs.get(url);
        if (existing) {
          this.artBlobs.delete(url);
          try { URL.revokeObjectURL(existing); } catch {}
        } else if (this.artBlobs.size >= maxArtworkBlobs) {
          const oldest = this.artBlobs.keys().next().value;
          if (oldest !== undefined) {
            const old = this.artBlobs.get(oldest)!;
            this.artBlobs.delete(oldest);
            try { URL.revokeObjectURL(old); } catch {}
            if (this.artEvicted.size >= maxArtworkEvicted) {
              const firstEvicted = this.artEvicted.values().next().value;
              if (firstEvicted !== undefined) this.artEvicted.delete(firstEvicted);
            }
            this.artEvicted.add(oldest);
            this.artSlots.get(oldest)?.set("");
            this.artSlots.delete(oldest);
          }
        }
        this.artEvicted.delete(url);
        this.artBlobs.set(url, blob);
        this.artSlot(url).set(blob);
      }, error => {
        if (epoch.aborted || this.artPending.get(url) !== token) return;
        if ((error as { code?: unknown } | null)?.code === "BUSY") {
          // Runtime image pool still has aborted fetches finishing; re-queue without marking failed.
          this.artPending.delete(url);
          this.enqueueArtwork(url);
          return;
        }
        if (this.artFailed.size >= maxArtworkFailures) {
          const oldest = this.artFailed.keys().next().value;
          if (oldest !== undefined) this.artFailed.delete(oldest);
        }
        this.artFailed.set(url, Date.now() + artworkFailureTTL);
      }).finally(() => {
        this.artInFlight--;
        if (this.artPending.get(url) === token) this.artPending.delete(url);
        if (this.enabled() && !this.stopped) this.drainArtworkQueue();
      });
    }
  }

  portableArtwork(url: string): string {
    this.policy();
    this.artEpoch();
    if (!this.portable || !this.enabled() || this.stopped || !this.runtime.allows(url, "GET")) return "";
    if (this.artEvicted.has(url)) return "";
    const cached = this.artBlobs.get(url);
    if (cached) {
      this.artBlobs.delete(url);
      this.artBlobs.set(url, cached);
      return this.artSlot(url)() ?? cached;
    }
    const slot = this.artSlot(url);
    const current = slot() ?? "";
    if (current) return current;
    if (this.artPending.has(url) || this.artQueued.has(url)) return "";
    const failedUntil = this.artFailed.get(url);
    if (failedUntil !== undefined) {
      if (Date.now() < failedUntil) return "";
      this.artFailed.delete(url);
    }
    this.enqueueArtwork(url);
    this.drainArtworkQueue();
    return "";
  }

  async stageRemote(url: string, signal: AbortSignal): Promise<{ url: string; release: () => void } | undefined> {
    if (!this.portable || url === "toneply:sample") return;
    if (!this.enabled()) throw new SourceError("missing");
    if (this.stopped) throw new SourceError("offline");
    if (!this.runtime.allows(url, "GET")) throw new SourceError("denied");
    const epoch = this.runtime.signal;
    let bytes: Uint8Array, type: string;
    try { ({ bytes, type } = await this.runtime.fetchMedia(url, "audio", signal)); }
    catch (error) {
      if (signal.aborted || (error as { name?: unknown } | null)?.name === "AbortError") throw error;
      throw new SourceError("network");
    }
    if (epoch.aborted || signal.aborted || !this.enabled() || this.stopped || !this.runtime.allows(url, "GET")) {
      throw new DOMException("音源操作已取消。", "AbortError");
    }
    const blob = URL.createObjectURL(new Blob([bytes], { type }));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.audioReleases.delete(release);
      try { URL.revokeObjectURL(blob); } catch {}
    };
    this.audioReleases.add(release);
    return { url: blob, release };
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
    const allowArt = this.portable ? (art: string) => this.runtime.allows(art, "GET") : undefined;
    const data = await this.invoke(signal, async task => {
      const raw = await action(input, task);
      return sourceResult(this.key, op, raw, allowArt);
    }, !!grant);
    if (op === "profile" && accountVersion !== this.accountVersion) throw new SourceError("interrupted");
    if (op === "signOut" || op === "signIn") this.accountChanged();
    if (op === "profile" || op === "signIn") this.profile.set((data ?? undefined) as SourceProfile | undefined);
    return data;
  }

  private validateStream(raw: Stream): Stream {
    const { url, preview, ...fields } = normalizeStream(raw);
    if (url !== "toneply:sample") {
      if (this.portable && (fields.live || !this.runtime.allows(url))) throw new SourceError("denied");
      try {
        const parsed = new URL(url);
        if (url.length > 8192 || !url.startsWith("https://") || parsed.protocol !== "https:" ||
          parsed.username || parsed.password || parsed.port || parsed.hash || /[\s\\]/.test(url) ||
          !validSourceHost(parsed.hostname)) throw Error();
      } catch { throw new SourceError("format"); }
    }
    return { url, ...(preview && { preview }), ...fields };
  }

  async resolve(track: Track, signal: AbortSignal, quality?: string): Promise<Stream> {
    const source = this.source;
    if (!source.resolve) throw new SourceError("catalog");
    if (this.needs("stream")) throw new SourceError("signIn");
    if (quality && !source.qualities?.some(q => q.id === quality)) throw new SourceError("unavailable");
    const raw = await this.invoke(signal, task => source.resolve!(sourceTrack(this.key, track), task, quality));
    return this.validateStream(raw);
  }

  async findStream(query: MediaQuery, signal: AbortSignal, quality?: string): Promise<Stream | undefined> {
    const source = this.source;
    if (!source.findStream) return;
    if (this.needs("stream")) return;
    const requested = quality && source.qualities?.some(q => q.id === quality) ? quality : undefined;
    const raw = await this.invoke(signal, task => source.findStream!(query, task, requested));
    if (!raw) return;
    return this.validateStream(raw);
  }
}
function normalizeStream(raw: Stream): Stream {
  const { url, excerpt, info } = readStream(raw);
  if (!info) return { url, preview: excerpt };
  const { source: _ignored, ...rest } = info;
  return { url, preview: excerpt, ...rest };
}
