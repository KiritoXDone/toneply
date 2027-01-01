import { validSourceKey } from "./media";
import type { Grant, SourcePolicy } from "./sourceData";

export type SourcePrefs = {
  enabled: string[];
  isolated: string[];
  access: Record<string, SourcePolicy>;
};

// Restoring the UI must not revive a login, a URL or a permission for a
// different package revision. Malformed records lose access independently.
export function sourcePrefs(raw?: SourcePrefs): SourcePrefs | undefined {
  if (!raw || typeof raw !== "object") return;
  const keys = (a: unknown) => Array.isArray(a) ? Array.from(new Set(a.filter(validSourceKey))).slice(0, 64) : [];
  const allowed = new Set(["network", "storage", "cloud", "devices", "enrich"]);
  const access: SourcePrefs["access"] = {};
  if (raw.access && typeof raw.access === "object") {
    for (const [key, item] of Object.entries(raw.access).slice(0, 64)) {
      if (!validSourceKey(key) || !item || !Number.isSafeInteger(item.build) || item.build < 2) continue;
      const grants: Grant[] = Array.isArray(item.grants) ? Array.from(new Set(item.grants.filter(g => allowed.has(g)))) : [];
      const quality = typeof item.quality === "string" && /^[\w-]{1,32}$/.test(item.quality) ? item.quality : undefined;
      const digest = typeof item.digest === "string" && /^[a-f0-9]{64}$/.test(item.digest) ? item.digest : undefined;
      access[key] = { build: item.build, grants, quality, digest };
    }
  }
  return { enabled: keys(raw.enabled), isolated: keys(raw.isolated), access };
}
