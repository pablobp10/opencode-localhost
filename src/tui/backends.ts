import { create as llamacpp } from "../server/llamacpp/index.ts"
import { create as mlx } from "../server/mlx/index.ts"
import { create as openvino } from "../server/openvino/index.ts"
import { create as exl3 } from "../server/exl3/index.ts"
import { create as vllm } from "../server/vllm/index.ts"
import { create as comfyui } from "../server/comfyui/index.ts"
import { create as strata } from "../server/strata/index.ts"
import * as LlamacppIni from "../server/llamacpp/server-ini.ts"
import * as OpenvinoIni from "../server/openvino/server-ini.ts"
import * as Exl3Ini from "../server/exl3/server-ini.ts"
import * as VllmIni from "../server/vllm/server-ini.ts"
import * as MlxIni from "../server/mlx/server-ini.ts"
import * as ComfyuiIni from "../server/comfyui/server-ini.ts"
import * as StrataIni from "../server/strata/server-ini.ts"
import type { Backend } from "../server/backend.ts"
import { BACKENDS as SPECS, supported, type BackendSpec } from "../shared/backends.ts"

/**
 * Every engine stays here on every platform. Availability is a separate,
 * derived guard so the setup screen can still explain why a row is disabled.
 */
export const BACKENDS: Backend[] = [llamacpp(), mlx(), openvino(), exl3(), vllm(), strata(), comfyui()]

/** Bionic/Termux: only llama.cpp is usable; the rest stay visible but inert. */
export const ANDROID = process.platform === "android" || !!process.env["TERMUX_VERSION"]

export function specById(id: string): BackendSpec | undefined {
  return SPECS.find((spec) => spec.id === id)
}

export function tuiSupported(spec: BackendSpec): boolean {
  return supported(spec) && (!ANDROID || spec.id === "llamacpp")
}

/** Engines the panel and the start/stop command actually operate on. */
export const ACTIVE_BACKENDS = BACKENDS.filter((backend) => {
  const spec = specById(backend.id)
  return spec ? tuiSupported(spec) : false
})

export function backendById(id: string): Backend | undefined {
  return BACKENDS.find((backend) => backend.id === id)
}

export type BackendConfig = {
  FILE: string
  load(): Promise<{ bin: string; modelsDir: string; modelsDirs?: string[]; remote: string; host: string; port: number }>
  update(key: "bin" | "models-dir" | "remote", value: string): Promise<void>
  looksRemote(input: string): boolean
}

export const CONFIGS: Record<string, BackendConfig> = {
  llamacpp: LlamacppIni,
  mlx: MlxIni,
  openvino: OpenvinoIni,
  exl3: Exl3Ini,
  vllm: VllmIni,
  strata: StrataIni,
  comfyui: ComfyuiIni,
}

export function configById(id: string): BackendConfig | undefined {
  return CONFIGS[id]
}
