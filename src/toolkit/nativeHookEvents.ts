/**
 * Contract: the events the engine and the toolkit raise on the native hook tier
 * (F-26), with the payload (`e`) and the live object each carries.
 */
import type { AgentToolMeta } from './toolContract'
import type { QueryRuntimeDeps, QueryStopHookParams } from '../runtime/interfaces/QueryRuntimeDeps'

export const NATIVE_EVENTS = Object.freeze({
  /** Outer, observe. A call of a tool batch is about to run. live: ToolCallContext. */
  toolStarted: 'tool.started',
  /** Outer, observe. That call is closed, however it ended. live: ToolCallContext. */
  toolSettled: 'tool.settled',
  /** Observe. A submission starts streaming. live: none. */
  turnStreamStart: 'turn.streamStart',
  /** Observe. That submission stopped streaming, however it ended. live: none. */
  turnStreamEnd: 'turn.streamEnd',
  /** Observe. The turn starts background work of `background` kind. live: the turn environment. */
  turnBackground: 'turn.background',
  /** Around, answers rows. Context rows gathered at `stage`; core answers the engine's own.
   *  live: the turn environment. */
  rowsGather: 'rows.gather',
  /** Around, answers a TurnEndVerdict. A turn ends without tool calls; core runs the
   *  loop-counter reset, the turn-end check and the Stop hooks. live: the call context. */
  turnEnd: 'turn.end',
  /** Around, answers a boolean. Whether the prompt is rendered again after a tool
   *  step; core answers false. live: the loop's AgentLoopState. */
  promptRerender: 'prompt.rerender',
  /** Around, answers a ToolPermissionVerdict. The permission verdict for one call;
   *  core is the engine's own decision. A link may turn it stricter, never lift a
   *  deny. live: ToolCallContext. */
  toolPermission: 'tool.permission',
  /** Around, answers a ShellCwdOutcome. A pure `cd` moves the session's shell
   *  cwd; core applies `target` on the host and answers the cwd it applied. A
   *  link may apply another directory instead. live: ToolCallContext. */
  shellCwd: 'shell.cwd',
} as const)

export type ToolStartedEvent = { toolName: string; input: unknown }
export type ToolSettledEvent = {
  toolName: string
  agentMeta: AgentToolMeta | undefined
  succeeded: boolean
}
export type TurnStreamEvent = { sessionId: string }
export type TurnBackgroundEvent = { background: string; input: unknown }
export type RowsGatherStage = 'turnStart' | 'afterTools' | 'afterCompaction'
export type RowsGatherEvent = { stage: RowsGatherStage }
export type TurnEndEvent = { params: QueryStopHookParams; logEvent: QueryRuntimeDeps['logEvent'] }
export type PromptRerenderEvent = { calls: ReadonlyArray<{ toolName: string }> }
export type ToolPermissionEvent = {
  toolName: string
  input: Record<string, unknown>
  /** The call is being decided again after the person approved an ask. */
  resumed: boolean
}
export type ShellCwdEvent = {
  /** The directory the `cd` names, host-native and absolute. */
  target: string
}
export type ShellCwdOutcome = {
  /** The cwd the host applied. */
  cwd: string
  /** Set when a link applied another directory than `target`: why. */
  refused?: string
}
