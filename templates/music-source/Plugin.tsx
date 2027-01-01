import type { CollectionRef, SourceHost, Track } from "./toneply";

// 与 nsh.json 的 ID 末段保持一致。正式来源应使用服务方稳定的歌曲编号。
const key = "example";
const tracks: Track[] = [
  { id: key + ":1", title: "玻璃星图", artist: "纸片天文台", album: "样本一号", duration: 0 },
  { id: key + ":2", title: "给浮标的明信片", artist: "纸片天文台", album: "样本一号", duration: 0 },
  { id: key + ":3", title: "橘色等高线", artist: "方格气象站", album: "样本二号", duration: 0 },
];
const lists = [
  { id: 11, title: "样本周榜", songs: tracks },
  { id: 12, title: "纸片天文台精选", songs: tracks.slice(0, 2) },
];

function reference(list: typeof lists[number]): CollectionRef {
  return { source: key, kind: "playlist", id: list.id, title: list.title,
    subtitle: "虚构示例 · 仅供浏览", count: list.songs.length };
}

function page<T>(rows: T[], offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) return [];
  return rows.slice(offset, offset + limit);
}

export default function activate(api: SourceHost) {
  let active = true;
  function check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!active || !api.online(key)) throw Error("示例来源未启用");
  }

  const unregister = api.register({
    key, name: "Example Music", categories: ["全部"],
    playback: "catalog", externalLinks: false,
    description: "只展示虚构的榜单、歌单和搜索结果，不提供播放。",
    // 这里没有账号或音频服务。接入自有曲库时，按需实现可选的 account。
    catalog: {
      async charts(signal) {
        check(signal);
        return [reference(lists[0])];
      },
      async recommendations(limit, _category, signal) {
        check(signal);
        return page(lists, 0, limit).map(reference);
      },
      async songs(list, signal, details) {
        check(signal);
        const row = lists.find(item => item.id === list.id);
        if (list.source !== key || list.kind !== "playlist" || !row) throw Error("未找到示例歌单");
        details?.(reference(row));
        return row.songs.map(song => ({ ...song }));
      },
      async searchSongs(keyword, offset, limit, signal) {
        check(signal);
        const query = keyword.trim();
        if (!query) return [];
        const matches = tracks.filter(t => [t.title, t.artist, t.album].some(text => text.includes(query)));
        return page(matches, offset, limit).map(song => ({ ...song }));
      },
      async searchCollections(keyword, kind, offset, limit, signal) {
        check(signal);
        const query = keyword.trim();
        if (!query || kind !== "playlist") return [];
        return page(lists.filter(list => list.title.includes(query)), offset, limit).map(reference);
      },
      async song(id, signal) {
        check(signal);
        const item = tracks.find(t => t.id === key + ":" + id);
        if (!item) throw Error("未找到示例歌曲");
        return { ...item };
      },
      async resolveShare(_value, signal) {
        check(signal);
        return undefined;
      },
    },
  });

  return () => {
    if (!active) return;
    active = false;
    unregister();
  };
}
