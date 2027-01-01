import { batch, signal } from "nsh";
import type { Toneply } from "./store";
import { SourceError } from "./audioSource";
import { collectionSource, trackSource, type Track, type CollectionRef } from "./media";
import { requested, permissionFor, translated, grantNames, type Grant } from "./sourceData";
import type {
  SourceOperation, SourceIO, SourcePageRows, CloudList, Show, SourceComment,
  RemoteState, RemoteDevice, SourceHome, MediaQuery,
} from "./source";
import type { SourceSession } from "./sourceSession";

export const tabs = {
  overview: "来源概览", home: "发现", track: "曲目选项", playlists: "云端歌单", playlist: "云端歌单",
  liked: "云端喜欢", recent: "云端最近播放", savedAlbums: "收藏专辑", fm: "私人 FM",
  stations: "电台", station: "收听电台", shows: "播客", show: "节目", comments: "评论",
  devices: "远程设备", quality: "音质与播放", match: "歌词与封面", settings: "权限与设置",
} as const;
export type SourceTab = keyof typeof tabs;
type Page = { tab: SourceTab; id?: string; title?: string; list?: CloudList; query?: string };
type Results = {
  home?: SourceHome; songs?: Track[]; lists?: CollectionRef[]; cloud?: CloudList[]; shows?: Show[];
  comments?: SourceComment[]; devices?: RemoteDevice[]; remote?: RemoteState | null; options?: Record<string, string>;
  next?: number;
};
type Confirmation = {
  title: string; detail: string; label: string; destructive?: boolean; apply: () => void;
};
const overview: Page = { tab: "overview" };

function pageOf<T>(page: SourcePageRows<T>, offset: number, prior?: T[]) {
  // A later page may contain an updated count, but never use an index from a
  // previous load to change an item. The UI uses the actual displayed order.
  const values = offset && prior ? [...prior, ...page.rows] : page.rows;
  const next = page.nextOffset ?? offset + page.rows.length;
  return { values, next: page.more && next > offset && next < 100000 && values.length < 5000 ? next : undefined };
}

export function sourceMessage(error: unknown) {
  if (error instanceof SourceError) {
    if (error.reason === "signIn" || error.reason === "expired") return "请先在来源概览登录。";
    if (error.reason === "denied") return "未获授权。请检查此来源的权限和账号。";
    if (error.reason === "offline") return "已启用离线模式。";
    if (error.reason === "limit") return "请求过于频繁，请稍后再试。";
    if (error.reason === "unmatched") return "曲目与当前来源不匹配。";
  }
  return "操作未完成。请刷新并核对当前状态后再试。";
}

// The native panel pins the selected source, its registration and the target
// recording. A new song, a theme action or a delayed response cannot retarget
// an edit already being composed.
export class SourceCenter {
  readonly visible = signal(false);
  readonly key = signal("");
  readonly page = signal<Page>(overview);
  readonly data = signal<Results>({});
  readonly focus = signal<Track | undefined>();
  readonly busy = signal(false);
  readonly writing = signal(false);
  readonly problem = signal("");
  readonly info = signal("");
  readonly draft = signal("");
  readonly prompt = signal<Confirmation | undefined>();
  readonly cover = signal<{ track: string; source: string; url: string } | undefined>();
  private request?: AbortController;

  constructor(private readonly app: Toneply) {}
  session() { return this.app.plugins.session(this.key()); }
  source() { return this.session()?.source; }
  enabled() { return !!this.session()?.enabled(); }
  ready() { return this.enabled() && this.app.prefs().online; }
  has(op: SourceOperation) { return typeof this.source()?.actions?.[op] === "function"; }
  ownTrack() {
    const track = this.focus();
    if (track && trackSource(track) === this.key()) return track;
  }
  title() { return this.page().title || tabs[this.page().tab]; }
  tr(text: string, id?: string) {
    const source = this.source();
    return source ? translated(source, text, id) : text;
  }
  open(key?: string, tab: SourceTab = "overview", page?: string, track = this.app.player.track()) {
    const app = this.app;
    if (tab === "playlist") { tab = "playlists"; page = undefined; }
    if (app.pluginPrompt() || app.themes.prompt() || this.prompt() || this.writing()) return;
    const source = app.plugins.session(key)?.source ?? (key === undefined ? app.plugins.list()[0] : undefined);
    if (!source) { app.go({ page: "settings" }); return; }
    if (!this.visible()) {
      app.prepareThemeStudio();
      app.queueOpen.set(false);
      app.searchRef?.blur();
    }
    batch(() => {
      this.visible.set(true);
      this.key.set(source.key);
      this.focus.set(track);
      this.go({ tab: this.enabled() ? tab : "overview", id: page });
    });
  }
  forTrack(track: Track) { this.open(trackSource(track), "track", undefined, track); }
  private cancel() {
    this.request?.abort();
    this.request = undefined;
    this.busy.set(false);
    this.writing.set(false);
    this.prompt.set(undefined);
  }
  close() {
    if (!this.visible()) return;
    batch(() => {
      this.cancel();
      this.visible.set(false);
      this.key.set("");
      this.focus.set(undefined);
      this.data.set({});
      this.draft.set("");
      this.page.set(overview);
    });
  }
  invalidated(key?: string) {
    if (!key || this.cover()?.source === key) this.cover.set(undefined);
    if (!this.visible() || (key && this.key() !== key)) return;
    this.cancel();
    this.info.set("");
    this.data.set({});
    if (!this.session()) return this.close();
    if (!this.enabled()) this.page.set(overview);
    else if (this.page().tab === "playlist") this.page.set({ tab: "playlists" });
    this.problem.set(this.enabled() ? "连接或权限已改变。请刷新后继续。" : "");
  }
  changedTrack() {
    this.cover.set(undefined);
    if (this.page().tab === "match") {
      this.cancel();
      this.info.set("");
    }
  }
  back() {
    if (this.prompt()) { this.prompt.set(undefined); return; }
    const tab = this.page().tab;
    if (tab === "overview") this.close();
    else this.go({ tab: tab === "playlist" ? "playlists" : tab === "show" ? "shows" :
      tab === "station" ? "stations" : "overview" });
  }
  go(page: Page) {
    if (page.tab !== "playlist" && page.list) return;
    if (page.tab === "playlist" && (!page.list || page.list.id !== page.id ||
      !this.data().cloud?.includes(page.list))) return;
    this.visit(page);
  }
  private visit(page: Page) {
    if (this.writing() || this.prompt()) return;
    this.cancel();
    this.page.set(page);
    this.data.set({});
    this.draft.set(page.query ?? "");
    this.info.set("");
    this.problem.set("");
    void this.reload();
  }
  toggle(on: boolean) {
    const key = this.key();
    const apply = () => {
      this.app.plugins.setEnabled(key, on);
      this.go(overview);
    };
    if (on) apply();
    else this.confirm("停用这个来源？", "将断开此来源的会话，停止它正在播放的曲目。不会删除本机歌单。", "停用", apply, true);
  }
  browse() {
    if (!this.enabled()) return;
    this.app.chooseSource(this.key());
    this.app.go({ page: "home" });
  }
  accountSettings() {
    if (!this.enabled()) return;
    this.app.chooseSource(this.key());
    this.app.go({ page: "settings" });
  }
  actionRequired(op: SourceOperation) {
    const session = this.session(), grant = permissionFor(op);
    if (!this.ready() || !session || !this.has(op)) return "来源未启用或当前处于离线模式。";
    if (session.needs(op)) return "请先在来源概览登录。";
    if (grant && !session.allows(grant)) return "请先在权限与设置中允许「" + grantNames[grant] + "」。";
    return "";
  }

  private async task(job: (item: SourceSession, signal: AbortSignal) => Promise<() => void>, write = false) {
    const session = this.session();
    if (!session || !this.ready() || this.writing()) return;
    this.cancel();
    const request = this.request = new AbortController();
    this.busy.set(true);
    this.writing.set(write);
    this.problem.set("");
    try {
      const apply = await job(session, request.signal);
      if (this.request !== request || this.session() !== session || !this.ready()) return;
      this.writing.set(false);
      apply();
    } catch (error) {
      if (this.request === request && this.session() === session && this.ready()) this.problem.set(sourceMessage(error));
    } finally {
      if (this.request === request) {
        this.request = undefined;
        this.busy.set(false);
        this.writing.set(false);
      }
    }
  }

  async reload(more = false) {
    const page = this.page(), prior = this.data(), offset = more ? prior.next : 0;
    if (!this.ready() || offset === undefined || (more && this.busy())) return;
    await this.task(async (session, signal) => {
      const read = <K extends SourceOperation>(op: K, input: SourceIO[K][0]) => session.run(op, input, signal, false);
      const data: Results = {}, id = page.id ?? "";
      const fill = <T>(p: SourcePageRows<T>, old?: T[]) => {
        const { values, next } = pageOf(p, offset, old);
        data.next = next;
        return values;
      };
      switch (page.tab) {
        case "overview":
          if (this.has("profile")) await read("profile", {});
          break;
        case "settings":
          if (this.has("settings")) data.options = await read("settings", {});
          break;
        case "home": data.home = await read("home", { page: page.id }); break;
        case "playlists": data.cloud = fill(await read("playlists", { offset }), prior.cloud); break;
        case "playlist": data.songs = fill(await read("playlist", { id, offset }), prior.songs); break;
        case "recent": case "liked": data.songs = fill(await read(page.tab, { offset }), prior.songs); break;
        case "savedAlbums": data.lists = fill(await read("savedAlbums", { offset }), prior.lists); break;
        case "fm": data.songs = await read("fm", {}); break;
        case "stations": data.shows = fill(await read("stations", { offset }), prior.shows); break;
        case "station": data.songs = await read("stationNext", { id }); break;
        case "shows": data.shows = fill(await read("shows", { offset, query: page.query }), prior.shows); break;
        case "show": data.songs = fill(await read("show", { id, offset }), prior.songs); break;
        case "comments": {
          const track = this.ownTrack();
          if (track) data.comments = fill(await read("comments", { trackId: track.id, offset }), prior.comments);
          break;
        }
        case "devices":
          if (this.has("devices")) data.devices = await read("devices", {});
          if (this.has("remoteState")) data.remote = await read("remoteState", {});
          break;
      }
      return () => this.data.set(data);
    });
  }
  confirm(title: string, detail: string, label: string, apply: () => void, destructive = false) {
    if (this.prompt() || this.busy() || !this.visible()) return;
    const session = this.session(), page = this.page();
    const prompt: Confirmation = { title, detail, label, destructive, apply: () => {
      if (this.prompt() !== prompt) return;
      this.prompt.set(undefined);
      if (this.session() === session && this.visible() && this.page() === page) apply();
    } };
    this.prompt.set(prompt);
  }
  accept() {
    this.prompt()?.apply();
  }
  grant(permission: Grant, on: boolean) {
    const item = this.session();
    if (!item || !requested(item.source).includes(permission)) return;
    const apply = () => {
      this.app.plugins.grant(item.key, permission, on);
      if (!on && permission === "enrich") {
        this.cancel();
        if (this.cover()?.source === item.key) this.cover.set(undefined);
        if (this.app.player.lyricSource() === item.key) this.app.player.undoLyrics();
      }
      this.info.set((on ? "已允许" : "已撤销") + grantNames[permission]);
      void this.reload();
    };
    if (!on) return apply();
    const notes: Record<Grant, string> = {
      network: "仅可访问下方列出的地址，仍受应用网络策略限制。",
      storage: "可在本机保存独立数据，卸载此音源时会清除。",
      cloud: "仅在你点击云端操作时更改资料。本机歌单和收藏不会自动同步。",
      devices: "仅在你操作时，将播放指令发送到所选的远程设备。",
      enrich: "每次匹配前会显示将要发送的曲目信息。不会提供本机文件路径。",
    };
    this.confirm("允许「" + item.source.name + "」" + grantNames[permission] + "？", notes[permission], "允许", apply);
  }

  async act<K extends SourceOperation>(op: K, input: SourceIO[K][0], done = "操作已完成") {
    if (this.busy() || this.prompt()) return;
    const reason = this.actionRequired(op);
    if (reason) { this.problem.set(reason); return; }
    const page = this.page();
    await this.task(async (session, signal) => {
      const value = await session.run(op, input, signal, true);
      return () => {
        if (op === "signIn" || op === "signOut") {
          this.app.browse.sourcesChanged(session.key);
          if (op === "signOut") {
            if (this.cover()?.source === session.key) this.cover.set(undefined);
            this.app.player.disconnect(false, session.key);
          }
          this.go(overview);
        } else if (op === "deletePlaylist") {
          this.go({ tab: "playlists" });
        } else if (op === "createPlaylist") {
          this.draft.set("");
          const list = value as CloudList;
          if (this.has("playlist")) this.visit({ tab: "playlist", id: list.id, title: list.title, list });
          else void this.reload();
        } else {
          if (op === "postComment" || op === "renamePlaylist") this.draft.set("");
          if (op === "renamePlaylist" && page.list) {
            const title = (input as { title: string }).title;
            this.page.set({ ...page, title, list: { ...page.list, title } });
          }
          if (op !== "played" && page.tab !== "track") void this.reload();
        }
        this.info.set(done);
      };
    }, true);
  }
  editTitle() {
    const title = this.draft().trim(), list = this.page().list;
    if (!title || title.length > 240) return;
    if (list) {
      if (list.owned && !list.fixed) void this.act("renamePlaylist", { id: list.id, title }, "云端歌单已重命名");
    } else if (this.page().tab === "playlists") void this.act("createPlaylist", { title }, "云端歌单已创建");
  }
  removeList() {
    const list = this.page().list;
    if (!list?.owned || list.fixed) return;
    this.confirm("删除云端歌单「" + list.title + "」？", "将从此来源的账号中删除整个歌单。此操作无法在本机撤销。",
      "删除云端歌单", () => void this.act("deletePlaylist", { id: list.id }, "已删除云端歌单"), true);
  }
  addTrack(list: CloudList) {
    const track = this.ownTrack();
    if (!track || !list.owned || list.fixed || (this.page().list !== list && !this.data().cloud?.includes(list))) return;
    void this.act("addToPlaylist", { id: list.id, trackId: track.id }, "已提交到「" + list.title + "」");
  }
  moveTrack(track: Track, from: number, to?: number) {
    const list = this.page().list, tracks = this.data().songs;
    if (!list?.owned || list.fixed || !tracks || tracks[from] !== track || trackSource(track) !== this.key()) return;
    const id = list.id, trackId = track.id;
    if (to === undefined) {
      this.confirm("从云端歌单移除这首歌？", "「" + list.title + "」中的《" + track.title + "》将被移除。",
        "移除", () => {
          if (tracks === this.data().songs) void this.act("removeFromPlaylist", { id, trackId, index: from }, "已从云端歌单移除");
        }, true);
    } else if (tracks[to] && Math.abs(to - from) === 1) {
      void this.act("movePlaylistTrack", { id, trackId, from, to }, "已调整云端顺序");
    }
  }
  saveCollection(list: CollectionRef, on: boolean) {
    if (collectionSource(list) !== this.key()) return;
    const op = list.kind === "album" ? "saveAlbum" : list.kind === "artist" ? "followArtist" : "savePlaylist";
    const apply = () => void this.act(op, { id: String(list.id), on }, on ? "已保存到云端" : "已从云端移除");
    if (on) apply();
    else this.confirm("取消云端收藏？", list.title, "取消收藏", apply, true);
  }
  post() {
    const track = this.ownTrack(), text = this.draft().trim();
    if (track && text && text.length <= 2000)
      this.confirm("公开发布评论？", "《" + track.title + "》\n" + text, "发布评论",
        () => void this.act("postComment", { trackId: track.id, text }, "已发布评论"));
  }
  quality(id?: string) {
    const session = this.session();
    if (!session || !session.enabled() || !session.source.resolve || !session.source.qualities?.length ||
      (id && !session.source.qualities.some(q => q.id === id)) || id === session.policy().quality) return;
    session.quality(id);
    this.app.saveSoon();
    const player = this.app.player, track = player.track();
    if (track && trackSource(track) === session.key) player.changeQuality(id);
    this.info.set("已更新此来源的首选音质");
  }
  play(rows: Track[], index = 0) {
    const track = rows[index];
    if (!track || trackSource(track) !== this.key() || !this.ready()) return;
    if (this.app.plugins.browseOnly(track)) {
      if (this.app.plugins.canOpenTrack(track)) this.app.openTrack(track);
      else this.problem.set("此来源仅提供曲目资料。");
      return;
    }
    this.focus.set(track);
    this.app.player.start(rows, index);
    this.info.set("已送至播放器 · " + track.title);
  }
  artwork(track?: Track) {
    const cover = this.cover();
    if (!cover || cover.track !== track?.id || !this.app.online() || !this.app.plugins.forKey(cover.source)) return;
    const item = this.app.plugins.session(cover.source);
    if (item?.allows("enrich") && !item.needs("cover") && item.runtime.allows(cover.url)) return cover.url;
  }
  canUndo() { return this.app.player.canUndoLyrics(); }
  undoCover() {
    this.cancel();
    this.cover.set(undefined);
    this.info.set("已还原封面");
  }
  undoLyrics() {
    if (!this.canUndo()) return;
    this.cancel();
    this.app.player.undoLyrics();
    this.info.set("已还原歌词");
  }
  match(kind: "lyrics" | "cover") {
    const player = this.app.player, track = this.focus(), session = this.session(), serial = player.serial();
    if (!session || !track || track.id !== player.track()?.id || !this.ready()) return;
    if (!session.allows("enrich")) { this.problem.set("请在权限与设置中允许匹配歌词与封面。"); return; }
    if (session.needs(kind)) { this.problem.set("请先登录。"); return; }
    const grants = session.policy().grants, epoch = session.runtime.signal, account = session.profile();
    const current = () => player.serial() === serial && !epoch.aborted && session.policy().grants === grants &&
      session.profile() === account && !session.needs(kind);
    const { title, artist, album, duration } = track;
    const query: MediaQuery = { title, artist, album, duration };
    const detail = [title, artist, album, Math.round(duration) + " 秒"].filter(Boolean).join(" · ");
    this.confirm("交给「" + session.source.name + "」查找" + (kind === "cover" ? "封面" : "歌词") + "？",
      "仅发送下列信息。请先核对曲目版本。\n" + detail, "查找", () => {
        if (!current()) return;
        void this.task(async (item, signal) => {
          const source = item.source;
          const result = await item.invoke(signal, async child => kind === "lyrics"
            ? source.findLyrics?.(query, child) : source.findCover?.(query, child), true);
          return () => {
            if (!current()) return;
            if (!result || (kind === "cover") !== (typeof result === "string")) {
              this.problem.set("没有找到匹配的版本。"); return;
            }
            if (typeof result === "string") {
              if (!item.runtime.allows(result)) { this.problem.set("封面地址未获授权。"); return; }
              this.cover.set({ track: track.id, source: item.key, url: result });
            } else {
              if (!player.replaceLyrics(track.id, result, item.key)) { this.problem.set("未找到可用歌词。"); return; }
            }
            this.info.set("已应用 · " + source.name);
          };
        });
      });
  }
}
