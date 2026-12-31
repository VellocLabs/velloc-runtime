/**
 * Contract: keeps what a person agreed to tell a sharer up to date (F-47):
 * the system, the country or region and the address, said again over each
 * new connection through the relay. Only what they agreed to, only where they
 * agreed to its being kept up to date, and nothing once they want it deleted.
 *
 * What was said is held in memory alone, and what has not changed since is
 * not said again. A sharer that cannot be told, or is of a version that does
 * not know this, is told with the next connection.
 */
import type { ShareAsk } from '../invite/inviteBody'
import { readShareInfo, RENEWED_ASKS, toldOf, whereFrom, type ShareSystem } from '../wire'
import type { SharedProviderRecord } from './sharedProviders'

export type InfoRenewalPorts = {
  record(id: string): SharedProviderRecord | undefined
  system(): ShareSystem | null
  send(id: string, info: Record<string, unknown>): Promise<void>
}

export type InfoRenewal = {
  /** Whether the relay is to be asked where this computer connects from. */
  asksWhere(id: string): boolean
  /** The relay paired a new connection; `where`: what it said, if it was asked. */
  paired(id: string, where: Record<string, unknown> | undefined): void
  /** The sharer answered over a connection. Never rejects. */
  reached(id: string): Promise<void>
}

export function createInfoRenewal(ports: InfoRenewalPorts): InfoRenewal {
  /** What the relay said for the last connection, until the sharer is reached. */
  const pending = new Map<string, Record<string, unknown>>()
  /** What each sharer was told last, with the place it was for. */
  const last = new Map<string, string>()

  const asksOf = (record: SharedProviderRecord | undefined): readonly ShareAsk[] =>
    record && record.credentialId !== null && record.renewsInfo && !record.tellToForget ? RENEWED_ASKS.filter(ask => record.told.includes(ask)) : []

  return {
    asksWhere: id => asksOf(ports.record(id)).some(ask => ask !== 'system'),
    paired: (id, where) => void pending.set(id, where ? whereFrom(where) : {}),
    async reached(id) {
      const said = pending.get(id)
      const record = ports.record(id)
      if (!said || !record) return
      pending.delete(id)
      const info = toldOf(readShareInfo({ ...said, system: ports.system() }, asksOf(record)))
      if (Object.keys(info).length === 0) return
      const text = `${record.knock} ${JSON.stringify(info)}`
      if (last.get(id) === text) return
      try {
        await ports.send(id, info)
        last.set(id, text)
      } catch {
        // The next connection says it.
      }
    },
  }
}
