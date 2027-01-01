import { Storage } from "nsh";

// Only the disposable app in repository-ui-smoke imports this module. Its
// manifest grants no network access. Never fall through to a real fetch.
export function installTransport(release: string) {
  const root = "https://api.github.com/repos/Kindness-Net/toneply-plugins/contents/sources/";
  const all = Uint8Array.from(atob(release), c => c.charCodeAt(0));
  const end = 72 + new DataView(all.buffer).getUint32(4, true);
  const index = all.slice(0, end);
  const first = JSON.parse(new TextDecoder().decode(index.slice(72))).entries[0];
  const pack = all.slice(end, end + first.size);
  let requests = 0, downloads = 0;
  globalThis.fetch = async (url, init) => {
    await Storage.setItem("probe.http", String(++requests));
    const plan = await Storage.getItem("probe.plan");
    const path = String(url);
    const listing = path === root + "index.tpr?ref=main";
    if (init?.method !== "GET" || init.redirect !== "manual" || init.credentials !== "omit" ||
        (!listing && path !== root + "packages/" + first.sha256 + ".nshpkg?ref=main")) {
      await Storage.setItem("probe.unsafe", "1");
      return new Response(null, { status: 404 });
    }
    if (!listing) await Storage.setItem("probe.downloads", String(++downloads));
    if (init.signal?.aborted) {
      await Storage.setItem("probe.aborted", "1");
      throw Error("cancelled");
    }
    if ((plan === "block-index" && listing) || (plan === "block-package" && !listing)) {
      return new Promise<Response>(resolve => {
        init.signal?.addEventListener("abort", () => {
          void Storage.setItem("probe.aborted", "1");
          resolve(new Response(listing ? index : pack));
        }, { once: true });
      });
    }
    if (plan === "retry" && !listing && downloads === 1)
      return new Response(null, { status: 503 });
    const data = (listing ? index : pack).slice();
    if (plan === (listing ? "bad-index" : "bad-package")) data[data.length - 1] ^= 1;
    return new Response(data, { headers: { "content-length": String(data.length) } });
  };
}
