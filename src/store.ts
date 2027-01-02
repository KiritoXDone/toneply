import { batch, Clipboard, computed, context, effect, lifecycle, openUrl, platform, setColorScheme, signal, untracked, type InputRef } from "nsh";
import { DockIcon, StagedAudio } from "toneply-native";
import { AlertDialog } from "nsh/base";
import { FileDialog, Menu, Window, type MenuItem } from "nsh/desktop";
import { Browse, type Route } from "./browse";
import {
  addHistory, collectionKey, initialState, persistent, playlistTracks, Repository, toggleTrack,
  type AppIcon, type Library, type Playlist, type Preferences, type Snapshot,
} from "./library";
import { LocalSession, chooseFiles, pickLyrics, selectedPath } from "./local";
import { onDevice, singleWindow } from "./desktopPlatform";
import { clamp, cloudID, collectionSource, firstPlay, trackSource, type CollectionRef, type Track } from "./media";
import { Plugins, readPackage } from "./plugins";
import { SourceError, type Stream } from "./audioSource";
import { SourceCenter } from "./sourceCenter";
import { readSourceFile } from "./sourceFiles";
import type { ExtensionsModule } from "nsh/extensions";
import { Playback } from "./playback";
import { activeIndex, toggleShuffle } from "./queue";
import { ThemeManager } from "./themes/manager";

export const services = context<Toneply | null>(null);
export function useApp() {
  const app = services();
  if (!app) throw Error("Missing application context");
  return app;
}
export function reveal(id: string) {
  const win = Window.get(id);
  if (!win) return;
  if (win.state()?.minimized) win.restore();
  win.show();
  win.focus();
}
export async function confirm(title: string, description: string, label: string) {
  const answer = await AlertDialog.show({ title, description, actions: [
    { label: "取消", id: "cancel", role: "cancel" },
    { label, id: "yes", role: "destructive" },
  ] });
  return answer.action === "yes";
}

export type Layout = "cover" | "vinyl" | "lyrics";
type PluginPrompt = {
  title: string;
  description: string;
  label: string;
  finish: (approved: boolean) => void;
};

export class Toneply {
  readonly sources = new SourceCenter(this);
  readonly themes = new ThemeManager(this);
  readonly ready = signal(false);
  readonly main = signal(true);
  readonly minimized = signal(false);
  readonly mini = signal(false);
  readonly settings = signal(false);
  private returnToStage = false;
  readonly repository = signal<{ path?: string } | undefined>();
  readonly pluginPrompt = signal<PluginPrompt | undefined>();
  readonly manageSource = signal(false);
  readonly desktop = signal(false);
  readonly locked = signal(false);
  readonly queueOpen = signal(false);
  readonly immersive = signal(false);
  readonly layout = signal<Layout>("cover");
  readonly message = signal("");
  readonly diskError = signal("");
  readonly prefs = signal(initialState().preferences);
  readonly library = signal(initialState().library);
  readonly local = signal<Track[]>([]);
  readonly localFilter = signal("");
  readonly liked = computed(() => new Set(this.library().likes.map(t => t.id)));
  readonly saved = computed(() => new Set(this.library().collections.map(collectionKey)));
  readonly online = computed(() => this.ready() && this.prefs().online && this.plugins.installed());
  readonly collections: () => CollectionRef[];
  readonly showing = computed(() => lifecycle() !== "background");
  readonly mainVisible = computed(() => this.main() && !this.minimized() && this.showing());
  readonly suspended = signal(false);
  readonly browsing = computed(() => this.ready() && this.mainVisible() && !this.immersive() && !this.themes.page());
  readonly hasControls = signal(true);
  readonly scrolling = signal(false);
  readonly scrubbing = signal(false);
  readonly menuOpen = signal(false);
  readonly dragOver = signal(false);
  readonly openingFiles = signal(false);
  readonly preview = signal<number | undefined>();
  readonly plugins: Plugins;
  readonly music: Plugins["music"];
  readonly browse: Browse;
  readonly files = new LocalSession(undefined, StagedAudio);
  readonly player = new Playback({
    userCommand: () => this.cancelPendingPlay(),
    open: track => this.files.open(track),
    openLocalById: id => {
      const target = this.local().find(item => item.id === id);
      return target ? this.files.open(target) : Promise.resolve(undefined);
    },
    cancelOpen: () => this.files.cancelOpen(),
    lyrics: track => this.files.lyrics(track),
    quality: track => this.plugins.session(trackSource(track) ?? "")?.policy().quality,
    resolve: (track, signal, quality) => this.resolveStream(track, signal, quality),
    stageRemote: (track, url, signal, source) => this.plugins.stageRemote(track, url, signal, source),
    loadCloudLyrics: (track, signal) => this.music.lyrics(track, signal),
    outsideExcerpt: () => this.notify("当前为试听片段，这一句超出可播放范围。"),
    online: this.online,
    hasSource: track => this.plugins.accepts(track),
    browseOnly: track => this.plugins.browseOnly(track),
    volume: () => this.prefs().muted ? 0 : this.prefs().volume,
    offset: id => this.library().offsets[id] ?? 0,
    started: track => this.edit({ history: addHistory(this.library().history, track) }),
    checkpoint: () => this.saveSoon(),
  });
  searchRef?: InputRef;
  cancelDrag?: () => void;
  returnToLine?: () => void;
  private saveTimer?: number;
  private messageTimer?: number;
  private hideTimer?: number;
  private suspendTimer?: number;
  private spaceTimer?: number;
  private spaceHeld = false;
  private heldSerial?: number;
  private disposed = false;
  private dockBusy = false;
  private dockIcon: AppIcon = "ink";
  private unreadable = false;
  private importCount = 0;
  private selection = 0;
  private imported = false;
  private forceFallbackTrack?: string;
  private readonly startUp: Promise<void>;

  constructor(private readonly repo = new Repository(), runtime?: ExtensionsModule) {
    this.plugins = new Plugins({
      enabled: () => this.ready() && this.prefs().online,
      settings: () => this.settings() && !this.repository(),
      selected: source => {
        if (this.ready()) this.change({ source });
      },
      changed: (expired, key) => {
        if (this.disposed) return;
        this.player.disconnect(expired, key);
        this.sources.invalidated(key);
        this.browse.sourcesChanged(key);
      },
      available: key => this.browse.sourcesChanged(key),
      saved: () => this.saveSoon(),
      switched: () => this.browse.switchSource(this.plugins.categories()[0]),
    }, runtime);
    this.music = this.plugins.music;
    this.collections = computed(() => {
      const key = this.plugins.active()?.key;
      return key ? this.library().collections.filter(item => collectionSource(item) === key) : [];
    });
    this.browse = new Browse(this.online, text => this.notify(text), this.plugins.catalog,
      this.music, () => this.plugins.active()?.key,
      { sources: () => this.plugins.searchSources(), shareSource: text => this.plugins.shareSource(text),
        discovery: () => this.plugins.active()?.catalog });
    effect(() => {
      if (!this.settings() || this.repository() || !this.showing() || (singleWindow && !this.mainVisible())) untracked(() => this.music.cancelScan());
    });
    effect(() => {
      const visible = this.mainVisible() || (this.showing() && (this.mini() || this.desktop()));
      const stage = this.immersive() && this.mainVisible() && !this.themes.page();
      const lyrics = stage || (this.desktop() && this.showing()) || (visible && this.themes.lyricConsumers() > 0);
      const browse = this.browsing();
      untracked(() => {
        this.player.visibility(visible, lyrics, stage);
        this.browse.activate(browse);
      });
    });
    effect(() => {
      const p = this.player;
      const hide = this.mainVisible() && this.immersive() && !this.themes.page() && this.prefs().autoHide &&
        p.playing() && !p.loop() && !this.menuOpen() && !this.scrubbing() && !this.scrolling() && !this.queueOpen();
      untracked(() => this.wake(hide));
    });
    effect(() => {
      this.player.serial();
      untracked(() => {
        this.cancelSpace();
        this.cancelDrag?.();
        this.returnToLine?.();
        this.sources.changedTrack();
        this.preview.set(undefined);
        if (!this.player.track()) this.immersive.set(false);
      });
    });
    effect(() => {
      const open = this.main(), visible = this.mainVisible();
      untracked(() => {
        clearTimeout(this.suspendTimer);
        if (!open || visible) this.suspended.set(false);
        else this.suspendTimer = setTimeout(() => {
          if (!this.mainVisible()) {
            this.suspended.set(true);
            this.browse.release();
            void this.flush();
          }
        }, 30000);
      });
    });
    // Clearing imports leaves queued files accessible until their final
    // reference goes away. Never reclaim a session half way through a drop.
    effect(() => {
      if (this.openingFiles() || !this.imported) return;
      const local = this.local();
      // Every imported row owns a distinct session ID. Only clearing the
      // list can leave sources held solely by the queue or history. Avoid
      // even subscribing to those signals while the list covers every ID.
      if (local.length === this.files.sourceCount) {
        this.imported = local.length > 0;
        return;
      }
      const queue = this.player.queue(), history = this.library().history;
      untracked(() => {
        const keep = [...local, ...queue.entries.map(entry => entry.track), ...history].filter(t => !persistent(t));
        this.files.retain(keep);
        this.imported = !!keep.length;
      });
    });
    effect(() => {
      const visible = this.mainVisible() || (this.showing() && this.mini());
      const local = this.local(), q = this.player.queue();
      if (this.openingFiles() || !visible || !this.imported) {
        this.files.inspect();
        return;
      }
      const index = activeIndex(q);
      void this.files.inspect({
        current: q.entries[index]?.track.id,
        next: q.entries[index + 1]?.track.id,
        recent: this.mainVisible() ? local.slice(0, 16).map(t => t.id) : [],
        publish: (id, patch) => this.updateDetails(id, patch),
        clearArtworks: ids => this.updateDetails(ids, { artwork: undefined }),
      });
    });
    this.startUp = this.start();
    effect(() => { if (!this.prefs().online) this.themes.offline(); });
  }

  // Reclaim embedded sleeves in one batch before the session revokes the
  // corresponding URLs. Keep the current cover ready for the first frame.
  trimLocalCovers() {
    if (this.disposed || this.openingFiles() || this.mainVisible() ||
        (this.showing() && this.mini()) || this.player.intended()) return;
    this.files.trimCovers(this.player.track()?.id, ids => this.updateDetails(ids, { artwork: undefined }));
  }

  // Session metadata changes must not reset the clock, start playback or
  // rewrite the permanent library. A bulk eviction visits each list once.
  private updateDetails(ids: string | ReadonlySet<string>,
      patch: Partial<Pick<Track, "title" | "artist" | "album" | "artwork">>) {
    if (this.disposed) return;
    const matches = (t: Track) => typeof ids === "string" ? t.id === ids : ids.has(t.id);
    const merge = (t: Track) => matches(t) ? { ...t, ...patch } : t;
    batch(() => {
      const q = this.player.queue(), library = this.library();
      if (this.local().some(matches)) this.local.update(rows => rows.map(merge));
      if (q.entries.some(e => matches(e.track))) this.player.queue.set({
        ...q, entries: q.entries.map(e => matches(e.track) ? { ...e, track: merge(e.track) } : e),
      });
      if (library.history.some(matches)) this.library.set({ ...library, history: library.history.map(merge) });
    });
  }

  private async start() {
    let state: Snapshot;
    try {
      state = await this.repo.read();
      if (this.repo.readOnly) {
        this.unreadable = true;
        this.diskError.set("已离线打开上次备份，原存档已保留。本次更改不会保存。");
      }
    } catch {
      state = initialState();
      state.preferences.online = false;
      this.unreadable = true;
      this.diskError.set("原存档无法读取，已保留原文件。本次离线打开，更改不会保存。");
    }
    if (this.disposed) return;
    const loading = this.plugins.start(state.preferences.source, state.preferences.sources);
    if (loading) await loading;
    if (this.disposed) return;
    const source = this.plugins.active()?.key;
    if (source) state.preferences.source = source;
    batch(() => {
      setColorScheme(state.preferences.theme);
      this.prefs.set(state.preferences);
      this.library.set(state.library);
      this.player.restore(state.queue, state.position);
      this.immersive.set(state.immersive && !!this.player.track());
      this.ready.set(true);
      this.plugins.networkChanged();
    });
    if (state.preferences.appIcon !== "ink") void this.syncIcon(false);
  }

  // The package and Finder keep their signed default. Apply only the latest
  // pending selection if several clicks arrive while AppKit decodes a variant.
  private async syncIcon(interactive: boolean) {
    if (platform.os !== "macos" || this.dockBusy) return;
    this.dockBusy = true;
    try {
      while (!this.disposed && this.prefs().appIcon !== this.dockIcon) {
        const target = this.prefs().appIcon;
        let updated = false;
        try { updated = await DockIcon.apply(target); }
        catch { /* The sidebar and saved choice remain usable. */ }
        if (updated) this.dockIcon = target;
        else if (this.prefs().appIcon === target) {
          if (interactive && !this.disposed) this.notify("侧栏图标已更新，程序坞图标暂未同步");
          break;
        }
        interactive = true;
      }
    } finally {
      this.dockBusy = false;
    }
  }

  snapshot(): Snapshot {
    return {
      preferences: { ...this.prefs(), source: this.plugins.active()?.key, sources: this.plugins.snapshot() },
      library: this.library(), queue: this.player.queue(),
      position: this.player.excerpt() || this.player.streamInfo()?.live ? 0 : this.player.position(),
      immersive: this.themes.savedStage(),
    };
  }

  saveSoon() {
    if (!this.ready() || this.disposed || this.unreadable) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { void this.flush(); }, 320);
  }
  async flush() {
    clearTimeout(this.saveTimer);
    if (!this.ready() || this.disposed || this.unreadable) return;
    try {
      await this.repo.save(this.snapshot());
      this.diskError.set("");
    } catch { this.diskError.set("没有保存成功，请检查可用磁盘空间。"); }
  }
  dispose() {
    this.disposed = true;
    this.sources.close();
    this.themes.dispose();
    this.pluginPrompt()?.finish(false);
    this.browse.activate(false);
    this.cancelSpace();
    clearTimeout(this.suspendTimer);
    this.player.dispose();
    this.plugins.dispose();
    this.files.dispose();
    clearTimeout(this.messageTimer);
    clearTimeout(this.saveTimer);
    clearTimeout(this.hideTimer);
  }

  notify(text: string, duration = 3000, manageSource = false) {
    this.manageSource.set(manageSource);
    this.message.set(text);
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => this.message.set(""), duration);
  }
  wake(mayHide = true) {
    clearTimeout(this.hideTimer);
    this.hasControls.set(true);
    if (mayHide && this.immersive() && this.prefs().autoHide && this.player.playing() && !this.player.loop() &&
        !this.queueOpen() && !this.menuOpen() && !this.scrolling() && !this.scrubbing()) {
      this.hideTimer = setTimeout(() => this.hasControls.set(false), 4500);
    }
  }
  pressSpace() {
    const p = this.player;
    if (this.heldSerial !== undefined) return;
    this.wake();
    if (!p.playing()) { p.toggle(); return; }
    this.heldSerial = p.serial();
    this.spaceTimer = setTimeout(() => {
      if (this.heldSerial !== p.serial() || !p.playing()) return;
      this.spaceHeld = true;
      p.setSoft(true);
    }, 350);
  }
  releaseSpace() {
    if (this.heldSerial === undefined) return;
    const pause = !this.spaceHeld && this.player.serial() === this.heldSerial && this.player.playing();
    this.cancelSpace();
    if (pause) this.player.pause();
  }
  cancelSpace() {
    clearTimeout(this.spaceTimer);
    this.spaceHeld = false;
    this.heldSerial = undefined;
    if (this.player.soft()) this.player.setSoft(false);
  }
  openMain() {
    this.mini.set(false);
    this.minimized.set(false);
    this.main.set(true);
    reveal("main");
  }
  closeMain() {
    this.sources.close();
    this.cancelDrag?.();
    this.cancelSpace();
    this.main.set(false);
    this.minimized.set(false);
    this.queueOpen.set(false);
    this.browse.release();
    void this.flush();
  }
  openMini() {
    if (singleWindow && this.pluginPrompt()) return;
    this.leaveSettings(true);
    this.mini.set(true);
    this.closeMain();
    reveal("mini");
  }
  chooseSource(key: string) { this.plugins.choose(key); }

  private showSettings(repository?: { path?: string }) {
    if (this.disposed || this.pluginPrompt()) return;
    if (this.themes.prompt()) return;
    if (this.themes.panel()) this.themes.close();
    this.sources.close();
    batch(() => {
      if (singleWindow) {
        if (!this.settings()) this.returnToStage = this.immersive();
        this.cancelDrag?.();
        this.queueOpen.set(false);
        this.immersive.set(false);
        if (!this.mainVisible()) this.openMain();
      }
      this.settings.set(true);
      this.repository.set(repository);
    });
    reveal(singleWindow ? "main" : "settings");
  }

  prepareThemeStudio() {
    this.sources.close();
    this.cancelDrag?.();
    this.cancelSpace();
    if (singleWindow) this.leaveSettings(true);
    else {
      this.settings.set(false);
      this.repository.set(undefined);
    }
    if (!this.mainVisible()) this.openMain();
    this.wake(false);
  }

  // Windows and Linux host settings in the main pane. Keep browsing history intact
  // and restore the previous player view only on an explicit return.
  private leaveSettings(restore = false) {
    if (!singleWindow || !this.settings()) return;
    batch(() => {
      this.pluginPrompt()?.finish(false);
      this.settings.set(false);
      this.repository.set(undefined);
      if (restore && this.returnToStage && this.player.track()) this.immersive.set(true);
      this.returnToStage = false;
    });
  }
  back() {
    if (this.pluginPrompt()) return;
    if (this.sources.prompt()) this.sources.back();
    else if (this.queueOpen()) this.queueOpen.set(false);
    else if (this.sources.visible()) this.sources.back();
    else if (this.themes.page() && !this.settings()) this.themes.page.set(undefined);
    else if (this.immersive()) this.toggleStage(false);
    else if (singleWindow && this.repository()) this.repository.set(undefined);
    else if (singleWindow && this.settings()) this.leaveSettings(true);
    else this.browse.back();
  }
  openRepository(path?: string) {
    if (!this.plugins.busy()) this.showSettings({ path });
  }

  async openSelection(files: string[], links: string[], origin: "drop" | "system") {
    const dropped = origin === "drop";
    if (dropped) this.dragOver.set(false);
    if (!this.ready()) await this.startUp;
    if (this.disposed || (singleWindow && this.pluginPrompt())) return;
    const notice = (message: string, manage = false) => {
      if (!dropped) this.openMain();
      this.notify(message, 5000, manage);
    };
    if (files.length) {
      // Desktop drops carry file: URIs. System events already carry exact
      // native paths, including any literal "%20" in the original filename.
      const paths: string[] = [];
      let plugin = false;
      for (const value of files) {
        const path = /^file:/i.test(value) === dropped ? selectedPath(value) : undefined;
        if (!path) return notice("请选择本机文件。");
        if (/\.(?:toneplyrepo|nshpkg|toneplysource)$/i.test(path)) plugin = true;
        paths.push(path);
      }
      if (paths.some(path => /\.(?:toneplytheme|toneplymix)$/i.test(path))) {
        if (paths.length !== 1 || links.length) return notice("请单独打开一个主题包或搭配文件。");
        this.themes.show();
        return /\.toneplytheme$/i.test(paths[0]) ? this.themes.importPackage(paths[0]) : this.themes.importMix(paths[0]);
      }
      if (!plugin) return this.importFiles(paths);
      if (paths.length !== 1 || links.length)
        return notice(dropped ? "请单独拖入一个插件仓库或插件包。" : "请单独打开一个插件仓库或插件包。");
      if (this.plugins.busy() || this.pluginPrompt()) return notice("正在处理插件，请稍后再试。");
      if (/\.toneplyrepo$/i.test(paths[0])) return this.openRepository(paths[0]);
      this.go({ page: "settings" });
      return this.installSource(paths[0], dropped);
    }
    const query = links[0]?.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim();
    if (!query) return;
    if (query.length > 512) return notice("分享内容过长，请只粘贴歌曲或歌单链接。");
    if (/^(?!https?:)[a-z][a-z0-9+.-]*:/i.test(query)) return notice("无法识别这个分享链接。");
    if (!this.plugins.installed()) return notice("打开分享链接需要音乐来源插件。", true);
    if (!this.online()) return notice("当前为离线模式，请先在设置中允许联网。", true);
    if (!dropped) this.openMain();
    this.toggleStage(false);
    this.browse.search(query);
  }

  // On Windows and Linux the app owns the confirmation inside its main window.
  // macOS presents the system alert on the separate preferences window.
  async confirmPlugin(title: string, description: string, label: string, removing = false) {
    if (this.disposed || !this.settings() || this.pluginPrompt()) return false;
    if (!singleWindow) {
      const answer = await AlertDialog.show({ title, description, actions: [
        { id: "cancel", label: "取消", role: "cancel" },
        { id: "yes", label, role: removing ? "destructive" : "default" },
      ] });
      return answer.action === "yes" && !this.disposed && this.settings();
    }
    return new Promise<boolean>(resolve => {
      const finish = (approved: boolean) => {
        if (this.pluginPrompt()?.finish !== finish) return;
        this.pluginPrompt.set(undefined);
        resolve(approved && !this.disposed && this.settings());
      };
      this.pluginPrompt.set({ title, description, label, finish });
    });
  }

  installNotice(key?: string) {
    if (!this.prefs().online) return "当前为离线模式，安装后不会联网加载曲库。";
    const active = this.plugins.active()?.key;
    if (!active) return "安装后将自动启用，并按当前联网设置加载公开曲库。";
    if (key && active !== key) return "启用后将按当前联网设置加载公开曲库。";
    return "当前来源会按联网设置加载公开曲库。";
  }

  async installSource(selection?: string, dropped = false) {
    const page = this.repository();
    const valid = () => !this.disposed && this.settings() && this.repository() === page;
    await this.plugins.install(async () => {
      const path = selection ?? await FileDialog.openFile({
        title: "选择音乐来源插件",
        buttonLabel: "选择",
        filters: [{ name: "音乐来源", extensions: ["nshpkg", "toneplysource"] }],
      });
      if (!path || !valid()) return;
      if (/\.toneplysource$/i.test(path)) {
        const file = await readSourceFile(path);
        if (!valid()) return;
        const intro = "独立音源 · " + file.name + "（" + file.key + "）\n运行在隔离环境。网络、独立存储和云端写入需要另行授权。";
        if (await this.confirmPlugin("安装独立音源？", intro + "\n仅安装你信任的本机文件。", "安装")) return file;
        return;
      }
      // A picker or drop authorizes a read, not execution. Preview no
      // metadata from the package before NSH verifies the signature.
      const bytes = await readPackage(path);
      if (!valid()) return;
      const accepted = await this.confirmPlugin(dropped ? "安装拖入的音乐来源插件？" : "安装所选音乐来源插件？",
        "插件与应用共享运行权限。请确认文件来源可信，安装前将由 NSH 验证签名。\n" + this.installNotice(), "安装");
      if (accepted) return bytes;
    }, valid);
  }

  async enableSource(key: string, value: boolean) {
    const session = this.plugins.session(key);
    if (!session || this.plugins.busy() || session.enabled() === value) return;
    const track = this.player.track();
    if (!value && (session.connected() || (track && trackSource(track) === key)) &&
      !await this.confirmPlugin("停用「" + session.source.name + "」？",
        "会暂停这个来源的账号会话并停止它的播放。其他来源和本机歌单不受影响。", "停用", true)) return;
    if (session === this.plugins.session(key)) this.plugins.setEnabled(key, value);
  }

  async uninstallSource(key: string) {
    const item = this.plugins.list().find(source => source.key === key);
    const warning = this.plugins.isEnabled(key) ? "将断开此来源并清除插件的独立存储。" : "将清除插件的独立存储。";
    if (!item || this.plugins.busy() || !await this.confirmPlugin("卸载「" + item.name + "」？",
      warning + "本机文件、歌单和收藏都会保留。", "卸载", true)) return;
    if (this.plugins.list().includes(item)) await this.plugins.uninstall(this.plugins.packageID(key));
  }

  async removePackage(id: string) {
    const failed = () => this.plugins.unavailable().some(item => item.id === id) ||
      this.plugins.damaged().some(key => this.plugins.packageID(key) === id);
    if (this.plugins.busy() || !failed()) return;
    if (await this.confirmPlugin("移除不可用的插件？", "此插件的独立存储也会被移除。歌单和收藏都会保留。", "移除", true) &&
      failed()) await this.plugins.uninstall(id);
  }

  toggleDesktop() {
    this.locked.set(false);
    this.desktop.update(value => !value);
  }
  go(route: Route) {
    if (singleWindow && this.pluginPrompt()) return;
    if (route.page === "settings") return this.showSettings();
    this.sources.close();
    batch(() => {
      this.leaveSettings();
      this.themes.page.set(undefined);
      this.immersive.set(false);
      this.queueOpen.set(false);
      this.browse.go(route);
      if (!this.main()) this.openMain();
    });
    this.saveSoon();
  }
  focusSearch() {
    if (singleWindow && this.pluginPrompt()) return;
    this.sources.close();
    this.leaveSettings();
    this.themes.page.set(undefined);
    this.openMain();
    this.queueOpen.set(false);
    this.immersive.set(false);
    if (!this.plugins.searchable() && this.browse.route().page !== "local") this.browse.go({ page: "local" });
    queueMicrotask(() => {
      const text = this.browse.route().page === "local" ? this.localFilter() : this.browse.searchText();
      this.searchRef?.focus();
      this.searchRef?.setSelection(0, text.length);
    });
  }
  toggleStage(show = !this.immersive()) {
    if (singleWindow && this.pluginPrompt()) return;
    if (show && !this.player.track()) return this.notify("先选一首歌吧");
    if (show) this.sources.close();
    this.leaveSettings();
    this.themes.page.set(undefined);
    this.cancelDrag?.();
    this.queueOpen.set(false);
    this.immersive.set(show);
    this.wake();
    this.saveSoon();
  }
  escape() {
    if (singleWindow && this.pluginPrompt()) this.pluginPrompt()?.finish(false);
    else if (this.sources.prompt()) this.sources.back();
    else if (this.themes.panel()) this.themes.close();
    else if (this.themes.preview()) this.themes.cancel();
    else if (this.scrubbing()) this.cancelDrag?.();
    else if (this.queueOpen()) this.queueOpen.set(false);
    else if (this.sources.visible()) this.sources.back();
    else if (this.themes.page() && !this.settings()) this.themes.page.set(undefined);
    else if (this.scrolling()) this.returnToLine?.();
    else if (this.immersive()) this.toggleStage(false);
    else if (singleWindow && this.settings()) this.back();
    else this.searchRef?.blur();
  }
  demo() {
    const p = this.player;
    if (p.track()?.id !== firstPlay.id) p.start([firstPlay]);
    else if (!p.intended()) p.play();
    this.toggleStage(true);
  }
  change(patch: Partial<Preferences>) {
    if (patch.theme) setColorScheme(patch.theme);
    this.prefs.set({ ...this.prefs(), ...patch });
    if (patch.appIcon) void this.syncIcon(true);
    if (patch.online !== undefined) {
      if (!patch.online) this.sources.invalidated();
      this.plugins.networkChanged();
      this.player.connectionChanged();
      this.browse.clearOnline();
    }
    if (patch.muted !== undefined || patch.volume !== undefined) this.player.updateVolume();
    this.saveSoon();
  }
  mute() {
    const s = this.prefs();
    this.change({ muted: !s.muted && s.volume > 0, volume: s.volume || 0.5 });
  }
  volume(n: number) {
    this.change({ volume: clamp(n, 0, 1), muted: false });
  }
  align(seconds: number) {
    const track = this.player.track();
    if (!track) return;
    this.edit({ offsets: { ...this.library().offsets, [track.id]: Math.round(clamp(seconds, -10, 10) * 10) / 10 } });
    this.player.realign();
  }
  shuffle() {
    this.player.setQueue(toggleShuffle(this.player.queue()));
    this.notify(this.player.queue().shuffle ? "已打开随机播放" : "已关闭随机播放");
  }
  cycle() {
    const queue = this.player.queue();
    const repeat = queue.repeat === "off" ? "all" : queue.repeat === "all" ? "one" : "off";
    this.player.setQueue({ ...queue, repeat });
    this.notify({ off: "顺序播放", all: "列表循环", one: "单曲循环" }[repeat]);
  }
  private edit(patch: Partial<Library>) {
    this.library.set({ ...this.library(), ...patch });
    this.saveSoon();
  }
  like(track: Track) {
    if (!persistent(track)) return this.notify("本机试听只在本次会话中保留。");
    this.edit({ likes: toggleTrack(this.library().likes, track) });
    this.notify(this.liked().has(track.id) ? "已加入我喜欢的音乐" : "已取消喜欢");
  }
  saveList(list: CollectionRef) {
    if (!list.title.trim()) return;
    const key = collectionKey(list), saved = this.saved().has(key);
    this.edit({ collections: saved ? this.library().collections.filter(x => collectionKey(x) !== key)
      : [list, ...this.library().collections] });
    this.notify(saved ? "已取消收藏" : "已收藏到音乐库");
  }
  async playlist(current?: Playlist, tracks: Track[] = []) {
    const { songs, skipped, duplicates } = playlistTracks(tracks);
    const note = (skipped ? "本机试听文件不会存入歌单。" : "") + (duplicates ? "重复歌曲只保留首次出现的位置。" : "");
    const answer = await AlertDialog.show({
      title: current ? "重命名歌单" : "新建歌单",
      description: note || "歌单保存在" + onDevice + "。",
      input: { placeholder: "歌单名称", required: true, defaultValue: current?.name ?? "", selectTextOnFocus: true },
      actions: [{ id: "cancel", label: "取消", role: "cancel" },
        { id: "ok", label: current ? "保存" : "创建", role: "default" }],
    });
    if (answer.action !== "ok") return;
    const name = Array.from((answer.value ?? "").trim()).slice(0, 50).join("");
    if (!name) return this.notify("请输入歌单名称");
    const id = current?.id ?? crypto.randomUUID();
    const lists = this.library().playlists;
    if (lists.some(row => row.id !== id && row.name === name)) return this.notify("已存在同名歌单");
    this.edit({ playlists: current ? lists.map(row => row.id === id ? { ...row, name } : row)
      : [{ id, name, tracks: songs }, ...lists] });
    if (!current && !tracks.length) this.go({ page: "playlist", playlistID: id });
    else this.notify(current ? "歌单已重命名" : "已加入「" + name + "」");
  }
  addTo(list: Playlist, track: Track) {
    if (!persistent(track)) return this.notify("本机试听只在本次会话中保留。");
    if (list.tracks.some(row => row.id === track.id)) return this.notify("歌曲已在这张歌单里");
    this.edit({ playlists: this.library().playlists.map(row => row.id === list.id
      ? { ...row, tracks: [...row.tracks, track] } : row) });
    this.notify("已加入「" + list.name + "」");
  }
  async deleteList(list: Playlist) {
    if (!await confirm("删除「" + list.name + "」？", "只删除这张歌单，本机文件和其他记录都会保留。", "删除")) return;
    this.edit({ playlists: this.library().playlists.filter(item => item.id !== list.id) });
    this.go({ page: "library" });
  }
  async clearLocal() {
    if (!await confirm("清空本次导入？", "保留队列里的项目，原始文件不会被更改。", "清空")) return;
    batch(() => {
      this.localFilter.set("");
      this.local.set([]);
      this.edit({ history: this.library().history.filter(persistent) });
    });
  }
  async clearRecent() {
    if (await confirm("清空播放记录？", onDevice + "的最近播放记录将被移除。", "清空")) this.edit({ history: [] });
  }

  private cancelPendingPlay() {
    this.browse.cancelAudition();
    return ++this.selection;
  }

  playCollection(list: CollectionRef) {
    const selection = this.cancelPendingPlay();
    return this.browse.instantPlay(list, tracks => {
      if (selection === this.selection && !this.disposed) this.player.start(tracks);
    });
  }

  async importFiles(paths?: string[]) {
    await this.startUp;
    try {
      const selection = paths ?? await chooseFiles();
      if (!selection.length) return;
      const request = this.cancelPendingPlay();
      this.importCount++;
      this.openingFiles.set(true);
      try {
        const { tracks, warnings } = await this.files.add(selection);
        if (tracks.length && !this.disposed) {
          this.imported = true;
          this.local.set([...tracks, ...this.local()]);
          // Keep files explicitly chosen by the user even when a later
          // transport command supersedes their initial play request.
          if (request === this.selection) {
            this.player.start(tracks);
            if (!this.main()) this.openMain();
            this.toggleStage(true);
          }
        }
        if (warnings.length) this.notify(warnings[0]);
      } finally { this.openingFiles.set(--this.importCount > 0); }
    } catch { this.notify("无法打开所选文件，请重新选择。"); }
  }
  async importLyrics() {
    const serial = this.player.serial();
    if (!this.player.track()) return;
    try {
      const document = await pickLyrics();
      if (serial === this.player.serial() && document) this.player.useLyrics(document);
    } catch (e) { this.notify(e instanceof Error ? e.message : "无法打开歌词"); }
  }
  private async resolveStream(track: Track, signal: AbortSignal, quality?: string): Promise<Stream> {
    const forced = this.forceFallbackTrack === track.id;
    if (forced) this.forceFallbackTrack = undefined;
    const tryFallback = () => this.plugins.resolveFallback(track, signal, {
      order: this.prefs().fallbackSources,
      localTracks: this.local(),
      quality,
    });
    if (forced) {
      const alt = await tryFallback();
      if (alt) return alt;
      this.notify("未在其他来源找到可播放的完整替补版本");
    }
    const allowFallback = !forced && this.prefs().streamFallback === true;
    try {
      const stream = await this.music.resolve(track, signal, quality);
      if (stream.preview && allowFallback) {
        const alt = await tryFallback();
        if (alt) return alt;
      }
      return stream;
    } catch (error) {
      const recoverable = error instanceof SourceError &&
        ["unavailable", "signIn", "expired", "denied", "unmatched"].includes(error.reason);
      if (recoverable && allowFallback) {
        const alt = await tryFallback();
        if (alt) return alt;
      }
      throw error;
    }
  }

  playWithFallback(track: Track) {
    this.forceFallbackTrack = track.id;
    if (this.player.track()?.id === track.id) this.player.retry();
    else this.player.start([track]);
  }

  openTrack(track: Track) {
    const id = cloudID(track);
    if (id && this.plugins.accepts(track)) void this.external("song", id, trackSource(track));
  }
  openCollection(list: CollectionRef) {
    if (this.plugins.isEnabled(collectionSource(list))) void this.external(list.kind, list.id, collectionSource(list));
  }
  async external(kind: "song" | CollectionRef["kind"], id: number, key?: string) {
    const url = this.plugins.url(kind, id, key);
    if (!url) return;
    try { if ((await openUrl(url)).opened) return; } catch {}
    this.notify("无法在浏览器中打开" + this.plugins.name(key));
  }
  async menu(items: (MenuItem | false | undefined)[], at?: { x: number; y: number }) {
    this.menuOpen.set(true);
    try { await Menu.popup(items, at); } finally { this.menuOpen.set(false); }
  }
  songMenu(track: Track, source?: { listID: string; index: number }) {
    const active = this.plugins.accepts(track), playable = !this.plugins.browseOnly(track);
    const id = active ? cloudID(track) : undefined;
    const key = trackSource(track);
    const link = id && this.plugins.url("song", id, key);
    const lists = this.library().playlists;
    const add = (next: boolean) => {
      this.player.enqueue([track], next);
      this.notify(next ? "已设为下一首" : "已加入播放队列");
    };
    const canFallback = active && playable && (
      this.local().length > 0 ||
      this.plugins.enabled().some(item => item.key !== key && !!(item.findStream || (item.resolve && item.catalog?.searchSongs)))
    );
    void this.menu([
      active && { label: this.plugins.name(key) + " · 曲目选项…", onSelect: () => this.sources.forTrack(track) },
      canFallback && { label: "从其他来源替补播放", onSelect: () => this.playWithFallback(track) },
      playable && { label: "下一首播放", onSelect: () => add(true) },
      playable && { label: "加入播放队列", onSelect: () => add(false) },
      persistent(track) && { label: "添加到歌单", submenu: [
        { label: "新建歌单…", onSelect: () => void this.playlist(undefined, [track]) },
        !!lists.length && { type: "separator" },
        ...lists.map(row => ({ label: row.name, onSelect: () => this.addTo(row, track) })),
      ] },
      !!source && { label: "从歌单移除", onSelect: () => {
        // Earlier releases could store duplicates. Only remove the selected
        // occurrence, and never commit a stale copy captured by the menu.
        this.edit({ playlists: this.library().playlists.map(row => {
          if (row.id !== source.listID || row.tracks[source.index]?.id !== track.id) return row;
          return { ...row, tracks: row.tracks.filter((_, i) => i !== source.index) };
        }) });
      } },
      !!(link || active && (track.artistID || track.albumID)) && { type: "separator" },
      active && !!track.artistID && { label: "查看歌手", onSelect: () => this.go({ page: "collection", list: {
        source: trackSource(track), kind: "artist", title: track.artist.split(" / ")[0], id: track.artistID!, subtitle: "歌手热门单曲", count: 0,
      } }) },
      active && !!track.albumID && { label: "查看专辑", onSelect: () => this.go({ page: "collection", list: {
        source: trackSource(track), kind: "album", title: track.album || "专辑", id: track.albumID!, artwork: track.artwork, subtitle: track.artist, count: 0,
      } }) },
      !!link && { label: "复制歌曲链接", onSelect: () => {
        void Clipboard.writeText(link!).then(status =>
          this.notify(status === "failed" ? "复制失败" : "链接已复制"), () => this.notify("复制失败"));
      } },
      !!link && { label: "在" + this.plugins.name(key) + "中打开", onSelect: () => { if (this.plugins.accepts(track)) void this.external("song", id!, key); } },
    ]);
  }
}
