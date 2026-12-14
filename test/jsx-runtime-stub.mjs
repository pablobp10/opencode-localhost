// Minimal stand-in for @opentui/solid/jsx-runtime so components can be
// rendered in plain Node without a TUI renderer. Solid's Show/For still run,
// and function components are invoked exactly like the real runtime does.
import { createComponent } from "solid-js"

export function jsx(type, props) {
  if (typeof type === "function") return createComponent(type, props)
  return { type, props }
}
export function jsxs(type, props) {
  return jsx(type, props)
}
export const Fragment = "Fragment"
