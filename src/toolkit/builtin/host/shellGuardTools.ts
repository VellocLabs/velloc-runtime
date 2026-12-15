/**
 * The shell tools as the model sees them where the host holds the write
 * guard and the sandbox is not in effect (F-45 G27): with the two escalation
 * arguments and a paragraph on the guard. Otherwise the definitions are
 * returned as they came.
 */
import type { HostedToolDefinition } from '../../../browser/bridge/protocol/manifest'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../../browser/bridge/protocol/shellGuard'
import { UNCONFINED_ARG, UNCONFINED_REASON_ARG } from '../../../permissions/unconfinedRequest'
import { shellOfTool } from '../../../shellSandbox/shellCallConfinement'
import { withEscalationArguments, type ShellSandboxToolView } from './shellSandboxTools'

export const GUARD_DESCRIPTION = [
  'Write guard:',
  '- In Accept edits mode, a command that runs without the user approving it runs under a write guard: it may write only ' +
    'in the workspace, the folders the user allowed and the usual tool caches. Other writes fail as "access denied" and the ' +
    'result lists them; the command keeps running and nothing is rolled back.',
  '- Do not try another way of making a refused change (a different command, tool, path or script). To ask, call this tool ' +
    `again with the same command, \`${UNCONFINED_ARG}\` set to true and \`${UNCONFINED_REASON_ARG}\` set to one sentence ` +
    'saying why it has to write there. The user can run it once without the guard, allow the folder, or refuse. Set the two ' +
    'arguments together or not at all, and only after the guard refused a write.',
].join('\n')

function guardedShellTool(definition: HostedToolDefinition): HostedToolDefinition {
  return {
    ...definition,
    description: `${definition.description}\n\n${GUARD_DESCRIPTION}`,
    parameters: withEscalationArguments(definition.parameters, false, true),
    ...(definition.parametersStrict
      ? { parametersStrict: withEscalationArguments(definition.parametersStrict, true, true) }
      : {}),
  }
}

/** The host tool definitions with the guard's escalation on each shell tool, where the host guards. */
export function hostToolsUnderGuard(
  definitions: readonly HostedToolDefinition[],
  primitives: readonly string[] | undefined,
  sandbox: ShellSandboxToolView | undefined,
  /** False when `shellGuard.enabled` is false: the tools are those of a build without the guard. */
  guardEnabled = true,
): readonly HostedToolDefinition[] {
  if (sandbox?.inEffect || !guardEnabled) return definitions
  if (!primitives?.includes(EXEC_GUARD_PRIMITIVE) || !primitives.includes(SPAWN_GUARD_PRIMITIVE)) return definitions
  return definitions.map(definition => (shellOfTool(definition.name) ? guardedShellTool(definition) : definition))
}
