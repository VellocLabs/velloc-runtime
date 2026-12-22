/**
 * `/debug sandbox`: the developer switch of the shell write sandbox (F-44 R44)
 * and its prepared folders. Bare: whether it is on, its shape and the folders
 * this run knows. `on` / `off`: saves `shellSandbox.enabled` through the
 * service, in effect for the next shell call. `prepare <folder>` /
 * `revoke <folder>`: prepares a folder again, or takes back what preparation
 * added, for any absolute folder, listed or not. `shape <id>` /
 * `option <id> on|off`: the confinement shape and prepare options (R39a, R39b).
 */
import type { ProcessUserInputResult } from '../runtime/interfaces/UserInputPipeline'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import type { SystemMessagePart } from '../runtime/RuntimeTypes'
import { createLocalizedSystemMessage } from '../messages/messageFactories'
import {
  CONFINEMENT_OPTIONS,
  CONFINEMENT_SHAPES,
  isConfinementOption,
  isConfinementShape,
} from '../shellSandbox/confinementShape'
import { currentGuardEnvironment } from '../shellGuard/guardEnvironmentHolder'
import { isPosixGuardEnvironment } from '../shellGuard/guardRuleForm'
import { currentShellSandboxService } from '../shellSandbox/shellSandboxHolder'
import type { ShellSandboxState } from '../shellSandbox/shellSandboxProtocol'
import { key, text, title } from './systemMessageParts'

export type DebugSandboxAction =
  | { kind: 'status' }
  | { kind: 'set'; enabled: boolean }
  | { kind: 'prepare' | 'revoke'; folder: string }
  | { kind: 'shape'; shape: string }
  | { kind: 'option'; option: string; on: boolean }

/** A drive-letter path (`C:\…`, `C:/…`) or a UNC path (`\\server\share…`); on a POSIX host a path from `/`. */
export function isAbsoluteFolder(folder: string): boolean {
  if (isPosixGuardEnvironment(currentGuardEnvironment())) return folder.startsWith('/')
  return /^[A-Za-z]:[\\/]/.test(folder) || /^\\\\[^\\]+\\[^\\]+/.test(folder)
}

/**
 * Parses what follows `/debug sandbox`; undefined when it is no sandbox
 * subcommand, so the text falls through to the debug skill.
 */
export function parseDebugSandboxSubcommand(rest: string): DebugSandboxAction | undefined {
  const trimmed = rest.trim()
  if (trimmed === '') return { kind: 'status' }
  if (trimmed === 'on' || trimmed === 'off') return { kind: 'set', enabled: trimmed === 'on' }
  const shape = /^shape\s+(\S+)$/.exec(trimmed)
  if (shape) return { kind: 'shape', shape: shape[1]! }
  const option = /^option\s+(\S+)\s+(on|off)$/.exec(trimmed)
  if (option) return { kind: 'option', option: option[1]!, on: option[2] === 'on' }
  const match = /^(prepare|revoke)\s+(.+)$/.exec(trimmed)
  if (!match) return undefined
  const folder = match[2]!.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim()
  if (folder === '') return undefined
  return { kind: match[1] as 'prepare' | 'revoke', folder }
}

/** The bare `/debug sandbox` report. Ids (shape, option, state, reason) stay verbatim. */
export function describeSandboxState(state: ShellSandboxState): SystemMessagePart[] {
  const parts: SystemMessagePart[] = [...title(key('slash.out.debug.sandbox.title')), text('\n\n- ')]
  parts.push(key(state.enabled ? 'slash.out.debug.sandbox.switchOn' : 'slash.out.debug.sandbox.switchOff'))
  parts.push(text('\n- '))
  parts.push(
    state.confinement.options.length > 0
      ? key('slash.out.debug.sandbox.shape', {
        shape: state.confinement.shape,
        options: state.confinement.options.join(', '),
      })
      : key('slash.out.debug.sandbox.shapeNoOptions', { shape: state.confinement.shape }),
  )
  parts.push(text('\n- '))
  const backend = state.backend
  parts.push(
    backend?.available
      ? key('slash.out.debug.sandbox.backendAvailable', { id: backend.id })
      : key('slash.out.debug.sandbox.backendUnavailable', { reason: backend?.unavailableReason || '-' }),
  )
  parts.push(text('\n\n'), key('slash.out.debug.sandbox.folders'))
  if (state.workspaces.length === 0) {
    parts.push(text('\n- '), key('slash.out.debug.sandbox.foldersNone'))
  }
  for (const workspace of state.workspaces) {
    parts.push(text(`\n- \`${workspace.root}\`: ${workspace.state}`))
    if (workspace.progress) {
      parts.push(text(', '), key('slash.out.debug.sandbox.done', { count: workspace.progress.done }))
    }
    if (workspace.revoked) parts.push(text(', '), key('slash.out.debug.sandbox.revoked'))
    if (workspace.error) parts.push(text(` (${workspace.error.reason})`))
  }
  parts.push(
    text('\n\n'),
    key('slash.out.debug.sandbox.hint', {
      shapes: CONFINEMENT_SHAPES.join('|'),
      options: CONFINEMENT_OPTIONS.join('|'),
    }),
  )
  return parts
}

export async function handleDebugSandboxSubcommand(
  action: DebugSandboxAction,
  rawInput: string,
  runtimeConfig: RuntimeConfig,
): Promise<ProcessUserInputResult> {
  const reply = (...parts: SystemMessagePart[]): ProcessUserInputResult => ({
    messages: [createLocalizedSystemMessage(runtimeConfig, parts)],
    shouldQuery: false,
    resultText: rawInput,
  })
  const service = currentShellSandboxService()
  if (!service) return reply(key('slash.out.debug.sandbox.unavailable'))
  try {
    await service.whenLoaded()
    switch (action.kind) {
      case 'status':
        return reply(...describeSandboxState(service.getState()))
      case 'set': {
        await service.setEnabled(action.enabled)
        if (!action.enabled) return reply(key('slash.out.debug.sandbox.switchedOff'))
        const backend = service.getState().backend
        return backend?.available
          ? reply(key('slash.out.debug.sandbox.switchedOn'))
          : reply(key('slash.out.debug.sandbox.switchedOnNoBackend', { reason: backend?.unavailableReason || '-' }))
      }
      case 'shape': {
        if (!isConfinementShape(action.shape)) {
          return reply(key('slash.out.debug.sandbox.unknownShape', {
            shape: action.shape,
            shapes: CONFINEMENT_SHAPES.join(', '),
          }))
        }
        const current = service.confinementChoice()
        await service.setConfinement({ shape: action.shape, options: current.options })
        return reply(key('slash.out.debug.sandbox.shapeSet', { shape: action.shape }))
      }
      case 'option': {
        if (!isConfinementOption(action.option)) {
          return reply(key('slash.out.debug.sandbox.unknownOption', {
            option: action.option,
            options: CONFINEMENT_OPTIONS.join(', '),
          }))
        }
        const current = service.confinementChoice()
        const rest = current.options.filter(o => o !== action.option)
        await service.setConfinement({ shape: current.shape, options: action.on ? [...rest, action.option] : rest })
        return reply(key(
          action.on ? 'slash.out.debug.sandbox.optionOn' : 'slash.out.debug.sandbox.optionOff',
          { option: action.option },
        ))
      }
      case 'prepare':
      case 'revoke': {
        if (!isAbsoluteFolder(action.folder)) {
          return reply(key('slash.out.debug.sandbox.notAbsolute', { folder: action.folder }))
        }
        if (action.kind === 'prepare') {
          service.prepare(action.folder)
          return reply(key('slash.out.debug.sandbox.preparing', { folder: action.folder }))
        }
        service.revoke(action.folder)
        return reply(key('slash.out.debug.sandbox.revoking', { folder: action.folder }))
      }
    }
  } catch (error) {
    return reply(key('slash.out.debug.sandbox.failed', {
      error: error instanceof Error ? error.message : String(error),
    }))
  }
}
