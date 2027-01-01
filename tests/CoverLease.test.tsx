import { expect, open, test } from "nsh/test";

test("a visible local cover stays protected when its embedded image replaces the placeholder", async () => {
  const app = await open("./CoverLease.tsx", { platform: "macos", network: {} });
  expect(app.texts()).toContain("+local:a");
  await app.press("id:tags");
  expect(app.texts()).toContain("+local:a");
  await app.press("id:next");
  expect(app.texts()).toContain("+local:a -local:a +local:b");
  await app.press("id:demo");
  expect(app.texts()).toContain("+local:a -local:a +local:b -local:b");
  expect(app.requests()).toEqual([]);
});
