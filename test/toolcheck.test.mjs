import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"

// The verdict file lives under XDG_CONFIG_HOME, resolved at import time.
const home = mkdtempSync(path.join(tmpdir(), "toolcheck-"))
process.env.XDG_CONFIG_HOME = home

await build({
  entryPoints: ["test/toolcheck-entry.ts"],
  outfile: "test/toolcheck-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { CHECK_FILE, checkTools, hasContent, hasToolCall, probes, readChecks, verdictOf, writeCheck } =
  await import("./toolcheck-bundle.mjs")

// --- judging a response -------------------------------------------------------
const toolCall = { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "get_time", arguments: "{}" } }] } }] }
const plain = { choices: [{ message: { role: "assistant", content: "OK" } }] }
assert.equal(hasToolCall(toolCall), true)
assert.equal(hasToolCall(plain), false)
assert.equal(hasToolCall({}), false)
assert.equal(hasContent(plain), true)
assert.equal(hasContent(toolCall), false, "a tool call is not an answer")

// --- the probes ---------------------------------------------------------------
const list = probes("qwen")
assert.equal(list.length, 4)
assert.equal(list[0].name, "control")
assert.equal(list[0].request.tools, undefined, "the control probe sends no tools")
for (const probe of list.slice(1)) {
  assert.equal(probe.request.model, "qwen")
  assert.ok(probe.request.tools.length >= 1)
  assert.ok(probe.request.messages.length >= 1)
}
assert.equal(list[2].request.tools.length, 3, "chat with several tools")
assert.equal(list[3].request.tools.length, 5, "stress with five tools")

// --- the verdict --------------------------------------------------------------
const all = { control: true, simple: true, chat: true, stress: true }
assert.equal(verdictOf(all).verdict, "supports")
assert.equal(verdictOf({ ...all, stress: false }).verdict, "basic")
assert.equal(verdictOf({ ...all, chat: false }).verdict, "basic")
assert.equal(verdictOf({ control: false, simple: false, chat: false, stress: false }).verdict, "none")
assert.ok(verdictOf({ ...all, stress: false }).reason.length > 0)

// --- the runner, against a fake server ---------------------------------------
function fake(handler) {
  const calls = []
  const impl = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, headers: init.headers })
    return { ok: true, json: async () => handler(body) }
  }
  return { impl, calls }
}

const good = fake((body) => (body.tools ? toolCall : plain))
const ok = await checkTools({ baseURL: "http://127.0.0.1:9337/v1", model: "m", fetch: good.impl, tries: 1 })
assert.equal(ok.verdict, "supports")
assert.equal(good.calls.length, 4)
assert.equal(good.calls[0].url, "http://127.0.0.1:9337/v1/chat/completions")

const noTools = fake(() => plain)
assert.equal((await checkTools({ baseURL: "x", model: "m", fetch: noTools.impl, tries: 1 })).verdict, "none")

const weak = fake((body) => (body.tools && body.tools.length < 5 ? toolCall : plain))
assert.equal((await checkTools({ baseURL: "x", model: "m", fetch: weak.impl, tries: 1 })).verdict, "basic")

// A flaky first answer is retried, and one success is enough.
let n = 0
const flaky = fake((body) => (body.tools && n++ === 0 ? plain : body.tools ? toolCall : plain))
assert.equal((await checkTools({ baseURL: "x", model: "m", fetch: flaky.impl, tries: 2 })).verdict, "supports")

// Network errors are a failed probe, not a crash.
const broken = async () => {
  throw new Error("ECONNREFUSED")
}
assert.equal((await checkTools({ baseURL: "x", model: "m", fetch: broken, tries: 1 })).verdict, "none")

// The API key travels as a bearer token when one is configured.
const auth = fake((body) => (body.tools ? toolCall : plain))
await checkTools({ baseURL: "x", model: "m", apiKey: "secret", fetch: auth.impl, tries: 1 })
assert.equal(auth.calls[0].headers.Authorization, "Bearer secret")

// --- persistence --------------------------------------------------------------
assert.ok(CHECK_FILE.startsWith(home))
assert.deepEqual(await readChecks(), {})
await writeCheck("m", ok)
const stored = await readChecks()
assert.equal(stored.m.verdict, "supports")
assert.equal(stored.m.checked.length > 0, true)
// Overwriting one entry keeps the others.
await writeCheck("other", { ...ok, verdict: "none" })
assert.equal(Object.keys(await readChecks()).length, 2)

console.log("ok: tool calling is probed, judged and remembered")
