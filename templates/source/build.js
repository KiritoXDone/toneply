// 只有构建工具和测试使用 Node。打包时保留作者的源码，既不执行也不压缩。
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { Script } = require("node:vm");

const dist = join(__dirname, "dist");
const keys = new Set();
mkdirSync(dist, { recursive: true });

for (const directory of [".", "words"]) {
  const read = file => readFileSync(join(__dirname, directory, file), "utf8");
  const manifest = JSON.parse(read("manifest.json"));
  const code = read("index.js").replace(/\r\n?/g, "\n");
  const { key, operations } = manifest;
  if (typeof key !== "string" || !/^[a-z][a-z0-9]{0,31}$/.test(key) || keys.has(key)) {
    throw Error(directory + " 的音源 key 无效或重复");
  }
  keys.add(key);
  if (!Array.isArray(operations) || !operations.length || new Set(operations).size !== operations.length) {
    throw Error(key + " 的 operations 应为非空且不重复的操作列表");
  }
  if (Buffer.byteLength(code) > 240 * 1024) throw Error("音源源码超过 240 KiB");
  new Script("(\n" + code + "\n)", { filename: join(directory, "index.js") });

  const filename = key + ".toneplysource";
  const text = JSON.stringify({ ...manifest, code }, null, 2) + "\n";
  if (Buffer.byteLength(text) > 384 * 1024) throw Error(filename + " 超过 384 KiB");
  writeFileSync(join(dist, filename), text);
  console.log("dist/" + filename);
}
