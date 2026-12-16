import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import { build } from "esbuild"

await build({
  entryPoints: ["test/paths-entry.ts"],
  outfile: "test/paths-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { splitPaths } = await import("./paths-bundle.mjs")

const sep = path.delimiter
assert.deepEqual(splitPaths(`/a${sep}/b`), ["/a", "/b"])
assert.deepEqual(splitPaths(` ~/models ${sep} ${sep}/x`), [path.join(os.homedir(), "models"), "/x"])
assert.deepEqual(splitPaths(""), [])

console.log("ok: path lists split on the platform delimiter")
