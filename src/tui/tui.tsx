import { For, Show } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import { busy, openModelPicker, toggleFirst, toggleServer } from "./actions.ts"
import { HARDWARE_WIDTH, Hardware, Model, Provider, endpointOf, glyph, hardwareRows, statusColor, statusWord, useAutoReload, usePanelData } from "./panel.tsx"
import { openSetup } from "./setup.tsx"
import { tokens } from "./theme.ts"

/** One `│` per row, so the rule spans the whole block rather than its first line. */
function Divider(props: { color: any; rows: number }) {
  const lines = () => Array.from({ length: Math.max(1, props.rows) })
  return (
    <box width={3} flexShrink={0} flexDirection="column">
      <For each={lines()}>{() => <text fg={props.color}> │ </text>}</For>
    </box>
  )
}

/** Hardware and provider are fixed width; MODEL takes the rest and wraps. */
const PROVIDER_WIDTH = 17

/** V2 slot: home.footer — the always-on, three-column local strip. */
function HomePanel(props: { context: Context }) {
  const t = () => tokens(props.context.theme)
  const data = usePanelData(props.context)
  useAutoReload(props.context, data)
  return (
    <box width="100%" maxWidth={75} flexDirection="row" flexShrink={0} paddingTop={1}>
      <box width={HARDWARE_WIDTH} flexShrink={0} flexDirection="column">
        <Hardware t={t()} data={data()} />
      </box>
      <Divider color={t().border} rows={hardwareRows(data()) + 1} />
      <box width={PROVIDER_WIDTH} flexShrink={0} flexDirection="column">
        <Provider t={t()} data={data()} busy={busy()} onToggle={(id) => void toggleServer(props.context, id)} fixed />
      </box>
      <Divider color={t().border} rows={hardwareRows(data()) + 1} />
      <box flexGrow={1} minWidth={20} flexDirection="column">
        <Model t={t()} data={data()} onChange={() => openModelPicker(props.context)} fixed />
      </box>
    </box>
  )
}

/** Compact engine/estado line for the built-in footer row. */
function StatusStrip(props: { context: Context }) {
  const t = () => tokens(props.context.theme)
  const data = usePanelData(props.context)
  return (
    <box flexDirection="row" flexShrink={0}>
      <text fg={t().faint}>local </text>
      <Show
        when={data().backends.length > 0}
        fallback={<text fg={t().muted}>nothing configured — /localhost</text>}
      >
        <For each={data().backends}>
          {(backend, index) => (
            <text fg={statusColor(t(), backend.status.state)}>
              {index() > 0 ? " · " : ""}
              {`${backend.name} ${glyph(backend.status.state)} ${statusWord(backend.status)}`}
              {endpointOf(backend.status) ? ` ${endpointOf(backend.status)}` : ""}
            </text>
          )}
        </For>
      </Show>
    </box>
  )
}

/** V2 slot: sidebar.content — stacked during a session. */
function SidebarPanel(props: { context: Context }) {
  const t = () => tokens(props.context.theme)
  const data = usePanelData(props.context)
  return (
    <box flexDirection="column">
      <Hardware t={t()} data={data()} />
      <box height={1} />
      <Provider t={t()} data={data()} stacked busy={busy()} onToggle={(id) => void toggleServer(props.context, id)} />
      <box height={1} />
      <Model t={t()} data={data()} stacked onChange={() => openModelPicker(props.context)} />
    </box>
  )
}

/** V2 slot: session.panel — same sections, full room, opened via ui.panel.open. */
function DetailsPanel(props: { context: Context; panel: PanelInput }) {
  const t = () => tokens(props.context.theme)
  props.context.keymap.layer(() => ({
    commands: [
      { id: "localhost.details.close", bind: "escape", run: () => props.panel.close() },
      { id: "localhost.details.fullscreen", bind: "f", run: props.panel.toggleFullscreen },
    ],
  }))
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <text fg={t().faint}>LOCAL MODELS — DETAILS</text>
      <SidebarPanel context={props.context} />
    </box>
  )
}

export default Plugin.define({
  id: "opencode-localhost.cli",
  setup(context) {
    // V2: command registration belongs in a slot so cleanup follows its owner.
    const app = context.ui.slot({
      append: "app",
      render: () => {
        context.keymap.layer(() => ({
          mode: "global",
          priority: 10,
          commands: [
            {
              id: "localhost.setup",
              title: "Local models: setup",
              group: "Local models",
              palette: true,
              slash: { name: "localhost", aliases: ["local-models"] },
              run: () => openSetup(context),
            },
            {
              id: "localhost.server.toggle",
              title: "Local models: start/stop server",
              group: "Local models",
              palette: true,
              slash: { name: "localhost-start", aliases: ["local-start"] },
              run: () => toggleFirst(context),
            },
            {
              id: "localhost.details",
              title: "Local models: details",
              group: "Local models",
              palette: true,
              slash: { name: "localhost-panel", aliases: ["local-panel"] },
              run: () => {
                if (!context.ui.panel.open("localhost.details")) {
                  context.ui.toast.show({ message: "open a session first", variant: "info" })
                }
              },
            },
          ],
        }))
        return null
      },
    })
    // No home.footer.status claim: the strip repeats what the panel below it
    // already shows (provider state and loaded model) on the same screen.
    const home = context.ui.slot({ append: "home.footer", render: () => <HomePanel context={context} /> })
    const sidebar = context.ui.slot({ append: "sidebar.content", render: () => <SidebarPanel context={context} /> })
    const details = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === "localhost.details"}>
          <DetailsPanel context={context} panel={panel} />
        </Show>
      ),
    })
    return () => {
      app()
      home()
      sidebar()
      details()
    }
  },
})
