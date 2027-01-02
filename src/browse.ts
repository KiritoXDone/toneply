import { batch, computed, signal } from "nsh";
import type { Catalog, Link } from "./source";
import { collectionKey } from "./library";
import { collectionSource, trackSource, type CollectionRef, type Track } from "./media";
import { SourceError } from "./audioSource";
import { empty, isShare, searchError, SourceSearch, suggestSources, supportsSearch, timed,
  type Results, type SearchAction, type SearchOptions, type SearchSource, type SearchStats } from "./sourceSearch";

export type Place = "home" | "library" | "likes" | "history" | "saved" | "local" |
  "playlist" | "collection" | "search" | "charts" | "featured" | "discover" | "settings";
export type Tab = Link["kind"];
export type Route = { page: Place; query?: string; source?: string; category?: string; section?: string; tab?: Tab; list?: CollectionRef; playlistID?: string };
type Page = { route: Route; y: number; data?: Results; search?: SourceSearch; shareKey?: string };
function discard(page: Page) { page.data = undefined; page.search = undefined; }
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
  readonly searchSource = signal<string>();
  readonly searchStats = signal<SearchStats[]>([]);
  readonly suggestions = signal<string[]>([]);
  readonly suggesting = signal(false);
  readonly searchTabs;
  readonly searchSources;
  readonly charts = signal<CollectionRef[]>([]);
  readonly picks = signal<CollectionRef[]>([]);
  readonly highlights = signal<Track[]>([]);
  readonly homeBusy = signal(false);
  readonly homeError = signal("");
  readonly selectedGenre = signal("全部");
  readonly audition = signal("");
  private prior: Page[] = [];
  private after: Page[] = [];
  readonly sourceEpoch = signal(0);
  private request?: AbortController;
  private suggestion?: AbortController;
  private debounce?: number;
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
    private readonly options?: SearchOptions,
  ) {
    this.searchTabs = computed(() => this.tabsFor(this.searchSource()));
    this.searchSources = computed(() => this.sources()
      .filter(source => supportsSearch(source, this.route().tab ?? "song"))
      .map(({ key, name }) => ({ key, name })));
  }

  private sources(): readonly SearchSource[] {
    this.sourceEpoch();
    if (this.options) return this.options.sources();
    return [{ key: this.sourceKey?.() ?? "", name: "在线音乐", catalog: this.catalog, account: this.authorized }];
  }
  private tabsFor(selected?: string) {
    const sources = this.sources().filter(item => selected === undefined || item.key === selected);
    return (Object.keys(scopeNames) as Tab[]).filter(tab => sources.some(source => supportsSearch(source, tab)));
  }

  private message(e: unknown) {
    return e instanceof SourceError ? e.message
      : this.catalog.describe?.(e) ?? "暂时连接不上音乐来源，请稍后重试。";
  }

  highlightChart() {
    return this.catalog.highlight?.(this.charts()) ?? this.charts()[0];
  }

  // Discovery follows the current provider. An aggregate search retains its
  // own sources when only the discovery provider changes.
  switchSource(category = "全部") {
    this.sourceEpoch.update(value => value + 1);
    const keep = (p: Page) => !["charts", "featured", "collection", "saved", "discover"].includes(p.route.page)
      && (p.route.page !== "search" || !!this.options);
    this.prior = this.prior.filter(keep);
    this.after = this.after.filter(keep);
    this.selectedGenre.set(category);
    this.cancelSuggestions();
    this.cancelAudition();
    this.clearHome();
    if (!keep(this.view())) {
      if (this.prior.at(-1)?.route.page === "home") this.prior.pop();
      this.visit({ route: { page: "home" }, y: 0 });
      return;
    }
    this.canBack.set(!!this.prior.length);
    this.canForward.set(!!this.after.length);
    if (!this.options) this.searchText.set("");
    if (this.route().page === "home") this.load();
  }

  // A theme preview can temporarily visit the stage, home or library. Keep
  // both history stacks, but never revive data from a disconnected source.
  bookmark() {
    const page = this.view(), prior = this.prior.slice(), after = this.after.slice();
    const query = this.searchText(), y = page.y, epoch = this.sourceEpoch();
    return () => {
      if (epoch !== this.sourceEpoch()) return;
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

  go(route: Route) { this.navigate(route); }

  private navigate(route: Route, search?: SourceSearch) {
    const same = JSON.stringify(route) === JSON.stringify(this.route());
    if (!same) {
      this.prior.push(this.view());
      if (this.prior.length > 50) this.prior.shift();
      this.after = [];
    }
    this.visit({ route, y: 0, search });
  }

  private visit(next: Page) {
    this.cancelRequests(next.search);
    // Retain positions in history. Keep only two neighboring result sets hot.
    for (const page of [...this.prior.slice(0, -2), ...this.after.slice(0, -2)]) discard(page);
    batch(() => {
      this.canBack.set(!!this.prior.length);
      this.canForward.set(!!this.after.length);
      this.searchText.set(next.route.query ?? "");
      this.searchSource.set(next.route.source);
      this.searchStats.set([]);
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
  search(text: string, tab?: Tab, source = this.searchSource()) {
    const query = text.trim();
    if (!query) return;
    // Keep the query and tab while offline. results() gates all requests,
    // including short-link resolution, until the user enables the source.
    if (isShare(query)) return this.go({ page: "search", query, tab: "song" });
    this.go({ page: "search", query, tab: tab ?? this.tabsFor(source)[0] ?? "song", ...(source ? { source } : {}) });
  }
  selectSearchSource(key?: string) {
    if (key === this.searchSource()) return;
    this.cancelSuggestions();
    const { query, tab } = this.route();
    if (this.route().page === "search" && query && !isShare(query)) {
      this.navigate({ page: "search", query, tab, ...(key ? { source: key } : {}) }, this.view().search);
    } else this.searchSource.set(key);
  }
  moreFrom(key: string) { return this.searchResults("more", key); }
  retrySource(key?: string) { return this.searchResults("retry", key); }

  suggest(text: string) {
    this.cancelSuggestions();
    const query = text.trim();
    if (!query || isShare(query) || this.route().page === "local" || !this.active || !this.online()) return;
    this.suggesting.set(true);
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      if (!this.active || !this.online()) { this.suggesting.set(false); return; }
      const selected = this.searchSource();
      const sources = this.sources().filter(source => selected === undefined || selected === source.key);
      const { signal } = this.suggestion = new AbortController();
      void suggestSources(sources, query, signal, this.options?.timeoutMs, rows => {
        if (!signal.aborted) this.suggestions.set(rows);
      }).finally(() => {
        if (signal.aborted) return;
        this.suggestion = undefined;
        this.suggesting.set(false);
      });
    }, this.options?.debounceMs ?? 240);
  }
  cancelSuggestions() {
    clearTimeout(this.debounce);
    this.debounce = undefined;
    this.suggestion?.abort();
    this.suggestion = undefined;
    this.suggesting.set(false);
    if (this.suggestions().length) this.suggestions.set([]);
  }
  activate(show: boolean) {
    if (show === this.active) return;
    this.active = show;
    if (show) this.load();
    else this.cancelRequests();
  }
  private cancelRequests(keep?: SourceSearch) {
    this.cancelSuggestions();
    if (this.view().search !== keep) this.view().search?.cancel();
    this.request?.abort();
    this.homeRequest?.abort();
    this.cancelAudition();
    this.loading.set(false);
    this.homeBusy.set(false);
    if (this.searchStats().some(row => row.loading)) {
      this.searchStats.set(this.searchStats().map(row => ({ ...row, loading: false })));
    }
  }
  cancelAudition() {
    if (!this.instant) return;
    this.instant.abort();
    this.instant = undefined;
    this.audition.set("");
  }
  private clearHome() {
    this.homeRequest?.abort();
    this.homeBusy.set(false);
    this.homeAt = 0;
    this.homeGenre = undefined;
    this.charts.set([]); this.picks.set([]); this.highlights.set([]);
    this.homeError.set("");
  }
  clearOnline() {
    this.sourceEpoch.update(value => value + 1);
    this.cancelRequests();
    this.clearHome();
    this.error.set("");
    this.searchStats.set([]);
    for (const page of [...this.prior, this.view(), ...this.after]) discard(page);
    this.data.set(empty());
    this.load();
  }
  // Revoke stale results on disable, grant or account changes. Unaffected
  // searches, including requests still in flight, retain their own cursors.
  sourcesChanged(key?: string) {
    this.sourceEpoch.update(value => value + 1);
    this.cancelSuggestions();
    this.cancelAudition();
    const discovery = key === undefined || key === this.sourceKey?.();
    if (discovery) this.clearHome();
    const current = this.view();
    let reload = discovery && current.route.page === "home";
    for (const page of [...this.prior, current, ...this.after]) {
      const { route } = page;
      if (route.page === "search") {
        if (key && page.shareKey && page.shareKey !== key) continue;
        page.search?.invalidate(key);
      }
      else if (route.page === "collection" && route.list) {
        if (key !== undefined && collectionSource(route.list) !== key) continue;
      } else if (!discovery || !["charts", "featured"].includes(route.page)) continue;
      page.data = undefined;
      if (page === current) reload = true;
    }
    if (!reload) return;
    batch(() => {
      this.request?.abort();
      this.loading.set(false);
      this.error.set("");
      this.data.set(empty());
      this.searchStats.set([]);
      this.load();
    });
  }
  release() {
    this.cancelRequests();
    for (const page of [...this.prior, ...this.after]) discard(page);
    if (this.highlights().length) this.highlights.set([]);
    this.homeAt = 0;
  }
  load(force = false) {
    if (!this.active) return;
    const { page, query } = this.route();
    if (page === "home") void this.home(force);
    else if (page === "search" && query && !isShare(query)) void this.searchResults(force ? "refresh" : "load");
    else if (["collection", "search", "charts", "featured"].includes(page)) {
      if (force || !this.view().data) void this.results(false);
    }
  }

  async home(force: boolean) {
    if (!this.online()) return;
    const discovery = this.options?.discovery ? this.options.discovery() : this.catalog;
    if (!discovery?.charts && !discovery?.recommendations) return;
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
      if (!discovery.charts) return;
      const lists = await this.catalog.charts(request.signal);
      if (!isLive()) return;
      this.charts.set(lists);
      this.highlights.set([]);
      const chart = this.highlightChart();
      if (chart && discovery.songs) {
        const songs = await this.catalog.songs(chart, request.signal);
        if (isLive()) this.highlights.set(songs.slice(0, 9));
      }
    };
    const picks = async () => {
      if (!discovery.recommendations) return;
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

  private async searchResults(action: SearchAction, target?: string) {
    const current = this.view(), { page, query, source, tab = "song" } = current.route;
    if (!this.active || page !== "search" || !query || isShare(query)) return;
    if (!this.online()) {
      this.error.set("当前为离线模式。开启联网后，将继续加载本页内容。");
      return;
    }
    const search = current.search ??= new SourceSearch(query, tab);
    if (action === "refresh") search.cancel();
    const sources = this.sources().filter(item =>
      (source === undefined || item.key === source) && supportsSearch(item, tab));
    await search.run(sources, action, target, this.options?.timeoutMs, () => {
      const visible = this.view();
      if (visible.search !== search) return;
      const { data, stats, loading, error } = search.snapshot();
      visible.data = data;
      batch(() => {
        this.data.set(data);
        this.searchStats.set(stats);
        this.loading.set(loading);
        this.error.set(error);
      });
    });
  }

  async results(append: boolean) {
    const current = this.view(), route = current.route;
    if (route.page === "search" && route.query && !isShare(route.query)) {
      return this.searchResults(append ? "more" : "refresh");
    }
    if (!this.online()) {
      this.error.set("当前为离线模式。开启联网后，将继续加载本页内容。");
      return;
    }
    this.request?.abort();
    const { signal } = this.request = new AbortController();
    let share: SearchSource | undefined;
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
        const q = route.query;
        const key = this.options ? this.options.shareSource?.(q) : this.sourceKey?.() ?? "";
        // An existing share route belongs to its first verified source. A
        // different plugin claiming the same host cannot inherit the link.
        current.shareKey ??= key;
        if (key !== undefined && key === current.shareKey) share = this.sources().find(source => source.key === key);
        const catalog = share?.catalog;
        const link = catalog?.resolveShare && await timed(signal, this.options?.timeoutMs,
          child => catalog.resolveShare!(q, child));
        if (signal.aborted) return;
        if (!link || !Number.isSafeInteger(link.id) || link.id <= 0 || !Object.hasOwn(scopeNames, link.kind)) {
          this.error.set("请粘贴已启用来源的单曲、专辑、歌手或歌单分享链接。");
          return;
        }
        if (link.kind === "song") {
          const track = catalog?.song && await timed(signal, this.options?.timeoutMs, child => catalog.song!(link.id, child));
          if (signal.aborted) return;
          if (!track || (key && trackSource(track) !== key)) this.error.set("无法读取此单曲分享链接。");
          else commit({ ...empty(), tracks: [track] });
        } else {
          const list = [...this.charts(), ...this.picks()].find(row => (!key || collectionSource(row) === key)
            && row.id === link.id && row.kind === link.kind);
          this.visit({ route: { page: "collection", list: list ?? { id: link.id, kind: link.kind,
            source: key || undefined, title: "", count: 0, subtitle: "" } }, y: 0 });
        }
      }
    } catch (e) {
      if (!signal.aborted) this.error.set(share ? searchError(share, e) : this.message(e));
    } finally { if (!signal.aborted) this.loading.set(false); }
  }
}
