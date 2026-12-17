import fs from "fs/promises"
import path from "path"
import { configDir } from "../../shared/paths.ts"

/**
 * Does a model actually do tool calling?
 *
 * The GGUF's chat template says whether tools are *rendered*, not whether the
 * model can emit a usable call. That gap matters inside an agent: a model that
 * answers a one-tool prompt but falls apart with five tools looks fine in the
 * picker and fails mid-session. So the question is asked of the running
 * server, with the same shapes opencode sends, and the answer is remembered
 * per model.
 *
 * Optional and explicit: every probe loads the model, which on a phone takes
 * minutes, so this only runs when the user asks for it.
 */

export const CHECK_FILE = path.join(configDir("llamacpp"), "toolcheck.json")

export type ToolCheck = {
  verdict: "supports" | "basic" | "none"
  reason: string
  /** How many of the probes came back with an actual tool call. */
  toolCalls: number
  checks: { control: boolean; simple: boolean; chat: boolean; stress: boolean }
  checked: string
}

type Tool = {
  type: "function"
  function: {
    name: string
    description: string
    parameters: { type: "object"; properties: Record<string, unknown>; required: string[] }
  }
}

function tool(name: string, description: string, properties: Record<string, unknown> = {}): Tool {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required: Object.keys(properties) },
    },
  }
}

const TOOLS = {
  time: tool("get_time", "Current local time"),
  read: tool("read_file", "Read a file", { path: { type: "string" } }),
  run: tool("run_command", "Run a shell command", { command: { type: "string" } }),
  web: tool("search_web", "Search the web", { query: { type: "string" } }),
  note: tool("create_note", "Save a note", { title: { type: "string" }, body: { type: "string" } }),
}

export type Probe = {
  name: keyof ToolCheck["checks"]
  request: Record<string, unknown>
}

/** Four probes, from a plain answer to an agent-shaped stress test. */
export function probes(model: string): Probe[] {
  return [
    {
      name: "control",
      request: {
        model,
        messages: [{ role: "user", content: "Responde únicamente con la palabra OK." }],
        max_tokens: 32,
        temperature: 0,
      },
    },
    {
      name: "simple",
      request: {
        model,
        tools: [TOOLS.time],
        tool_choice: "auto",
        messages: [{ role: "user", content: "¿Qué hora es? Usa la herramienta get_time." }],
        max_tokens: 128,
        temperature: 0,
      },
    },
    {
      name: "chat",
      request: {
        model,
        tools: [TOOLS.time, TOOLS.read, TOOLS.run],
        tool_choice: "auto",
        messages: [{ role: "user", content: "Necesito leer el archivo notas.txt. Usa la herramienta read_file." }],
        max_tokens: 128,
        temperature: 0,
      },
    },
    {
      name: "stress",
      request: {
        model,
        tools: [TOOLS.time, TOOLS.read, TOOLS.run, TOOLS.web, TOOLS.note],
        tool_choice: "auto",
        messages: [
          {
            role: "system",
            content:
              "Eres un agente. Usa las herramientas disponibles, una llamada por paso, sin inventar resultados.",
          },
          {
            role: "user",
            content: "Busca en la web 'clima Madrid' y guarda el resultado en una nota llamada clima. Usa las herramientas.",
          },
        ],
        max_tokens: 256,
        temperature: 0,
      },
    },
  ]
}

type Body = { choices?: { message?: { content?: string | null; tool_calls?: unknown[] } }[] }

export function hasToolCall(body: Body): boolean {
  return (body.choices?.[0]?.message?.tool_calls?.length ?? 0) > 0
}

export function hasContent(body: Body): boolean {
  return !!body.choices?.[0]?.message?.content?.trim()
}

export function verdictOf(checks: ToolCheck["checks"]): { verdict: ToolCheck["verdict"]; reason: string } {
  // A model that cannot make one tool call does not do tools, whatever else
  // it answered: the control chat passing only means it can talk.
  if (!checks.simple) return { verdict: "none", reason: "no tool call" }
  if (checks.control && checks.chat && checks.stress) {
    return { verdict: "supports", reason: "control, tool call, multi-tool and stress all passed" }
  }
  const failed = Object.entries(checks)
    .filter(([, pass]) => !pass)
    .map(([name]) => name)
  return { verdict: "basic", reason: `simple calls work, ${failed.join("/")} failed` }
}

export type CheckOptions = {
  baseURL: string
  model: string
  apiKey?: string
  /** Attempts per probe; a flaky answer is retried. Default 1. */
  tries?: number
  fetch?: typeof fetch
  timeoutMs?: number
}

export async function checkTools(options: CheckOptions): Promise<ToolCheck> {
  const doFetch = options.fetch ?? fetch
  const tries = Math.max(1, options.tries ?? 1)
  const timeout = options.timeoutMs ?? 300_000
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`

  const checks: ToolCheck["checks"] = { control: false, simple: false, chat: false, stress: false }
  let toolCalls = 0
  for (const probe of probes(options.model)) {
    const judge = probe.name === "control" ? hasContent : hasToolCall
    for (let attempt = 0; attempt < tries && !checks[probe.name]; attempt++) {
      try {
        const res = await doFetch(`${options.baseURL}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(probe.request),
          signal: AbortSignal.timeout(timeout),
        })
        if (!res.ok) continue
        const body = (await res.json()) as Body
        checks[probe.name] = judge(body)
      } catch {
        // network error, timeout or bad JSON: this attempt failed
      }
    }
    if (probe.name !== "control" && checks[probe.name]) toolCalls++
  }

  const { verdict, reason } = verdictOf(checks)
  return { verdict, reason, toolCalls, checks, checked: new Date().toISOString() }
}

export async function readChecks(): Promise<Record<string, ToolCheck>> {
  const text = await fs.readFile(CHECK_FILE, "utf8").catch(() => undefined)
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** Merge one verdict in, keeping the others: a check is per model. */
export async function writeCheck(id: string, check: ToolCheck): Promise<void> {
  const all = await readChecks()
  all[id] = check
  await fs.mkdir(path.dirname(CHECK_FILE), { recursive: true }).catch(() => {})
  await fs.writeFile(CHECK_FILE, JSON.stringify(all, null, 2) + "\n").catch(() => {})
}
