import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "esbuild"

// The GGUF reader is pure TS: bundle it on its own and exercise it against
// synthetic headers, so the test never depends on a model being on disk.
await build({
  entryPoints: ["test/gguf-entry.ts"],
  outfile: "test/gguf-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})

const { cachedGgufMeta, readGgufMeta } = await import("./gguf-bundle.mjs")

const T = { U8: 0, I8: 1, U16: 2, I16: 3, U32: 4, I32: 5, F32: 6, BOOL: 7, STR: 8, ARR: 9, U64: 10, I64: 11, F64: 12 }

function u32(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
function u64(n) {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(n))
  return b
}
function str(s) {
  const b = Buffer.from(s)
  return Buffer.concat([u64(b.length), b])
}
function value(type, v) {
  switch (type) {
    case T.U32: return u32(v)
    case T.I32: { const b = Buffer.alloc(4); b.writeInt32LE(v); return b }
    case T.F32: { const b = Buffer.alloc(4); b.writeFloatLE(v); return b }
    case T.BOOL: return Buffer.from([v ? 1 : 0])
    case T.U64: return u64(v)
    case T.STR: return str(v)
    case T.ARR: {
      const [itemType, items] = v
      return Buffer.concat([u32(itemType), u64(items.length), ...items.map((item) => value(itemType, item))])
    }
    default: throw new Error(`tipo ${type} sin fixture`)
  }
}
function gguf(entries, { version = 3 } = {}) {
  const wide = version >= 2
  const count = wide ? u64(entries.length) : u32(entries.length)
  return Buffer.concat([
    Buffer.from("GGUF"),
    u32(version),
    wide ? u64(0) : u32(0), // tensor count
    count,
    ...entries.map(([key, type, v]) => Buffer.concat([str(key), u32(type), value(type, v)])),
    // tensor data region: the parser must never read this far
    Buffer.alloc(1024 * 1024),
  ])
}

const dir = mkdtempSync(path.join(tmpdir(), "gguf-"))
function fixture(name, entries, opts) {
  const file = path.join(dir, name)
  writeFileSync(file, gguf(entries, opts))
  return file
}

const ARCH = "qwen35"
const entries = [
  ["general.architecture", T.STR, ARCH],
  [`${ARCH}.block_count`, T.U32, 32],
  [`${ARCH}.context_length`, T.U32, 4096],
  [`${ARCH}.embedding_length`, T.U32, 2048],
  [`${ARCH}.attention.head_count`, T.U32, 16],
  [`${ARCH}.attention.head_count_kv`, T.U32, 4],
  [`${ARCH}.attention.key_length`, T.U32, 64],
  [`${ARCH}.attention.value_length`, T.U32, 64],
  // hybrid: 8 full-attention layers out of 32, 24 recurrent
  [`${ARCH}.full_attention_interval`, T.U32, 4],
  [`${ARCH}.ssm.conv_kernel`, T.U32, 4],
  [`${ARCH}.ssm.inner_size`, T.U32, 1024],
  [`${ARCH}.ssm.state_size`, T.U32, 128],
  [`${ARCH}.ssm.group_count`, T.U32, 4],
  [`${ARCH}.ssm.time_step_rank`, T.U32, 32],
  [`${ARCH}.expert_count`, T.U32, 8],
  [`${ARCH}.expert_used_count`, T.U32, 2],
  ["general.sampling.temp", T.F32, 0.7],
  ["general.sampling.top_k", T.U32, 20],
  // a big tokenizer array: skipped without being read element by element
  ["tokenizer.ggml.tokens", T.ARR, [T.STR, Array.from({ length: 5000 }, (_, i) => `tok${i}`)]],
  ["tokenizer.chat_template", T.STR, "{{ messages }}"],
]

const meta = await readGgufMeta(fixture("model.gguf", entries))
assert.ok(meta, "a valid GGUF header parses")
assert.equal(meta.arch, ARCH)
assert.equal(meta.layers, 32)
assert.equal(meta.ctxTrain, 4096)
assert.equal(meta.kvHeads, 4)
assert.equal(meta.kvLayers, 8, "32 layers / full-attention interval 4")
assert.equal(meta.recurrentLayers, 24)
assert.equal(meta.experts, 8)
assert.equal(meta.expertsUsed, 2)
assert.ok(Math.abs(meta.sampling.temp - 0.7) < 1e-6, "f32 sampling value")
assert.equal(meta.sampling.top_k, 20)
assert.equal(meta.hasChatTemplate, true)
assert.equal(meta.tools, false, "a plain template advertises no tools")
assert.equal(meta.thinking, false, "and no thinking switch")
assert.equal(meta.thinkingToggle, false, "nor a way to turn thinking off")

// A template that renders tools and a thinking switch says so.
const capable = await readGgufMeta(
  fixture("capable.gguf", [
    ["general.architecture", T.STR, "qwen35"],
    ["tokenizer.chat_template", T.STR, "{% if tools %}<tool_call>{% endif %}{% if enable_thinking %}think{% endif %}"],
  ]),
)
assert.equal(capable.tools, true)
assert.equal(capable.thinking, true)
assert.equal(capable.thinkingToggle, true, "enable_thinking is the documented switch")
// DeltaNet state per recurrent layer: dt_rank*state^2 + (conv-1)*(inner+2*groups*state)
const perLayer = (32 * 128 * 128 + (4 - 1) * (1024 + 2 * 4 * 128)) * 4
assert.equal(meta.recurrentBytes, perLayer * 24)

// explicit recurrent-layer flags win over the interval
const flagged = [
  ["general.architecture", T.STR, "qwen35"],
  [`${ARCH}.block_count`, T.U32, 4],
  [`${ARCH}.attention.recurrent_layers`, T.ARR, [T.BOOL, [true, false, true, false]]],
  [`${ARCH}.attention.head_count`, T.U32, 8],
  [`${ARCH}.attention.head_count_kv`, T.ARR, [T.U32, [2, 2, 4, 4]]],
]
const flaggedMeta = await readGgufMeta(fixture("flagged.gguf", flagged))
assert.equal(flaggedMeta.recurrentLayers, 2)
assert.equal(flaggedMeta.kvLayers, 2)
assert.equal(flaggedMeta.kvHeads, 4, "array form takes the widest KV head count")

// version 1 headers use 32-bit counts
const v1 = await readGgufMeta(fixture("v1.gguf", entries, { version: 1 }))
assert.equal(v1.layers, 32)

// not a GGUF, missing, and truncated metadata are all "unknown", not a crash
const notGguf = path.join(dir, "text.gguf")
writeFileSync(notGguf, "hello, this is not a model")
assert.equal(await readGgufMeta(notGguf), undefined)
assert.equal(await readGgufMeta(path.join(dir, "nope.gguf")), undefined)
const truncated = path.join(dir, "truncated.gguf")
writeFileSync(truncated, gguf(entries).subarray(0, 60))
assert.equal(await readGgufMeta(truncated), undefined)

// Repeated reads reuse the parsed header until the file changes: the panel
// polls model metadata every couple of seconds.
const cachedFile = fixture("cached.gguf", entries)
const first = await cachedGgufMeta(cachedFile)
const second = await cachedGgufMeta(cachedFile)
assert.equal(first, second, "same file, same parsed object")
writeFileSync(cachedFile, gguf([["general.architecture", T.STR, "granite"]]))
const third = await cachedGgufMeta(cachedFile)
assert.notEqual(first, third, "a rewritten file is re-read")
assert.equal(third.arch, "granite")

console.log("ok: GGUF metadata parses from the header alone")
