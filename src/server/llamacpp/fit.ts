/**
 * The largest context the backend will really accept.
 *
 * The memory budget is an estimate: it knows the KV size and the weights, but
 * not what the backend does with them (graph buffers, alignment, the GPU's own
 * overhead). llama-fit-params answers the real question for a concrete set of
 * flags, so once the estimate gives an upper bound, bisect with the backend as
 * the oracle. Every probe is a multiple of `step`, and `lo` is assumed to fit.
 */
export async function fitMaxCtx(
  fits: (ctx: number) => Promise<boolean>,
  hi: number,
  lo: number,
  step = 1024,
): Promise<number> {
  if (hi <= lo) return lo
  if (await fits(hi)) return hi
  while (lo + step < hi) {
    const mid = Math.floor((lo + hi) / 2 / step) * step
    // The integer midpoint can land on lo in a narrow range: stop rather than
    // probe the same value forever.
    if (mid <= lo) break
    if (await fits(mid)) lo = mid
    else hi = mid
  }
  return lo
}
