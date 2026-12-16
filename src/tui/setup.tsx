import fs from "fs/promises"
import path from "path"
import type { Context } from "@opencode/plugin/tui/context"
import {
  BACKENDS as SPECS,
  allOnPath,
  expand,
  looksRemote,
  normalizeRemote,
  type BackendSpec,
} from "../shared/backends.ts"
import { collapseHome, splitPaths } from "../shared/paths.ts"
import { ANDROID, backendById, configById, tuiSupported, type BackendConfig } from "./backends.ts"

/**
 * Setup lives behind /localhost, not in the strip: the strip answers "is it
 * working", this answers "where is everything". V2 dialogs are promise-based;
 * rows are rebuilt in a loop so every write returns to the menu.
 */

const OK = "✓"
const MISSING = "✗"

type Row = { title: string; description?: string; run?: () => void | Promise<void> }

async function isFile(file: string): Promise<boolean> {
  const stat = await fs.stat(file).catch(() => undefined)
  return !!stat?.isFile()
}

/** Say what the save did not do: providers are built once at startup. */
async function saved(context: Context, cfg: BackendConfig, key: "bin" | "models-dir" | "remote", value: string, note: string) {
  await cfg.update(key, value)
  context.ui.toast.show({ message: `saved — restart opencode to ${note}`, variant: "info" })
}

async function promptBinaryOrRemote(context: Context, spec: BackendSpec, cfg: BackendConfig, value: string) {
  const next = await context.ui.dialog.prompt({
    title: `Path to ${spec.binary}, or an address`,
    value: collapseHome(value),
    placeholder: `~/…/${spec.binary}  —  or  fedora.local:9337`,
  })
  const text = (next ?? "").trim()
  if (!text) return
  if (looksRemote(text)) {
    const addr = normalizeRemote(text)
    return saved(context, cfg, "remote", addr, `load models from ${addr}`)
  }
  const resolved = expand(text)
  if (!resolved) return
  return saved(context, cfg, "bin", resolved, `use ${collapseHome(resolved)}`)
}

async function promptPath(context: Context, cfg: BackendConfig, title: string, value: string, key: "bin" | "models-dir") {
  const next = await context.ui.dialog.prompt({ title, value: collapseHome(value), placeholder: "~/..." })
  const text = (next ?? "").trim()
  if (!text) return
  // One question, one rule: a path or an address, whichever row asked it.
  if (looksRemote(text)) {
    const addr = normalizeRemote(text)
    return saved(context, cfg, "remote", addr, `load models from ${addr}`)
  }
  if (key === "models-dir") {
    // Several directories, in priority order, separated by the platform
    // delimiter: the first copy of a file wins, so internal storage goes first.
    const dirs = splitPaths(text)
    if (dirs.length === 0) return
    return saved(context, cfg, key, dirs.join(path.delimiter), "rescan the directories")
  }
  const resolved = expand(text)
  if (!resolved) return
  return saved(context, cfg, key, resolved, "pick up the change")
}

async function chooseBinary(context: Context, spec: BackendSpec, cfg: BackendConfig, found: string[], active: string | undefined) {
  if (found.length < 2) return promptBinaryOrRemote(context, spec, cfg, active ?? found[0] ?? "")

  let typed = ""
  const options = [
    ...found.map((file) => ({
      title: collapseHome(file),
      value: file,
      description: file === active ? "in use" : undefined,
    })),
    {
      title: "Enter a path or an address…",
      value: "__custom__",
      description: `a local build of ${spec.binary}, or another machine e.g. fedora.local:9337`,
    },
  ]
  const choice = await context.ui.dialog.select<string>({
    title: `${spec.name} binary`,
    options,
    current: active,
    // Keep every row reachable: filtering would hide the escape hatch the
    // moment someone types an address into the search box.
    search: (query, candidates) => {
      typed = query
      return candidates
    },
  })
  if (!choice) return
  if (choice === "__custom__") return promptBinaryOrRemote(context, spec, cfg, typed || active || "")
  return saved(context, cfg, "bin", choice, `use ${collapseHome(choice)}`)
}

function unavailable(spec: BackendSpec): string {
  return ANDROID ? "not available on Android/Termux" : "Apple Silicon only"
}

async function backendRow(spec: BackendSpec, cfg: BackendConfig | undefined, context: Context): Promise<Row> {
  if (!tuiSupported(spec)) {
    return {
      title: `${MISSING} ${spec.name}`,
      description: unavailable(spec),
      run: () => context.ui.toast.show({ message: `${spec.name}: ${unavailable(spec)}`, variant: "info" }),
    }
  }
  if (!spec.implemented || !cfg) {
    const found = await allOnPath(spec.binary)
    return {
      title: `${found.length > 0 ? OK : MISSING} ${spec.name}`,
      description: found.length > 0 ? "installed, not supported yet" : `not installed — ${spec.install}`,
      run: () =>
        context.ui.toast.show({
          message: found.length > 0 ? `${spec.name} support is not implemented yet` : spec.install,
          variant: "info",
        }),
    }
  }

  const settings = await cfg.load()
  // Remote: a missing local binary is expected, not a problem to flag.
  if (settings.remote) {
    return {
      title: `${OK} ${spec.name}`,
      description: `using ${settings.remote} — no local server`,
      run: () => promptBinaryOrRemote(context, spec, cfg, settings.remote),
    }
  }

  const configured = settings.bin && (await isFile(settings.bin)) ? settings.bin : undefined
  const found = await allOnPath(spec.binary)
  const active = configured ?? found[0]
  return {
    title: `${active ? OK : MISSING} ${spec.name}`,
    description: active ? collapseHome(active) : `not found — ${spec.install}`,
    run: () => chooseBinary(context, spec, cfg, found, active),
  }
}

async function rows(context: Context): Promise<Row[]> {
  const out: Row[] = []
  for (const spec of SPECS) {
    const cfg = configById(spec.id)
    out.push(await backendRow(spec, cfg, context))
    if (!tuiSupported(spec)) continue

    const engine = backendById(spec.id)
    if (!cfg || !engine || !spec.implemented) continue
    const settings = await cfg.load()

    // A remote serves its own models; "not set" would be false here.
    if (!settings.remote) {
      const dirs = settings.modelsDirs ?? (settings.modelsDir ? [settings.modelsDir] : [])
      const missing = []
      for (const dir of dirs) {
        if (!(await fs.stat(dir).then((s) => s.isDirectory()).catch(() => false))) missing.push(dir)
      }
      const exists = dirs.length > 0 && missing.length === 0
      out.push({
        title: `  ${exists ? OK : MISSING} ${spec.name} models directory`,
        description: dirs.length === 0
          ? "not set — required"
          : `${dirs.map(collapseHome).join(path.delimiter)}${exists ? "" : " — not found"}`,
        run: () => promptPath(context, cfg, `${spec.name} models directory`, dirs.join(path.delimiter), "models-dir"),
      })
    }

    const status = await engine.status().catch(() => undefined)
    if (status?.state === "unconfigured") {
      out.push({
        title: `  ${MISSING} ${spec.name} cannot start`,
        description: status.missing === "binary" ? `no binary — ${spec.install}` : status.message,
        run: () => context.ui.toast.show({ message: status.message, variant: "warning" }),
      })
      continue
    }

    const running = status?.state === "running"
    const where = settings.remote || `${settings.host}:${settings.port}`
    out.push({
      title: running ? `  ● ${spec.name} running   [stop]` : `  ○ ${spec.name} stopped   [start]`,
      description: settings.remote ? `${where} — remote, not ours to start or stop` : where,
      run: async () => {
        context.ui.toast.show({ message: running ? "stopping…" : "starting…", variant: "info" })
        const ok = await (running ? engine.stop() : engine.start()).catch(() => undefined)
        if (running && ok === false && settings.remote) {
          context.ui.toast.show({ message: `${where} is not ours to stop`, variant: "info" })
        }
      },
    })
  }
  return out
}

export async function openSetup(context: Context) {
  for (;;) {
    const list = await rows(context)
    // Index as value: two engines both offering "models directory" cannot collide.
    const choice = await context.ui.dialog.select<string>({
      title: "Local models — setup",
      options: list.map((row, index) => ({ title: row.title, value: String(index), description: row.description })),
    })
    if (choice === undefined) return
    const row = list[Number(choice)]
    if (!row?.run) return
    await row.run()
  }
}
