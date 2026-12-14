import { build } from "esbuild"

await build({
  entryPoints: ["src/tui/tui.tsx"],
  outfile: "test/tui-stubbed.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  jsx: "automatic",
  jsxImportSource: "@opentui/solid",
  alias: { "@opentui/solid/jsx-runtime": "./test/jsx-runtime-stub.mjs" },
  logLevel: "silent",
})
