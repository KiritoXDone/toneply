import { mount, signal } from "nsh";
import { SourceError } from "../src/audioSource";
import { Shell } from "../src/Desktop";
import type { SourceHost } from "../src/source";
import { Toneply } from "../src/store";
import { installed } from "./runtime";
import { fixtureBase as origin, sampleCatalog } from "./sampleCatalog";

function activate(api: SourceHost) {
  const guest = signal(false);
  return api.register({
    runtime: "sources", key: "sample", name: "示例曲库", shareHosts: [new URL(origin).hostname],
    categories: ["全部", "爵士"], catalog: sampleCatalog(fetch, origin),
    url: (kind, id) => origin + "/" + kind + "/" + id,
    account: {
      status: () => guest() ? "guest" : "disconnected",
      connected: () => guest(),
      disconnect: () => guest.set(false),
    },
    resolve: async () => { throw new SourceError(guest() ? "denied" : "setup"); },
    settings: ({ Option, Pill }) => (
      <Option text="示例曲库" last>
        <Pill id="sample-guest" text={guest() ? "退出访客" : "访客连接"} onPress={() => {
          guest.set(!guest());
          api.changed("sample");
        }} />
      </Option>
    ),
  });
}

function Installed() {
  return <Shell app={new Toneply(undefined, installed("sample", activate))} />;
}

mount(Installed);
