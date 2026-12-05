/**
 * The rows a turn's end appends for the `$.state` values kept with the
 * conversation (F-25): one text-less notice named `state:kept` per plugin
 * whose kept set changed, carrying the whole set as its data.
 */
import type { Message } from '../runtime/RuntimeTypes'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import { makeNoticeRow } from '../messages/messageFactories'
import { KEPT_ROW_NAME, type ModKeptSet } from '../mods/modKeptState'

export function keptStateRows(runtimeConfig: RuntimeConfig, sets: readonly ModKeptSet[]): Message[] {
  return sets.map(set => ({
    ...makeNoticeRow(runtimeConfig, ''),
    modName: KEPT_ROW_NAME,
    modData: { plugin: set.plugin, values: set.values },
  }) as Message)
}
