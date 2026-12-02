/**
 * Security: a Bash or PowerShell call the engine would allow, whose line walks
 * or enters a directory outside the working directories and this session's own
 * state (scratchpad, memory, plan file, task workspaces, this project's session
 * storage), asks instead (F-13). Bypass mode and
 * an explicit allow rule stand in for the ask; where no prompt can be shown the
 * engine settles it as every ask there (a PermissionRequest hook, else deny).
 * A deny or an ask the engine already made is never changed.
 */
import type { NativeHookRegistration } from '../toolkit/nativeHooks'
import { NATIVE_EVENTS, type ToolPermissionEvent } from '../toolkit/nativeHookEvents'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import {
  buildFilePermissionContext,
  type ToolPermissionVerdict,
} from '../toolkit/run/toolPermissionGate'
import { PWSH_TOOL_ID } from '../toolkit/builtin/host/shellArgs'
import { getLiveCwd } from '../toolkit/builtin/glic/bashCwdInterceptor'
import { resolveRuntimePath } from '../utils/runtimePaths'
import { nativizeForHost } from '../utils/hostPathForm'
import { SHELL_TOOL_ID } from '../prompting/processToolNames'
import { isInWorkingDir, liesUnderRoot } from './filesystemPermission'
import { resolveSessionStorageBase } from '../utils/conversationStoragePaths'
import { suggestAllowRule } from './ruleEngine'
import { shellPathReach, type ShellDialect } from './shellPathReach'

export const SHELL_DIRECTORY_MODULE = 'shellDirectory'

const DIALECT_OF: Readonly<Record<string, ShellDialect>> = {
  [SHELL_TOOL_ID]: 'bash',
  [PWSH_TOOL_ID]: 'powershell',
}

/** The paths of `command` that lie outside every allowed directory, and
 *  whether any path could only be known at run time. */
export function outsideReach(
  command: string,
  dialect: ShellDialect,
  callContext: ToolCallContext,
  cwdArg?: unknown,
): { outside: string[]; grantable: string[]; unresolved: string[] } {
  const hostCwd = callContext.options.cwd
  const sessionCwd = getLiveCwd(callContext)
  const reach = shellPathReach(command, dialect, {
    cwd:
      typeof cwdArg === 'string' && cwdArg.length > 0
        ? resolveRuntimePath(sessionCwd, nativizeForHost(cwdArg, hostCwd))
        : sessionCwd,
    hostCwd,
    homeDir: callContext.options.homeDir,
  })
  const outside: string[] = []
  const grantable: string[] = []
  const unresolved: string[] = []
  if (reach.length === 0) return { outside, grantable, unresolved }
  const fileContext = buildFilePermissionContext(callContext, callContext.readAppState().permissionRules)
  const { homeDir, projectRoot, sessionStorageBase } = callContext.options
  const ownState = [
    fileContext.freeWriteDir,
    fileContext.memoryDir,
    fileContext.planFilePath,
    ...(fileContext.taskWorkspaceDirs ?? []),
    resolveSessionStorageBase({ storageBase: sessionStorageBase, homeDir, projectRoot }),
  ].filter((root): root is string => typeof root === 'string' && root.length > 0)
  const isAllowed = (path: string) =>
    isInWorkingDir(path, fileContext) ||
    ownState.some(root => liesUnderRoot(path, root, fileContext.cwd))
  for (const { word, path, foreign } of reach) {
    if (path === null) {
      unresolved.push(word)
    } else if (foreign) {
      outside.push(path)
    } else if (!isAllowed(path)) {
      outside.push(path)
      grantable.push(path)
    }
  }
  return {
    outside: [...new Set(outside)],
    grantable: [...new Set(grantable)],
    unresolved: [...new Set(unresolved)],
  }
}

async function guardShellReach(
  e: unknown,
  live: unknown,
  next: (e: unknown) => Promise<unknown>,
): Promise<ToolPermissionVerdict> {
  const verdict = (await next(e)) as ToolPermissionVerdict
  const { toolName, resumed } = e as ToolPermissionEvent
  const dialect = DIALECT_OF[toolName]
  if (!dialect || resumed || verdict.decision !== 'allow' || verdict.rule !== undefined) return verdict
  const callContext = live as ToolCallContext
  const ruleSet = callContext.readAppState().permissionRules
  if (ruleSet.mode === 'bypassPermissions') return verdict
  const input = verdict.updatedInput
  if (typeof input.command !== 'string') return verdict

  const { outside, grantable, unresolved } = outsideReach(input.command, dialect, callContext, input.cwd)
  if (outside.length === 0 && unresolved.length === 0) return verdict

  const parts: string[] = []
  if (outside.length > 0) parts.push(`reaches outside the allowed working directories: ${outside.join(', ')}`)
  if (unresolved.length > 0) parts.push(`names a directory only known at run time: ${unresolved.join(', ')}`)
  const message = `${toolName} ${parts.join('; and ')}.`
  const { suggestedRule, summary } = suggestAllowRule(toolName, input)
  return {
    decision: 'ask',
    requestedInput: input,
    message,
    metadata: {
      suggestedRule,
      summary,
      ...(grantable.length > 0
        ? {
            reason: 'outside-workspace' as const,
            directory: grantable[0],
            suggestions: [{ type: 'addDirectories' as const, directories: grantable }],
          }
        : {}),
    },
    safety: false,
    resume: { stage: 'hook', ruleSet },
    reason: message,
  }
}

export function shellDirectoryHooks(): NativeHookRegistration[] {
  return [
    {
      module: SHELL_DIRECTORY_MODULE,
      event: NATIVE_EVENTS.toolPermission,
      scope: 'all',
      around: guardShellReach,
    },
  ]
}
