import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack, For, Show } from "solid-js"
import { RGBA } from "@opentui/core"
import type { Context } from "@opencode/plugin/tui/context"
import type { BackendPanel, GpuStat, LoadEvent, PanelData, ProviderStatus, SystemStat } from "../shared/types.ts"
import { gpus } from "./hardware/nvidia.ts"
import { serverRss, system } from "./hardware/system.ts"
import { ACTIVE_BACKENDS, BACKENDS, specById } from "./backends.ts"
import type { Tokens } from "./theme.ts"

/** Kept from the original: 2s normally, 500ms while weights stream in. */
const POLL_MS = 2_000
const POLL_LOADING_MS = 500
const MIB_PER_GIB = 1024

/**
 * Fixed cell widths. Every row is padded to them, so the dividers beside the
 * column land on the same line whatever the numbers grow to.
 */
const LABEL_WIDTH = 4
const RAM_WIDTH = 13
const LOAD_WIDTH = 12
export const HARDWARE_WIDTH = LABEL_WIDTH + RAM_WIDTH + LOAD_WIDTH

/** Load goes green → yellow → orange → red as it climbs. */
const LOAD_COLORS = [
  RGBA.fromHex("#50fa7b"),
  RGBA.fromHex("#f1fa8c"),
  RGBA.fromHex("#ffb86c"),
  RGBA.fromHex("#ff5555"),
  RGBA.fromHex("#ffffff"),
]

function loadColor(value: number): RGBA {
  if (value <= 0) return LOAD_COLORS[4]!
  if (value < 50) return LOAD_COLORS[0]!
  if (value < 75) return LOAD_COLORS[1]!
  if (value < 90) return LOAD_COLORS[2]!
  return LOAD_COLORS[3]!
}

function gib(mib: number) {
  return (mib / MIB_PER_GIB).toFixed(1)
}

/** Memory is an alarm when nearly full; compute never is. */
function memoryColor(t: Tokens, used: number, total: number) {
  if (total <= 0) return t.base
  const ratio = used / total
  if (ratio >= 0.97) return t.error
  if (ratio >= 0.9) return t.warning
  return t.base
}

export function glyph(state: ProviderStatus["state"]): string {
  return { running: "●", starting: "◐", stopped: "○", failed: "✕", unconfigured: "✕" }[state]
}

export function statusColor(t: Tokens, state: ProviderStatus["state"]) {
  if (state === "running") return t.success
  if (state === "starting") return t.warning
  if (state === "failed" || state === "unconfigured") return t.error
  return t.muted
}

/** Word always accompanies the glyph, so state never depends on colour. */
export function statusWord(status: ProviderStatus): string {
  switch (status.state) {
    case "running":
      return "running"
    case "starting":
      return "starting"
    case "stopped":
      return "stopped"
    case "failed":
      return "failed"
    case "unconfigured":
      return status.missing === "binary" ? "no binary" : "not set up"
  }
}

/** Loopback is useless when bound to the LAN; show the routable address. */
export function endpointOf(status: ProviderStatus): string | undefined {
  if (status.state !== "running") return undefined
  if (status.lan) return status.lan
  return status.endpoint.replace(/^https?:\/\//, "").replace(/\/v1$/, "")
}

/** Rows the hardware grid renders, so the divider can match its height. */
export function hardwareRows(data: PanelData) {
  // The gpu row is always drawn (zeros without a GPU), so the panel keeps its
  // height instead of growing when one appears.
  return Math.max(1, data.gpus.length) + (data.memory ? 1 : 0) + (data.memory?.swapTotalMiB ? 1 : 0)
}

/**
 * `  6.7/109.0` in GiB. The header carries the unit ("ram GB"), so the cells
 * are bare numbers; padding each side to 5 keeps the slash in one column.
 */
export function memoryCell(usedMiB: number, totalMiB: number) {
  const amount = (value: number) => gib(value).padStart(5)
  return `${amount(usedMiB)}/${amount(totalMiB)}`
}

function DeviceRow(props: { t: Tokens; label: string; stat: GpuStat | SystemStat; load?: string }) {
  const used = () => props.stat.usedMiB
  const total = () => props.stat.totalMiB
  const load = () => props.load ?? (props.stat.utilization === undefined ? "—" : `${props.stat.utilization}%`)
  const cell = (value: string, width: number) => value.slice(0, width).padEnd(width)
  // Right-aligned with two spaces before the divider, so percentages end in
  // one column whatever their width.
  const loadCell = () => load().padStart(LOAD_WIDTH - 2) + "  "
  return (
    <box flexDirection="row">
      <text fg={props.t.muted}>{cell(props.label, LABEL_WIDTH)}</text>
      <text fg={memoryColor(props.t, used(), total())}>{cell(memoryCell(used(), total()), RAM_WIDTH)}</text>
      <text fg={props.stat.utilization === undefined ? props.t.base : loadColor(props.stat.utilization)}>
        {cell(loadCell(), LOAD_WIDTH)}
      </text>
    </box>
  )
}

/**
 * ↓in ↑out in MiB/s. Each side is capped at 99.9 and padded to 4 characters,
 * so the pair is always 11 wide and the numbers line up column by column.
 */
export function swapLoad(inMiBs?: number, outMiBs?: number): string {
  const rate = (value?: number) => (value === undefined ? "–" : Math.min(value, 99.9).toFixed(1)).padStart(4)
  return `↓${rate(inMiBs)} ↑${rate(outMiBs)}`
}

export function Hardware(props: { t: Tokens; data: PanelData }) {
  const rows = createMemo(() => {
    const out: { label: string; stat: GpuStat | SystemStat; load?: string }[] = []
    const gpus = props.data.gpus.length > 0 ? props.data.gpus : [{ index: 0, usedMiB: 0, totalMiB: 0, utilization: 0 }]
    for (const gpu of gpus) {
      out.push({ label: gpus.length > 1 ? `gpu${gpu.index}` : "gpu", stat: gpu })
    }
    if (props.data.memory) out.push({ label: "cpu", stat: props.data.memory })
    if (props.data.memory?.swapTotalMiB) {
      out.push({
        label: "swp",
        load: swapLoad(props.data.memory.swapInMiBs, props.data.memory.swapOutMiBs),
        stat: {
          usedMiB: props.data.memory.swapUsedMiB ?? 0,
          totalMiB: props.data.memory.swapTotalMiB,
        },
      })
    }
    return out
  })
  return (
    <Show when={rows().length > 0}>
      <box flexDirection="column">
        <box flexDirection="row">
          <text fg={props.t.muted}>{"dev".padEnd(LABEL_WIDTH)}</text>
          <text fg={props.t.muted}>{"  ram GB".padEnd(RAM_WIDTH)}</text>
          <text fg={props.t.muted}>{"load".padEnd(LOAD_WIDTH)}</text>
        </box>
        <For each={rows()}>{(row) => <DeviceRow t={props.t} label={row.label} stat={row.stat} load={row.load} />}</For>
      </box>
    </Show>
  )
}

function ProviderEntry(props: {
  t: Tokens
  backend: BackendPanel
  busy?: boolean
  onToggle?: (id: string) => void
  fixed?: boolean
}) {
  const status = () => props.backend.status
  const actionable = () => status().state === "running" || status().state === "stopped"
  return (
    <box flexDirection="column" flexGrow={props.fixed ? 1 : undefined}>
      <box flexDirection="row">
        <text fg={props.t.base} wrapMode="word">
          {props.backend.name}
        </text>
        {/* The dot carries the state: muted when stopped, green when running. */}
        <text fg={statusColor(props.t, status().state)}> {glyph(status().state)}</text>
      </box>
      <Show when={endpointOf(status()) ?? (status().state === "stopped" ? undefined : statusWord(status()))}>
        <text fg={props.t.muted} wrapMode="none">
          {endpointOf(status()) ?? statusWord(status())}
        </text>
      </Show>
      <Show when={props.backend.rssMiB !== undefined}>
        <text fg={props.t.muted} wrapMode="none">
          {`rss ${gib(props.backend.rssMiB!)}G`}
        </text>
      </Show>
      <Show when={"message" in status()}>
        <text fg={props.t.muted} wrapMode="word">
          {(status() as { message: string }).message}
        </text>
      </Show>
      {/* Fixed footer: the action keeps the bottom row whatever sits above it. */}
      <Show when={props.fixed}>
        <box flexGrow={1} />
      </Show>
      <Show when={props.onToggle && actionable()}>
        <text
          fg={props.busy ? props.t.muted : props.t.primary}
          wrapMode="none"
          onMouseUp={() => !props.busy && props.onToggle?.(props.backend.id)}
        >
          {props.busy ? "…working" : status().state === "running" ? "[stop]" : "[start]"}
        </text>
      </Show>
    </box>
  )
}

export function Provider(props: {
  t: Tokens
  data: PanelData
  stacked?: boolean
  busy?: string
  onToggle?: (id: string) => void
  fixed?: boolean
}) {
  return (
    <box flexDirection="column" flexGrow={props.fixed ? 1 : undefined}>
      <Show when={props.stacked}>
        <text fg={props.t.muted}>PROVIDER</text>
      </Show>
      <Show
        when={props.data.backends.length > 0}
        fallback={
          <text fg={props.t.muted} wrapMode="word">
            nothing configured — /localhost
          </text>
        }
      >
        <For each={props.data.backends}>
          {(backend) => (
            <ProviderEntry
              t={props.t}
              backend={backend}
              busy={props.busy === backend.id}
              onToggle={props.onToggle}
              fixed={props.fixed}
            />
          )}
        </For>
      </Show>
    </box>
  )
}

/** A tenth-width bar: readable at a glance, cheap in a 25-column column. */
function bar(fraction: number) {
  const filled = Math.max(0, Math.min(10, Math.round(fraction * 10)))
  return "█".repeat(filled) + "░".repeat(10 - filled)
}

export function detailOf(backend: BackendPanel) {
  const model = backend.loaded
  if (!model) return []
  if (model.loading) {
    const pct = model.progress === undefined ? undefined : Math.round(model.progress * 100)
    const line = !pct ? "allocating…" : `${bar(model.progress!)} ${pct}%`
    return [line, model.stage ?? ""].filter(Boolean)
  }
  const args = model.args
  // llama.cpp reports launch argv; TabbyAPI/others report server-side names.
  const ctx = args["ctx-size"] ?? args["context"]
  const kv = args["cache-type-k"] ?? args["cache"]
  const ngl = args["gpu-layers"] ?? args["n-gpu-layers"]
  const first = [ctx ? `${ctx} ctx` : "", kv ? `${kv} KV` : ""].filter(Boolean).join(" · ")
  const second = [
    ngl ? `ngl ${ngl}` : "",
    args["tensor-split"] ? `split ${args["tensor-split"]}` : "",
    args["slots"] ? `${args["slots"]} slots` : "",
    args["draft"] ?? "",
    args["threads"] ? `${args["threads"]} threads` : "",
  ]
    .filter(Boolean)
    .join(" · ")
  return [first, second].filter(Boolean)
}

export function Model(props: { t: Tokens; data: PanelData; stacked?: boolean; onChange?: () => void; fixed?: boolean }) {
  const withModel = createMemo(() => props.data.backends.filter((backend) => backend.loaded))
  const grouped = createMemo(() => withModel().length > 1)
  // A GPU-less host (CPU-only, Termux) has no gpus[0]; the JSX below is
  // evaluated eagerly, so it must be safe before any <Show> guard runs.
  const vram = () => {
    const gpu = props.data.gpus[0]
    return gpu ? `VRAM ${gib(gpu.usedMiB)}/${gib(gpu.totalMiB)}G` : undefined
  }
  return (
    <box flexDirection="column" flexGrow={props.fixed ? 1 : undefined}>
      <Show when={props.stacked}>
        <text fg={props.t.muted}>MODEL</text>
      </Show>
      <Show when={vram() && withModel().length > 0}>
        <text fg={props.t.muted} wrapMode="none">{vram()}</text>
      </Show>
      <Show
        when={withModel().length > 0}
        fallback={
          <text fg={props.t.muted} wrapMode="none">
            no model
          </text>
        }
      >
        <For each={withModel()}>
          {(backend) => (
            <box flexDirection="column">
              <Show when={grouped()}>
                <text fg={props.t.muted} wrapMode="none">
                  {backend.name}
                </text>
              </Show>
              {/* ids carry a publisher prefix; wrap rather than truncate */}
              <text
                fg={backend.loaded!.loading ? props.t.warning : props.t.base}
                wrapMode="word"
                onMouseUp={() => props.onChange?.()}
              >
                {backend.loaded!.loading ? `◐ ${backend.loaded!.id}` : backend.loaded!.id}
              </text>
              <For each={detailOf(backend)}>
                {(line) => (
                  <text fg={props.t.muted} wrapMode="word">
                    {line}
                  </text>
                )}
              </For>
            </box>
          )}
        </For>
      </Show>
      {/* Fixed footer, same rule as the provider column. */}
      <Show when={props.fixed}>
        <box flexGrow={1} />
      </Show>
      <Show when={props.onChange}>
        <text fg={props.t.primary} wrapMode="none" onMouseUp={() => props.onChange?.()}>
          [change]
        </text>
      </Show>
    </box>
  )
}

/** V2 replacement for api.state.provider: cached, location-scoped provider data. */
async function isRegistered(context: Context): Promise<boolean> {
  try {
    const location = context.location ?? context.data.location.default()
    await context.data.location.provider.sync(location)
    const known = new Set(BACKENDS.flatMap((backend) => {
      const spec = specById(backend.id)
      return spec ? [backend.id, backend.providerName] : []
    }))
    return (context.data.location.provider.list(location) ?? []).some((item: any) => known.has(item?.id))
  } catch {
    return true
  }
}

/** One source of truth for every mount: first mount polls, last mount stops. */
const [data, setData] = createSignal<PanelData>({ backends: [], gpus: [], registered: true })
const [live, setLive] = createSignal<Record<string, LoadEvent>>({})
let mounted = 0
let stopPolling: (() => void) | undefined
let stopWatching: (() => void) | undefined

async function refresh(context: Context) {
  const [gpuStats, sysStat] = await Promise.all([gpus().catch(() => []), system().catch(() => undefined)])
  const backends = await Promise.all(
    ACTIVE_BACKENDS.map(async (backend) => {
      const status = await backend.status().catch<ProviderStatus>(() => ({ state: "stopped" }))
      const polled = status.state === "running" ? await backend.loaded().catch(() => undefined) : undefined
      const event = live()[backend.id]
      const loaded =
        event?.loading === true
          ? { id: event.model || polled?.id || "", args: polled?.args ?? {}, ...event }
          : polled
      const rssMiB = status.state === "running" ? await serverRss(backend.id).catch(() => undefined) : undefined
      return { id: backend.id, name: backend.name, status, loaded, rssMiB }
    }),
  )
  setData({
    backends: backends.filter((backend) => backend.status.state !== "unconfigured"),
    gpus: gpuStats,
    memory: sysStat,
    registered: await isRegistered(context),
  })
}

function startPolling(context: Context) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = async () => {
    await refresh(context)
    if (stopped) return
    const loading =
      Object.values(untrack(live)).some((event) => event.loading) ||
      untrack(data).backends.some((backend) => backend.loaded?.loading)
    timer = setTimeout(tick, loading ? POLL_LOADING_MS : POLL_MS)
  }
  void tick()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}

function startWatching(context: Context) {
  const stops = ACTIVE_BACKENDS.map((backend) =>
    backend.watch((event) => {
      setLive((current) => ({ ...current, [backend.id]: event }))
      void refresh(context)
    }),
  )
  return () => stops.forEach((stop) => stop())
}

export function usePanelData(context: Context) {
  onMount(() => {
    mounted++
    if (mounted === 1) {
      stopPolling = startPolling(context)
      stopWatching = startWatching(context)
    }
    onCleanup(() => {
      mounted--
      if (mounted > 0) return
      stopPolling?.()
      stopWatching?.()
      stopPolling = undefined
      stopWatching = undefined
    })
  })
  return data
}

/** SIGUSR2 is opencode's only config-reload path. Home screen only. */
function requestReload(context: Context): boolean {
  if (context.ui.router.current().type !== "home") return false
  if (process.platform === "win32") return false
  try {
    process.kill(process.pid, "SIGUSR2")
    return true
  } catch {
    return false
  }
}

/** Once the backend is up but opencode has not picked it up, reload — once. */
export function useAutoReload(context: Context, source: () => PanelData) {
  let fired = false
  createEffect(() => {
    const ready = source().backends.some((backend) => backend.status.state === "running")
    if (!ready || source().registered !== false) {
      if (source().registered) fired = false
      return
    }
    if (fired) return
    fired = requestReload(context)
  })
}
