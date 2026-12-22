/** The `{ok, reason}` verdict `prompt` and `agent` hooks answer with. */

/** Best-effort JSON parse — tolerates a model that wraps the verdict in prose
 *  or a code fence by extracting the first `{...}` object. */
export function parseHookVerdict(text: string): { ok: boolean; reason?: string } | null {
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s)
    } catch {
      return undefined
    }
  }
  let parsed = tryParse(text.trim())
  if (parsed === undefined) {
    const match = text.match(/\{[\s\S]*\}/)
    if (match) parsed = tryParse(match[0])
  }
  if (!parsed || typeof parsed !== 'object') return null
  const ok = (parsed as { ok?: unknown }).ok
  if (typeof ok !== 'boolean') return null
  const reason = (parsed as { reason?: unknown }).reason
  return { ok, reason: typeof reason === 'string' ? reason : undefined }
}
