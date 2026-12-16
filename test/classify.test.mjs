import assert from "node:assert/strict"
import { build } from "esbuild"

await build({
  entryPoints: ["test/classify-entry.ts"],
  outfile: "test/classify-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { FAMILIES, familyOf, isChatModel, samplingFor } = await import("./classify-bundle.mjs")

const meta = (arch, sampling = {}) => ({
  arch,
  layers: 32,
  ctxTrain: 4096,
  embedding: 2048,
  heads: 16,
  kvHeads: 4,
  keyLength: 64,
  valueLength: 64,
  kvLayers: 8,
  recurrentLayers: 0,
  recurrentBytes: 0,
  experts: 0,
  expertsUsed: 0,
  sampling,
  hasChatTemplate: true,
  tools: true,
  thinking: false,
})

// Diffusion models, encoders and VAEs share the models directory but are not
// chat models: llama-server cannot serve them.
assert.equal(isChatModel(meta("sdxl")), false)
assert.equal(isChatModel(meta("flux")), false)
assert.equal(isChatModel(meta("clip")), false)
assert.equal(isChatModel(meta("qwen35")), true)
assert.equal(isChatModel(meta("")), true, "unknown architectures are kept, not hidden")

// Family fallback samplers, matched by substring like the reference script.
assert.equal(familyOf("qwen35"), "qwen3")
assert.equal(familyOf("gemma4"), "gemma4")
assert.equal(familyOf("lfm3"), "lfm3", "the most specific family wins")
assert.equal(familyOf("granite"), undefined)

// The model's own general.sampling.* wins over any family default.
assert.deepEqual(samplingFor(meta("qwen35", { temp: 0.6, top_k: 40 })), { temp: 0.6, "top-k": 40 })
// GGUF numbers are float32: round them instead of writing 0.949999988 into the preset.
assert.deepEqual(samplingFor(meta("granite", { top_p: 0.949999988079071 })), { "top-p": 0.95 })
assert.deepEqual(samplingFor(meta("qwen35")), FAMILIES.qwen3)
assert.deepEqual(samplingFor(meta("granite")), {})
// Unknown sampling keys are ignored rather than passed to llama-server.
assert.deepEqual(samplingFor(meta("granite", { xtc_probability: 0.5 })), {})

console.log("ok: architectures are classified and samplers chosen")
