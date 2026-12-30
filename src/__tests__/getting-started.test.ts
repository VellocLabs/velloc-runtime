/** What the first screen remembers, from the settings file to the page (F-17). */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { handleGettingStartedBridgeRequest } from '../browser/bridge/adapter/gettingStartedBridgeAdapter'
import type { BrowserBridgeRequest } from '../browser/bridge/protocol'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

const HOME = '/home/test'
const FILE = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`

function disk(stored?: unknown) {
  const files = new Map<string, string>(stored === undefined ? [] : [[FILE, JSON.stringify(stored)]])
  const fs = {
    readFile: async (path: string) => {
      const content = files.get(path)
      if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return content
    },
    writeFile: async (path: string, data: string | Uint8Array) => {
      files.set(path, typeof data === 'string' ? data : new TextDecoder().decode(data))
    },
    mkdir: async () => {},
  } as unknown as RuntimeFs
  const broadcastChanged = vi.fn()
  const ask = (action: string, payload: unknown = {}) =>
    handleGettingStartedBridgeRequest(
      { id: '1', route: { namespace: 'nexus', capability: 'gettingStarted', action }, payload } as unknown as BrowserBridgeRequest,
      { homeDir: HOME, fs, broadcastChanged },
    )
  return { ask, broadcastChanged, stored: () => JSON.parse(files.get(FILE)!) as Record<string, unknown> }
}

beforeEach(() => wipeSettingsMemos())

describe('gettingStarted on the runtime\u2019s side', () => {
  it('shows the steps to a person nothing is stored about', async () => {
    expect(await disk().ask('snapshot')).toMatchObject({ ok: true, result: { values: { hidden: false } } })
  })

  it('keeps that they were put away, tells the other windows, and forgets it again', async () => {
    const { ask, broadcastChanged, stored } = disk({ version: 1 })
    expect(await ask('setField', { patch: { hidden: true } })).toMatchObject({ ok: true })
    expect(stored().gettingStarted).toEqual({ hidden: true })
    expect(broadcastChanged).toHaveBeenLastCalledWith({ values: { hidden: true } })
    expect(await ask('snapshot')).toMatchObject({ result: { values: { hidden: true } } })
    await ask('setField', { patch: { hidden: null } })
    expect(stored().gettingStarted).toBeUndefined()
  })

  it('takes nothing from a file that holds something else', async () => {
    const { ask } = disk({ version: 1, gettingStarted: { hidden: 'yes', other: 4 } })
    expect(await ask('snapshot')).toMatchObject({ result: { values: { hidden: false } } })
  })

  it('refuses an action it does not know', async () => {
    expect(await disk().ask('nothing')).toMatchObject({ ok: false, error: { code: 'unknown_action' } })
  })
})
