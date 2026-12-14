import { createSignal } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"
import { BACKENDS, backendById, specById, tuiSupported } from "./backends.ts"

/** Shared so the strip, sidebar and command never disagree about busy state. */
export const [busy, setBusy] = createSignal<string | undefined>(undefined)

async function notify(context: Context, message: string, variant: "warning" | "error" = "error") {
  context.ui.toast.show({ message, variant })
  await context.attention
    .notify({
      title: "Local models",
      message,
      notification: { when: "blurred" },
      sound: { name: "error", volume: 0.5, when: "always" },
    })
    .catch(() => undefined)
}

/** opencode's own picker; a plugin cannot write prompt state. */
export function openModelPicker(context: Context) {
  try {
    context.keymap.dispatch("model.list")
  } catch {
    context.ui.toast.show({ message: "could not open the model picker", variant: "error" })
  }
}

export async function toggleServer(context: Context, id: string) {
  if (busy()) return
  const backend = backendById(id)
  const spec = specById(id)
  if (!backend || !spec) return
  if (!tuiSupported(spec)) {
    context.ui.toast.show({ message: `${spec.name} is not available on this platform`, variant: "info" })
    return
  }
  setBusy(id)
  let action = "start"
  try {
    const status = await backend.status()
    // A missing binary/models dir is a normal first-install state, not a crash.
    if (status.state === "unconfigured") {
      await notify(
        context,
        status.missing === "binary" ? `${spec.name}: no binary — ${spec.install}` : `${spec.name}: ${status.message}`,
        "warning",
      )
      return
    }
    action = status.state === "running" ? "stop" : "start"
    await (action === "stop" ? backend.stop() : backend.start())
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await notify(context, `${spec.name}: ${action} failed — ${reason}`)
  } finally {
    setBusy(undefined)
  }
}

/** Prefer a configured engine; with one engine this is unambiguous. */
export async function toggleFirst(context: Context) {
  for (const engine of BACKENDS) {
    const spec = specById(engine.id)
    if (!spec || !tuiSupported(spec)) continue
    const state = await engine.status().catch(() => undefined)
    if (state && state.state !== "unconfigured") return toggleServer(context, engine.id)
  }
  const first = BACKENDS.find((engine) => {
    const spec = specById(engine.id)
    return spec ? tuiSupported(spec) : false
  })
  if (first) return toggleServer(context, first.id)
}
