import assert from "node:assert/strict"
import { build } from "esbuild"

await build({
  entryPoints: ["test/fit-entry.ts"],
  outfile: "test/fit-bundle.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
})
const { fitMaxCtx } = await import("./fit-bundle.mjs")

const calls = []
const under = (limit) => async (ctx) => {
  calls.push(ctx)
  return ctx <= limit
}

// The backend accepts the whole window: no probing needed beyond the top.
assert.equal(await fitMaxCtx(under(1e9), 64512, 8192), 64512)

// The backend accepts up to 20000: the answer is the largest multiple of
// 1024 that fits, not something above the limit.
assert.equal(await fitMaxCtx(under(20000), 64512, 8192), 19456)

// Nothing fits even at the minimum: report the minimum, the caller warns.
assert.equal(await fitMaxCtx(under(1000), 64512, 8192), 8192)

// Degenerate ranges return the floor without probing.
assert.equal(await fitMaxCtx(under(0), 8192, 8192), 8192)

// Every probe is a multiple of 1024 and inside the range.
calls.length = 0
await fitMaxCtx(under(30000), 64512, 8192)
for (const ctx of calls) {
  assert.equal(ctx % 1024, 0, `${ctx} is aligned`)
  assert.ok(ctx >= 8192 && ctx <= 64512, `${ctx} is in range`)
}

console.log("ok: context is bisected against the backend")
