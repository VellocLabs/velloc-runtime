/**
 * The shell tools as the model sees them while the sandbox is in effect for
 * the session (F-44): a shell the backend cannot confine has no tool, and the
 * remaining shell tools carry the two escalation arguments and a paragraph on
 * the sandbox. Otherwise the definitions are returned as they came.
 * Everything is read off the backend description; nothing here knows a platform.
 */
import type { HostedToolDefinition } from '../../../browser/bridge/protocol/manifest'
import type { ConfinementBackend } from '../../../permissions/confinementBackend'
import { isShellToolOffered } from '../../../permissions/confinementPolicy'
import { UNCONFINED_ARG, UNCONFINED_REASON_ARG } from '../../../permissions/unconfinedRequest'
import { shellOfTool } from '../../../shellSandbox/shellCallConfinement'

export type ShellSandboxToolView = { inEffect: boolean; backend: ConfinementBackend | undefined }

/** The words for each limit a backend may list in `modelNotes`. */
const MODEL_NOTE_TEXT: Readonly<Record<string, string>> = {
  'piped-child-processes-fail':
    'Inside the sandbox a program cannot start a child process whose standard streams are piped to it; ' +
    'a child started with inherited or ignored streams works.',
  'no-system-management-queries': 'Inside the sandbox, system management queries (WMI and CIM) fail.',
  'constrained-powershell-at-read-only':
    'At the read-only level PowerShell runs in constrained language mode: calling .NET methods, Add-Type and ' +
    'script blocks from other modules are refused.',
}

const modelNoteText = (id: string): string =>
  MODEL_NOTE_TEXT[id] ?? `The sandbox has a further limit this description has no words for (${id}).`

/** What the backend leaves open, as one sentence; empty when it confines everything. */
function unconfinedSentence(confines: ConfinementBackend['confines']): string {
  const open = [
    ...(confines.reads ? [] : ['read any file the user can read']),
    ...(confines.network ? [] : ['use the network']),
  ]
  if (!confines.writes) open.unshift('write anywhere the user can write')
  return open.length > 0 ? `The sandbox does not stop a command from doing the rest: it can still ${open.join(' and ')}.` : ''
}

/** The paragraph a shell tool's description gains while the sandbox is in effect. */
export function sandboxDescription(backend: ConfinementBackend | undefined): string {
  const temp = backend?.tempVariables.length
    ? ` (${backend.tempVariables.join(', ')} point there)`
    : ''
  return [
    'Sandbox:',
    '- A command that runs without the user having approved it runs inside a write sandbox. ' +
      `There it can create, change and delete files only under the workspace root and in the session's private temporary directory${temp}. ` +
      'A command the user approved, or one an allow rule admits, runs outside the sandbox.',
    ...(backend ? [unconfinedSentence(backend.confines)].filter(Boolean).map(line => `- ${line}`) : []),
    '- When the sandbox stops something, the result says so. Do not try another way of making the same change ' +
      '(a different command, tool, path or script). Do the work inside the allowed locations, or ask to run outside the sandbox.',
    `- To ask, call this tool again with the same command, \`${UNCONFINED_ARG}\` set to true and \`${UNCONFINED_REASON_ARG}\` ` +
      'set to one sentence saying why the command has to write elsewhere. The user is asked, and the command runs outside the ' +
      'sandbox only if they approve. Set the two arguments together or not at all, and only when the sandbox is in the way.',
    ...(backend?.modelNotes ?? []).map(id => `- ${modelNoteText(id)}`),
  ].join('\n')
}

const UNCONFINED_TEXT =
  'Set to true to ask the user to run this command outside the sandbox. ' + `Needs \`${UNCONFINED_REASON_ARG}\`.`
const GUARD_UNCONFINED_TEXT =
  'Set to true to ask the user to run this command without the write guard, or to allow the refused folder. ' +
  `Needs \`${UNCONFINED_REASON_ARG}\`.`
const UNCONFINED_REASON_TEXT =
  `With \`${UNCONFINED_ARG}\`: one sentence, shown to the user, saying why the command has to write outside the allowed locations.`

type Parameters = HostedToolDefinition['parameters']

export function withEscalationArguments(parameters: Parameters, strict: boolean, guard = false): Parameters {
  return {
    ...parameters,
    properties: {
      ...parameters.properties,
      [UNCONFINED_ARG]: { type: strict ? ['boolean', 'null'] : 'boolean', description: guard ? GUARD_UNCONFINED_TEXT : UNCONFINED_TEXT },
      [UNCONFINED_REASON_ARG]: { type: strict ? ['string', 'null'] : 'string', description: UNCONFINED_REASON_TEXT },
    },
    // A strict schema lists every property as required; the two are nullable there.
    ...(strict ? { required: [...(parameters.required ?? []), UNCONFINED_ARG, UNCONFINED_REASON_ARG] } : {}),
  }
}

/** A shell tool's definition with the escalation arguments and the sandbox paragraph. */
export function sandboxedShellTool(
  definition: HostedToolDefinition,
  backend: ConfinementBackend | undefined,
): HostedToolDefinition {
  return {
    ...definition,
    description: `${definition.description}\n\n${sandboxDescription(backend)}`,
    parameters: withEscalationArguments(definition.parameters, false),
    ...(definition.parametersStrict
      ? { parametersStrict: withEscalationArguments(definition.parametersStrict, true) }
      : {}),
  }
}

/**
 * The host tool definitions a session is built from. Sandbox not in effect:
 * the same array. In effect: without the shell tools the backend cannot
 * confine, the other shell tools sandboxed.
 */
export function hostToolsUnderSandbox(
  definitions: readonly HostedToolDefinition[],
  view: ShellSandboxToolView | undefined,
): readonly HostedToolDefinition[] {
  if (!view?.inEffect) return definitions
  const out: HostedToolDefinition[] = []
  for (const definition of definitions) {
    const shell = shellOfTool(definition.name)
    if (!shell) {
      out.push(definition)
    } else if (isShellToolOffered({ inEffect: true, backend: view.backend, shell })) {
      out.push(sandboxedShellTool(definition, view.backend))
    }
  }
  return out
}
