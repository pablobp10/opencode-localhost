/**
 * Per-model device choice, from measurements rather than guesswork.
 *
 * Whether a given model is faster on the phone's GPU or its CPU is not
 * predictable from its size: the Vulkan backend can reserve the whole model in
 * shared memory and lose to the CPU, while another model wins on the GPU. A
 * benchmark writes its verdicts to device_policy.json and this reads them, so
 * the preset follows measured results and the default stays conservative.
 */

export type DevicePolicy = {
  by_model?: Record<string, string>
  by_arch?: Record<string, string>
}

export function policyDevice(policy: DevicePolicy | undefined, id: string, arch: string): "cpu" | "gpu" | undefined {
  if (!policy) return undefined
  const verdict = policy.by_model?.[id] ?? policy.by_arch?.[arch]
  return verdict === "cpu" || verdict === "gpu" ? verdict : undefined
}
