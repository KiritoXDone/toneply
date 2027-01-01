import { cleanup, effect, mount, Storage, untracked } from "nsh";
import { Shell } from "../src/Desktop";
import { Repository } from "../src/library";
import type { Track } from "../src/media";
import { Toneply } from "../src/store";
import { installed } from "./runtime";

// Each near miss differs from the first row in exactly one searchable field.
const tracks: Track[] = [
  { id: "local:1", title: "北岸 Atlas", artist: "River Duo", album: "夜航", duration: 121 },
  { id: "local:2", title: "北岸 Drift", artist: "River Duo", album: "夜航", duration: 122 },
  { id: "local:3", title: "北岸 Atlas", artist: "Sun Duo", album: "夜航", duration: 123 },
  { id: "local:4", title: "北岸 Atlas", artist: "River Duo", album: "晨光", duration: 124 },
];

// "v" matches every artist, "vi" only these three titles, and "vid"
// only the final row. A partial scan cannot pass as a completed search.
function largeLibrary(): Track[] {
  const rows = Array.from({ length: 12_004 }, (_, i) => ({
    id: "local:" + (i + 1), title: "合成曲目 " + (i + 1), artist: "River Duo", album: "夜航", duration: 120,
  }));
  rows[0].title = "开场 Vista";
  rows[6002].title = "中场 Viola";
  rows[rows.length - 1].title = "尾声 Video";
  return rows;
}

// The saved preference selects the test's package list before Plugins.start.
// Keep the production repository's decoding, encoding and quit-time write.
class FixtureRepository extends Repository {
  withSource = false;
  fixture: string | null = null;
  override async read() {
    const state = await super.read();
    this.fixture = await Storage.getItem("local-fixture");
    this.withSource = state.preferences.source === "fixture";
    return state;
  }
}

function LocalFilter() {
  const repo = new FixtureRepository();
  const unexpected = async (): Promise<never> => {
    await Storage.setItem("unexpected-catalog-call", "1");
    throw Error("offline catalog was invoked");
  };
  const source = installed("fixture", api => api.register({
    runtime: "sources", key: "fixture", name: "测试曲库",
    catalog: {
      charts: unexpected, recommendations: unexpected, songs: unexpected, song: unexpected,
      searchSongs: unexpected, searchCollections: unexpected, resolveShare: unexpected,
    },
  }));
  const app = new Toneply(repo, { ...source, list: () => repo.withSource ? source.list() : [] });
  effect(() => {
    if (app.ready()) untracked(() => app.local.set(repo.fixture ? largeLibrary() : tracks));
  });
  // Model the inspector replacing one track, preserving its session ID.
  let updated = false;
  effect(() => {
    if (!app.ready() || repo.fixture !== "metadata" || updated || !app.localFilter()) return;
    const timer = setTimeout(() => {
      updated = true;
      app.local.update(rows => {
        const next = rows.slice();
        next[0] = { ...rows[0], title: "开场 Prelude" };
        return next;
      });
    }, 0);
    cleanup(() => clearTimeout(timer));
  });
  return <Shell app={app} />;
}

mount(LocalFilter);
