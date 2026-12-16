import type { Limits } from "./limits.ts"
import type { PresetValues } from "./models-ini.ts"

/**
 * The per-model flags a preset starts with.
 *
 * Pure on purpose: the platform policy (Android runs CPU by default, GPU is
 * opt-in), the memory budget and the binary's own capabilities go in, a map of
 * llama-server flags comes out. Deciding this by hand per model is how a phone
 * ends up trying to fit 30 layers on a GPU that shares its RAM.
 */

export type PresetOptions = {
  android: boolean
  /** Logical cores, from os.cpus(). */
  cores: number
  /** LLAMA_DEVICE: "none" (CPU), "auto", or an explicit device like Vulkan0. */
  device?: string
  /** Whether the llama-server binary understands --fit. */
  hasFit: boolean
  fitTargetMiB?: number
  /** A jinja template that belongs to this model, if one was found. */
  template?: string
  /** MoE shape, when the model declares one. */
  moe?: { layers: number; experts: number; used: number }
  /** A draft model for speculative decoding, paired at discovery. */
  draft?: string
  /** Draft tokens per step; the backend's default is desktop-sized. */
  draftMax?: number
  /** Draft knobs, written only when set. */
  draftMin?: number
  draftPMin?: number
  /** KV cache types the budget was computed with. */
  kvTypes?: { k: string; v: string }
  /** Ask the template to keep thinking off (only when it has the switch). */
  thinkingOff?: boolean
  /** MiB of host prompt cache; llama.cpp defaults to 8192, desktop-sized. */
  cacheRamMiB?: number
  /** Token budget for thinking; -1 unrestricted, 0 ends it immediately. */
  reasoningBudget?: number
}

export function presetValues(limits: Limits, options: PresetOptions): PresetValues {
  const values: PresetValues = {
    "ctx-size": limits.ctx,
    "n-predict": limits.output,
    "batch-size": 256,
    "ubatch-size": 128,
    "cache-reuse": 512,
    // One slot: the router swaps models rather than serving in parallel, and
    // a second slot would halve the KV each one gets.
    parallel: 1,
  }
  if (options.kvTypes) {
    values["cache-type-k"] = options.kvTypes.k
    values["cache-type-v"] = options.kvTypes.v
  }

  if (options.android) {
    // Little cores drag the rest: 4 threads matched or beat 5+ with the agent
    // running, and leave CPU for opencode itself.
    values["threads"] = Math.min(4, options.cores || 4)
  }

  const requested = options.device ?? ""
  // Android defaults to CPU; elsewhere llama.cpp's own GPU default stands.
  const gpu = requested ? requested !== "none" : !options.android
  if (!gpu) {
    values["gpu-layers"] = undefined
    if (options.android) values["device"] = "none"
  } else {
    // "auto" is llama.cpp's own default: write nothing.
    if (requested && requested !== "auto") values["device"] = requested
    if (options.hasFit) {
      values["fit"] = "on"
      values["fit-target"] = options.fitTargetMiB ?? 512
      values["gpu-layers"] = undefined
    } else {
      values["gpu-layers"] = 99
    }
  }

  // A mixture-of-experts model that does not fit: keep a proportional slice of
  // the expert tensors on the CPU instead of failing the load. Experts are most
  // of the weights, so overshoot/weights is the share that must move, and
  // layers are roughly uniform. Only meaningful when a GPU is actually used.
  if (gpu && options.moe && options.moe.experts > 0 && limits.budgetMiB < 0) {
    const overshoot = -limits.budgetMiB
    const weights = Math.max(1, limits.weightsMiB ?? 0)
    const layers = Math.max(1, options.moe.layers)
    const keep = Math.min(layers, Math.ceil((layers * overshoot) / weights))
    if (keep > 0) values["n-cpu-moe"] = keep
  }

  if (options.draft) {
    values["model-draft"] = options.draft
    // Renamed upstream: draft-max/min are gone, spec-draft-n-max/min are what
    // this binary reads. Only written when asked for, so its tuned defaults
    // (3 tokens) stand.
    if (options.draftMax !== undefined) values["spec-draft-n-max"] = options.draftMax
    if (options.draftMin !== undefined) values["spec-draft-n-min"] = options.draftMin
    if (options.draftPMin !== undefined) values["spec-draft-p-min"] = options.draftPMin
  }

  if (options.thinkingOff) values["chat-template-kwargs"] = '{"enable_thinking":false}'
  if (options.cacheRamMiB !== undefined) values["cache-ram"] = options.cacheRamMiB
  if (options.reasoningBudget !== undefined) values["reasoning-budget"] = options.reasoningBudget

  if (options.template) values["chat-template-file"] = options.template
  return values
}
