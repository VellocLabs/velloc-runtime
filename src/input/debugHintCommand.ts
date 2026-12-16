/**
 * `/debug hint`: the composer hint switch (F-46), read and written by the
 * runtime in the user layer only. Bare: whether it is on. `on` / `off`:
 * `features["composer.hint"]`. A write is in effect from the next message
 * the person sends.
 */
import type { ProcessUserInputResult } from '../runtime/interfaces/UserInputPipeline'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import type { SystemMessagePart } from '../runtime/RuntimeTypes'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { createLocalizedSystemMessage } from '../messages/messageFactories'
import { readComposerHintEnabled, writeComposerHintEnabled } from '../composerHint/hintSwitch'
import { key } from './systemMessageParts'

export type DebugHintAction = { kind: 'status' } | { kind: 'set'; enabled: boolean }

/**
 * Parses what follows `/debug hint`; undefined when it is no hint
 * subcommand, so the text falls through to the debug skill.
 */
export function parseDebugHintSubcommand(rest: string): DebugHintAction | undefined {
  const trimmed = rest.trim()
  if (trimmed === '') return { kind: 'status' }
  if (trimmed === 'on' || trimmed === 'off') return { kind: 'set', enabled: trimmed === 'on' }
  return undefined
}

export async function handleDebugHintSubcommand(
  action: DebugHintAction,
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
  if (!settingsHomeDir) return reply(key('slash.out.debug.hint.unavailable'))
  try {
    if (action.kind === 'status') {
      const enabled = await readComposerHintEnabled(settingsHomeDir, fs)
      return reply(key(enabled ? 'slash.out.debug.hint.on' : 'slash.out.debug.hint.off'))
    }
    await writeComposerHintEnabled(settingsHomeDir, fs, action.enabled)
    return reply(key(action.enabled ? 'slash.out.debug.hint.switchedOn' : 'slash.out.debug.hint.switchedOff'))
  } catch (error) {
    return reply(key('slash.out.debug.hint.failed', {
      error: error instanceof Error ? error.message : String(error),
    }))
  }
}
