// Headless NSH does not have the signed extension installer. Integration tests
// substitute only the launcher. Product code still owns activation and cleanup.
import type { ExtensionsModule } from "nsh/extensions";
import type { ActivateSource, SourceHost } from "../src/source";

export function installed(key: string, activate: ActivateSource): ExtensionsModule {
  const id = "io.github.kiritoxdone.toneply." + key;
  let present = true, cleanup: (() => void) | undefined;
  return {
    list: () => present ? [{ id, state: "running", api: "1.0", build: 2, version: "0.1.0" }] : [],
    async activate(api) {
      if (!present) return [];
      cleanup ??= activate(api as SourceHost);
      return [{ id, ok: true }];
    },
    async uninstall(target) {
      if (target !== id || !present) throw Error("Unknown extension");
      cleanup?.();
      present = false;
    },
    async install() { throw Error("Use the packaged extension smoke test"); },
  };
}
