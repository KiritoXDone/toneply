import { cleanArt } from "./library";
import { LyricDocument } from "./lyrics";
import type { Stream } from "./audioSource";
import { ensureSource, operations, remoteWrites, sourceList, sourceTrack, writes, pageRows } from "./sourceData";
import type { Link, MusicSource, SourceActions, SourceCatalog, SourceIO, SourceOperation } from "./source";
import type { SourcePackage } from "./sourceFiles";
import { SourceGuest } from "./sourceGuest";
import type { SourceRuntime } from "./sourceRuntime";

function lyrics(raw: unknown) {
  if (raw == null) return;
  const { lrc, translation } = raw as { lrc?: unknown; translation?: unknown };
  ensureSource(typeof lrc === "string" && (translation === undefined || typeof translation === "string"));
  const doc = new LyricDocument(lrc, translation);
  return doc.lines.length ? doc : undefined;
}

function rows<T>(raw: unknown, read: (value: unknown) => T) {
  ensureSource(Array.isArray(raw) && raw.length <= 2000);
  return raw.map(read);
}

// Only the named subset is registered. The guest returns data, never NSH
// components, references to the host, event handlers, or host method names.
export function isolatedSource(pkg: SourcePackage, runtime: SourceRuntime): MusicSource {
  const exported = new Set<string>(pkg.operations);
  const supports = (op: string) => exported.has(op);
  const persistent = supports("profile") || supports("signIn") || supports("setSetting") ||
    operations.some(op => (writes.has(op) || remoteWrites.has(op)) && supports(op));
  const allowArt = (url: string) => runtime.allows(url, "GET");
  const readTrack = (raw: unknown) => sourceTrack(pkg.key, raw, allowArt);
  const readList = (raw: unknown) => sourceList(pkg.key, raw, allowArt);
  let vm: SourceGuest | undefined;
  async function call(operation: string, input: Record<string, unknown>, signal: AbortSignal, allowPost = false) {
    ensureSource(supports(operation));
    const guest = vm ??= new SourceGuest(pkg.code, runtime);
    const result = await guest.invoke(operation, input, signal, { allowPost, retain: persistent });
    ensureSource(Object.hasOwn(result, "value"));
    return result.value;
  }

  const catalog: SourceCatalog = {};
  if (supports("charts")) catalog.charts = async signal => rows(await call("charts", {}, signal), readList);
  if (supports("recommendations")) catalog.recommendations = async (limit, category, signal) =>
    rows(await call("recommendations", { limit, category }, signal), readList);
  if (supports("songs")) catalog.songs = async (list, signal) =>
    rows(await call("songs", { list: readList(list) }, signal), readTrack);
  if (supports("searchSongs")) catalog.searchSongs = async (keyword, offset, limit, signal) => {
    const raw = await call("searchSongs", { keyword, offset, limit }, signal);
    return Array.isArray(raw) ? rows(raw, readTrack) : pageRows(raw, readTrack);
  };
  if (supports("searchCollections")) catalog.searchCollections = async (keyword, kind, offset, limit, signal) => {
    const raw = await call("searchCollections", { keyword, kind, offset, limit }, signal);
    return Array.isArray(raw) ? rows(raw, readList) : pageRows(raw, readList);
  };
  if (supports("song")) catalog.song = async (id, signal) => readTrack(await call("song", { id }, signal));
  if (supports("suggest")) catalog.suggest = async (keyword, signal) =>
    rows(await call("suggest", { keyword }, signal), text => {
      ensureSource(typeof text === "string" && text.length <= 200);
      return text;
    });
  if (supports("resolveShare")) catalog.resolveShare = async (value, signal) => {
    const ref = await call("resolveShare", { value }, signal) as Link | null;
    if (!ref) return;
    ensureSource(["song", "album", "playlist", "artist"].includes(ref.kind) && Number.isSafeInteger(ref.id) && ref.id > 0);
    return { kind: ref.kind, id: ref.id };
  };

  const actions: SourceActions = {};
  function register<K extends SourceOperation>(op: K) {
    if (!supports(op)) return;
    const allowPost = writes.has(op) || remoteWrites.has(op) || op === "signIn" || op === "signOut" || op === "setSetting";
    Object.assign(actions, { [op]: async (input: SourceIO[K][0], signal: AbortSignal) =>
      call(op, input, signal, allowPost) });
  }
  for (const op of operations) register(op);
  return {
    runtime: "sources", key: pkg.key, name: pkg.name, description: pkg.description,
    permissions: pkg.permissions, qualities: pkg.qualities, pages: pkg.pages, options: pkg.options,
    locales: pkg.locales, shareHosts: pkg.shareHosts, categories: pkg.categories, requiresAccount: pkg.requiresAccount,
    catalog, actions,
    resolve: supports("stream") ? async (track, signal, quality) =>
      await call("stream", { track: readTrack(track), quality }, signal) as Stream : undefined,
    findStream: supports("findStream") ? async (query, signal, quality) => {
      const raw = await call("findStream", { query, quality }, signal);
      return raw == null ? undefined : raw as Stream;
    } : undefined,
    lyrics: supports("lyrics") ? async (track, signal) =>
      lyrics(await call("lyrics", { track: readTrack(track) }, signal)) : undefined,
    findLyrics: supports("findLyrics") ? async (query, signal) => lyrics(await call("findLyrics", query, signal)) : undefined,
    findCover: supports("findCover") ? async (query, signal) => {
      const url = await call("findCover", query, signal);
      if (url == null) return;
      ensureSource(typeof url === "string" && !!cleanArt(url, pkg.key) && runtime.allows(url, "GET"));
      return url;
    } : undefined,
    deactivate() { vm?.dispose(); vm = undefined; },
  };
}
