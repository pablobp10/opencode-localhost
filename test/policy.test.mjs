import assert from "node:assert/strict"
import { build } from "esbuild"

await build({
  entryPoints: ["test/policy-entry.ts"],
  outfile: "test/policy-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { policyDevice } = await import("./policy-bundle.mjs")

const policy = {
  by_model: { "Qwen3.8-27B:Q4_K_M": "gpu", "granite-4.2": "cpu" },
  by_arch: { qwen35: "cpu", lfm3: "gpu" },
}

// A per-model verdict beats the architecture's.
assert.equal(policyDevice(policy, "Qwen3.8-27B:Q4_K_M", "qwen35"), "gpu")
assert.equal(policyDevice(policy, "granite-4.2", "granite"), "cpu")
assert.equal(policyDevice(policy, "Qwen3.5-4B", "qwen35"), "cpu")
assert.equal(policyDevice(policy, "LFM3", "lfm3"), "gpu")

// Nothing known, no policy, or nonsense values: no opinion.
assert.equal(policyDevice(policy, "other", "other"), undefined)
assert.equal(policyDevice(undefined, "x", "y"), undefined)
assert.equal(policyDevice({ by_model: { x: "turbo" } }, "x", "y"), undefined)

console.log("ok: the device policy is read per model, then per architecture")
