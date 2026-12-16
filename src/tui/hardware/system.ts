import fs from "fs/promises"
import os from "os"
import path from "path"
import { stateDir } from "../../shared/paths.ts"
import type { SystemStat } from "../../shared/types.ts"

const MIB = 1024 * 1024

type CpuSample = { idle: number; total: number }

let previous: CpuSample | undefined

async function meminfo(): Promise<SystemStat | undefined> {
  const text = await fs.readFile("/proc/meminfo", "utf8").catch(() => undefined)
  if (!text) {
    const total = os.totalmem() / MIB
    const used = (os.totalmem() - os.freemem()) / MIB
    return { usedMiB: Math.round(used), totalMiB: Math.round(total) }
  }
  const read = (key: string) => {
    const match = text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, "m"))
    return match ? Number.parseInt(match[1], 10) / 1024 : undefined
  }
  const total = read("MemTotal")
  const availableKiB = read("MemAvailable")
  if (total === undefined || availableKiB === undefined) return undefined
  const swapTotal = read("SwapTotal")
  const swapFree = read("SwapFree")
  return {
    usedMiB: Math.round(total - availableKiB),
    totalMiB: Math.round(total),
    // Android keeps its swap in zram: a nonzero total is the norm there, and
    // the used part is the signal that the device is tight on memory.
    ...(swapTotal && swapTotal > 0
      ? { swapUsedMiB: Math.round(swapTotal - (swapFree ?? 0)), swapTotalMiB: Math.round(swapTotal) }
      : {}),
  }
}

/**
 * Resident memory of the engine process, in MiB.
 *
 * The pidfile is ours (written when the plugin starts the server), but a pid
 * can be recycled, so the cmdline is checked before trusting /proc/<pid>.
 */
export async function serverRss(backend: string): Promise<number | undefined> {
  const pidText = await fs.readFile(path.join(stateDir(backend), "server.pid"), "utf8").catch(() => undefined)
  const pid = Number.parseInt((pidText ?? "").trim(), 10)
  if (!Number.isFinite(pid) || pid <= 0) return undefined
  const cmdline = await fs.readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => undefined)
  if (!cmdline?.includes("llama-server")) return undefined
  const status = await fs.readFile(`/proc/${pid}/status`, "utf8").catch(() => undefined)
  const rss = status?.match(/^VmRSS:\s+(\d+) kB/m)?.[1]
  return rss ? Math.round(Number.parseInt(rss, 10) / 1024) : undefined
}

async function cpuUtilisation(): Promise<number | undefined> {
  const text = await fs.readFile("/proc/stat", "utf8").catch(() => undefined)
  let sample: CpuSample | undefined
  if (text) {
    const line = text.split("\n")[0]
    const values = line.split(/\s+/).slice(1).map(Number).filter(Number.isFinite)
    if (values.length >= 5) {
      const total = values.reduce((sum, value) => sum + value, 0)
      sample = { idle: values[3] + (values[4] ?? 0), total }
    }
  }
  if (!sample) {
    const load = os.loadavg()[0]
    const cores = os.cpus().length || 1
    return Math.min(100, Math.round((load / cores) * 100))
  }
  const last = previous
  previous = sample
  if (!last) return undefined
  const totalDelta = sample.total - last.total
  const idleDelta = sample.idle - last.idle
  if (totalDelta <= 0) return undefined
  return Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)))
}

let previousIo: { at: number; pin: number; pout: number } | undefined
let cachedPageSize: number | undefined

/** AT_PAGESZ from the aux vector: vmstat counts pages, and pages are not always 4 KiB. */
async function pageSize(): Promise<number> {
  if (cachedPageSize) return cachedPageSize
  const auxv = await fs.readFile("/proc/self/auxv").catch(() => undefined)
  if (auxv) {
    for (let i = 0; i + 16 <= auxv.length; i += 16) {
      const type = Number(auxv.readBigUInt64LE(i))
      const value = Number(auxv.readBigUInt64LE(i + 8))
      if (type === 0) break
      if (type === 6 && value > 0) return (cachedPageSize = value)
    }
  }
  return (cachedPageSize = 4096)
}

/** MiB/s in and out of swap, from the deltas of /proc/vmstat between polls. */
async function swapIo(): Promise<{ inMiB: number; outMiB: number } | undefined> {
  const text = await fs.readFile("/proc/vmstat", "utf8").catch(() => undefined)
  if (!text) return undefined
  const read = (key: string) => Number.parseInt(text.match(new RegExp(`^${key} (\\d+)$`, "m"))?.[1] ?? "", 10)
  const pin = read("pswpin")
  const pout = read("pswpout")
  if (!Number.isFinite(pin) || !Number.isFinite(pout)) return undefined
  const now = Date.now()
  const last = previousIo
  previousIo = { at: now, pin, pout }
  if (!last) return undefined
  const seconds = (now - last.at) / 1000
  if (seconds <= 0) return undefined
  const mib = (await pageSize()) / MIB
  return {
    inMiB: (Math.max(0, pin - last.pin) * mib) / seconds,
    outMiB: (Math.max(0, pout - last.pout) * mib) / seconds,
  }
}

export async function system(): Promise<SystemStat | undefined> {
  // /proc/meminfo and /proc/stat work on Bionic/Termux too.
  const memory = await meminfo()
  if (!memory) return undefined
  const io = await swapIo()
  return {
    ...memory,
    utilization: await cpuUtilisation(),
    ...(memory.swapTotalMiB && io ? { swapInMiBs: io.inMiB, swapOutMiBs: io.outMiB } : {}),
  }
}
