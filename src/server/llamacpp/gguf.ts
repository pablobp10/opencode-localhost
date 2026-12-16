import fs from "fs/promises"

/**
 * GGUF metadata, read from the header alone.
 *
 * A .gguf is a flat key/value preamble followed by tensor data, so the whole
 * file never has to be loaded to learn what a model is: architecture, layer
 * and head counts, the context it was trained for, and how much state a hybrid
 * (SSM + attention) architecture keeps are all in the preamble. That is what
 * lets the plugin size a context window to the machine instead of guessing.
 *
 * Mirrors what llama.cpp itself reports, without depending on it being built,
 * on python, or on the gguf package being installed.
 */

export type GgufMeta = {
  arch: string
  layers: number
  ctxTrain: number
  embedding: number
  heads: number
  kvHeads: number
  keyLength: number
  valueLength: number
  /** Layers with a KV cache, i.e. full attention in a hybrid model. */
  kvLayers: number
  recurrentLayers: number
  /** Bytes of recurrent (DeltaNet/SSM) state, from the model's own metadata. */
  recurrentBytes: number
  experts: number
  expertsUsed: number
  /** general.sampling.* as written by the model author, suffix -> value. */
  sampling: Record<string, number>
  hasChatTemplate: boolean
  /** The chat template renders tool calls. */
  tools: boolean
  /** The chat template has a thinking on/off switch. */
  thinking: boolean
  /** That switch is the documented enable_thinking kwarg. */
  thinkingToggle: boolean
}

/** Scalar GGUF types and how many bytes each takes. */
const SIZE: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }

const T_STRING = 8
const T_ARRAY = 9

/**
 * Keys worth keeping. Matched by suffix so the architecture prefix, which is
 * only known after general.architecture has been read, does not matter.
 */
const FIELDS = [
  "block_count",
  "context_length",
  "embedding_length",
  "attention.head_count",
  "attention.head_count_kv",
  "attention.key_length",
  "attention.value_length",
  "attention.recurrent_layers",
  "full_attention_interval",
  "ssm.conv_kernel",
  "ssm.inner_size",
  "ssm.state_size",
  "ssm.group_count",
  "ssm.time_step_rank",
  "expert_count",
  "expert_used_count",
]

function wanted(key: string): boolean {
  if (key === "general.architecture" || key === "tokenizer.chat_template") return true
  if (key.startsWith("general.sampling.")) return true
  return FIELDS.some((field) => key.endsWith(`.${field}`))
}

/**
 * Buffered forward reader. Only metadata is visited, so a chunk is enough;
 * `skip` advances the logical position and the next read resumes there,
 * which is what keeps a tokenizer array of 150k strings from being read.
 */
class Reader {
  private buf = Buffer.alloc(0)
  private bufStart = 0
  private pos = 0

  constructor(private readonly fh: fs.FileHandle) {}

  private async ensure(n: number): Promise<void> {
    if (this.pos + n <= this.bufStart + this.buf.length) return
    const chunk = Buffer.alloc(Math.max(n, 64 * 1024))
    const { bytesRead } = await this.fh.read(chunk, 0, chunk.length, this.pos)
    this.buf = chunk.subarray(0, bytesRead)
    this.bufStart = this.pos
  }

  async bytes(n: number): Promise<Buffer> {
    await this.ensure(n)
    const at = this.pos - this.bufStart
    this.pos += n
    return this.buf.subarray(at, at + n)
  }

  async u8(): Promise<number> {
    return (await this.bytes(1)).readUInt8(0)
  }

  async u16(): Promise<number> {
    return (await this.bytes(2)).readUInt16LE(0)
  }

  async u32(): Promise<number> {
    return (await this.bytes(4)).readUInt32LE(0)
  }

  async u64(): Promise<number> {
    return Number((await this.bytes(8)).readBigUInt64LE(0))
  }

  async i8(): Promise<number> {
    return (await this.bytes(1)).readInt8(0)
  }

  async i16(): Promise<number> {
    return (await this.bytes(2)).readInt16LE(0)
  }

  async i32(): Promise<number> {
    return (await this.bytes(4)).readInt32LE(0)
  }

  async i64(): Promise<number> {
    return Number((await this.bytes(8)).readBigInt64LE(0))
  }

  async f32(): Promise<number> {
    return (await this.bytes(4)).readFloatLE(0)
  }

  async f64(): Promise<number> {
    return (await this.bytes(8)).readDoubleLE(0)
  }

  async string(): Promise<string> {
    return (await this.bytes(await this.u64())).toString("utf8")
  }

  async skip(n: number): Promise<void> {
    this.pos += n
  }

  async value(type: number): Promise<unknown> {
    switch (type) {
      case 0: return await this.u8()
      case 1: return await this.i8()
      case 2: return await this.u16()
      case 3: return await this.i16()
      case 4: return await this.u32()
      case 5: return await this.i32()
      case 6: return await this.f32()
      case 7: return (await this.u8()) !== 0
      case T_STRING: return await this.string()
      case T_ARRAY: {
        const item = await this.u32()
        const count = await this.u64()
        const out: unknown[] = []
        for (let i = 0; i < count; i++) out.push(await this.value(item))
        return out
      }
      case 10: return await this.u64()
      case 11: return await this.i64()
      case 12: return await this.f64()
      default: throw new Error(`unknown GGUF type ${type}`)
    }
  }

  async skipValue(type: number): Promise<void> {
    const size = SIZE[type]
    if (size !== undefined) return this.skip(size)
    if (type === T_STRING) return this.skip(await this.u64())
    if (type === T_ARRAY) {
      const item = await this.u32()
      const count = await this.u64()
      const itemSize = SIZE[item]
      if (itemSize !== undefined) return this.skip(itemSize * count)
      for (let i = 0; i < count; i++) await this.skipValue(item)
      return
    }
    throw new Error(`unknown GGUF type ${type}`)
  }
}

const number = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0)

/** A per-layer value is either one number or an array; take the widest. */
const widest = (value: unknown): number => {
  if (Array.isArray(value)) return Math.max(0, ...value.map(number))
  return number(value)
}

async function parse(fh: fs.FileHandle): Promise<GgufMeta | undefined> {
  const r = new Reader(fh)
  if ((await r.bytes(4)).toString("latin1") !== "GGUF") return undefined
  const version = await r.u32()
  if (version < 1) return undefined
  const wide = version >= 2
  // tensor count is not needed; the metadata count comes right after it
  if (wide) await r.u64()
  else await r.u32()
  const count = wide ? await r.u64() : await r.u32()

  const fields: Record<string, unknown> = {}
  for (let i = 0; i < count; i++) {
    const key = await r.string()
    const type = await r.u32()
    if (wanted(key)) fields[key] = await r.value(type)
    else await r.skipValue(type)
  }

  const arch = typeof fields["general.architecture"] === "string" ? (fields["general.architecture"] as string) : ""
  const get = (name: string): unknown => fields[arch ? `${arch}.${name}` : name]

  const layers = number(get("block_count"))
  const ctxTrain = number(get("context_length"))
  const embedding = number(get("embedding_length"))
  const heads = number(get("attention.head_count"))
  const kvHeads = widest(get("attention.head_count_kv")) || heads
  const headDim = heads > 0 ? Math.floor(embedding / heads) : 0
  const keyLength = number(get("attention.key_length")) || headDim
  const valueLength = number(get("attention.value_length")) || headDim

  // Hybrid models keep a KV cache only for their full-attention layers; the
  // rest hold a recurrent state instead.
  let kvLayers = layers
  let recurrentLayers = 0
  const flags = get("attention.recurrent_layers")
  if (Array.isArray(flags) && flags.length >= layers && layers > 0) {
    recurrentLayers = flags.slice(0, layers).filter(Boolean).length
    kvLayers = layers - recurrentLayers
  } else {
    let interval = number(get("full_attention_interval"))
    if (interval <= 0 && arch.startsWith("qwen35")) interval = 4
    if (interval > 0 && layers > 0) {
      kvLayers = Math.floor(layers / interval)
      recurrentLayers = layers - kvLayers
    }
  }

  // Recurrent state size, from the SSM metadata llama.cpp itself uses.
  const ssmConv = number(get("ssm.conv_kernel"))
  const ssmInner = number(get("ssm.inner_size"))
  const ssmState = number(get("ssm.state_size"))
  const ssmGroups = number(get("ssm.group_count"))
  const ssmDtRank = number(get("ssm.time_step_rank"))
  let recurrentBytes = 0
  if (recurrentLayers > 0 && ssmConv > 0 && ssmInner > 0 && ssmState > 0 && ssmGroups > 0 && ssmDtRank > 0) {
    const deltaState = ssmDtRank * ssmState * ssmState
    const convState = Math.max(0, ssmConv - 1) * (ssmInner + 2 * ssmGroups * ssmState)
    // llama.cpp keeps this state in f32
    recurrentBytes = recurrentLayers * (deltaState + convState) * 4
  }

  const sampling: Record<string, number> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (!key.startsWith("general.sampling.")) continue
    if (typeof value === "number" && Number.isFinite(value)) sampling[key.slice("general.sampling.".length)] = value
  }

  const template = fields["tokenizer.chat_template"]
  const hasChatTemplate = typeof template === "string" && template.length > 0
  return {
    arch,
    layers,
    ctxTrain,
    embedding,
    heads,
    kvHeads,
    keyLength,
    valueLength,
    kvLayers,
    recurrentLayers,
    recurrentBytes,
    experts: number(get("expert_count")),
    expertsUsed: number(get("expert_used_count")),
    sampling,
    hasChatTemplate,
    // A template that mentions tools renders them; one that mentions thinking
    // has a switch for it. Conservative on purpose: absence is "no".
    tools: hasChatTemplate && /tool[_ ]?call|<tool|"tools"/i.test(template as string),
    thinking: hasChatTemplate && /enable_thinking|thinking/i.test(template as string),
    thinkingToggle: hasChatTemplate && /enable_thinking/i.test(template as string),
  }
}

/** Metadata of a .gguf, or undefined when it is missing or not readable as one. */
export async function readGgufMeta(file: string): Promise<GgufMeta | undefined> {
  const fh = await fs.open(file, "r").catch(() => undefined)
  if (!fh) return undefined
  try {
    return await parse(fh)
  } catch {
    return undefined
  } finally {
    await fh.close().catch(() => {})
  }
}

/**
 * readGgufMeta with a small cache keyed by path, size and mtime. The panel asks
 * for the same handful of models every two seconds; re-parsing the header each
 * time is pure waste, and a rewritten file still gets a fresh read.
 */
const cache = new Map<string, { key: string; meta: GgufMeta | undefined }>()

export async function cachedGgufMeta(file: string): Promise<GgufMeta | undefined> {
  const stat = await fs.stat(file).catch(() => undefined)
  if (!stat) return undefined
  const key = `${stat.size}:${stat.mtimeMs}`
  const hit = cache.get(file)
  if (hit && hit.key === key) return hit.meta
  const meta = await readGgufMeta(file)
  cache.set(file, { key, meta })
  // Bounded: a long-lived process that sees many models must not grow forever.
  if (cache.size > 64) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return meta
}
