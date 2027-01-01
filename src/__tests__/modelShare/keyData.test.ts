import { afterEach, expect, it } from 'vitest'

import { NEW_BOOK } from '../../browser/modelShare/consumer/billBook'
import { SharedProviderStore, type SharedProviderRecord } from '../../browser/modelShare/consumer/sharedProviders'
import { dropKeyData, keyHasShares } from '../../browser/modelShare/keyData'
import type { RuntimeContext } from '../../browser/runtimeHub/types'
import { configureRuntimeProviders, resetRuntimeProviders, setRuntimeProviderConfigs } from '../../models/drivers/runtimeProviders'
import { memoryFiles, mint } from './sharer/fixtures'

afterEach(resetRuntimeProviders)

const [GONE, OTHER] = [mint(32), mint(32)]
const record = (id: string): SharedProviderRecord => ({
  id, room: mint(32), sharerFingerprint: mint(32), knock: mint(16), inviteId: mint(16), clientId: mint(16), deviceKey: mint(65), credentialId: mint(16), space: mint(16),
  waiting: null, sharerName: 'Sam', offer: null, status: 'online', checkedAt: 5, onlineAt: null, usedAt: null, autoRunAccepted: false, direct: true,
  told: [], renewsInfo: false, tellToForget: false, bills: NEW_BOOK, prices: {},
})

it('deletes the folder of one key and the settings entries of what was shared with it, and nothing else', async () => {
  const removed: string[] = []
  configureRuntimeProviders({ removeProviderConfig: async (id: string) => { removed.push(id) } } as never)
  setRuntimeProviderConfigs({
    'shared.0a1b2c3d4e5f': { source: 'shared' }, 'shared.ffffffffffff': { source: 'shared' }, 'shared.111111111111': { source: 'custom' },
  } as never)
  let stored: Uint8Array | null = null
  const kept = memoryFiles()
  const store = await SharedProviderStore.open({ ...kept, write: async bytes => { stored = bytes } })
  await store.put(record('shared.0a1b2c3d4e5f'))
  await store.put(record('shared.111111111111'))
  await store.put(record('shared.222222222222'))

  const asked: Array<[string, unknown]> = []
  const host = {
    async request({ action }: { action: string }, payload: { path: string }) {
      if (action === 'rm') asked.push([action, payload])
      const isThere = payload.path === `/home/u/.velloc/keys/${GONE}/shared-providers.json`
      return { ok: true, result: action === 'exists' ? isThere : action === 'readFile' ? stored : null }
    },
  }
  const context = () => ({ homeDir: '/home/u', host }) as unknown as RuntimeContext
  expect([await keyHasShares(context, GONE, false), await keyHasShares(context, OTHER, true)]).toEqual([true, false])
  await dropKeyData(context, GONE, 0)
  expect(removed).toEqual(['shared.0a1b2c3d4e5f'])
  await dropKeyData(context, OTHER, 0)
  expect(removed).toHaveLength(1)
  expect(asked).toEqual([GONE, GONE, OTHER, OTHER].map(id => ['rm', { path: `/home/u/.velloc/keys/${id}`, recursive: true, force: true }]))
  await expect(dropKeyData(context, '..', 0)).rejects.toThrow('not the id of a key')
  expect(asked).toHaveLength(4)
})

it.each(['the entries', 'the first removal'])('deletes the folder at the end also when %s failed', async what => {
  let removals = 0
  const host = {
    async request({ action }: { action: string }) {
      const isRefused = what === 'the entries' ? action === 'exists' : action === 'rm' && removals === 0
      if (action === 'rm') removals += 1
      return isRefused ? { ok: false, error: { code: 'EACCES', message: 'refused' } } : { ok: true, result: false }
    },
  }
  const dropped = dropKeyData(() => ({ homeDir: '/home/u', host }) as unknown as RuntimeContext, GONE, 0)
  if (what === 'the entries') await expect(dropped).rejects.toThrow()
  else await dropped
  expect(removals).toBe(what === 'the entries' ? 1 : 2)
})
