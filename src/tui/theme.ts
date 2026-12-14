import type { RGBA } from "@opentui/core"
import type { Context } from "@opencode/plugin/tui/context"

export type Tokens = {
  base: RGBA
  muted: RGBA
  faint: RGBA
  primary: RGBA
  success: RGBA
  warning: RGBA
  error: RGBA
  border: RGBA
}

/** V2 semantic tokens. Old flat names (theme.text, theme.primary, …) are gone. */
export function tokens(theme: Context["theme"]): Tokens {
  return {
    base: theme.text.base,
    muted: theme.text.muted,
    faint: theme.text.faint,
    primary: theme.text.action.primary.base,
    success: theme.text.feedback.success.base,
    warning: theme.text.feedback.warning.base,
    error: theme.text.feedback.error.base,
    border: theme.border.base,
  }
}
