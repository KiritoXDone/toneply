import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const encoder = new TextEncoder();
export async function bundle(text, dir, format = "iife") {
  const compiled = await build({
    absWorkingDir: dir,
    stdin: { contents: text, resolveDir: dir, sourcefile: "entry.ts", loader: "ts" },
    alias: { "@toneply/theme": join(root, "sdk.ts") },
    jsxFactory: "h",
    jsx: "transform",
    platform: "neutral",
    charset: "utf8",
    target: "es2022",
    tsconfig: join(root, "tsconfig.json"),
    bundle: true,
    write: false,
    legalComments: "none",
    format,
    globalName: format === "iife" ? "Package" : undefined,
    // Strip esbuild's source paths, not user text inside template literals.
    minifyWhitespace: format === "iife",
  });
  if (compiled.warnings.length) throw Error("Resolve compiler warnings before publishing a theme");
  return compiled.outputFiles[0].text;
}

export async function pack(dir, output, newId) {
  const manifest = JSON.parse(await readFile(join(dir, "theme.json"), "utf8"));
  if (newId) manifest.id = newId;
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(manifest.id) || ["needle", "tape"].includes(manifest.id))
    throw Error("Choose a unique theme id, e.g. --id my-deck");
  if (manifest.api !== "1.0" || !Array.isArray(manifest.slots) || !manifest.slots.length)
    throw Error("Expected theme API 1.0 with at least one slot");
  const module = await bundle(
    `import theme from "./Shell";
    export default function render(json: string) {
      const { screen, event } = JSON.parse(json);
      if (event) return JSON.stringify(theme.onEvent?.(screen, event) ?? null);
      return JSON.stringify(theme[screen.slot](screen));
    }`,
    dir
  );
  // The author tool never evaluates the bundle. Toneply runs this function
  // in a separate, resource-limited VM with no native module loader.
  const source = "(() => {\n" + module + "return Package.default;\n})()";
  const data = JSON.stringify({ format: "toneply.theme.v1", manifest, source });
  if (encoder.encode(source).length > 256 * 1024 || encoder.encode(data).length > 384 * 1024)
    throw Error("Theme exceeds its source or file budget");
  await mkdir(output, { recursive: true });
  const path = join(output, manifest.id + ".toneplytheme");
  await writeFile(path, data);
  console.log(path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args[0] !== "--id" || args.length !== 2))
    throw Error("Usage: node build.mjs [--id my-deck]");
  await pack(join(root, "app"), join(root, "dist"), args[1]);
}
