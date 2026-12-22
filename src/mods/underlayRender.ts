/**
 * The underlay's two chains (F-25): one `ui.render` for `Underlay` per plugin
 * that hooks it, each drawing that plugin's layer, then one for
 * `UnderlayList`, which orders the layers. Never rejects.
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
  UNDERLAY_COMPONENT,
  UNDERLAY_LIST_COMPONENT,
  UNDERLAY_REQUEST_ID,
  hearsUnderlayList,
  hooksUnderlay,
  isUnderlayLayer,
  stackLayers,
  underlayOrderProblem,
  underlayTreeProblem,
  type UnderlayRenderProps,
} from './underlayLayers'

export type UnderlayChains = {
  dispatcher: Pick<ModDispatcher, 'dispatch' | 'matchersFor' | 'hasHooksFor'>
  report(line: string): void
  /** A refused tree is nobody's: its handlers are dropped. */
  dropTree(tree: unknown): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const NO_LAYER = { type: 'engine', ref: 0 } as const

/**
 * Draws the underlay: the layers of every plugin whose hook drew one, first
 * on top, as one tree and as `sections`. `engine` when no layer is left, a
 * chain failed, or `signal` aborted. A hook's refused tree fails that hook
 * alone; a refused order leaves the layers in chain order.
 */
export async function renderUnderlay(
  chains: UnderlayChains,
  input: { props: UnderlayRenderProps; viewport?: RenderInput['viewport']; key: string },
  signal?: AbortSignal,
): Promise<RenderOutcome> {
  const { dispatcher } = chains
  const frame = {
    surface: RENDER_SURFACE,
    requestId: UNDERLAY_REQUEST_ID,
    ...(input.viewport ? { viewport: input.viewport } : {}),
  }
  const common = { ...(signal ? { signal } : {}), scope: { render: { key: input.key } } }
  const plugins = [
    ...new Set(
      dispatcher
        .matchersFor('ui.render')
        .filter(link => hooksUnderlay(link.matcher))
        .map(link => link.plugin),
    ),
  ]
  let layers: RenderSection[] = []
  for (const plugin of plugins) {
    let tree: unknown
    try {
      tree = await dispatcher.dispatch(
        'ui.render',
        { ...frame, component: UNDERLAY_COMPONENT, plugin, props: input.props },
        async () => NO_LAYER,
        {
          ...common,
          ownerKey: 'plugin',
          accepts: (answer, by) => {
            if (!isRenderAnswer(answer)) return false
            const checked = validateRenderTree(answer)
            const reason = checked.ok ? underlayTreeProblem(answer) : checked.reason
            if (reason === null) return true
            chains.report(`${by}: ui.render (${UNDERLAY_COMPONENT}) refused: ${reason}; the underlay was drawn without it`)
            chains.dropTree(answer)
            return false
          },
        },
      )
    } catch (error) {
      if (!signal?.aborted) chains.report(`mods: ui.render (${UNDERLAY_COMPONENT}) failed: ${errorMessage(error)}; no underlay was drawn`)
      return { kind: 'engine' }
    }
    if (signal?.aborted) return { kind: 'engine' }
    if (isUnderlayLayer(tree)) layers.push({ plugin, tree })
  }
  if (layers.length > 0 && dispatcher.hasHooksFor('ui.render', hearsUnderlayList)) {
    const handed = layers.map(layer => layer.plugin)
    const order: { kept?: string[] } = {}
    try {
      await dispatcher.dispatch(
        'ui.render',
        { ...frame, component: UNDERLAY_LIST_COMPONENT, props: { plugins: handed } },
        (arrived: unknown) => {
          const props = isRecord(arrived) ? arrived.props : undefined
          const problem = underlayOrderProblem(handed, props)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          order.kept = [...((props as { plugins: string[] }).plugins)]
          return NO_LAYER
        },
        {
          ...common,
          admits: hearsUnderlayList,
          // A tree of a hook's own is no order: that hook is passed over.
          accepts: answer => isRecord(answer) && answer.type === 'engine',
        },
      )
      // An order no hook handed on leaves no layer.
      layers = (order.kept ?? []).map(plugin => layers.find(layer => layer.plugin === plugin)!)
    } catch (error) {
      if (signal?.aborted) return { kind: 'engine' }
      chains.report(`mods: ui.render (${UNDERLAY_LIST_COMPONENT}) refused: ${errorMessage(error)}; the layers were drawn in chain order`)
    }
  }
  if (layers.length === 0) return { kind: 'engine' }
  return { kind: 'tree', tree: stackLayers(layers), sections: layers, plugins: layers.map(layer => layer.plugin) }
}
