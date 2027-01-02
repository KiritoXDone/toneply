import { batch, computed, signal } from "nsh";
import { Extensions, type ExtensionInfo, type ExtensionsModule } from "nsh/extensions";
import { lstat, readFile } from "fs/promises";
import { cleanArt } from "./library";
import { SourceError, type Stream } from "./audioSource";
import { cloudID, collectionSource, trackSource, validSourceKey, type Track } from "./media";
import type { Catalog, Link, MusicSource, SourceHost } from "./source";
import { sourceHostID, packageLimit, repositoryLimit, minSourceBuild } from "./sourceLimits";
import { SourceFiles, sourcePackageDigest, type SourcePackage } from "./sourceFiles";
import { SourceRuntime } from "./sourceRuntime";
import { isolatedSource } from "./sourceAdapter";
import { SourceSession } from "./sourceSession";
import { operations, type Grant } from "./sourceData";
import type { SourcePrefs } from "./sourcePrefs";
import { fallbackSearchQuery, rankFallbackCandidates } from "./streamFallback";

export { sourceHostID, packageLimit, repositoryLimit };
const prefix = sourceHostID + ".";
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

type Services = {
  enabled(): boolean;
  settings(): boolean;
  selected(key: string): void;
  changed(expired: boolean, key: string): void;
  switched(): void;
  saved?(): void;
  available?(key: string): void;
};

const obsolete = "插件构建不兼容。请从新版来源目录重新安装，或移除旧插件。";
type Installation = Uint8Array | SourcePackage;

// The manifest is untrusted. Only use it to reject obsolete packages and
// collisions. NSH verifies the entire signed artifact before activation.
function signedManifest(bytes: Uint8Array) {
  if (bytes.byteLength < 13 || bytes.byteLength > packageLimit) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = 12 + view.getUint32(8, true);
  if (view.getUint32(0) !== 0x4e534850 || view.getUint16(4, true) !== 2 || end >= bytes.byteLength ||
    end > 12 + 256 * 1024) throw invalid();
  const { app, extension } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(12, end)));
  const key = app?.id?.slice(prefix.length);
  if (!app?.id?.startsWith(prefix) || !validSourceKey(key) || !Number.isSafeInteger(app.build) ||
    extension?.host !== sourceHostID || extension.api !== "1.0") throw invalid();
  return { key, build: app.build as number };
}

function validSource(source: MusicSource) {
  const catalog = source?.catalog;
  return source?.runtime === "sources" && validSourceKey(source.key) && !!source.name?.trim() &&
    source.name.length <= 80 && [source.resolve, source.findStream, source.lyrics, source.findLyrics, source.findCover,
      source.account?.search, ...operations.map(op => source.actions?.[op]), catalog?.charts, catalog?.recommendations,
      catalog?.songs, catalog?.searchSongs, catalog?.searchCollections, catalog?.suggest, catalog?.resolveShare,
      catalog?.song]
      .some(item => typeof item === "function");
}

export class Plugins {
  readonly active = signal<MusicSource | undefined>();
  readonly list = signal<readonly MusicSource[]>([]);
  readonly busy = signal(false);
  readonly notice = signal("");
  readonly enabled = computed(() => this.list().filter(source => this.entries.get(source.key)?.enabled()));
  readonly installed = computed(() => this.enabled().length > 0);
  readonly searchable = computed(() => this.enabled().some(source =>
    source.catalog?.searchSongs || source.catalog?.searchCollections || source.catalog?.resolveShare ||
    (source.account?.search && this.entries.get(source.key)?.connected())));
  readonly categories = computed(() => this.active()?.categories ?? []);
  readonly unavailable = signal<ExtensionInfo[]>([]);
  readonly damaged = signal<string[]>([]);
  private readonly entries = new Map<string, SourceSession>();
  private readonly packages = signal<ExtensionInfo[]>([]);
  private readonly portable = new Map<string, string>();
  private loaded?: Promise<void>;
  private disposed = false;
  private readonly api: SourceHost = Object.freeze<SourceHost>({
    runtime: "sources",
    register: source => this.register(source),
    online: key => this.online(key),
    settingsOpen: key => this.active()?.key === key && this.online(key) && this.services.settings(),
    changed: (key, expired) => {
      if (!this.online(key)) return;
      this.session(key)?.accountChanged();
      this.services.changed(!!expired, key);
    },
    services: key => {
      const session = this.session(key);
      if (!session || session.portable) throw invalid();
      return session.services();
    },
  });

  constructor(private readonly services: Services, private readonly runtime: ExtensionsModule = Extensions,
    private readonly files = new SourceFiles()) {}

  session(key?: string) {
    // Track replacement as well as toggles even when an upgrade reuses the key.
    this.list();
    return this.entries.get(key ?? this.active()?.key ?? "");
  }
  isEnabled(key: string) { return !!this.session(key)?.enabled(); }
  forKey(key?: string) {
    const session = this.session(key);
    if (session?.enabled()) return session.source;
  }
  name(key?: string) { return this.session(key)?.source.name ?? "在线音乐"; }
  private online(key: string) { return !this.disposed && this.isEnabled(key) && this.services.enabled(); }
  private register(source: MusicSource) {
    if (this.disposed || !validSource(source) || this.entries.has(source.key)) throw invalid();
    const session = new SourceSession(source, new SourceRuntime(source.key, {}));
    this.entries.set(source.key, session);
    // A delayed cleanup from a trial must not unregister its rollback.
    return () => {
      if (this.entries.get(source.key) !== session) return;
      this.detach(session);
    };
  }

  private detach(session: SourceSession) {
    const { source, key } = session;
    const enabled = session.enabled();
    this.entries.delete(key);
    this.portable.delete(key);
    batch(() => {
      session.enabled.set(false);
      session.dispose();
      this.list.set(this.list().filter(item => item !== source));
      if (this.active() === source) this.select(undefined);
      if (!this.disposed && enabled) this.services.changed(false, key);
    });
  }
  private attach(pkg: SourcePackage, digest: string) {
    const runtime = new SourceRuntime(pkg.key, {});
    const session = new SourceSession(isolatedSource(pkg, runtime), runtime, digest);
    session.restore(pkg.build);
    this.portable.set(pkg.key, pkg.version);
    this.entries.set(pkg.key, session);
    this.list.set([...this.list(), session.source]);
    return session;
  }
  private refresh() {
    const packages = this.runtime.list();
    const sources: MusicSource[] = [], unavailable: ExtensionInfo[] = [];
    for (const info of packages) {
      const key = info.id.slice(prefix.length);
      const entry = info.id.startsWith(prefix) && this.entries.get(key);
      if (entry && !entry.portable && (info.state === "running" || info.state === "trial") &&
        info.api === "1.0" && info.build >= minSourceBuild) {
        if (entry.policy().build !== info.build) entry.restore(info.build);
        sources.push(entry.source);
      } else unavailable.push(info);
    }
    // A failed trial may throw after registration and leave an orphan.
    for (const session of this.entries.values()) {
      if (session.portable) sources.push(session.source);
      else if (!sources.includes(session.source)) this.detach(session);
    }
    batch(() => {
      this.packages.set(packages);
      this.list.set(sources);
      this.unavailable.set(unavailable);
    });
    if (unavailable.length) this.notice.set(unavailable.some(p => p.build < minSourceBuild) ? obsolete : failed);
  }

  private activate() {
    return this.loaded ??= this.runtime.activate(this.api).then(result => {
      if (this.disposed) return;
      this.refresh();
      if (result.some(item => !item.ok) && !this.notice()) this.notice.set(failed);
    }).catch(error => {
      this.loaded = undefined;
      throw error;
    });
  }

  // With no sources there is no disk scan, VM allocation or network traffic.
  start(preferred?: string, prefs?: SourcePrefs): Promise<void> | undefined {
    if (this.disposed) return;
    let signed = false;
    try { signed = !!this.runtime.list().length; } catch { /* Headless hosts may lack the registry. */ }
    const files = prefs?.isolated.length;
    if (!signed && !files) return;
    return (async () => {
      if (signed) {
        try { await this.activate(); } catch { this.notice.set(failed); }
      }
      if (this.disposed) return;
      if (files) {
        try {
          const packs = await this.files.list();
          for (const pack of packs) {
            if (!prefs?.isolated.includes(pack.key) || this.entries.has(pack.key) || this.installedPackage(pack.key)) continue;
            const digest = await sourcePackageDigest(pack);
            if (this.disposed) return;
            this.attach(pack, digest);
          }
          this.damaged.set(this.files.failed);
          if (this.files.failed.length) this.notice.set("有独立音源无法读取。请移除后重新安装。");
        } catch { this.notice.set(failed); }
      }
      if (this.disposed) return;
      const list = this.list();
      batch(() => {
        for (const source of list) {
          const entry = this.entries.get(source.key)!;
          const policy = prefs?.access[source.key], build = entry.policy().build;
          entry.restore(build, policy);
          if (entry.portable && (!policy || policy.digest !== entry.digest || policy.build !== build)) {
            this.notice.set("独立音源文件已改变。请核对来源后重新启用。");
            continue;
          }
          if (prefs ? prefs.enabled.includes(source.key) : preferred ? preferred === source.key : list.length === 1)
            this.enable(entry);
        }
        const first = this.enabled();
        this.select(first.find(source => source.key === preferred) ?? first[0]);
        if (preferred && !this.session(preferred) && !this.notice())
          this.notice.set("上次使用的音乐来源不可用。请重新安装或选择其他来源。");
      });
    })();
  }

  snapshot(): SourcePrefs | undefined {
    if (!this.list().length && !this.damaged().length) return;
    return {
      enabled: this.enabled().map(s => s.key),
      isolated: [...this.portable.keys(), ...this.damaged()],
      access: Object.fromEntries(this.list().map(s => [s.key, this.entries.get(s.key)!.policy()])),
    };
  }
  installedPackage(key: string) { return this.packages().find(info => info.id === prefix + key); }
  version(key: string) { return this.installedPackage(key)?.version ?? this.portable.get(key) ?? ""; }
  packageID(key: string) { return prefix + key; }

  private select(next: MusicSource | undefined) {
    if (this.active() === next || this.disposed) return;
    try { this.active()?.account?.cancelScan?.(); } catch {}
    this.active.set(next);
    if (next) this.services.selected(next.key);
    this.services.switched();
  }
  private enable(session: SourceSession) {
    session.enabled.set(true);
    if (this.services.enabled()) session.resume();
  }
  setEnabled(key: string, on: boolean) {
    const session = this.session(key);
    if (!session || this.disposed || this.busy() || session.enabled() === on) return;
    batch(() => {
      if (on) {
        this.enable(session);
        if (!this.active()) this.select(session.source);
        this.services.available?.(key);
      } else {
        session.enabled.set(false);
        session.pause();
        if (this.disposed) return;
        this.services.changed(false, key);
        if (this.active() === session.source) this.select(this.enabled()[0]);
      }
      this.services.saved?.();
    });
  }
  choose(key: string) {
    const session = this.session(key);
    if (!session || this.busy() || this.disposed) return;
    this.notice.set("");
    batch(() => {
      this.setEnabled(key, true);
      this.select(session.source);
    });
  }
  grant(key: string, permission: Grant, value: boolean) {
    const session = this.session(key);
    if (!session || this.disposed || this.busy()) return;
    session.grant(permission, value);
    if (!value && (permission === "network" || permission === "storage")) this.services.changed(false, key);
    if (value && permission === "network") this.services.available?.(key);
    this.services.saved?.();
  }
  networkChanged() {
    for (const session of this.entries.values()) {
      if (session.enabled() && this.services.enabled()) session.resume();
      else session.pause();
    }
  }

  async install(pick: () => Promise<Installation | undefined>, valid = () => true) {
    if (this.disposed || this.busy()) return;
    this.busy.set(true);
    this.notice.set("");
    const previous = this.active()?.key;
    const enabled = this.enabled().map(s => s.key);
    try {
      const payload = await pick();
      if (!payload || this.disposed || !valid()) return;
      let session: SourceSession | undefined;
      if (payload instanceof Uint8Array) {
        const manifest = signedManifest(payload);
        if (manifest.build < minSourceBuild) { this.notice.set(obsolete); return; }
        if (this.portable.has(manifest.key) || this.damaged().includes(manifest.key)) throw invalid();
        await this.activate();
        if (this.disposed || !valid()) return;
        const result = await this.runtime.install(payload);
        if (this.disposed) return;
        this.refresh();
        if (result.ok && result.id === prefix + manifest.key) session = this.entries.get(manifest.key);
      } else {
        if (this.installedPackage(payload.key)) throw invalid();
        const digest = await sourcePackageDigest(payload);
        if (this.disposed || !valid()) return;
        await this.files.install(payload);
        if (this.disposed) return;
        const old = this.entries.get(payload.key);
        if (old) this.detach(old);
        this.damaged.set(this.files.failed);
        session = this.attach(payload, digest);
      }
      if (!session) {
        this.restore(previous, enabled);
        this.notice.set(failed);
        return;
      }
      const { key, source } = session;
      batch(() => {
        if (!previous || enabled.includes(key)) this.enable(session!);
        if (!previous || previous === key) this.select(source);
        if (session!.enabled()) this.services.available?.(key);
        this.notice.set("已安装" + source.name + (session!.enabled() ? "。" : "，启用后可用。"));
        this.services.saved?.();
      });
    } catch {
      if (!this.disposed) { this.restore(previous, enabled); this.notice.set(rejected); }
    } finally { this.busy.set(false); }
  }

  private restore(previous: string | undefined, enabled: string[]) {
    if (this.disposed) return;
    try {
      this.refresh();
      for (const key of enabled) {
        const entry = this.entries.get(key);
        if (entry && !entry.enabled()) this.enable(entry);
      }
      this.select(this.forKey(previous) ?? this.enabled()[0]);
    } catch { /* Local playback remains available after a failed upgrade. */ }
  }
  async uninstall(id: string) {
    const key = id.slice(prefix.length);
    const entry = id.startsWith(prefix) ? this.entries.get(key) : undefined;
    const portable = entry?.portable || (id.startsWith(prefix) && this.damaged().includes(key));
    if (this.disposed || this.busy() || (!portable && !this.packages().some(info => info.id === id))) return;
    this.busy.set(true);
    this.notice.set("");
    try {
      if (portable) {
        await this.files.remove(key);
        if (entry) this.detach(entry);
        this.damaged.set(this.files.failed);
      } else {
        await this.runtime.uninstall(id);
        if (!this.disposed) this.refresh();
      }
      if (this.disposed) return;
      if (!this.active()) this.select(this.enabled()[0]);
      this.services.saved?.();
      this.notice.set("已卸载插件。歌单和收藏已保留。");
      if (id.startsWith(prefix) && validSourceKey(key)) {
        try { await (entry?.runtime ?? new SourceRuntime(key, {})).uninstall(); }
        catch { this.notice.set("插件已卸载，未能清除其独立存储。"); }
      }
    } catch {
      if (!this.disposed) {
        try { this.refresh(); } catch {}
        if (!this.active()) this.select(this.enabled()[0]);
        this.notice.set("无法卸载插件，请重启应用后再试。");
      }
    } finally { this.busy.set(false); }
  }

  artwork(src: string | undefined, points: number, key?: string): string {
    if (!src) return "";
    if (src.startsWith("blob:")) return key ? "" : src;
    const entry = this.session(key);
    const source = entry?.source;
    if (!entry || !source || !this.online(source.key) || !cleanArt(src, source.key)) return "";
    if (entry.portable) return entry.portableArtwork(src);
    if (!source.artwork) return src;
    const size = points <= 32 ? 64 : points <= 64 ? 120 : points <= 104 ? 200 : points <= 214 ? 400 : 768;
    try {
      const candidate = source.artwork(src, size);
      return candidate === src || (candidate.startsWith(src + "?") && !candidate.includes("#")
        && candidate.length <= src.length + 128) ? candidate : src;
    } catch { return src; }
  }
  displayArtwork(sourceKey: string, url: string): string {
    const entry = this.session(sourceKey);
    if (!entry || !this.online(entry.key) || !cleanArt(url, entry.key)) return "";
    return entry.portable ? entry.portableArtwork(url) : url;
  }
  stageRemote(track: Track, url: string, signal: AbortSignal, sourceKey?: string) {
    const key = sourceKey ?? trackSource(track);
    if (!key || key === "local") return Promise.resolve(undefined);
    const entry = this.session(key);
    if (!entry || !entry.portable) return Promise.resolve(undefined);
    return entry.stageRemote(url, signal);
  }
  fallbackProviders() {
    return this.list().filter(source => !!(source.findStream || (source.resolve && source.catalog?.searchSongs)));
  }
  async resolveFallback(
    track: Track,
    signal: AbortSignal,
    options: { order?: readonly string[]; localTracks?: readonly Track[]; quality?: string },
  ): Promise<Stream | undefined> {
    const primary = trackSource(track);
    const order = options.order !== undefined
      ? options.order
      : ["local", ...this.enabled().map(source => source.key)];
    const queryText = fallbackSearchQuery(track);
    const mediaQuery = {
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      id: track.id,
    };
    for (const key of order) {
      if (signal.aborted) return;
      if (key === primary) continue;
      if (key === "local") {
        const localRows = options.localTracks ?? [];
        const best = rankFallbackCandidates(track, localRows, 1)[0];
        if (best) return { url: "toneply:local:" + best.id, source: "local" };
        continue;
      }
      const entry = this.session(key);
      if (!entry || !entry.enabled() || !this.online(key)) continue;
      if (entry.portable && entry.source.permissions?.network?.length && !entry.allows("network")) continue;
      if (entry.source.findStream) {
        try {
          const stream = await entry.findStream(mediaQuery, signal, entry.policy().quality ?? options.quality);
          if (signal.aborted) return;
          if (stream && !stream.preview) return { ...stream, source: key };
        } catch {
          if (signal.aborted) return;
        }
      }
      if (!entry.source.resolve || !entry.source.catalog?.searchSongs || entry.needs("stream") || !queryText) continue;
      try {
        const raw = await entry.invoke(signal, task => entry.source.catalog!.searchSongs!(queryText, 0, 10, task));
        if (signal.aborted) return;
        const rows = (Array.isArray(raw) ? raw : raw.rows).filter(row => trackSource(row) === key);
        const matches = rankFallbackCandidates(track, rows, 2);
        for (const candidate of matches) {
          if (signal.aborted) return;
          try {
            const stream = await entry.resolve(candidate, signal, entry.policy().quality);
            if (signal.aborted) return;
            if (stream && !stream.preview) return { ...stream, source: key };
          } catch {
            if (signal.aborted) return;
          }
        }
      } catch {
        if (signal.aborted) return;
      }
    }
    return undefined;
  }
  catalogOnly(key?: string) {
    const item = this.session(key);
    return !!item && !item.source.resolve;
  }
  browseOnly(track: Track) {
    const key = trackSource(track);
    return !!key && this.catalogOnly(key);
  }
  canOpenTrack(track: Track) {
    const id = cloudID(track);
    return this.accepts(track) && !!id && this.openable("song", id, trackSource(track));
  }
  accepts(track: Track) {
    const key = trackSource(track);
    return !!key && this.isEnabled(key);
  }
  label(track: Track) { return this.name(trackSource(track) ?? ""); }
  url(kind: Link["kind"], id: number, key?: string) {
    const source = this.forKey(key);
    if (!source || !Number.isSafeInteger(id) || id < 1 || !this.online(source.key)) return;
    try {
      const text = source.url?.(kind, id);
      if (!text || text.length > 4096 || !text.startsWith("https://") || /[\s\\]/.test(text)) return;
      const url = new URL(text);
      if (url.protocol === "https:" && !url.username && !url.password && !url.port) return url.href;
    } catch {}
  }
  openable(kind: Link["kind"], id: number, key?: string) { return !!this.url(kind, id, key); }

  searchSources() {
    if (!this.services.enabled() || this.disposed) return [];
    return this.enabled().filter(source => {
      const item = this.entries.get(source.key)!;
      if (item.portable && source.permissions?.network?.length && !item.allows("network")) return false;
      const c = source.catalog;
      return !!(c?.searchSongs || c?.searchCollections || c?.suggest || c?.resolveShare || source.account?.search);
    });
  }
  shareSource(text: string) {
    const links = text.match(/https?:\/\/[^\s<>"'，。]+/gi);
    if (links?.length !== 1) return;
    try {
      const url = new URL(links[0]);
      if (url.username || url.password || url.port || /[\\\u0000-\u001f]/.test(links[0])) return;
      const matches = this.searchSources().filter(s => s.catalog?.resolveShare && s.shareHosts?.includes(url.hostname));
      if (matches.length === 1) return matches[0].key;
    } catch {}
  }
  private current(key?: string) {
    const item = this.session(key);
    if (!item?.enabled()) throw new SourceError("missing");
    if (!this.online(item.key)) throw new SourceError("offline");
    return item;
  }

  readonly music = {
    status: (key?: string) => {
      const item = this.session(key);
      return item?.source.account?.status() ?? (item?.connected() ? "member" : "disconnected");
    },
    connected: (key?: string) => !!this.session(key)?.connected(),
    cancelScan: () => { try { this.active()?.account?.cancelScan?.(); } catch {} },
    disconnect: () => {
      for (const session of this.entries.values()) session.pause();
    },
    search: async (query: string, offset: number, limit: number, signal: AbortSignal) => {
      const item = this.current();
      const { account, catalog } = item.source;
      const rows = await item.invoke(signal, task => account?.search && account.connected()
        ? account.search(query, offset, limit, task)
        : catalog?.searchSongs?.(query, offset, limit, task) ?? Promise.resolve([]));
      return (Array.isArray(rows) ? rows : rows.rows).filter(track => trackSource(track) === item.key);
    },
    resolve: async (track: Track, signal: AbortSignal, quality?: string): Promise<Stream> =>
      this.current(trackSource(track) ?? "").resolve(track, signal, quality),
    lyrics: async (track: Track, signal: AbortSignal) => {
      const item = this.current(trackSource(track) ?? "");
      if (item.needs("lyrics")) throw new SourceError("signIn");
      if (item.source.lyrics) return item.invoke(signal, task => item.source.lyrics!(track, task));
    },
  };

  readonly catalog: Catalog = {
    highlight: lists => this.active()?.catalog?.highlight?.(lists) ?? lists[0],
    describe: error => this.active()?.catalog?.describe?.(error),
    charts: async signal => {
      const { source } = this.current();
      return (await source.catalog?.charts?.(signal) ?? []).map(row => ({ ...row, source: source.key }));
    },
    recommendations: async (limit, category, signal) => {
      const { source } = this.current();
      return (await source.catalog?.recommendations?.(limit, category, signal) ?? [])
        .map(row => ({ ...row, source: source.key }));
    },
    songs: async (list, signal, details) => {
      const { source } = this.current(collectionSource(list));
      if (!source.catalog?.songs) throw new SourceError("unavailable");
      const rows = await source.catalog.songs(list, signal, row => {
        if (!signal.aborted && this.online(source.key)) details?.({ ...row, source: source.key });
      });
      return rows.filter(track => trackSource(track) === source.key);
    },
    searchSongs: async (query, offset, limit, signal, partial) => {
      const { source } = this.current();
      const matches = (track: Track) => trackSource(track) === source.key;
      const page = await source.catalog?.searchSongs?.(query, offset, limit, signal, batch => partial?.(batch.filter(matches))) ?? [];
      return (Array.isArray(page) ? page : page.rows).filter(matches);
    },
    searchCollections: async (query, kind, offset, limit, signal) => {
      const { source } = this.current();
      const page = await source.catalog?.searchCollections?.(query, kind, offset, limit, signal) ?? [];
      return (Array.isArray(page) ? page : page.rows).map(row => ({ ...row, source: source.key }));
    },
    resolveShare: async (text, signal) => this.current().source.catalog?.resolveShare?.(text, signal),
    song: async (id, signal) => {
      const { source } = this.current();
      const row = await source.catalog?.song?.(id, signal);
      if (!row || trackSource(row) !== source.key) throw invalid();
      return row;
    },
  };

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active.set(undefined);
    this.list.set([]);
    this.unavailable.set([]);
    this.damaged.set([]);
    this.packages.set([]);
    for (const item of this.entries.values()) item.dispose();
    this.entries.clear();
    this.portable.clear();
  }
}
