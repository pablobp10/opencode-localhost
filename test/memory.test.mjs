import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"

await build({
  entryPoints: ["test/memory-entry.ts"],
  outfile: "test/memory-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})

const { availableMiB } = await import("./memory-bundle.mjs")

const dir = mkdtempSync(path.join(tmpdir(), "memory-"))
function file(name, content) {
  const target = path.join(dir, name)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content)
  return target
}
const meminfo = (mib) => file(`meminfo-${mib}`, `MemTotal:       ${mib * 2} kB\nMemAvailable:   ${mib * 1024} kB\n`)
const MiB = 1024 * 1024

// No cgroup limit: plain MemAvailable.
assert.equal(await availableMiB({ meminfo: meminfo(2048), cgroup: file("none", ""), cgroupRoot: dir }), 2048)

// cgroup v2 caps what the process can actually use: (1500 - 50) MiB.
const v2 = file("cg-v2/self", "0::/session\n")
file("cg-v2/root/session/memory.max", String(1500 * MiB))
file("cg-v2/root/session/memory.current", String(50 * MiB))
assert.equal(await availableMiB({ meminfo: meminfo(4096), cgroup: v2, cgroupRoot: path.join(dir, "cg-v2/root") }), 1450)

// "max" is unlimited; a limit above MemAvailable changes nothing.
file("cg-v2/root/unlimited/memory.max", "max")
file("cg-v2/root/unlimited/memory.current", "0")
const unlimited = file("cg-v2/unlimited", "0::/unlimited\n")
assert.equal(await availableMiB({ meminfo: meminfo(2048), cgroup: unlimited, cgroupRoot: path.join(dir, "cg-v2/root") }), 2048)
file("cg-v2/root/wide/memory.max", String(8192 * MiB))
file("cg-v2/root/wide/memory.current", "0")
const wide = file("cg-v2/wide", "0::/wide\n")
assert.equal(await availableMiB({ meminfo: meminfo(2048), cgroup: wide, cgroupRoot: path.join(dir, "cg-v2/root") }), 2048)

// cgroup v1 carries the memory controller in its controller list.
const v1 = file("cg-v1/self", "5:cpu,cpuacct:/app\n4:memory:/app\n0::/app\n")
file("cg-v1/root/memory/app/memory.limit_in_bytes", String(1024 * MiB))
file("cg-v1/root/memory/app/memory.usage_in_bytes", String(24 * MiB))
assert.equal(await availableMiB({ meminfo: meminfo(4096), cgroup: v1, cgroupRoot: path.join(dir, "cg-v1/root") }), 1000)

// No meminfo: nothing to report.
assert.equal(await availableMiB({ meminfo: path.join(dir, "missing"), cgroup: v2, cgroupRoot: dir }), undefined)

console.log("ok: available memory respects cgroups")
