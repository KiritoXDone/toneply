// Node 22.18+ loads the same TypeScript manifest validator as Toneply.
// node scripts/theme-catalog.mjs <PKCS#8 private key> <repo>/v1 <file.toneplytheme> [...]
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseTheme, themeCatalog, themeLimit } from "../src/themes/catalog.ts";
import { catalogKey } from "../src/themes/catalogKey.ts";

const [keyPath, output, ...files] = process.argv.slice(2);
if (!keyPath || !output || !files.length || files.length > themeCatalog.maxEntries)
  throw Error("Usage: node scripts/theme-catalog.mjs <PKCS#8 private key> <repo>/v1 <file.toneplytheme> [...]");

const ids = new Set();
const packages = new Map();
const entries = files.map(path => {
  const stat = lstatSync(path);
  if (!path.endsWith(".toneplytheme") || !stat.isFile() || stat.size > themeLimit)
    throw Error("Expected a regular .toneplytheme file of at most " + themeLimit + " bytes.");
  const bytes = readFileSync(path);
  const { manifest } = parseTheme(bytes);
  if (ids.has(manifest.id)) throw Error("Duplicate theme ID: " + manifest.id);
  ids.add(manifest.id);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  packages.set(sha256 + ".toneplytheme", bytes);
  return { manifest, size: bytes.length, sha256 };
});
const index = Buffer.from(JSON.stringify({ format: themeCatalog.format, entries }));
if (index.length > themeCatalog.maxSize) throw Error("Theme catalog exceeds " + themeCatalog.maxSize + " bytes.");

const key = readFileSync(keyPath);
const privateKey = createPrivateKey({ key, format: key[0] === 0x30 ? "der" : "pem", type: "pkcs8" });
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" });
if (privateKey.asymmetricKeyType !== "ed25519" || !publicKey.equals(catalogKey))
  throw Error("Signing key does not match the Ed25519 public key pinned in Toneply.");

const header = Buffer.alloc(8);
header.write("TPT1");
header.writeUInt32LE(index.length, 4);
const signed = Buffer.concat([header, sign(null, index, privateKey), index]);

// Replace the index last. Keep previous content-addressed packages available
// to clients that opened an earlier catalog before this update.
function publish(directory, name, bytes) {
  const temp = join(directory, "." + randomUUID());
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, join(directory, name));
  } finally { rmSync(temp, { force: true }); }
}

const destination = join(output, "packages");
for (const directory of [output, destination]) {
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory()) throw Error("Expected a regular output directory.");
}
for (const [name, bytes] of packages) publish(destination, name, bytes);
publish(output, "index.tpt", signed);
console.log("Signed " + entries.length + " theme(s) in " + join(output, "index.tpt"));
