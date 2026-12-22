/**
 * One `ui.render` at a plugin's own address (F-25): a component another
 * hook asked for with `$.ui.render`, or a row the plugin named in its own
 * `$.session.append`. Only hooks whose matcher names `plugin` hear it, the
 * named plugin's beneath every other's. Never rejects but for an abort.
 */

import type { ModDispatcher } from './ModDispatcher'
import type { DispatchContext } from './modTypes'
import { errorMessage } from './chainRules'
import { type RenderElement } from './modRender'
import { isRenderAnswer, validateRenderTree } from './modRenderValidate'
import { holdPropElements, namesPlugin, placeHeldElements, type PluginRenderInput } from './modPluginSites'

export type PluginSiteRaise = {
  dispatcher: Pick<ModDispatcher, 'dispatch'>
  e: PluginRenderInput
  /** What `next(e)` ends in: a fresh tree per call. */
  bottom: () => RenderElement
  context?: DispatchContext
  signal?: AbortSignal
  /** The drawing the site is part of: its `$.state` reads redraw it. */
  scope: unknown
  report(line: string): void
  /** A refused tree is nobody's: its handlers are dropped. */
  dropTree(tree: unknown): void
}

/**
 * The tree the chain settled on, the caller's elements from `props` put back
 * where they were placed; `isBottom` when no hook's tree stands (none drew,
 * each one drawn was refused, or the chain failed).
 */
export async function drawPluginSite(raise: PluginSiteRaise): Promise<{ tree: RenderElement; isBottom: boolean }> {
  const { e, dispatcher } = raise
  const address = `${e.plugin}.${e.component}`
  const held = holdPropElements(e.props)
  let bottomTree: RenderElement | undefined
  const core = (): RenderElement => {
    bottomTree = raise.bottom()
    return bottomTree
  }
  // Each hook's tree is judged with the caller's elements in place, as it answers.
  const judged = (answer: unknown): { tree: RenderElement } | { reason: string } => {
    if (!isRenderAnswer(answer)) return { reason: 'the answer is not an element' }
    const placed = placeHeldElements(answer, held.placed)
    if ('problem' in placed) return { reason: placed.problem }
    const checked = validateRenderTree(placed.tree)
    return checked.ok ? { tree: checked.tree } : { reason: checked.reason }
  }
  const refused: Array<{ plugin: string; tree: unknown; reason: string }> = []
  let result: unknown
  try {
    result = await dispatcher.dispatch('ui.render', { ...e, props: held.props }, core, {
      ...(raise.context ? { context: raise.context } : {}),
      ...(raise.signal ? { signal: raise.signal } : {}),
      scope: raise.scope,
      ownerKey: 'plugin',
      admits: namesPlugin,
      lastPlugin: e.plugin,
      accepts: (answer, plugin) => {
        const verdict = judged(answer)
        if ('reason' in verdict) refused.push({ plugin, tree: answer, reason: verdict.reason })
        return !('reason' in verdict)
      },
    })
  } catch (error) {
    if (raise.signal?.aborted) throw error
    raise.report(`mods: ui.render (${address}) failed: ${errorMessage(error)}; the component was drawn empty`)
    for (const each of refused) raise.dropTree(each.tree)
    return { tree: raise.bottom(), isBottom: true }
  }
  const isBottom = result === bottomTree
  for (const each of refused) {
    raise.report(
      `${each.plugin}: ui.render (${address}) refused: ${each.reason}; ${isBottom ? 'nothing drew it' : 'the rest was drawn without it'}`,
    )
    raise.dropTree(each.tree)
  }
  if (isBottom) return { tree: bottomTree as RenderElement, isBottom: true }
  const verdict = judged(result)
  if ('reason' in verdict) {
    raise.report(`hooks: ui.render (${address}) refused: ${verdict.reason}; nothing drew it`)
    raise.dropTree(result)
    return { tree: raise.bottom(), isBottom: true }
  }
  return { tree: verdict.tree, isBottom: false }
}
