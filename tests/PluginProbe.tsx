// The signed example serves synthetic catalog entries entirely in memory.
import { cleanup, signal, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { Extensions } from "nsh/extensions";
import { readFile, writeFile } from "fs/promises";
import process from "process";
import type { MusicSource, SourceHost } from "../src/source";

type Fixture = { id: string; name: string; version: string; build: number; api: string; dataDir: string };
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

async function until(ready: () => boolean, label: string) {
  const end = performance.now() + 4500;
  while (!ready()) {
    check(performance.now() < end, "No " + label);
    await wait(25);
  }
}

export function PluginProbe(fixture: Fixture) {
  const dir = process.dataDir;
  check(dir && dir === fixture.dataDir, "Unexpected test data directory");
  const source = signal<MusicSource | undefined>();
  let registrations = 0, removals = 0, requests = 0;
  let empty = false, displayed = "", enabled = false;

  // The host and example have no network grants. Count attempted fetches too.
  globalThis.fetch = async () => {
    requests++;
    throw Error("The extension smoke test is offline");
  };
  const api: SourceHost = {
    runtime: "sources",
    online: key => enabled && source()?.key === key,
    settingsOpen: () => false,
    changed() {},
    services() { throw Error("Unexpected service request"); },
    register(item) {
      registrations++;
      check(!source() && item.key === "example" && item.name === fixture.name, "Unexpected source registration");
      check(item.runtime === "sources" && !item.resolve && !item.url && !item.account && !item.permissions,
        "Unexpected example capabilities");
      source.set(item);
      return () => {
        check(source() === item, "Unexpected cleanup");
        removals++;
        source.set(undefined);
      };
    },
  };

  // Verify that hot activation and removal replace the native view too.
  function Installed() {
    const name = source()!.name;
    cleanup(() => { displayed = ""; });
    return <View onLayout={({ bounds }) => { if (bounds.size.height > 0) displayed = name; }}>
      <Text>{name}</Text>
    </View>;
  }
  function Empty() {
    cleanup(() => { empty = false; });
    return <View onLayout={() => { empty = true; }}><Text>Empty</Text></View>;
  }

  async function absent() {
    check(!Extensions.list().length && !source(), "Unexpected installed source");
    await until(() => empty && !displayed, "empty source view");
  }
  async function installed(reopened: boolean) {
    const all = Extensions.list(), item = all[0];
    check(all.length === 1 && item.id === fixture.id && item.api === fixture.api &&
      item.build === fixture.build && item.version === fixture.version, "Wrong installed package");
    check(item.state === "running" || (!reopened && item.state === "trial"), "Extension did not activate");
    check(registrations === 1 && !removals, "Unexpected registration count");
    await until(() => !empty && displayed === fixture.name, "registered source view");
    const current = source();
    check(current, "Missing registered source");
    const { catalog, key } = current;
    check(catalog?.charts && catalog.songs && catalog.searchSongs && catalog.suggest &&
      current.actions?.home && current.pages?.[0], "Incomplete example source");
    const signal = new AbortController().signal;
    check(await catalog.charts(signal).then(() => false, () => true), "Disabled example accepted a request");
    enabled = true;
    try {
      const [list] = await catalog.charts(signal);
      check(list?.source === key && list.count && list.count > 0, "Missing example chart");
      const rows = await catalog.songs(list, signal);
      check(rows.length === list.count && rows.every(row => row.id.startsWith(key + ":")), "Wrong example songs");
      const page = await current.actions.home({ page: current.pages[0].id }, signal);
      check(page.sections[0]?.lists?.[0]?.id === list.id, "Example home failed");
      const suggestions = await catalog.suggest(rows[0].artist, signal);
      check(suggestions[0] === rows[0].title, "Example suggestions failed");
      const matches = await catalog.searchSongs(rows[0].artist, 0, 1, signal);
      check(!Array.isArray(matches) && matches.rows.length === 1 && matches.rows[0].id === rows[0].id &&
        matches.more && matches.nextOffset === 1, "Example search failed");
    } finally {
      enabled = false;
    }
  }
  async function exercise() {
    const phase = await readFile(dir + "/phase", "utf8");
    check(["install", "remove", "reinstall", "empty"].includes(phase), "Unknown test phase");
    const results = await Extensions.activate(Object.freeze(api));
    if (phase === "remove") {
      check(results.length === 1 && results[0].ok && results[0].id === fixture.id, "Failed restart");
      await installed(true);
    } else {
      check(!results.length && !registrations, "Unexpected activation at launch");
      await absent();
    }
    if (phase === "install") {
      for (const name of ["tampered", "foreign-root", "foreign-host"]) {
        const bytes = await readFile(dir + "/" + name + ".nshpkg");
        const rejected = await Extensions.install(bytes).then(() => false, () => true);
        check(rejected && !registrations, "Accepted " + name);
        await absent();
      }
    }
    if (phase === "install" || phase === "reinstall") {
      const result = await Extensions.install(await readFile(dir + "/valid.nshpkg"));
      check(result.ok && result.id === fixture.id, "Failed signed extension activation");
      await installed(false);
    }
    if (phase === "remove" || phase === "reinstall") {
      await Extensions.uninstall(fixture.id);
      await absent();
      check(removals === 1, "Missing extension cleanup");
    }
    check(requests === 0, "Extension requested network access");
    return "PASS " + phase;
  }

  setTimeout(() => {
    void exercise().catch(e => "FAIL " + String(e))
      .then(result => writeFile(dir + "/result", result))
      .finally(() => Application.quit());
  }, 120);
  return <Window id="plugin-test" title="Plugin smoke" activate={false} focusable={false} taskbar={false}
    transparent frame="none" shadow={false} defaultPosition={{ x: -12000, y: -12000 }}
    defaultSize={{ width: 540, height: 380 }}>
    <View style={{ flex: 1, opacity: 0 }}>
      <If when={!!source()} else={<Empty />}><Installed /></If>
    </View>
  </Window>;
}
