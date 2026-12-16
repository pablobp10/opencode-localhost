import assert from "node:assert/strict"
import { build } from "esbuild"

await build({
  entryPoints: ["test/limits-entry.ts"],
  outfile: "test/limits-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})

const { budgetContext, kvBytesForElements, kvBytesPerToken } = await import("./limits-bundle.mjs")

const MiB = 1024 * 1024

// KV cache accounting: q8_0 is 34 bytes per 32 elements, rounded up per block.
assert.equal(kvBytesForElements(32, "q8_0"), 34)
assert.equal(kvBytesForElements(2048, "q8_0"), 2176)
assert.equal(kvBytesForElements(2048, "f16"), 4096)
assert.equal(kvBytesForElements(100, "q4_0"), Math.ceil((100 * 18) / 32))

const meta = {
  arch: "qwen35",
  layers: 32,
  ctxTrain: 262144,
  embedding: 2048,
  heads: 16,
  kvHeads: 4,
  keyLength: 64,
  valueLength: 64,
  kvLayers: 8,
  recurrentLayers: 24,
  recurrentBytes: 0,
  experts: 0,
  expertsUsed: 0,
  sampling: {},
  hasChatTemplate: true,
}

// 8 layers * 4 KV heads * 64 dims = 2048 elements per side
assert.equal(kvBytesPerToken(meta, "q8_0", "q8_0"), 2 * 2176)
assert.equal(kvBytesPerToken(meta, "f16", "f16"), 2 * 4096)

const base = {
  meta,
  fileBytes: 300 * MiB,
  platform: "android",
  kType: "q8_0",
  vType: "q8_0",
}

// Plenty of memory: the model's own trained window is the ceiling.
assert.equal(budgetContext({ ...base, availableMiB: 8192, ctxCap: 0 }).ctx, 262144)

// Tight but usable: context is what the budget allows, rounded down to 1024.
// budget = 1024 - 300 - 256 - 64 = 404 MiB -> 404*1048576/4352 = 97341 tokens
const mid = budgetContext({ ...base, availableMiB: 1024 })
assert.equal(mid.budgetMiB, 404)
assert.equal(mid.ctx, 97280)
assert.equal(mid.output, 2048, "output is capped for a single-slot router")
assert.equal(mid.weightsMiB, 300, "the weights are the mmap'd file size")

// A policy cap wins over the trained window.
assert.equal(budgetContext({ ...base, availableMiB: 8192, ctxCap: 32768 }).ctx, 32768)

// Does not fit: fall back to the minimum, not to zero.
const tight = budgetContext({ ...base, availableMiB: 400 })
assert.ok(tight.budgetMiB < 0)
assert.equal(tight.ctx, 8192)

// The minimum is configurable: a smaller model can run with less.
assert.equal(budgetContext({ ...base, availableMiB: 400, ctxMin: 4096 }).ctx, 4096)

// Recurrent state is real memory and is subtracted from the budget.
const hybrid = budgetContext({ ...base, availableMiB: 1024, meta: { ...meta, recurrentBytes: 50 * MiB } })
assert.equal(hybrid.budgetMiB, 404 - 60, "recurrent bytes plus a 20% margin")

// Unknown memory still yields a safe, small window rather than the trained max.
assert.equal(budgetContext({ ...base, availableMiB: undefined }).ctx, 8192)

// Desktop reserves are larger than Android's.
const desktop = budgetContext({ ...base, platform: "other", availableMiB: 4096 })
assert.equal(desktop.budgetMiB, 4096 - 300 - 2048 - 768)

// Explicit output budget.
assert.equal(budgetContext({ ...base, availableMiB: 1024, outputTokens: 1234 }).output, 1234)

console.log("ok: context is budgeted from memory and KV size")
