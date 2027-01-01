import { open, expect, test, type App } from "nsh/test";
import { encodeState, initialState } from "../src/library";
import type { Listing } from "../src/pluginRepository";

type ExpectedEntry = Pick<Listing, "key" | "name" | "version" | "size" | "grants" | "hosts">;
export const expectedSize = (bytes: number) => bytes < 1024 ? bytes + " B" : Math.ceil(bytes / 1024) + " KB";

export function expectedConsent(item: ExpectedEntry, online: boolean) {
  const lines = ["插件与应用共享运行权限。", expectedSize(item.size) + " · " + item.grants];
  if (item.hosts.length) lines.push("网络域名", item.hosts.join("、"));
  lines.push("", online ? "安装后将自动启用，并按当前联网设置加载公开曲库。" : "当前为离线模式，安装后不会联网加载曲库。");
  return { title: "安装「" + item.name + "」" + item.version + "？", message: lines.join("\n") };
}

const network = (app: App, calls: number, bytes = 0, attempts = 0) => {
  const storage = app.storage();
  expect(storage["probe.http"]).toBe(calls ? String(calls) : undefined);
  expect(storage["probe.downloads"]).toBe(bytes ? String(bytes) : undefined);
  expect(storage["probe.attempts"]).toBe(attempts ? String(attempts) : undefined);
  expect(storage["probe.unsafe"]).toBeUndefined();
  expect(app.requests()).toEqual([]);
  expect(app.audio()).toEqual([]);
};

export function officialUITests(files: { valid: string; single: string }, entries: ExpectedEntry[]) {
  const install = "id:repository-" + entries[0].key;
  const expected = expectedConsent(entries[0], true);
  async function start(plan = "", platform: "macos" | "windows" = "macos") {
    const state = initialState();
    Object.assign(state.preferences, { online: true, muted: true, volume: 0 });
    const app = await open("./App.tsx", { platform, width: 1200, height: 760, network: {}, reducedMotion: true,
      storage: { "toneply.v1": encodeState(state), "probe.plan": plan } });
    await app.keyboard.press("mod+,");
    network(app, 0);
    await app.press("id:browse-plugins");
    await app.waitUntil(() => app.storage()["probe.http"] === "1");
    if (plan !== "bad-index" && plan !== "block-index") {
      await app.waitUntil(() => app.accessibility(install)?.disabled === false);
      expect(app.texts()).toContain("目录签名已验证");
      expect(app.texts()).toContain(entries.length + " 个音乐来源");
      for (const item of entries) {
        expect(app.accessibility("id:repository-" + item.key)?.label).toBe("安装");
        expect(app.texts()).toContain(item.name);
        expect(app.texts()).toContain(item.version);
        expect(app.texts()).toContain(item.grants);
      }
    }
    network(app, 1);
    return app;
  }

  test("the official listing needs consent before a single package is requested", async () => {
    const app = await start();
    app.onDialog(() => "取消");
    await app.press(install);
    await app.waitUntil(() => app.dialogs().length === 1 && app.accessibility(install)?.disabled === false);
    const prompt = app.dialogs()[0];
    expect(prompt.title).toBe(expected.title);
    expect(prompt.message).toBe(expected.message);
    expect(prompt.buttons).toContain("下载并安装");
    network(app, 1);
    app.onDialog(() => "下载并安装");
    await app.press(install);
    await app.waitUntil(() => app.accessibility(install)?.label === "浏览中");
    network(app, 2, 1, 1);
    await app.quitRequest();
  });

  test("Windows uses the in-window confirmation and only downloads after explicit approval", async () => {
    const app = await start("", "windows");
    await app.setViewport(760, 540);
    const note = app.layout("id:repository-trust")!, footer = app.layout("id:footer")!;
    expect(note.y + note.height <= footer.y).toBe(true);
    for (const id of [...entries.map(item => "repository-" + item.key),
      "contribute-plugin", "local-plugin", "open-repository"]) {
      const box = app.layout("id:" + id)!;
      expect(box.x >= 0 && box.x + box.width <= 760 && box.y + box.height <= footer.y).toBe(true);
    }
    await app.press(install);
    const card = app.layout("id:plugin-confirmation-card")!;
    expect(Math.abs(card.x + card.width / 2 - 380) <= 1).toBe(true);
    expect(Math.abs(card.y + card.height / 2 - 270) <= 1).toBe(true);
    const confirm = app.layout("id:confirm-plugin-operation")!;
    expect(confirm.y > card.y && confirm.y + confirm.height <= card.y + card.height).toBe(true);
    expect(app.accessibility("id:confirm-plugin-operation")?.label).toBe("下载并安装");
    expect(app.texts()).toContain(expected.title);
    expect(app.texts()).toContain(expected.message);
    expect(app.dialogs()).toEqual([]);
    await app.press("id:cancel-plugin-operation");
    await app.waitUntil(() => app.accessibility(install)?.disabled === false);
    network(app, 1);
    await app.press(install);
    await app.press("id:confirm-plugin-operation");
    await app.waitUntil(() => app.accessibility(install)?.label === "浏览中");
    network(app, 2, 1, 1);
    await app.quitRequest();
  });

  test("official package failures preserve the verified listing and retry requires fresh consent", async () => {
    const app = await start("retry");
    app.onDialog(() => "下载并安装");
    await app.press(install);
    await app.waitUntil(() => app.accessibility("id:retry-download")?.disabled === false);
    network(app, 2, 1);
    expect(app.texts()).toContain("目录签名已验证");
    await app.press("id:retry-download");
    await app.waitUntil(() => app.accessibility(install)?.label === "浏览中");
    expect(app.dialogs()).toHaveLength(2);
    network(app, 3, 2, 1);
    await app.quitRequest();
  });

  test("tampering anywhere between the signed directory and the installer stops the operation", async () => {
    const bad = await start("bad-index");
    await bad.waitUntil(() => bad.texts().some(line => line.includes("无法验证官方仓库")));
    expect(bad.accessibility(install)).toBeNull();
    network(bad, 1);
    await bad.quitRequest();
    const app = await start("bad-package");
    app.onDialog(() => "下载并安装");
    await app.press(install);
    await app.waitUntil(() => app.texts().some(line => line.includes("无法验证插件包")));
    expect(app.accessibility(install)?.label).toBe("安装");
    network(app, 2, 1);
    await app.quitRequest();
  });

  test("cancel and navigation abort a package and reject even a valid late response", async () => {
    for (const exit of ["cancel-download", "back-settings"]) {
      const app = await start("block-package");
      app.onDialog(() => "下载并安装");
      await app.press(install);
      await app.waitUntil(() => app.storage()["probe.downloads"] === "1");
      await app.press("id:" + exit);
      await app.waitUntil(() => app.storage()["probe.aborted"] === "1");
      if (exit === "cancel-download") {
        await app.waitUntil(() => app.accessibility(install)?.disabled === false);
        expect(app.accessibility(install)?.label).toBe("安装");
      } else {
        expect(app.accessibility(install)).toBeNull();
        expect(app.texts()).toContain("未安装");
      }
      network(app, 2, 1);
      await app.quitRequest();
    }
  });

  test("a repository drop preempts the remote read and a local package never starts a download", async () => {
    const app = await start("block-index");
    await app.dropFiles("id:plugin-repository", [files.valid]);
    await app.waitUntil(() => app.storage()["probe.aborted"] === "1" && app.accessibility(install)?.disabled === false);
    expect(app.texts()).toContain("本地仓库");
    app.onDialog(() => "取消");
    await app.dropFiles("id:plugin-repository", [files.single]);
    await app.waitUntil(() => app.dialogs().length === 1);
    expect(app.dialogs()[0].title).toBe("安装拖入的音乐来源插件？");
    await app.waitUntil(() => app.accessibility(install)?.disabled === false);
    app.onDialog(() => "安装");
    await app.press(install);
    await app.waitUntil(() => app.accessibility(install)?.label === "浏览中");
    network(app, 1, 0, 1);
    await app.quitRequest();
  });

  test("submission opens only the host's fixed Kindness-Net contribution link", async () => {
    const app = await start();
    expect(app.openedUrls()).toEqual([]);
    await app.press("id:contribute-plugin");
    await app.waitUntil(() => app.openedUrls().length === 1);
    expect(decodeURI(app.openedUrls()[0])).toBe("https://github.com/Kindness-Net/toneply-plugins#提交插件");
    network(app, 1);
    await app.quitRequest();
  });
}
