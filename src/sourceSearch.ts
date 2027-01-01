import { SourceError } from "./audioSource";
import { collectionKey } from "./library";
import { trackSource, type CollectionRef, type Track } from "./media";
import type { Link, SearchRows, SourceAccount, SourceCatalog } from "./source";

/** Only enabled sources, with ungranted operations omitted by the host. */
export type SearchSource = {
  key: string;
  name: string;
  catalog?: SourceCatalog;
  account?: Pick<SourceAccount, "connected" | "search">;
};
export type SearchOptions = {
  sources(): readonly SearchSource[];
  /** Discovery belongs to the browsing source, even if it cannot search. */
  discovery?(): SourceCatalog | undefined;
  /** Local lookup only. Unknown URLs must never become a search keyword. */
  shareSource?(text: string): string | undefined;
  timeoutMs?: number;
  debounceMs?: number;
};
export type SearchStats = {
  key: string; name: string; count: number; error: string; hasMore: boolean; loading: boolean;
};
export type Results = { tracks: Track[]; lists: CollectionRef[]; more: boolean; offset: number };
export const empty = (): Results => ({ tracks: [], lists: [], more: false, offset: 0 });
export const isShare = (query: string) => /[a-z][\w+.-]*:\/\/|www\.|(?:^|\s)(?:\/\/|(?:file|data|blob|mailto):|(?:[a-z\d-]+\.)+[a-z]{2,}[/?#])/i.test(query);
const pageSize = 30;
const timeout = Symbol("timeout");

export function supportsSearch(source: SearchSource, tab: Link["kind"]) {
  if (tab !== "song") return !!source.catalog?.searchCollections;
  return !!source.catalog?.searchSongs || !!searchAccount(source);
}

function searchAccount(source: SearchSource) {
  try {
    const account = source.account;
    return account?.search && account.connected() ? account : undefined;
  } catch { return; }
}

export function searchError(source: SearchSource, error: unknown) {
  if (error === timeout) return "搜索超时，请重试。";
  if (error instanceof SourceError) return error.message;
  try {
    const message = source.catalog?.describe?.(error);
    if (message) return message;
  } catch { /* A broken error formatter must not affect other results. */ }
  return "暂时连接不上音乐来源，请稍后重试。";
}

// End the wait even when a provider ignores cancellation. Each call has its
// own deadline so a stalled source never cancels the other sources' work.
export async function timed<T>(parent: AbortSignal, ms: number | undefined,
  request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (parent.aborted) throw timeout;
  const controller = new AbortController();
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => { reject(timeout); controller.abort(); };
  });
  parent.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, ms ?? 8_000);
  try {
    return await Promise.race([request(controller.signal), stopped]);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  }
}

// Do not launch a request for every installed source at once. Queued jobs
// check their cancellation before touching a provider.
async function parallel<T>(jobs: T[], run: (job: T, index: number) => Promise<void>) {
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const index = next++;
      await run(jobs[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
}

function unique<T>(rows: T[], id: (row: T) => string) {
  return [...new Map(rows.map(row => [id(row), row])).values()];
}

// Interleave by each provider's own ranking, never by network finish time.
function merge<T>(groups: T[][]) {
  if (groups.length === 1) return groups[0];
  const result: T[] = [];
  for (let i = 0; groups.some(rows => i < rows.length); i++) {
    for (const rows of groups) if (i < rows.length) result.push(rows[i]);
  }
  return result;
}

// An explicit cursor can account for filtered results and shorter server
// pages. The fallback counts raw rows, including overlaps with earlier pages.
function unpack<T>(page: SearchRows<T>, start: number) {
  const result = Array.isArray(page) ? { rows: page } : page;
  const rows = result.rows;
  const next = result.nextOffset ?? start + rows.length;
  // A fully filtered page may be empty but still carry the next server
  // cursor. Only an explicit user request can follow such a cursor.
  const progress = Number.isSafeInteger(next) && next > start;
  return { rows, offset: progress ? next : start, more: progress && (result.more ?? rows.length >= pageSize) };
}

async function searchPage(source: SearchSource, query: string, tab: Link["kind"], base: Results,
  signal: AbortSignal, preview: (rows: Results) => void): Promise<Results> {
  const { catalog, key } = source;
  if (tab !== "song") {
    const { rows, offset, more } = unpack(await catalog!.searchCollections!(query, tab, base.offset, pageSize, signal), base.offset);
    const lists = rows.filter(row => row.kind === tab && Number.isSafeInteger(row.id) && row.id > 0)
      .map(row => key ? { ...row, source: key } : row);
    return { offset, more, tracks: [], lists: unique(base.lists.concat(lists), collectionKey) };
  }
  const page = (result: SearchRows<Track>) => {
    const { rows, offset, more } = unpack(result, base.offset);
    const tracks = rows.filter(row => !key || trackSource(row) === key);
    return { offset, more, tracks: unique(base.tracks.concat(tracks), row => row.id), lists: [] };
  };
  const account = searchAccount(source);
  const rows = account?.search
    ? await account.search(query, base.offset, pageSize, signal)
    : await catalog!.searchSongs!(query, base.offset, pageSize, signal, tracks => {
      if (!signal.aborted) preview(page(tracks));
    });
  return page(rows);
}

type Section = {
  key: string;
  name: string;
  data?: Results;
  pending?: AbortController;
  error: string;
  failedAppend?: boolean;
};
function stop(section: Section) {
  const request = section.pending;
  section.pending = undefined;
  request?.abort();
}
export type SearchAction = "load" | "refresh" | "more" | "retry";

// Cached alongside the route. Retain rows and cursors, never the plugin or
// its account. A source filter can reuse the same already loaded pages.
export class SourceSearch {
  private sections = new Map<string, Section>();
  private visible: Section[] = [];

  constructor(private readonly query: string, private readonly tab: Link["kind"]) {}

  cancel() {
    for (const section of this.sections.values()) stop(section);
  }

  invalidate(key?: string) {
    if (key === undefined) {
      this.cancel();
      this.sections.clear();
    } else {
      const section = this.sections.get(key);
      if (section) stop(section);
      this.sections.delete(key);
    }
    this.visible = this.visible.filter(section => this.sections.has(section.key));
  }

  snapshot() {
    const data = empty();
    const tracks: Track[][] = [], lists: CollectionRef[][] = [];
    const stats = this.visible.map(({ key, name, error, pending, data: page }): SearchStats => {
      if (page) {
        if (page.tracks.length) tracks.push(page.tracks);
        if (page.lists.length) lists.push(page.lists);
        data.offset += page.offset;
        data.more ||= page.more;
      }
      return { key, name, error, count: page ? page.tracks.length + page.lists.length : 0,
        loading: !!pending, hasMore: !!page?.more };
    });
    data.tracks = merge(tracks);
    data.lists = merge(lists);
    const error = !stats.length ? "当前没有支持此搜索的来源。"
      : stats.every(row => row.error) ? stats[0].error : "";
    return { data, stats, error, loading: stats.some(row => row.loading) };
  }

  async run(sources: readonly SearchSource[], action: SearchAction, target: string | undefined,
    timeoutMs: number | undefined, publish: () => void) {
    // Narrowing a filter keeps the selected request alive. Only retire jobs
    // for providers that left the current set.
    const active = new Set(sources.map(source => source.key));
    for (const section of this.visible) if (!active.has(section.key)) stop(section);
    const jobs: { source: SearchSource; section: Section; request: AbortController; append: boolean }[] = [];
    this.visible = sources.map(source => {
      const { key, name } = source;
      const section: Section = this.sections.get(key) ?? { key, name, error: "" };
      this.sections.set(key, section);
      if ((target !== undefined && key !== target) || section.pending ||
          (action === "load" && (section.data || section.error)) ||
          (action === "more" && (!section.data?.more || (section.error && sources.length > 1))) ||
          (action === "retry" && !section.error)) return section;
      const append = action === "more" || (action === "retry" && !!section.failedAppend);
      const request = section.pending = new AbortController();
      section.error = "";
      jobs.push({ source, section, request, append });
      return section;
    });
    publish();
    await parallel(jobs, async ({ source, section, request, append }) => {
      const live = () => section.pending === request && !request.signal.aborted;
      if (!live()) return;
      const previous = section.data;
      const base = append && previous ? previous : empty();
      try {
        const page = await timed(request.signal, timeoutMs, signal =>
          searchPage(source, this.query, this.tab, base, signal, preview => {
            // Keep already visible rows when navigation cancels cover
            // enrichment, but never let an empty preview end pagination.
            if (live() && preview.tracks.length > base.tracks.length) { section.data = preview; publish(); }
          }));
        if (live()) section.data = page;
      } catch (error) {
        if (live()) {
          section.data = previous;
          section.failedAppend = append;
          section.error = searchError(source, error);
        }
      } finally {
        if (live()) { section.pending = undefined; publish(); }
      }
    });
  }
}

function suggestions(values: string[], limit: number) {
  const rows: string[] = [], seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (!text || text.length > 128 || isShare(text)) continue;
    const key = text.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(text);
    if (rows.length === limit) break;
  }
  return rows;
}

export async function suggestSources(sources: readonly SearchSource[], query: string, signal: AbortSignal,
  timeoutMs: number | undefined, publish: (rows: string[]) => void) {
  const rows: string[][] = [];
  await parallel(sources.filter(source => source.catalog?.suggest), async (source, index) => {
    if (signal.aborted) return;
    try {
      const values = await timed(signal, timeoutMs, child => source.catalog!.suggest!(query, child));
      if (signal.aborted) return;
      rows[index] = suggestions(values, 3);
      publish(suggestions(rows.flat(), 8));
    } catch { /* Suggestions are optional. Keep the other sources' matches. */ }
  });
}
