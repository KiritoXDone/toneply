import { expect, open, test } from "nsh/test";

test("opens one main window on macOS and reuses it on activation", async () => {
  const app = await open("./App.tsx", { platform: "macos", network: {} });
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts()).toContain("Toneply");
  expect(app.texts()).toContain("打开本机音乐");
  expect(app.accessibility("id:install-source")?.label).toBe("插件仓库");
  expect(app.requests()).toEqual([]);
  await app.reopen();
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.requests()).toEqual([]);
});

test("closing the window keeps the app alive until an explicit quit", async () => {
  const app = await open("./App.tsx", { platform: "macos", network: {} });
  await app.window("main").pressClose();
  expect(app.windowIds()).toEqual([]);
  expect(app.quit()).toBe(false);
  await app.reopen();
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts()).toContain("叠音");
  expect(app.requests()).toEqual([]);
  await app.window("main").pressClose();
  await app.quitRequest();
  expect(app.quit()).toBe(true);
});

test("closing the last Windows window exits by default", async () => {
  const app = await open("./App.tsx", { platform: "windows", network: {} });
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts()).toContain("插件仓库");
  expect(app.layout("id:win-nav") !== null).toBe(true);
  expect(app.requests()).toEqual([]);
  await app.window("main").pressClose();
  expect(app.quit()).toBe(true);
});
