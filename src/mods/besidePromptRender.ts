/**
 * The gutter's two chains (F-25): one `ui.render` for `BesidePrompt` per plugin
 * that hooks it, each drawing that plugin's cell, then one for
 * `BesidePromptList`, which hides or orders the cells. Never rejects.
 */

import type { ModDispatcher } from './ModDispatcher'
import { errorMessage } from './chainRules'
import {
  RENDER_SURFACE,
  type RenderInput,
  type RenderOutcome,
  type RenderSection,
} from './modRender'
import { isRenderAnswer, validateRenderTree } from './modRenderValidate'
import {
  BESIDE_PROMPT_COMPONENT,
  BESIDE_PROMPT_LIST_COMPONENT,
  BESIDE_PROMPT_REQUEST_ID,
  besideOrderProblem,
  cellTreeProblem,
  fitCells,
  hearsBesideList,
  hooksBesidePrompt,
  isCell,
  rowOfCells,
  type BesidePromptRenderProps,
} from './besidePromptCells'

export type BesidePromptChains = {
  dispatcher: Pick<ModDispatcher, 'dispatch' | 'matchersFor' | 'hasHooksFor'>
  report(line: string): void
  /** Refusals already reported, by line: the gutter is re-asked on each
   *  render, so a permanently refused cell is reported once, not per cast. */
  reportedRefusals?: Set<string>
  /** A refused tree is nobody's: its handlers are dropped. */
  dropTree(tree: unknown): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const NO_CELL = { type: 'engine', ref: 0 } as const

/**
 * Draws the gutter: the cells of every plugin whose hook drew one, in the
 * order `BesidePromptList` settles, those that do not fit `maxColumns` left
 * out from the last; one row and `sections`. `engine` when no cell is left, a
 * chain failed, or `signal` aborted. A refused tree fails that hook alone; a
 * refused order leaves the cells in chain order.
 */
export async function renderBesidePrompt(
  chains: BesidePromptChains,
  input: { props: BesidePromptRenderProps; viewport?: RenderInput['viewport']; key: string },
  signal?: AbortSignal,
): Promise<RenderOutcome> {
  const { dispatcher } = chains
  const frame = {
    surface: RENDER_SURFACE,
    requestId: BESIDE_PROMPT_REQUEST_ID,
    ...(input.viewport ? { viewport: input.viewport } : {}),
  }
  const common = { ...(signal ? { signal } : {}), scope: { render: { key: input.key } } }
  const plugins = [
    ...new Set(
      dispatcher
        .matchersFor('ui.render')
        .filter(link => hooksBesidePrompt(link.matcher))
        .map(link => link.plugin),
    ),
  ]
  let cells: RenderSection[] = []
  for (const plugin of plugins) {
    let tree: unknown
    try {
      tree = await dispatcher.dispatch(
        'ui.render',
        { ...frame, component: BESIDE_PROMPT_COMPONENT, plugin, props: input.props },
        async () => NO_CELL,
        {
          ...common,
          ownerKey: 'plugin',
          accepts: (answer, by) => {
            if (!isRenderAnswer(answer)) return false
            const checked = validateRenderTree(answer, { anchors: true })
            const reason = checked.ok ? cellTreeProblem(answer) : checked.reason
            if (reason === null) return true
            const line = `${by}: ui.render (${BESIDE_PROMPT_COMPONENT}) refused: ${reason}; the gutter was drawn without it`
            if (!chains.reportedRefusals?.has(line)) {
              chains.reportedRefusals?.add(line)
              chains.report(line)
            }
            chains.dropTree(answer)
            return false
          },
        },
      )
    } catch (error) {
      if (!signal?.aborted) chains.report(`mods: ui.render (${BESIDE_PROMPT_COMPONENT}) failed: ${errorMessage(error)}; no cell was drawn`)
      return { kind: 'engine' }
    }
    if (signal?.aborted) return { kind: 'engine' }
    if (isCell(tree)) cells.push({ plugin, tree })
  }
  if (cells.length > 0 && dispatcher.hasHooksFor('ui.render', hearsBesideList)) {
    const handed = cells.map(cell => cell.plugin)
    const order: { kept?: string[] } = {}
    try {
      await dispatcher.dispatch(
        'ui.render',
        { ...frame, component: BESIDE_PROMPT_LIST_COMPONENT, props: { plugins: handed } },
        (arrived: unknown) => {
          const props = isRecord(arrived) ? arrived.props : undefined
          const problem = besideOrderProblem(handed, props)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          order.kept = [...(props as { plugins: string[] }).plugins]
          return NO_CELL
        },
        {
          ...common,
          admits: hearsBesideList,
          // A tree of a hook's own is no order: that hook is passed over.
          accepts: answer => isRecord(answer) && answer.type === 'engine',
        },
      )
      // An order no hook handed on leaves no cell.
      cells = (order.kept ?? []).map(plugin => cells.find(cell => cell.plugin === plugin)!)
    } catch (error) {
      if (signal?.aborted) return { kind: 'engine' }
      chains.report(`mods: ui.render (${BESIDE_PROMPT_LIST_COMPONENT}) refused: ${errorMessage(error)}; the cells were drawn in chain order`)
    }
  }
  const fitted = fitCells(cells, input.props.maxColumns).map(cell => ({ plugin: cell.plugin, tree: cell.tree }))
  if (fitted.length === 0) return { kind: 'engine' }
  return { kind: 'tree', tree: rowOfCells(fitted), sections: fitted, plugins: fitted.map(cell => cell.plugin) }
}
