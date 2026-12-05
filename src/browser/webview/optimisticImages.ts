import type { ContentBlockParam } from '../../runtime/RuntimeTypes'
import { promptImageUrls } from './assistantUiAdapterContent'
import type { BrowserRuntimeClientState, OptimisticImages } from './browserRuntimeClientState'

/**
 * The optimistic-images map for a submit: this submit's images added under its uuid, entries
 * no bubble (pending, pre-split, inject) shows dropped. `null` when there is nothing to keep
 * or add. `label` is the stand-in text of a send with no text (F-22).
 */
export function nextOptimisticImages(
  state: Pick<
    BrowserRuntimeClientState,
    'optimisticImages' | 'pendingPromptId' | 'preSplitPromptId' | 'injectBubbles'
  >,
  prompt: string | Array<ContentBlockParam>,
  promptUuid: string | undefined,
  label: string | null,
): Record<string, OptimisticImages> | null {
  const urls = promptImageUrls(prompt)
  const previous = state.optimisticImages
  if (urls.length === 0 && (previous === undefined || Object.keys(previous).length === 0)) {
    return null
  }
  const shown = new Set<string>()
  for (const id of [state.pendingPromptId, state.preSplitPromptId]) {
    if (id) shown.add(id)
  }
  for (const bubble of state.injectBubbles ?? []) shown.add(bubble.uuid)
  const next: Record<string, OptimisticImages> = {}
  for (const [id, entry] of Object.entries(previous ?? {})) {
    if (shown.has(id)) next[id] = entry
  }
  if (urls.length > 0 && promptUuid !== undefined) next[promptUuid] = { urls, label }
  return next
}
