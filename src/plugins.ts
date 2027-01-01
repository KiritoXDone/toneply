import { batch, computed, signal } from "nsh";
import { Extensions, type ExtensionInfo, type ExtensionsModule } from "nsh/extensions";
import { lstat, readFile } from "fs/promises";
import { cleanArt } from "./library";
import { notices, SourceError, type Issue, type Stream } from "./audioSource";
import { cloudID, collectionSource, trackSource, validSourceKey, type Track, type CollectionRef } from "./media";
import type { Catalog, Link, MusicSource, SourceAccount, SourceHost } from "./source";

export const sourceHostID = "io.github.kiritoxdone.toneply";
const prefix = sourceHostID + ".";
export const packageLimit = 2 * 1024 * 1024;
export const repositoryLimit = 16 * 1024 * 1024;
const invalid = () => new Error("无法识别音乐来源。");
const rejected = "无法安装插件。请检查签名、适用版本，或确认是否已安装同一版本。";
const failed = "插件未能启动。请安装兼容的版本，或卸载后重试。";

// FileDialog grants access to the selected file. Pass only bounded package
// bytes to NSH. A string passed to install() is a staged ID, never a path.
export const readPackage = (path: string) => readArtifact(path, "package");
export async function readArtifact(path: string, kind: "package" | "repository"): Promise<Uint8Array> {
  const limit = kind === "package" ? packageLimit : repositoryLimit;
  const extension = kind === "package" ? ".nshpkg" : ".toneplyrepo";
  if (!path.toLowerCase().endsWith(extension) || /[\x00-\x1f]/.test(path)) throw invalid();
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || !Number.isSafeInteger(before.size) ||
      before.size < 1 || before.size > limit) throw invalid();
  const bytes = await readFile(path);
  const after = await lstat(path);
  if (bytes.length !== before.size || after.size !== before.size || !after.isFile() || after.isSymbolicLink() ||
      before.mtimeMs !== after.mtimeMs || before.birthtimeMs !== after.birthtimeMs) throw invalid();
  return bytes;
}

function release(source?: MusicSource) {
  try { source?.account?.disconnect(); } catch { /* Keep other cleanups independent. */ }
  try { source?.deactivate?.(); } catch { /* Keep local playback available. */ }
}

type Services = {
  enabled(): boolean;
  settings(): boolean;
  selected(key: string): void;
  changed(expired: boolean): void;
  switched(): void;
};

// NSH evaluates each signed extension in its own module graph. Its error
// classes differ from ours. Reconstruct only known reasons, never error text.
function streamError(error: unknown) {
  try {
    const reason = (error as { reason?: unknown } | null)?.reason;
    if (typeof reason === "string" && Object.hasOwn(notices, reason)) return new SourceError(reason as Issue);
  } catch { /* Ignore exception getters in a plugin. */ }
  return new SourceError("network");
}

export class Plugins {
  readonly active = signal<MusicSource | undefined>();
  readonly list = signal<readonly MusicSource[]>([]);
  readonly busy = signal(false);
  readonly notice = signal("");
  readonly installed = computed(() => !!this.active());
  readonly name = computed(() => this.active()?.name ?? "在线音乐");
  readonly categories = computed(() => this.active()?.categories ?? []);
  readonly unavailable = signal<ExtensionInfo[]>([]);
  private readonly entries = new Map<string, MusicSource>();
  private readonly packages = signal<ExtensionInfo[]>([]);
  private loaded?: Promise<void>;
  private disposed = false;
  private readonly api: SourceHost = Object.freeze({
    register: (source: MusicSource) => this.register(source),
    online: (key: string) => this.online(key),
    settingsOpen: (key: string) => this.online(key) && this.services.settings(),
    changed: (key: string, expired?: boolean) => {
      if (this.online(key)) this.services.changed(!!expired);
    },
  });

  constructor(private readonly services: Services, private readonly runtime: ExtensionsModule = Extensions) {}

  private online(key: string) {
    return !this.disposed && this.active()?.key === key && this.services.enabled();
  }

  private register(source: MusicSource) {
    if (this.disposed || !validSourceKey(source?.key) || this.entries.has(source.key) ||
        !source.name?.trim() || source.name.length > 32 || !source.catalog ||
        typeof source.catalog.searchSongs !== "function" || typeof source.catalog.charts !== "function") throw invalid();
    this.entries.set(source.key, source);
    // An upgrade, rollback or uninstall can all invalidate the current
    // instance. Never let a stale cleanup remove a newer registration.
    return () => {
      if (this.entries.get(source.key) !== source) return;
      this.entries.delete(source.key);
      if (this.active() === source) this.select(undefined);
      else release(source);
      this.list.set(this.list().filter(item => item !== source));
    };
  }

  private refresh() {
    const packages = this.runtime.list();
    const sources: MusicSource[] = [], unavailable: ExtensionInfo[] = [];
    for (const info of packages) {
      const key = info.id.slice(prefix.length);
      const entry = info.id.startsWith(prefix) && this.entries.get(key);
      if (entry && (info.state === "running" || info.state === "trial")) sources.push(entry);
      else unavailable.push(info);
    }
    const old = this.active();
    if (old && !sources.includes(old)) this.select(undefined);
    // An activation that throws after registration never returned a cleanup
    // function. Discard its orphan so the same key can be installed again.
    for (const [key, entry] of this.entries) {
      if (sources.includes(entry)) continue;
      this.entries.delete(key);
      if (entry !== old) release(entry);
    }
    batch(() => {
      this.packages.set(packages);
      this.list.set(sources);
      this.unavailable.set(unavailable);
    });
    if (unavailable.length) this.notice.set(failed);
  }

  private activate() {
    return this.loaded ??= this.runtime.activate(this.api).then(result => {
      if (this.disposed) return;
      this.refresh();
      if (result.some(item => !item.ok)) this.notice.set(failed);
    });
  }

  // No add-on installed: synchronous fast path, no network and no plug-in VM
  // work. The first install initializes the registry before loading any bytes.
  start(preferred?: string): Promise<void> | undefined {
    try {
      if (this.disposed || !this.runtime.list().length) return;
      return this.activate().then(() => {
        if (this.disposed) return;
        const list = this.list();
        const next = preferred ? list.find(item => item.key === preferred) : list.length === 1 ? list[0] : undefined;
        if (next) this.select(next);
        else if (preferred && !this.notice()) this.notice.set("上次使用的音乐来源不可用。请重新安装或选择其他来源。");
      }).catch(() => this.notice.set(failed));
    } catch {
      // Headless/development runners need not implement the native registry.
      return;
    }
  }

  installedPackage(key: string) {
    return this.packages().find(info => info.id === prefix + key);
  }

  version(key: string) {
    return this.installedPackage(key)?.version ?? "";
  }

  private select(next: MusicSource | undefined) {
    const old = this.active();
    if (old === next || this.disposed) return;
    batch(() => {
      this.active.set(undefined);
      release(old);
      if (this.disposed) return;
      this.active.set(next);
      if (next) this.services.selected(next.key);
      this.services.switched();
    });
  }
  choose(key: string) {
    const item = this.list().find(source => source.key === key);
    if (!item || this.busy() || this.disposed) return;
    this.notice.set("");
    this.select(item);
  }

  async install(pick: () => Promise<Uint8Array | undefined>, valid = () => true) {
    if (this.disposed || this.busy()) return;
    this.busy.set(true);
    this.notice.set("");
    const previous = this.active()?.key;
    try {
      const bytes = await pick();
      if (!bytes || this.disposed || !valid()) return;
      if (!bytes.length || bytes.byteLength > packageLimit) throw invalid();
      await this.activate();
      // Activation may outlive the confirmation page. Check the originating
      // request again at the last cancellable boundary before NSH takes over.
      if (this.disposed || !valid()) return;
      const result = await this.runtime.install(bytes);
      if (this.disposed) return;
      this.refresh();
      const next = result.ok && this.list().find(item => prefix + item.key === result.id);
      if (!next) {
        this.restore(previous);
        this.notice.set(failed);
        return;
      }
      if (previous && previous !== next.key) this.notice.set("已安装" + next.name + "，选择后启用。");
      else {
        this.select(next);
        this.notice.set("已安装" + next.name + "。");
      }
    } catch {
      if (!this.disposed) { this.restore(previous); this.notice.set(rejected); }
    } finally { this.busy.set(false); }
  }

  private restore(previous?: string) {
    if (this.disposed || this.active() || !previous) return;
    try {
      this.refresh();
      this.select(this.list().find(item => item.key === previous));
    } catch { /* Keep local playback available after a failed upgrade. */ }
  }

  async uninstall(id: string) {
    if (this.disposed || this.busy() || !this.packages().some(info => info.id === id)) return;
    this.busy.set(true);
    this.notice.set("");
    try {
      await this.runtime.uninstall(id);
      if (this.disposed) return;
      this.refresh();
      this.notice.set("已卸载插件。歌单和收藏已保留。");
    } catch {
      if (!this.disposed) {
        // NSH invokes cleanup before the removal on disk. A filesystem
        // failure can leave an inert package that still needs a remove action.
        try { this.refresh(); } catch {}
        this.notice.set("无法卸载插件，请重启应用后再试。");
      }
    }
    finally { this.busy.set(false); }
  }

  packageID(key: string) { return prefix + key; }
  artwork(src: string | undefined, points: number): string {
    if (!src) return "";
    if (src.startsWith("blob:")) return src;
    const source = this.active();
    if (!source || !this.online(source.key) || !cleanArt(src, source.key)) return "";
    if (!source.artwork) return src;
    // Cache a few display-size variants without handing over permissions for
    // a different path or origin. Files and blob URLs never enter plugins.
    const size = points <= 32 ? 64 : points <= 64 ? 120 : points <= 104 ? 200 : points <= 214 ? 400 : 768;
    try {
      const candidate = source.artwork(src, size);
      return candidate === src || (candidate.startsWith(src + "?") && !candidate.includes("#")
        && candidate.length <= src.length + 128) ? candidate : src;
    } catch { return src; }
  }

  private directory(source: MusicSource | undefined) {
    return !!source && (source.playback === "catalog" || !source.account);
  }
  catalogOnly() { return this.directory(this.active()); }
  browseOnly(track: Track) {
    const key = trackSource(track);
    return this.directory(this.list().find(source => source.key === key));
  }
  canOpenTrack(track: Track) {
    const id = cloudID(track);
    return this.accepts(track) && !!id && this.openable("song", id);
  }

  accepts(track: Track) {
    const active = this.active();
    return !!active && trackSource(track) === active.key;
  }
  label(track: Track) {
    const key = trackSource(track);
    return key && this.list().find(item => item.key === key)?.name || "在线音乐";
  }
  url(kind: Link["kind"], id: number) {
    if (!Number.isSafeInteger(id) || id < 1 || !this.services.enabled() || this.active()?.externalLinks === false) return;
    try {
      const text = this.active()?.url?.(kind, id);
      if (!text) return;
      const url = new URL(text);
      if (url.protocol === "https:" && !url.username && !url.password && !url.port) return url.href;
    } catch {}
  }
  openable(kind: Link["kind"], id: number) { return !!this.url(kind, id); }

  private account(track?: Track): SourceAccount {
    const source = this.active();
    if (!source || (track && !this.accepts(track))) throw new SourceError("missing");
    if (!this.online(source.key)) throw new SourceError("offline");
    if (source.playback === "catalog") throw new SourceError("catalog");
    if (!source.account) throw new SourceError("unavailable");
    return source.account;
  }

  readonly music = {
    status: () => this.active()?.account?.status() ?? "disconnected",
    connected: () => !!this.active()?.account?.connected(),
    cancelScan: () => this.active()?.account?.cancelScan?.(),
    disconnect: () => release(this.active()),
    search: async (query: string, offset: number, limit: number, signal: AbortSignal) => {
      const source = this.current();
      try {
        const rows = source.account?.search
          ? await source.account.search(query, offset, limit, signal)
          : await source.catalog.searchSongs(query, offset, limit, signal);
        return rows.filter(track => trackSource(track) === source.key);
      } catch (error) { throw streamError(error); }
    },
    resolve: async (track: Track, signal: AbortSignal): Promise<Stream> => {
      try { return await this.account(track).resolve(track, signal); }
      catch (error) { throw streamError(error); }
    },
    lyrics: async (track: Track, signal: AbortSignal) => {
      try { return await this.account(track).lyrics?.(track, signal); }
      catch (error) { throw streamError(error); }
    },
  };

  private current() {
    const source = this.active();
    if (!source) throw new SourceError("missing");
    if (!this.online(source.key)) throw new SourceError("offline");
    return source;
  }

  readonly catalog: Catalog = {
    highlight: lists => this.active()?.catalog.highlight?.(lists) ?? lists[0],
    describe: error => this.active()?.catalog.describe?.(error),
    charts: async signal => {
      const source = this.current();
      return (await source.catalog.charts(signal)).map(row => ({ ...row, source: source.key }));
    },
    recommendations: async (limit, category, signal) => {
      const source = this.current();
      return (await source.catalog.recommendations(limit, category, signal)).map(row => ({ ...row, source: source.key }));
    },
    songs: async (list, signal, details) => {
      const source = this.current();
      if (collectionSource(list) !== source.key) throw new SourceError("missing");
      const rows = await source.catalog.songs(list, signal, row => details?.({ ...row, source: source.key }));
      return rows.filter(track => trackSource(track) === source.key);
    },
    searchSongs: async (query, offset, limit, signal, partial) => {
      const source = this.current();
      const matches = (track: Track) => trackSource(track) === source.key;
      const rows = await source.catalog.searchSongs(query, offset, limit, signal, batch => partial?.(batch.filter(matches)));
      return rows.filter(matches);
    },
    searchCollections: async (query, kind, offset, limit, signal) => {
      const source = this.current();
      return (await source.catalog.searchCollections(query, kind, offset, limit, signal))
        .map(row => ({ ...row, source: source.key }));
    },
    resolveShare: (text, signal) => this.current().catalog.resolveShare(text, signal),
    song: async (id, signal) => {
      const source = this.current();
      const row = await source.catalog.song(id, signal);
      if (trackSource(row) !== source.key) throw invalid();
      return row;
    },
  };

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active.set(undefined);
    this.list.set([]);
    this.unavailable.set([]);
    this.packages.set([]);
    for (const item of this.entries.values()) release(item);
    this.entries.clear();
  }
}
