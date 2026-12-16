import fs from "fs/promises"

/**
 * Memory the process can actually use.
 *
 * /proc/meminfo's MemAvailable is the right number for the machine, but on
 * Android (and in containers) the process usually lives inside a cgroup whose
 * limit is far below the machine's RAM. Reading only meminfo would let a
 * context budget assume memory that LMKD will never hand over, and the server
 * gets killed mid-load. So the cgroup limit, when there is one, wins.
 */

const MIB = 1024 * 1024
/** cgroup v1 reports "unlimited" as a huge page-rounded number. */
const V1_UNLIMITED = 9_000_000_000_000_000_000

export type MemorySources = {
  meminfo?: string
  cgroup?: string
  cgroupRoot?: string
}

async function text(file: string): Promise<string | undefined> {
  return fs.readFile(file, "utf8").catch(() => undefined)
}

/** MiB available to this process, or undefined when meminfo is unreadable. */
export async function availableMiB(sources: MemorySources = {}): Promise<number | undefined> {
  const meminfoPath = sources.meminfo ?? "/proc/meminfo"
  const cgroupPath = sources.cgroup ?? "/proc/self/cgroup"
  const cgroupRoot = (sources.cgroupRoot ?? "/sys/fs/cgroup").replace(/\/+$/, "")

  const meminfo = await text(meminfoPath)
  if (!meminfo) return undefined
  const match = meminfo.match(/^MemAvailable:\s+(\d+) kB/m)
  if (!match) return undefined
  let available = Math.floor(Number.parseInt(match[1]!, 10) / 1024)

  const groups = await text(cgroupPath)
  if (!groups) return available

  let remaining: number | undefined
  for (const line of groups.split("\n")) {
    const [hierarchy, controllers, dir] = line.split(":")
    if (!dir) continue

    const bases: string[] = []
    if (hierarchy === "0") {
      // cgroup v2: a single unified hierarchy, path is the cgroup's own
      bases.push(`${cgroupRoot}${dir}`, cgroupRoot)
    } else if ((controllers ?? "").split(",").includes("memory")) {
      // cgroup v1: the memory controller lives in its own mount
      bases.push(`${cgroupRoot}/memory${dir}`, `${cgroupRoot}${dir}`)
    }
    if (bases.length === 0) continue

    const v2 = hierarchy === "0"
    for (const base of bases) {
      const limit = await text(`${base}/${v2 ? "memory.max" : "memory.limit_in_bytes"}`)
      const current = await text(`${base}/${v2 ? "memory.current" : "memory.usage_in_bytes"}`)
      if (limit === undefined || current === undefined) continue
      const max = limit.trim()
      const used = current.trim()
      if (!/^\d+$/.test(max) || !/^\d+$/.test(used)) continue
      const limitBytes = Number(max)
      if (v2 ? false : limitBytes >= V1_UNLIMITED) continue
      remaining = Math.max(0, Math.floor((limitBytes - Number(used)) / MIB))
      break
    }
    if (remaining !== undefined) break
  }

  if (remaining !== undefined && remaining < available) available = remaining
  return available
}
