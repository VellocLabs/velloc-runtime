/**
 * `/debug guard`: the shell write guard's user settings (F-45 G21, G22, G31),
 * read and written by the runtime in the user layer only. Bare: the switch,
 * the folders the user allows and each default folder group with its folders.
 * `on` / `off`: `shellGuard.enabled`. `allow <folder>` / `disallow <folder>`:
 * `shellGuard.allowWrite`, absolute drive or UNC folders only.
 * `defaults <group> on|off`: `shellGuard.defaults.<group>`. Each write is in
 * effect for the next shell call.
 */
import type { ProcessUserInputResult } from '../runtime/interfaces/UserInputPipeline'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import type { SystemMessagePart } from '../runtime/RuntimeTypes'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { createLocalizedSystemMessage } from '../messages/messageFactories'
import { GUARD_ECOSYSTEMS, isGuardEcosystem } from '../shellGuard/guardDefaults'
import { currentGuardEnvironment } from '../shellGuard/guardEnvironmentHolder'
import { GUARD_MAX_RULES, guardFolderKey, isGuardRuleForm } from '../shellGuard/guardRuleForm'
import {
  editGuardSettings,
  readGuardSettings,
  writeGuardSettings,
  type ShellGuardSettingsContext,
  type ShellGuardValues,
} from '../shellGuard/guardSettings'
import { key, text, title } from './systemMessageParts'

export type DebugGuardAction =
  | { kind: 'status' }
  | { kind: 'set'; enabled: boolean }
  | { kind: 'allow' | 'disallow'; folder: string }
  | { kind: 'defaults'; group: string; on: boolean }

/**
 * Parses what follows `/debug guard`; undefined when it is no guard
 * subcommand, so the text falls through to the debug skill.
 */
export function parseDebugGuardSubcommand(rest: string): DebugGuardAction | undefined {
  const trimmed = rest.trim()
  if (trimmed === '') return { kind: 'status' }
  if (trimmed === 'on' || trimmed === 'off') return { kind: 'set', enabled: trimmed === 'on' }
  const defaults = /^defaults\s+(\S+)\s+(on|off)$/.exec(trimmed)
  if (defaults) return { kind: 'defaults', group: defaults[1]!, on: defaults[2] === 'on' }
  const match = /^(allow|disallow)\s+(.+)$/.exec(trimmed)
  if (!match) return undefined
  const folder = match[2]!.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim()
  if (folder === '') return undefined
  return { kind: match[1] as 'allow' | 'disallow', folder }
}

/** The bare `/debug guard` report. Group ids and folders stay verbatim. */
export function describeGuardSettings(values: ShellGuardValues): SystemMessagePart[] {
  const parts: SystemMessagePart[] = [...title(key('slash.out.debug.guard.title')), text('\n\n- ')]
  parts.push(key(values.enabled ? 'slash.out.debug.guard.switchOn' : 'slash.out.debug.guard.switchOff'))
  parts.push(text('\n\n'), key('slash.out.debug.guard.allowedHeading'))
  if (values.allowWrite.length === 0) parts.push(text('\n- '), key('slash.out.debug.guard.none'))
  for (const folder of values.allowWrite) parts.push(text(`\n- \`${folder}\``))
  parts.push(text('\n\n'), key('slash.out.debug.guard.defaultsHeading'))
  for (const group of values.defaults) {
    parts.push(
      text(`\n- \`${group.ecosystem}\`: `),
      key(group.on ? 'slash.out.debug.guard.groupOn' : 'slash.out.debug.guard.groupOff'),
      text(' — '),
    )
    if (group.folders.length === 0) parts.push(key('slash.out.debug.guard.groupNoFolders'))
    else parts.push(text(group.folders.map(folder => `\`${folder}\``).join(', ')))
  }
  parts.push(text('\n\n'), key('slash.out.debug.guard.hint'))
  return parts
}

export async function handleDebugGuardSubcommand(
  action: DebugGuardAction,
  rawInput: string,
  runtimeConfig: RuntimeConfig,
  settingsHomeDir: string | undefined,
  fs: RuntimeFs,
): Promise<ProcessUserInputResult> {
  const reply = (...parts: SystemMessagePart[]): ProcessUserInputResult => ({
    messages: [createLocalizedSystemMessage(runtimeConfig, parts)],
    shouldQuery: false,
    resultText: rawInput,
  })
  if (!settingsHomeDir) return reply(key('slash.out.debug.guard.unavailable'))
  const ctx: ShellGuardSettingsContext = { homeDir: settingsHomeDir, fs, environment: currentGuardEnvironment }
  try {
    switch (action.kind) {
      case 'status':
        return reply(...describeGuardSettings(await readGuardSettings(ctx)))
      case 'set':
        await writeGuardSettings({ enabled: action.enabled }, ctx)
        return reply(key(action.enabled ? 'slash.out.debug.guard.switchedOn' : 'slash.out.debug.guard.switchedOff'))
      case 'defaults': {
        if (!isGuardEcosystem(action.group)) {
          return reply(key('slash.out.debug.guard.unknownGroup', {
            group: action.group,
            groups: GUARD_ECOSYSTEMS.join(', '),
          }))
        }
        await writeGuardSettings({ defaults: { [action.group]: action.on } }, ctx)
        return reply(key(
          action.on ? 'slash.out.debug.guard.groupSwitchedOn' : 'slash.out.debug.guard.groupSwitchedOff',
          { group: action.group },
        ))
      }
      case 'allow':
      case 'disallow': {
        if (!isGuardRuleForm(action.folder)) {
          return reply(key('slash.out.debug.guard.notAbsolute', { folder: action.folder }))
        }
        const target = guardFolderKey(action.folder)
        const folder = action.folder
        // Decided inside the serialized write, against the list as stored then.
        let answer: SystemMessagePart = key(
          action.kind === 'allow' ? 'slash.out.debug.guard.allowedNow' : 'slash.out.debug.guard.disallowed',
          { folder },
        )
        await editGuardSettings(({ allowWrite }) => {
          const listed = allowWrite.some(entry => guardFolderKey(entry) === target)
          if (action.kind === 'disallow') {
            if (listed) return { allowWrite: allowWrite.filter(entry => guardFolderKey(entry) !== target) }
            answer = key('slash.out.debug.guard.notListed', { folder })
            return null
          }
          if (listed) {
            answer = key('slash.out.debug.guard.alreadyAllowed', { folder })
            return null
          }
          if (allowWrite.length >= GUARD_MAX_RULES) {
            answer = key('slash.out.debug.guard.tooMany', { max: GUARD_MAX_RULES })
            return null
          }
          return { allowWrite: [...allowWrite, folder] }
        }, ctx)
        return reply(answer)
      }
    }
  } catch (error) {
    return reply(key('slash.out.debug.guard.failed', {
      error: error instanceof Error ? error.message : String(error),
    }))
  }
}
