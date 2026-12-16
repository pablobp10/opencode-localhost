import type { GgufMeta } from "./gguf.ts"

/**
 * What a GGUF actually is, and how it wants to be sampled.
 *
 * The models directory is shared with image models, encoders and VAEs, which
 * llama-server cannot serve; and a GGUF carries the author's sampler advice in
 * general.sampling.*, while most models carry none and need a per-family
 * fallback. Both answers come from metadata already being read, so there is no
 * second pass over the file.
 */

/** Architectures llama-server cannot chat with (diffusion, encoders, VAEs). */
const NON_CHAT = ["sd1", "sd2", "sd3", "sdxl", "flux", "t5", "clip", "vae", "taesd", "stable-diffusion", "whisper", "bert"]

export function isChatModel(meta: GgufMeta): boolean {
  const arch = meta.arch.toLowerCase()
  // An unknown architecture is kept: hiding a model because its metadata is
  // unusual is worse than letting the server say it cannot load it.
  if (!arch) return true
  return !NON_CHAT.some((bad) => arch.startsWith(bad))
}

/**
 * Fallback samplers per architecture family, used when the GGUF brings none.
 * Values are llama.cpp preset keys, not OpenAI wire names. Ported from the
 * families the reference setup ships.
 */
export const FAMILIES: Record<string, Record<string, number>> = {
  qwen3: { temp: 0.7, "top-p": 0.8, "top-k": 20, "presence-penalty": 1.5 },
  gemma4: { temp: 1.0, "top-p": 0.95, "top-k": 64 },
  lfm2: { temp: 0.2, "top-k": 80, "repeat-penalty": 1.05 },
  smollm3: { temp: 0.6, "top-p": 0.95 },
  lfm3: { temp: 0.2, "top-k": 80, "repeat-penalty": 1.05 },
}

/** Longest matching family name, so lfm3 wins over a lfm2 prefix. */
export function familyOf(arch: string): string | undefined {
  const lower = arch.toLowerCase()
  return Object.keys(FAMILIES)
    .sort((a, b) => b.length - a.length)
    .find((name) => lower.includes(name))
}

/** general.sampling.* suffix -> llama.cpp preset key. */
const SAMPLING_WIRE: Record<string, string> = {
  temp: "temp",
  top_k: "top-k",
  top_p: "top-p",
  min_p: "min-p",
  repeat_penalty: "repeat-penalty",
  repeat_last_n: "repeat-last-n",
  presence_penalty: "presence-penalty",
  frequency_penalty: "frequency-penalty",
}

/** Samplers for a model: its own metadata, else its family's defaults. */
export function samplingFor(meta: GgufMeta): Record<string, number> {
  const own: Record<string, number> = {}
  for (const [key, value] of Object.entries(meta.sampling)) {
    const preset = SAMPLING_WIRE[key]
    // GGUF stores float32: 0.95 arrives as 0.949999988. Three decimals is more
    // than any sampler uses and keeps the preset readable.
    if (preset && Number.isFinite(value)) own[preset] = Math.round(value * 1000) / 1000
  }
  if (Object.keys(own).length > 0) return own
  const family = familyOf(meta.arch)
  return family ? { ...FAMILIES[family]! } : {}
}
