import { execFile } from "child_process"
import type { GpuStat } from "../../shared/types.ts"

/** Android/Termux has no nvidia-smi; never spawn it on a poll tick. */
export const HARDWARE_DISABLED = process.platform === "android" || !!process.env["TERMUX_VERSION"]

const QUERY = "index,memory.used,memory.total,utilization.gpu"
const TIMEOUT = 2_000

let available = true

function run(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      [`--query-gpu=${QUERY}`, "--format=csv,noheader,nounits"],
      { timeout: TIMEOUT },
      (error, stdout) => {
        if (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") available = false
          return resolve(undefined)
        }
        resolve(stdout)
      },
    )
  })
}

export async function gpus(): Promise<GpuStat[]> {
  if (HARDWARE_DISABLED || !available) return []
  const output = await run()
  if (!output) return []
  const stats: GpuStat[] = []
  for (const line of output.trim().split("\n")) {
    const parts = line.split(",").map((value) => Number.parseInt(value.trim(), 10))
    if (parts.length < 3 || parts.some((value, index) => index < 3 && !Number.isFinite(value))) continue
    stats.push({
      index: parts[0],
      usedMiB: parts[1],
      totalMiB: parts[2],
      utilization: Number.isFinite(parts[3]) ? parts[3] : undefined,
    })
  }
  return stats
}
