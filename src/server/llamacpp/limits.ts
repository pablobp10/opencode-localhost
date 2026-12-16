import type { GgufMeta } from "./gguf.ts"

/**
 * How much context a model can actually be given on this machine.
 *
 * The context window is the single most consequential setting: too large and
 * llama-server is killed by the OS while loading, too small and long sessions
 * compact early for no reason. It is not a taste question, it is arithmetic:
 * weights + KV cache per token + recurrent state must fit in what is free.
 * Everything here is derived from the GGUF and the memory actually available.
 */

const MIB = 1024 * 1024
const ROUND = 1024

/**
 * Bytes of a KV cache block for `elems` elements of a given quantisation.
 * Mirrors llama.cpp's type sizes (block sizes included), rounded up.
 */
export function kvBytesForElements(elems: number, qtype: string): number {
  const sizes: Record<string, [number, number]> = {
    q4_0: [18, 32],
    q4_1: [20, 32],
    q4_k: [18, 32],
    q5_0: [22, 32],
    q5_1: [24, 32],
    q5_k: [22, 32],
    q6_k: [210, 256],
    q8_0: [34, 32],
    q8_1: [40, 32],
    f32: [4, 1],
  }
  const [num, den] = sizes[qtype.toLowerCase()] ?? [2, 1]
  return Math.ceil((elems * num) / den)
}

/** KV cache bytes per token, K and V together, for one model. */
export function kvBytesPerToken(
  meta: Pick<GgufMeta, "kvLayers" | "kvHeads" | "keyLength" | "valueLength">,
  kType: string,
  vType: string,
): number {
  const kElems = meta.kvLayers * meta.kvHeads * meta.keyLength
  const vElems = meta.kvLayers * meta.kvHeads * meta.valueLength
  return kvBytesForElements(kElems, kType) + kvBytesForElements(vElems, vType)
}

export type Budget = {
  meta: GgufMeta
  /** Size of the weights on disk: the mmap'd cost while loading. */
  fileBytes: number
  /** MemAvailable, already cgroup-capped. Undefined when unknown. */
  availableMiB?: number
  /** Free dedicated VRAM, when a GPU is in play. */
  vramMiB?: number
  /** Reserve for the rest of the system. Default: 256 MiB Android, 2 GiB otherwise. */
  reserveMiB?: number
  /** Reserve for the inference process itself. Default: 64 MiB Android, 768 otherwise. */
  inferReserveMiB?: number
  /** Headroom left on the GPU. Default 512 MiB. */
  fitMarginMiB?: number
  kType?: string
  vType?: string
  ctxMin?: number
  ctxMax?: number
  /** Hard policy cap; 0 or absent means no cap. */
  ctxCap?: number
  /** Fixed output allowance; otherwise ctx/4 clamped to 1024..8192. */
  outputTokens?: number
  /** Cap on the output allowance. Default 2048. */
  outputCap?: number
  platform?: "android" | "other"
}

export type Limits = {
  ctx: number
  output: number
  /** Memory left for KV after weights and reserves; negative means it does not fit. */
  budgetMiB: number
  /** Size of the weights in MiB, so callers can reason about what has to move. */
  weightsMiB: number
}

function isAndroid(platform: Budget["platform"]): boolean {
  if (platform) return platform === "android"
  return process.platform === "android" || !!process.env["TERMUX_VERSION"]
}

export function budgetContext(input: Budget): Limits {
  const android = isAndroid(input.platform)
  const ctxMin = input.ctxMin ?? 8192
  const ctxMax = input.ctxMax ?? 262144
  const ctxCap = input.ctxCap ?? 0
  const ctxUnknown = 8192
  const kType = input.kType ?? "q8_0"
  const vType = input.vType ?? "q8_0"

  const modelMiB = Math.ceil(input.fileBytes / MIB)
  const kv = kvBytesPerToken(input.meta, kType, vType)
  // Recurrent (SSM/DeltaNet) state is f32 and grows with the window only in
  // the hybrid reserve, not per token; add a 20% margin like llama.cpp's own
  // estimator does.
  const hybridMiB = Math.ceil((input.meta.recurrentBytes * 1.2) / MIB)

  let totalFree = 0
  let haveMemory = false
  let hostReserve = 0
  if (input.availableMiB !== undefined) {
    totalFree += input.availableMiB
    hostReserve = input.reserveMiB ?? (android ? 256 : 2048)
    if (android) {
      // Without a proportional floor the KV cache eats all free RAM and LMKD
      // kills llama-server. Scales with what is free, capped at 1 GiB.
      const adaptive = Math.min(1024, Math.floor(totalFree / 4))
      if (hostReserve < adaptive) hostReserve = adaptive
    }
    haveMemory = true
  }
  let gpuReserve = 0
  if (input.vramMiB !== undefined) {
    totalFree += input.vramMiB
    gpuReserve = input.fitMarginMiB ?? 512
    haveMemory = true
  }

  let ctx = input.meta.ctxTrain > 0 ? input.meta.ctxTrain : ctxMax
  let budgetMiB = 0
  if (haveMemory && kv > 0) {
    budgetMiB =
      totalFree -
      modelMiB -
      hostReserve -
      gpuReserve -
      (input.inferReserveMiB ?? (android ? 64 : 768)) -
      hybridMiB
    if (budgetMiB > 0) {
      const byMemory = Math.floor((budgetMiB * MIB) / kv)
      if (byMemory < ctx) ctx = byMemory
    } else {
      // Does not fit: still report the minimum so the caller can warn and the
      // server has a chance, rather than a zero-length window.
      ctx = ctxMin
    }
  } else {
    ctx = ctxUnknown
  }

  ctx = Math.floor(ctx / ROUND) * ROUND
  if (ctxCap > 0 && ctx > ctxCap) ctx = ctxCap
  if (ctx < ctxMin) ctx = ctxMin

  let output = input.outputTokens ?? Math.floor(ctx / 4)
  if (output < 1024) output = 1024
  if (output > 8192) output = 8192
  const outputCap = input.outputCap ?? 2048
  if (outputCap > 0 && output > outputCap) output = outputCap

  return { ctx, output, budgetMiB, weightsMiB: modelMiB }
}
