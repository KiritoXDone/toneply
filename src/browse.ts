import { batch, computed, signal } from "nsh";
import type { Catalog, Link } from "./source";
import { collectionKey } from "./library";
import type { CollectionRef, Track } from "./media";
import { SourceError } from "./audioSource";

export type Place = "home" | "library" | "likes" | "history" | "saved" | "local" |
  "playlist" | "collection" | "search" | "charts" | "featured" | "settings";
export type Tab = Link["kind"];
export type Route = { page: Place; query?: string; category?: string; tab?: Tab; list?: CollectionRef; playlistID?: string };
type Results = { tracks: Track[]; lists: CollectionRef[]; more: boolean; offset: number };
type Page = { route: Route; y: number; data?: Results };
const empty = (): Results => ({ tracks: [], lists: [], more: false, offset: 0 });
const pageSize = 30;
const fresh = 5 * 60 * 1000;
export const scopeNames = { song: "单曲", album: "专辑", artist: "歌手", playlist: "歌单" };

export class Browse {
  readonly view = signal<Page>({ route: { page: "home" }, y: 0 });
  readonly route = computed(() => this.view().route);
  readonly canBack = signal(false);
  readonly canForward = signal(false);
  readonly data = signal<Results>(empty());
  readonly loading = signal(false);
  readonly error = signal("");
  readonly searchText = signal("");
  readonly charts = signal<CollectionRef[]>([]);
  readonly picks = signal<CollectionRef[]>([]);
  readonly highlights = signal<Track[]>([]);
  readonly homeBusy = signal(false);
  readonly homeError = signal("");
  readonly selectedGenre = signal("全部");
  readonly audition = signal("");
  private prior: Page[] = [];
  private after: Page[] = [];
  private sourceEpoch = 0;
  private request?: AbortController;
  private homeRequest?: AbortController;
  private instant?: AbortController;
  private homeAt = 0;
  private homeGenre?: string;
  private active = false;

  constructor(
    private readonly online: () => boolean,
    private readonly notify: (text: string) => void,
    private readonly catalog: Catalog,
    private readonly authorized?: {
      connected(): boolean;
      search(keyword: string, offset: number, limit: number, signal: AbortSignal): Promise<Track[]>;
    },
    private readonly sourceKey?: () => string | undefined,
  ) {}

  private message(e: unknown) {
    return e instanceof SourceError ? e.message
      : this.catalog.describe?.(e) ?? "暂时连接不上音乐来源，请稍后重试。";
  }

  highlightChart() {
    return this.catalog.highlight?.(this.charts()) ?? this.charts()[0];
  }

  // Switching providers must also retire requests and history entries for
  // the old one. An ordinary offline toggle keeps the current search intact.
  switchSource(category = "全部") {
    this.sourceEpoch++;
    const local = (p: Page) => !["charts", "featured", "collection", "search", "saved"].includes(p.route.page);
    this.prior = this.prior.filter(local);
    this.after = this.after.filter(local);
    this.cancelRequests();
    this.selectedGenre.set(category);
    this.homeGenre = undefined;
    this.searchText.set("");
    if (!local(this.view())) {
      if (this.prior.at(-1)?.route.page === "home") this.prior.pop();
      this.view.set({ route: { page: "home" }, y: 0 });
    }
    this.canBack.set(!!this.prior.length);
    this.canForward.set(!!this.after.length);
    this.clearOnline();
  }

  // A theme preview can temporarily visit the stage, home or library. Keep
  // both history stacks, but never revive data from a disconnected source.
  bookmark() {
    const page = this.view(), prior = this.prior.slice(), after = this.after.slice();
    const query = this.searchText(), y = page.y, epoch = this.sourceEpoch;
    return () => {
      if (epoch !== this.sourceEpoch) return;
      const changed = this.view() !== page || page.y !== y;
      this.prior = prior;
      this.after = after;
      if (changed) this.visit({ ...page, y });
      else {
        this.canBack.set(!!prior.length);
        this.canForward.set(!!after.length);
      }
      this.searchText.set(query);
    };
  }

  go(route: Route) {
    const same = JSON.stringify(route) === JSON.stringify(this.route());
    if (!same) {
      this.prior.push(this.view());
      if (this.prior.length > 50) this.prior.shift();
      this.after = [];
    }
    this.visit({ route, y: 0 });
  }

  private visit(next: Page) {
    this.cancelRequests();
    // Retain positions in history. Keep only two neighboring result sets hot.
    for (const page of [...this.prior.slice(0, -2), ...this.after.slice(0, -2)]) page.data = undefined;
    batch(() => {
      this.canBack.set(!!this.prior.length);
      this.canForward.set(!!this.after.length);
      this.searchText.set(next.route.query ?? "");
      this.view.set(next);
      this.data.set(next.data ?? empty());
      this.error.set("");
    });
    this.load();
  }

  back() {
    const page = this.prior.pop();
    if (page) { this.after.push(this.view()); this.visit(page); }
  }
  forward() {
    const page = this.after.pop();
    if (page) { this.prior.push(this.view()); this.visit(page); }
  }
  open(list: CollectionRef) { this.go({ page: "collection", list }); }
  search(text: string, tab: Tab = "song") {
    const query = text.trim();
    if (!query) return;
    // Keep the query and tab while offline. results() gates all requests,
    // including short-link resolution, until the user enables the source.
    this.go({ page: "search", query, tab });
  }
  activate(show: boolean) {
    if (show === this.active) return;
    this.active = show;
    if (show) this.load();
    else this.cancelRequests();
  }
  private cancelRequests() {
    this.request?.abort();
    this.homeRequest?.abort();
    this.cancelAudition();
    this.loading.set(false);
    this.homeBusy.set(false);
  }
  cancelAudition() {
    if (!this.instant) return;
    this.instant.abort();
    this.instant = undefined;
    this.audition.set("");
  }
  clearOnline() {
    this.cancelRequests();
    this.homeAt = 0;
    this.charts.set([]); this.picks.set([]); this.highlights.set([]);
    this.homeError.set(""); this.error.set("");
    for (const page of [...this.prior, this.view(), ...this.after]) page.data = undefined;
    this.data.set(empty());
    this.load();
  }
  release() {
    this.cancelRequests();
    for (const page of [...this.prior, ...this.after]) page.data = undefined;
    if (this.highlights().length) this.highlights.set([]);
    this.homeAt = 0;
  }
  load(force = false) {
    if (!this.active) return;
    const page = this.route().page;
    if (page === "home") void this.home(force);
    else if (["collection", "search", "charts", "featured"].includes(page)) {
      if (force || !this.view().data) void this.results(false);
    }
  }

  async home(force: boolean) {
    if (!this.online()) return;
    const genre = this.selectedGenre();
    if (!force && genre === this.homeGenre && (this.homeBusy() || (this.homeAt > 0 && Date.now() - this.homeAt < fresh))) return;
    this.homeRequest?.abort();
    this.homeAt = 0;
    if (genre !== this.homeGenre) this.picks.set([]);
    this.homeGenre = genre;
    const request = this.homeRequest = new AbortController();
    const isLive = () => !request.signal.aborted;
    this.homeBusy.set(true);
    this.homeError.set("");
    const charts = async () => {
      const lists = await this.catalog.charts(request.signal);
      if (!isLive()) return;
      this.charts.set(lists);
      this.highlights.set([]);
      const chart = this.highlightChart();
      if (chart) {
        const songs = await this.catalog.songs(chart, request.signal);
        if (isLive()) this.highlights.set(songs.slice(0, 9));
      }
    };
    const picks = async () => {
      const lists = await this.catalog.recommendations(12, genre, request.signal);
      if (isLive()) this.picks.set(lists);
    };
    const settled = await Promise.allSettled([charts(), picks()]);
    if (!isLive()) return;
    const failed = settled.find(result => result.status === "rejected");
    if (failed?.status === "rejected") this.homeError.set(this.message(failed.reason));
    else this.homeAt = Date.now();
    this.homeBusy.set(false);
  }

  async instantPlay(list: CollectionRef, play: (rows: Track[]) => void) {
    if (!this.online()) return this.notify("已开启离线模式。");
    this.instant?.abort();
    const { signal } = this.instant = new AbortController();
    this.audition.set(collectionKey(list));
    try {
      const songs = await this.catalog.songs(list, signal);
      if (signal.aborted) return;
      if (songs.length) play(songs);
      else this.notify("暂时没有公开的单曲。");
    } catch (e) {
      if (!signal.aborted) this.notify(this.message(e));
    } finally {
      if (this.instant?.signal === signal) {
        this.instant = undefined;
        this.audition.set("");
      }
    }
  }

  async results(append: boolean) {
    const current = this.view(), route = current.route;
    if (!this.online()) {
      this.error.set("当前为离线模式。开启联网后，将继续加载本页内容。");
      return;
    }
    this.request?.abort();
    const { signal } = this.request = new AbortController();
    const base = append ? this.data() : empty(), offset = base.offset;
    this.loading.set(true);
    this.error.set("");
    const commit = (data: Results) => {
      if (signal.aborted) return;
      current.data = data;
      this.data.set(data);
    };
    try {
      if (route.page === "charts") {
        commit({ ...empty(), lists: await this.catalog.charts(signal) });
      } else if (route.page === "featured") {
        commit({ ...empty(), lists: await this.catalog.recommendations(60, route.category, signal) });
      } else if (route.page === "collection" && route.list) {
        let list = route.list;
        const tracks = await this.catalog.songs(list, signal, details => { list = details; });
        if (signal.aborted) return;
        batch(() => {
          commit({ ...empty(), tracks });
          if (list !== route.list) this.view.set({ ...current, route: { ...route, list } });
        });
      } else if (route.page === "search" && route.query) {
        const q = route.query, tab = route.tab ?? "song";
        if (/(?:https?:\/\/|www\.)/i.test(q)) {
          const link = await this.catalog.resolveShare(q, signal);
          if (signal.aborted) return;
          if (!link) {
            this.error.set("请粘贴当前来源的单曲、专辑、歌手或歌单分享链接。");
            return;
          }
          if (link.kind === "song") commit({ ...empty(), tracks: [await this.catalog.song(link.id, signal)] });
          else {
            const list = [...this.charts(), ...this.picks()].find(row => row.id === link.id && row.kind === link.kind);
            this.visit({ route: { page: "collection", list: list ?? { ...link, kind: link.kind,
              source: this.sourceKey?.(), title: "", count: 0, subtitle: "" } }, y: 0 });
          }
        } else if (tab === "song") {
          const page = (tracks: Track[]) => ({ ...empty(), tracks: base.tracks.concat(tracks),
            offset: offset + tracks.length, more: tracks.length === pageSize });
          const tracks = this.authorized?.connected()
            ? await this.authorized.search(q, offset, pageSize, signal)
            : await this.catalog.searchSongs(q, offset, pageSize, signal, rows => commit(page(rows)));
          commit(page(tracks));
        } else {
          const lists = await this.catalog.searchCollections(q, tab, offset, pageSize, signal);
          commit({ ...empty(), lists: base.lists.concat(lists), offset: offset + lists.length, more: lists.length === pageSize });
        }
      }
    } catch (e) {
      if (!signal.aborted) this.error.set(this.message(e));
    } finally { if (!signal.aborted) this.loading.set(false); }
  }
}
