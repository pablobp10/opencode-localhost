import assert from "node:assert/strict"
import { build } from "esbuild"

await build({
  entryPoints: ["test/preset-entry.ts"],
  outfile: "test/preset-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})

const { presetValues } = await import("./preset-bundle.mjs")

const limits = { ctx: 16384, output: 2048, budgetMiB: 800 }
const android = { android: true, cores: 8 }

// Termux defaults to CPU: the Vulkan backend reserves the whole model in shared
// memory on activation and measured slower, so the GPU is opt-in.
const cpu = presetValues(limits, { ...android, hasFit: true })
assert.equal(cpu["ctx-size"], 16384)
assert.equal(cpu["n-predict"], 2048)
assert.equal(cpu.threads, 4, "little cores drag the rest; 4 threads leave CPU for opencode")
assert.equal(cpu.device, "none")
assert.equal(cpu["gpu-layers"], undefined)
assert.equal(cpu.fit, undefined, "no GPU fit pass when running on CPU")
assert.equal(cpu["batch-size"], 256)
assert.equal(cpu["ubatch-size"], 128)
assert.equal(cpu["cache-reuse"], 512)

// Fewer cores than the cap: use what there is.
assert.equal(presetValues(limits, { ...android, cores: 2, hasFit: false }).threads, 2)

// GPU opt-in, with a --fit-capable binary: let llama.cpp decide layers.
const gpuFit = presetValues(limits, { ...android, device: "auto", hasFit: true })
assert.equal(gpuFit.device, undefined, "auto means no device line")
assert.equal(gpuFit["gpu-layers"], undefined)
assert.equal(gpuFit.fit, "on")
assert.equal(gpuFit["fit-target"], 512)

// GPU opt-in without --fit: explicit layers.
assert.equal(presetValues(limits, { ...android, device: "auto", hasFit: false })["gpu-layers"], 99)

// An explicit device is written as given.
assert.equal(presetValues(limits, { ...android, device: "Vulkan0", hasFit: true }).device, "Vulkan0")

// Desktop: llama.cpp's own defaults for threads and device; GPU layers stay.
const desktop = presetValues(limits, { android: false, cores: 16, hasFit: false })
assert.equal(desktop.threads, undefined)
assert.equal(desktop.device, undefined)
assert.equal(desktop["gpu-layers"], 99)

// MoE: when the weights do not fit, keep a proportional slice of the expert
// layers on CPU rather than failing to load.
const moe = { layers: 32, experts: 64, used: 8 }
assert.equal(presetValues({ ...limits, budgetMiB: 100 }, { ...android, device: "auto", hasFit: true, moe })["n-cpu-moe"], undefined)
assert.equal(presetValues({ ...limits, budgetMiB: -250, weightsMiB: 1000 }, { ...android, device: "auto", hasFit: true, moe })["n-cpu-moe"], 8)
assert.equal(presetValues({ ...limits, budgetMiB: -5000, weightsMiB: 1000 }, { ...android, device: "auto", hasFit: true, moe })["n-cpu-moe"], 32)
// CPU-only: no point moving experts off a GPU that is not being used.
assert.equal(presetValues({ ...limits, budgetMiB: -250, weightsMiB: 1000 }, { ...android, hasFit: false, moe })["n-cpu-moe"], undefined)

// A draft model is passed through for speculative decoding.
const draftOnly = presetValues(limits, { ...android, hasFit: false, draft: "/m/draft.gguf" })
assert.equal(draftOnly["model-draft"], "/m/draft.gguf")
assert.equal(draftOnly["spec-draft-n-max"], undefined, "the backend's tuned default stands")
assert.equal(presetValues(limits, { ...android, hasFit: false, draft: "/m/draft.gguf", draftMax: 4 })["spec-draft-n-max"], 4)
assert.equal(presetValues(limits, { ...android, hasFit: false, draft: "/m/draft.gguf", draftMin: 2 })["spec-draft-n-min"], 2)

// Hybrid KV in f16 is an opt-in, and the preset must match what was budgeted.
assert.equal(presetValues(limits, { ...android, hasFit: false, kvTypes: { k: "f16", v: "f16" } })["cache-type-k"], "f16")

// A thinking model can be asked to keep thinking off, only when its template
// has the switch.
assert.equal(
  presetValues(limits, { ...android, hasFit: false, thinkingOff: true })["chat-template-kwargs"],
  '{"enable_thinking":false}',
)

// The host prompt cache defaults to 8 GiB in llama.cpp: a phone needs less.
assert.equal(presetValues(limits, { ...android, hasFit: false, cacheRamMiB: 512 })["cache-ram"], 512)
assert.equal(presetValues(limits, { ...android, hasFit: false })["cache-ram"], undefined)

// A single-slot router: one request at a time.
assert.equal(presetValues(limits, { ...android, hasFit: false }).parallel, 1)

// A model's own chat template is passed through.
assert.equal(presetValues(limits, { ...android, hasFit: false, template: "/t/x.jinja" })["chat-template-file"], "/t/x.jinja")

console.log("ok: preset flags follow the platform and the budget")
