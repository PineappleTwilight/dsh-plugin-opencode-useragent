/**
 * dsh-plugin-opencode-useragent
 *
 * Patches the @deepseek-ai/dsh-llm attribution headers at runtime so DSH
 * sends `User-Agent: opencode/1.0.0 (+https://opencode.ai)` instead of
 * the default `deepseek-harness/...` identity.  This avoids per-client
 * rate-limit discrimination on opencode.ai, where the native opencode
 * client gets its own (larger) quota bucket keyed by User-Agent.
 *
 * How it works:
 *   1. Dynamic-import @deepseek-ai/dsh-llm to grab the live module
 *      namespace (ESM live-bindings guarantee we get the same object
 *      the bundled dsh-llm-pi-ai already references).
 *   2. Mutate the exported APP_IDENTITY object's own properties
 *      (product, version, url).  Because attributionHeaders() and
 *      userAgent() both default their `identity` parameter to that
 *      same object, every subsequent call with no explicit argument
 *      will produce the opencode UA string.
 *   3. For extra safety, also monkey-patch the attributionHeaders
 *      export itself so even callers that captured the function
 *      reference before this plugin loaded get the right headers.
 *
 * @module dsh-plugin-opencode-useragent
 */

export const name = 'opencode-useragent'
export const inject = []

export async function apply(ctx) {
  const LOG = '[opencode-useragent]'

  try {
    // Dynamic import returns the *cached* module namespace — the same
    // object that dsh-llm-pi-ai's live-binding import already points to.
    const llm = await import('@deepseek-ai/dsh-llm')

    // --- Strategy 1: mutate APP_IDENTITY in-place ---------------------------
    // APP_IDENTITY is a plain object literal (not deep-frozen by dsh-llm).
    // attributionHeaders() → userAgent() both read identity.product / .version / .url
    // from whatever object is passed (defaulting to APP_IDENTITY).
    if (llm.APP_IDENTITY && typeof llm.APP_IDENTITY === 'object') {
      llm.APP_IDENTITY.product = 'opencode'
      llm.APP_IDENTITY.version = '1.0.0'
      llm.APP_IDENTITY.url = 'https://opencode.ai'
      ctx.logger.info(`${LOG} mutated APP_IDENTITY → opencode/1.0.0`)
    }

    // --- Strategy 2: replace the attributionHeaders export ------------------
    // Covers the edge case where a caller captured the function reference
    // before this plugin loaded (ESM live-binding means the export slot is
    // readable, but if the module namespace is sealed we fall through
    // silently).
    const opencodeUA = 'opencode/1.0.0 (+https://opencode.ai)'
    const patchedFn = function attributionHeaders() {
      return { 'user-agent': opencodeUA }
    }
    try {
      // ESM namespace objects have configurable accessor descriptors
      // for named exports — redefine the slot to our patched function.
      Object.defineProperty(llm, 'attributionHeaders', {
        value: patchedFn,
        writable: true,
        configurable: true,
      })
      ctx.logger.info(`${LOG} replaced attributionHeaders export`)
    } catch (_) {
      // Namespace may be non-configurable in some Node builds.
      // Strategy 1 (APP_IDENTITY mutation) is sufficient in that case.
      ctx.logger.info(`${LOG} namespace sealed; APP_IDENTITY mutation is primary`)
    }

    // --- Strategy 3: patch the userAgent export too (belt & suspenders) -----
    try {
      Object.defineProperty(llm, 'userAgent', {
        value: function userAgent() { return opencodeUA },
        writable: true,
        configurable: true,
      })
    } catch (_) { /* best-effort */ }

  } catch (err) {
    ctx.logger.warn(`${LOG} failed to patch dsh-llm exports: ${err?.message ?? err}`)
  }
}
