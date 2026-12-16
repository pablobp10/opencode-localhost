import fs from "fs/promises"
import path from "path"

/**
 * Find .gguf files under the models directory.
 *
 * llama-server's own --models-dir scan is one level deep, but the common
 * layouts nest: LM Studio uses <root>/<publisher>/<repo>/*.gguf and a plain
 * download folder is flat. We walk a bounded depth so both work without the
 * user having to know which one they have.
 */

const MAX_DEPTH = 3

export type LocalModel = {
  /** Section name: "publisher/repo:Q6_K", or "publisher/repo" when unambiguous. */
  id: string
  file: string
  /** Vision projector beside the weights, if present. */
  mmproj?: string
  /** Draft head for speculative decoding, when one is clearly this model's. */
  draft?: string
}

type Found = {
  dir: string
  /** Path segments below the models root, for naming. */
  relative: string[]
  files: string[]
  drafts: string[]
}

type Projector = { dir: string; name: string }

/**
 * A draft/MTP head: speculative-decoding input, never a standalone model.
 * Named either after its target (Qwen3.8-27B-DFlash2-*) or with a leading
 * marker (draft-*, mtp-*).
 */
const DRAFT = /(?:^(?:mtp|draft|ddraft|dflash)-|[-_.](?:dflash\d?|draft|mtp|ddraft)(?:[-_.]|$))/i

const stem = (name: string) => name.replace(/\.gguf$/i, "").toLowerCase()

/** Draft name with its marker removed, so it can be compared to its target. */
function draftBase(name: string): string {
  return stem(name)
    .replace(/^(?:mtp|draft|ddraft|dflash)[-_.]/, "")
    .replace(/[-_.](?:dflash\d?|draft|mtp|ddraft).*$/, "")
}

function commonPrefix(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/**
 * Pair drafts with their targets by name prefix. A draft is only assigned when
 * both sides are unambiguous: two models sharing the prefix would otherwise
 * both claim it, and loading the wrong draft is worse than loading none.
 */
function pairDrafts(files: string[], drafts: string[]): Map<string, string> {
  const pairs = new Map<string, string>()
  for (const draft of drafts) {
    const base = draftBase(draft)
    const scored = files
      .map((file) => ({ file, score: commonPrefix(base, stem(file)) }))
      .filter((entry) => entry.score >= 4)
      .sort((a, b) => b.score - a.score)
    if (scored.length === 0) continue
    if (scored.length > 1 && scored[1]!.score === scored[0]!.score) continue
    if (!pairs.has(scored[0]!.file)) pairs.set(scored[0]!.file, draft)
  }
  return pairs
}

/** "Qwen3.6-27B-Q6_K.gguf" -> "Q6_K". Multi-shard suffixes stripped first. */
export function quantOf(filename: string): string | undefined {
  const stem = filename.replace(/\.gguf$/i, "").replace(/-\d{5}-of-\d{5}$/, "")
  return stem.match(/[-.]((?:I?Q\d[\w.]*)|F16|F32|BF16|MXFP4[\w]*|UD-[\w.]+)$/i)?.[1]
}

function nameFor(relative: string[], filename: string, multiple: boolean): string {
  const stem = filename.replace(/\.gguf$/i, "")
  // A flat directory has no path to name a model by, and "models:Q4_K_M" is not
  // a name: it says nothing about which model it is and collides with every
  // other Q4_K_M file. The file's own stem is the only unique thing there.
  if (relative.length === 0) return stem
  const base = relative.join("/").replace(/-GGUF$/i, "")
  if (!multiple) return base
  const quant = quantOf(filename)
  return `${base}:${quant ?? stem}`
}

/**
 * The vision projector that belongs to a model. Projectors are often kept in a
 * sibling mmproj/ directory rather than beside the weights, so candidates are
 * ranked by how close they sit (same dir, its mmproj/, the root, root/mmproj)
 * and then paired by name prefix. A lone projector in the model's own
 * directory is still paired, as it always was.
 */
function pairMmproj(modelFile: string, root: string, projectors: Projector[]): string | undefined {
  const dir = path.dirname(modelFile)
  const model = stem(path.basename(modelFile))
  const rank = (where: string) =>
    where === dir
      ? 0
      : where === path.join(dir, "mmproj")
        ? 1
        : where === root
          ? 2
          : where === path.join(root, "mmproj")
            ? 3
            : 9
  const candidates = projectors
    .map((projector) => {
      const base = path.basename(projector.name).split(/\.mmproj/i)[0]!.toLowerCase()
      const prefix = base && (model.startsWith(base) || base.startsWith(model)) ? Math.min(base.length, model.length) : 0
      return { ...projector, place: rank(projector.dir), prefix }
    })
    .filter((candidate) => candidate.place < 9)

  const named = candidates.filter((candidate) => candidate.prefix > 0).sort((a, b) => a.place - b.place || b.prefix - a.prefix)
  if (named.length > 0) return path.join(named[0]!.dir, named[0]!.name)

  const beside = candidates.filter((candidate) => candidate.place === 0)
  return beside.length === 1 ? path.join(beside[0]!.dir, beside[0]!.name) : undefined
}

async function walk(
  dir: string,
  relative: string[],
  out: Found[],
  projectors: Projector[],
  depth: number = MAX_DEPTH,
): Promise<void> {
  if (relative.length > depth) return
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  const drafts: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await walk(path.join(dir, entry.name), [...relative, entry.name], out, projectors, depth)
      continue
    }
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".gguf")) continue
    if (/mmproj/i.test(entry.name)) {
      projectors.push({ dir, name: entry.name })
      continue
    }
    // draft/MTP heads are spec-draft-model inputs, never standalone models
    if (DRAFT.test(entry.name)) {
      drafts.push(entry.name)
      continue
    }
    // multi-shard models: only the first shard is passed to llama-server
    if (/-\d{5}-of-\d{5}\.gguf$/i.test(entry.name)) {
      if (entry.name.includes("-00001-of-")) files.push(entry.name)
      continue
    }
    files.push(entry.name)
  }
  if (files.length > 0) out.push({ dir, relative, files: files.sort(), drafts })
}

/** Mount points where models are read through FUSE: prefer internal storage. */
const FUSE_PREFIXES = ["/storage/emulated", "/sdcard", "/mnt/media_rw", "/mnt/user", "/mnt/pass_through"]

export function isFusePath(file: string): boolean {
  return FUSE_PREFIXES.some((prefix) => file.startsWith(prefix))
}

export type ScanOptions = {
  /** Directory depth to walk; defaults to MAX_DEPTH. */
  depth?: number
  /** Extra directories to look for mmproj projectors in. */
  mmprojDirs?: string[]
}

function collect(found: Found[], projectors: Projector[], root: string): LocalModel[] {
  const models: LocalModel[] = []
  const taken = new Set<string>()
  for (const group of found) {
    // one entry per quant file, so every variant is separately selectable
    const multiple = group.files.length > 1
    const drafts = pairDrafts(group.files, group.drafts)
    for (const file of group.files) {
      let id = nameFor(group.relative, file, multiple)
      // A flat directory has no path to tell two models apart, so the quant is
      // all the first name carries: three different Q4_K_M models would all be
      // "models:Q4_K_M" and two of them silently dropped. Fall back to the
      // file's own stem, which is unique by construction.
      if (taken.has(id)) id = file.replace(/\.gguf$/i, "")
      if (taken.has(id)) continue
      taken.add(id)
      const full = path.join(group.dir, file)
      models.push({
        id,
        file: full,
        mmproj: pairMmproj(full, root, projectors),
        draft: drafts.has(file) ? path.join(group.dir, drafts.get(file)!) : undefined,
      })
    }
  }
  return models
}

/**
 * Models under several roots, each kept once by file name.
 *
 * The common setup lists internal storage first and a FUSE-mounted download
 * folder second: the same .gguf appears in both, and the internal copy is the
 * one worth mmap-ing (no double page cache). A duplicate coming from FUSE
 * never displaces an internal one, whatever the order.
 */
export async function scanMany(roots: string[], options: ScanOptions = {}): Promise<LocalModel[]> {
  const depth = options.depth && options.depth > 0 ? options.depth : MAX_DEPTH
  const external: Projector[] = []
  for (const dir of options.mmprojDirs ?? []) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".gguf") && /mmproj/i.test(entry.name)) {
        external.push({ dir, name: entry.name })
      }
    }
  }

  const byBase = new Map<string, LocalModel>()
  for (const root of roots) {
    if (!root) continue
    const found: Found[] = []
    const projectors: Projector[] = [...external]
    await walk(root, [], found, projectors, depth)
    for (const model of collect(found, projectors, root)) {
      const base = path.basename(model.file)
      const previous = byBase.get(base)
      if (!previous) byBase.set(base, model)
      else if (isFusePath(previous.file) && !isFusePath(model.file)) byBase.set(base, model)
    }
  }

  const models = [...byBase.values()]
  // Ids are derived per root, so two roots can still produce the same one.
  const taken = new Set<string>()
  for (const model of models) {
    if (taken.has(model.id)) {
      let n = 2
      while (taken.has(`${model.id}#${n}`)) n++
      model.id = `${model.id}#${n}`
    }
    taken.add(model.id)
  }
  return models.sort((a, b) => a.id.localeCompare(b.id))
}

export async function scan(root: string): Promise<LocalModel[]> {
  return scanMany([root])
}
