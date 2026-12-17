import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { createRoot } from "solid-js"
import sourceBuild from "./tui-stubbed.mjs"

// Same shipped dist, only the TUI renderer import swapped for the Node stub.
const dist = readFileSync(new URL("../dist/tui.js", import.meta.url), "utf8").replaceAll(
  '"@opentui/solid/jsx-runtime"',
  '"./jsx-runtime-stub.mjs"',
)
writeFileSync(new URL("./tui-dist-stubbed.mjs", import.meta.url), dist)
const distBuild = (await import("./tui-dist-stubbed.mjs")).default

const ctx = () => {
  const commands = []
  return {
    commands,
    theme: {
      text: {
        base: {},
        muted: {},
        faint: {},
        action: { primary: { base: {} } },
        feedback: {
          success: { base: {} },
          warning: { base: {} },
          error: { base: {} },
        },
      },
      border: { base: {} },
    },
    ui: {
      slot: () => () => {},
      router: { current: () => ({ type: "home" }) },
      toast: { show() {} },
      panel: { open: () => true },
    },
    keymap: {
      layer(fn) {
        commands.push(...(fn()?.commands ?? []))
      },
    },
  }
}

function captureSlots(plugin) {
  const slots = {}
  const context = ctx()
  context.ui.slot = ({ append, render }) => {
    slots[append] = render
    return () => {}
  }
  const cleanup = plugin.setup(context)
  return { slots, context, cleanup }
}

for (const [name, plugin] of [
  ["source build", sourceBuild],
  ["shipped dist", distBuild],
]) {
  const { slots, context, cleanup } = captureSlots(plugin)
  createRoot(() => {
    // The command layer registers the tool-calling check (and the rest).
    assert.doesNotThrow(() => slots["app"](), `${name}: app slot`)
    assert.ok(
      context.commands.some((command) => command.id === "localhost.toolcheck"),
      `${name}: toolcheck command registered`,
    )
    // Termux / CPU-only hosts report zero GPUs; the initial snapshot is empty too.
    assert.doesNotThrow(() => slots["home.footer"](), `${name}: home.footer with zero GPUs`)
    assert.doesNotThrow(() => slots["sidebar.content"](), `${name}: sidebar.content with zero GPUs`)
  })
  cleanup()
  console.log(`ok: ${name} renders slots with zero GPUs`)
}
