import assert from "node:assert/strict"
import { build } from "esbuild"

await build({
  entryPoints: ["test/server-ini-entry.ts"],
  outfile: "test/server-ini-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { argv } = await import("./server-ini-bundle.mjs")

const settings = {
  bin: "/bin/llama-server",
  modelsDir: "/models",
  modelsDirs: ["/models"],
  remote: "",
  host: "127.0.0.1",
  port: 9337,
  modelsMax: 1,
  apiKey: "",
  extraArgs: "",
}

// The flags the plugin owns are always there.
const base = argv(settings, "/preset.ini")
assert.deepEqual(base.slice(0, 2), ["--models-dir", "/models"])
assert.ok(base.includes("--models-preset") && base.includes("/preset.ini"))
assert.ok(base.includes("--port") && base.includes("9337"))

// extra-args is the escape hatch: any llama-server flag, appended verbatim.
const extra = argv({ ...settings, extraArgs: "--metrics --no-webui --threads-http 2" }, "/preset.ini")
assert.deepEqual(extra.slice(-4), ["--metrics", "--no-webui", "--threads-http", "2"])
assert.equal(argv({ ...settings, extraArgs: "   " }, "/preset.ini").length, base.length)

console.log("ok: server argv carries every extra flag the user writes")
