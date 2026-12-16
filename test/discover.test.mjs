import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"

await build({
  entryPoints: ["test/discover-entry.ts"],
  outfile: "test/discover-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { scan } = await import("./discover-bundle.mjs")

const dir = mkdtempSync(path.join(tmpdir(), "discover-"))
function touch(relative) {
  const file = path.join(dir, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, "")
}

// A draft head is named after its target: it must not become a model of its own,
// and the target must carry it so the preset can enable speculative decoding.
touch("models/Qwen3.8-27B-Q4_K_M.gguf")
touch("models/Qwen3.8-27B-DFlash2-Q8_0.gguf")
touch("models/Granite-4.2-3B-Q4_K_M.gguf")

const models = await scan(path.join(dir, "models"))
assert.equal(models.length, 2, "drafts are not standalone models")
const qwen = models.find((model) => model.id.includes("Qwen"))
assert.ok(qwen.draft?.endsWith("Qwen3.8-27B-DFlash2-Q8_0.gguf"), "the target owns its draft")
assert.equal(models.find((model) => model.id.includes("Granite")).draft, undefined, "no draft, no pairing")

// Ambiguous: two targets share the draft's prefix, so pair with neither.
touch("amb/A-Model-7B-Q4.gguf")
touch("amb/A-Model-7B-A3B-Q4.gguf")
touch("amb/A-Model-7B-DFlash.gguf")
for (const model of await scan(path.join(dir, "amb"))) assert.equal(model.draft, undefined)

// Unrelated draft names are ignored.
touch("odd/Qwen3.5-4B-Q4.gguf")
touch("odd/llama-draft.gguf")
assert.equal((await scan(path.join(dir, "odd"))).find((model) => model.id.includes("Qwen")).draft, undefined)

// A projector may live in a sibling mmproj/ directory; pair it by name prefix.
touch("vis/Qwen3.8-27B-Q4_K_M.gguf")
touch("vis/Qwen3.5-4B-Q4_K_M.gguf")
touch("vis/mmproj/Qwen3.8-27B.mmproj-f16.gguf")
touch("vis/mmproj/Qwen3.5-4B.mmproj-f16.gguf")
const vis = await scan(path.join(dir, "vis"))
assert.ok(vis.find((model) => model.id.includes("Qwen3.8-27B")).mmproj?.endsWith("Qwen3.8-27B.mmproj-f16.gguf"))
assert.ok(vis.find((model) => model.id.includes("Qwen3.5-4B")).mmproj?.endsWith("Qwen3.5-4B.mmproj-f16.gguf"))
assert.equal(vis.length, 2, "projectors are never models")

console.log("ok: drafts pair with their target and never become models")
