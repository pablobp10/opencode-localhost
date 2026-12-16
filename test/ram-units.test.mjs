import assert from "node:assert/strict"
import { build } from "esbuild"

// The hardware rows print GiB, not MiB: the header says "ram GB" and carries
// the unit, so each cell is a bare number pair like "6.7/109.0".
await build({
  entryPoints: ["test/ram-entry.ts"],
  outfile: "test/ram-units-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  jsx: "automatic",
  jsxImportSource: "@opentui/solid",
  alias: { "@opentui/solid/jsx-runtime": "./test/jsx-runtime-stub.mjs" },
  logLevel: "silent",
})

const { memoryCell } = await import("./ram-units-bundle.mjs")

// 6895 MiB is 6.7 GiB, 111616 MiB is 109.0 GiB: these are the numbers a
// 8 GB phone and a big workstation actually report.
assert.equal(memoryCell(6895, 111616), "  6.7/109.0", "system RAM prints in GiB")
assert.equal(memoryCell(8192, 8192), "  8.0/  8.0", "swap prints in GiB")
assert.equal(memoryCell(0, 0), "  0.0/  0.0", "a GPU-less host stays at zero")
assert.equal(memoryCell(6895, 111616).length, 11, "the pair fits the 11-column cell")

console.log("ok: memory cells print GiB")
