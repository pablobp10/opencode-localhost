import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"

// configDir() resolves XDG_CONFIG_HOME at import time, so point it at a
// throwaway home before the bundle loads.
const home = mkdtempSync(path.join(tmpdir(), "models-ini-"))
process.env.XDG_CONFIG_HOME = home

await build({
  entryPoints: ["test/models-ini-entry.ts"],
  outfile: "test/models-ini-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { FILE, settings, sync } = await import("./models-ini-bundle.mjs")

assert.ok(FILE.startsWith(home), "the test writes to its own home")

const models = [{ id: "m1", file: "/models/m1.gguf" }]
await sync(models, (model) => (model.file === "/models/m1.gguf" ? { "ctx-size": 16384, threads: 4, "n-predict": 2048 } : undefined))
let text = readFileSync(FILE, "utf8")
assert.match(text, /\[m1\]/)
assert.match(text, /ctx-size = 16384/, "a new section gets the budgeted window")
assert.match(text, /threads = 4/, "and the other computed flags")
assert.match(text, /gpu-layers = 99/, "the other defaults are still written")

// The contract: an existing section is never rewritten, even when the
// machine can now afford a different window. The user's file wins.
await sync(models, (model) => (model.file === "/models/m1.gguf" ? { "ctx-size": 4096 } : undefined))
text = readFileSync(FILE, "utf8")
assert.match(text, /ctx-size = 16384/)
assert.doesNotMatch(text, /ctx-size = 4096/)

// No computed values: the conservative defaults.
await sync([...models, { id: "m2", file: "/models/m2.gguf" }])
text = readFileSync(FILE, "utf8")
assert.match(text, /\[m2\][\s\S]*ctx-size = 32768/)

// A value set to undefined removes that default (e.g. no gpu-layers when
// running on CPU), without touching anything else.
await sync([...models, { id: "m3", file: "/models/m3.gguf" }], () => ({
  "gpu-layers": undefined,
  device: "none",
}))
text = readFileSync(FILE, "utf8")
const m3 = text.split("[m3]")[1]
assert.match(m3, /device = none/)
assert.doesNotMatch(m3, /gpu-layers/)

const per = await settings()
assert.equal(per.m1.context, 16384)
assert.equal(per.m1.output, 2048, "the request output cap is read back")
assert.equal(per.m2.context, 32768)
assert.equal(per.m2.output, 0, "no n-predict means no cap of our own")

// Idempotent: with no new models and no changes, the file is not rewritten.
// The panel calls this every two seconds.
const before = statSync(FILE).mtimeMs
await new Promise((resolve) => setTimeout(resolve, 50))
await sync([...models, { id: "m2", file: "/models/m2.gguf" }, { id: "m3", file: "/models/m3.gguf" }])
assert.equal(statSync(FILE).mtimeMs, before)

console.log("ok: models.ini seeds ctx-size once and never rewrites it")
