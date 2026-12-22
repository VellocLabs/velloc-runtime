/** The `$.config` noun table (F-25): `config.list` and `config.set` over the plugin's settings rows. */

import type { ModDispatcher } from './ModDispatcher'
import type { ModCall } from './ModInstance'
import {
  configValueFor,
  isConfigSetResult,
  isConfigValue,
  numberInputHint,
  numberOfInput,
  publicConfigRow,
  type ConfigRowSpec,
  type ConfigSetInput,
  type ConfigSetResult,
  type ConfigValue,
} from './modConfig'
import { isRecord, notSupported } from './modNounKit'
import type { ModNounHost, NounContext, NounMethod } from './modNouns'

export const CONFIG_NOUNS: Record<string, Record<string, NounMethod>> = Object.assign(Object.create(null), {
  // `$.config` (plan item 7): `config.list` is an op event — a plugin above
  // rewrites another plugin's view of the rows; the rows themselves are
  // "what the menu would draw now, after every `config.describe` hook".
  // `config.set` is the event itself, the plugin's own call of it: "through
  // the other plugins' hooks, this plugin's own skipped".
  config: Object.assign(Object.create(null), {
    list: {
      input: () => ({}),
      run: async (_e: unknown, { session }: NounContext) => {
        const host = configHost(session, 'list')
        const rows = await host.rows()
        return (host.describe ? await host.describe(rows) : rows).map(publicConfigRow)
      },
      accepts: Array.isArray,
    },
    set: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => configSetArgsOf(args[0]),
      run: (e: unknown, { call, session, dispatcher }: NounContext) =>
        configSet(e as { key: string; value: ConfigValue }, call, session, dispatcher),
    },
  }),
})

function configHost(session: ModNounHost, method: string): NonNullable<ModNounHost['config']> {
  if (!session.config) notSupported(`$.config.${method} is not available: this session has no plugin settings`)
  return session.config!
}

/** `$.config.set(args)`'s argument: `{ key, value }`, "`key` (as `list`
 *  names it) and `value` (the row's kind)". */
function configSetArgsOf(value: unknown): { key: string; value: ConfigValue } {
  if (!isRecord(value) || typeof value.key !== 'string' || value.key === '' || !isConfigValue(value.value)) {
    throw new TypeError('$.config.set({ key, value }): key must be a row key and value a boolean, string, number or list of strings')
  }
  return { key: value.key, value: value.value }
}

function sameConfigValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** A hook's rewrite of the value, checked: a value
 *  of the wrong kind is refused, a choice must be one of the options as
 *  spelled, a number within the bounds; a text takes a number as its string. */
function configRewriteFor(row: ConfigRowSpec, value: unknown): { value: ConfigValue } | { deny: string } {
  const refused = { deny: `${row.label}: a ${row.kind} row cannot hold that value` }
  if (row.kind === 'boolean') return typeof value === 'boolean' ? { value } : refused
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : undefined
  if (text === undefined) return refused
  if (row.kind === 'choice') {
    return (row.options ?? []).includes(text) ? { value: text } : { deny: `${row.label} doesn't accept "${text}".` }
  }
  if (row.kind === 'number') {
    const number = numberOfInput(text, row.spec)
    return number !== undefined ? { value: number } : { deny: `${row.label} doesn't accept "${text}". ${numberInputHint(row.spec)}` }
  }
  return { value: text }
}

/**
 * `$.config.set`: "changes one row as if the person did in the menu: the
 * event `config.set` with `origin` `{ kind: 'plugin', name }`, then the
 * writer. Through the other plugins' hooks, this plugin's own skipped;
 * `{ deny }` when a hook refused, the value does not fit, a trusted source
 * owns the row or only its dialog changes it. Rejects a key no row has."
 */
async function configSet(
  args: { key: string; value: ConfigValue },
  call: ModCall,
  session: ModNounHost,
  dispatcher: ModDispatcher,
): Promise<ConfigSetResult> {
  const host = configHost(session, 'set')
  // A hidden row "still answers `$.config.set`": the rows before `config.describe`.
  const row = (await host.rows()).find(candidate => candidate.key === args.key)
  if (!row) {
    const error = new Error(`$.config.set: no /config row has the key "${args.key}"`)
    error.name = 'NotFoundError'
    throw error
  }
  if (row.isLocked) return { deny: `${row.label} is set by a trusted source` }
  const fitted = configValueFor(row, args.value)
  if ('deny' in fitted && fitted.deny !== undefined) return { deny: fitted.deny }
  const value = (fitted as { value: ConfigValue }).value
  const input: ConfigSetInput = {
    key: row.key,
    value,
    previous: row.value,
    provider: row.provider,
    origin: { kind: 'plugin', name: call.plugin },
  }
  const result = await dispatcher.dispatch(
    'config.set',
    input,
    async (arrived: unknown) => {
      const down = isRecord(arrived) ? arrived : {}
      // "Pinned: a rewrite is refused" — the key, what it holds, its owner,
      // where the change came from.
      for (const pinned of ['key', 'previous', 'provider', 'origin'] as const) {
        if (!sameConfigValue(down[pinned], input[pinned])) {
          throw new Error(`the rewritten event is refused: ${pinned} is pinned`)
        }
      }
      let written = value
      if (!sameConfigValue(down.value, value)) {
        const rewritten = configRewriteFor(row, down.value)
        if ('deny' in rewritten && rewritten.deny !== undefined) return { deny: rewritten.deny }
        written = (rewritten as { value: ConfigValue }).value
      }
      await host.write(row, written)
      return { value: written }
    },
    {
      // "That plugin's own hooks do not see it."
      context: { ...call.context, skipPlugin: call.plugin },
      scope: call.scope,
      ...(call.signal ? { signal: call.signal } : {}),
      accepts: isConfigSetResult,
    },
  )
  return result as ConfigSetResult
}
