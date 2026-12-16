/**
 * Security: build a worker init payload from a client's `session.open` (pure). Layers, lowest first:
 * the published host environment; `open.init` (`full` only); per-session answers; the folder (named —
 * any at `full`, below it a known project in the runtime's spelling — else the persisted binding, else
 * the last folder of a forced-folder type, or of any type but chat for a launch by the user). Per-session
 * keys never leak from a lower layer.
 */
import {
  isForcedFolderTemplateType,
  takesLastChoice,
  type PluginTemplateFolderDecl,
} from '../../utils/conversationStoragePaths'
import {
  hostEnvironmentOf,
  type HostEnvironment,
  type SessionOpenPayload,
} from '../runtimeHub/sessionSurface'
import { withoutTraceGates } from './liveTraceGates'
import { DEFAULT_TEMPLATE_TYPE, type AgentRuntimeWorkerInitPayload } from './workerProtocol'

export { hostEnvironmentOf }

export type ComposeSessionInitInput = {
  open: SessionOpenPayload
  hostEnvironment: HostEnvironment | null
  /** The last UI init (`lastInitTemplate`), used for its host half when nothing was published. */
  lastInitTemplate: AgentRuntimeWorkerInitPayload | null
  /** What the session's persisted summary says, when the manager has it at hand. */
  persisted?: { projectRoot?: string; templateType?: string }
  /** The plugin templates in effect, for which of them require a folder (F-25). */
  pluginTemplates?: readonly PluginTemplateFolderDecl[]
}

export type ComposedSessionInit =
  | {
      payload: AgentRuntimeWorkerInitPayload
      /** Set when the folder must come from the user's last folder of this type. */
      needsLastFolderFor: string | null
      /** Set for a launch by the user: the type whose last picked environment a new session takes (F-9). */
      lastChoiceFor: string | null
    }
  | { payload: null; reason: string }

export function composeSessionInit(input: ComposeSessionInitInput): ComposedSessionInit {
  const { open } = input
  const init = open.init ?? {}
  const base =
    input.hostEnvironment ?? (input.lastInitTemplate ? hostEnvironmentOf(input.lastInitTemplate) : null)
  // The trace gates are not copied from the published environment: a gate the
  // opener does not state stays unstated, so the session follows the publish.
  const merged: Record<string, unknown> = {
    ...(base ? withoutTraceGates(base) : {}),
    ...hostEnvironmentOf(init),
  }
  if (typeof merged.cwd !== 'string') {
    return { payload: null, reason: 'no host environment has been published to build the session from' }
  }

  const templateType =
    open.templateType ?? init.templateType ?? input.persisted?.templateType ?? (merged.templateType as string | undefined)
  // A launch by the user starts any type but chat where the last one of its
  // type was set to start, its own workspace included (F-9); an empty session
  // a launch reuses moves there too, from the folder it has.
  const builtType = templateType ?? DEFAULT_TEMPLATE_TYPE
  const lastChoiceFor = open.lastChoice && takesLastChoice(builtType) ? builtType : null
  const explicitRoot = open.projectRoot ?? init.projectRoot ?? (lastChoiceFor ? undefined : input.persisted?.projectRoot)
  const payload: AgentRuntimeWorkerInitPayload = {
    ...(merged as AgentRuntimeWorkerInitPayload),
    sessionId: open.sessionId,
    ...(templateType !== undefined ? { templateType } : {}),
    ...(explicitRoot ? { projectRoot: explicitRoot } : {}),
    ...(open.selection
      ? {
          userSpecifiedProviderId: open.selection.providerId,
          userSpecifiedModel: open.selection.modelId,
          ...(open.selection.thinkingTier ? { userSpecifiedThinkingTier: open.selection.thinkingTier } : {}),
        }
      : {}),
    ...(open.restored || init.restoredSessionId ? { restoredSessionId: true } : {}),
    ...(open.reinit || init.forceReinit ? { forceReinit: true } : {}),
    ...(init.traceId ? { traceId: init.traceId } : {}),
  }
  // With no folder named, a forced-folder type (`code` / `safe_code`, or a
  // plugin type that requires a folder) inherits its last folder on any open;
  // another type only on a launch by the user, and otherwise opens in its
  // per-type shared workspace.
  const needsLastFolderFor =
    !explicitRoot && (lastChoiceFor || isForcedFolderTemplateType(templateType, input.pluginTemplates))
      ? builtType
      : null
  return { payload, needsLastFolderFor, lastChoiceFor }
}
