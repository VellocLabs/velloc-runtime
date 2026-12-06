import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import {
  classifySettingsReadError,
  readUntilSettled,
  SETTINGS_REREAD_CAP_MS,
  type SettingsReadFailure,
} from '../settings/settingsReadFailure'
import { readLayer, readLayerFresh, readLayerSettled, wipeSettingsMemos } from '../settings/settingsStore'

const HOME = '/home/u'
const FILE = `${HOME}/.velloc/settings.json`
const GOOD = JSON.stringify({ version: 1, permissions: { allow: ['Read'] } })

/** The error the fs bridge throws for an `ok:false` envelope. */
function bridgeError(bridgeCode: string, message: string, code?: string): Error {
  const error = new Error(`${bridgeCode}: ${message}`) as Error & { bridgeCode: string; code?: string }
  error.bridgeCode = bridgeCode
  if (code) error.code = code
  return error
}

/** An fs whose settings read is answered by the next entry of `script` (the last repeats). */
function scriptedFs(...script: Array<string | Error>) {
  let reads = 0
  const fs = {
    async readFile() {
      const next = script[Math.min(reads, script.length - 1)]!
      reads += 1
      if (next instanceof Error) throw next
      return next
    },
  } as unknown as RuntimeFs
  return { fs, reads: () => reads }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  wipeSettingsMemos()
})

describe('classifySettingsReadError', () => {
  it('goes by the structured code, whatever the message says', () => {
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'access is denied', 'ENOENT'))).toEqual({ class: 'missing' })
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'file not found', 'EACCES'))).toEqual({
      class: 'permanent',
      reason: 'access',
      detail: 'EACCES',
    })
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'file not found', 'EBUSY'))).toEqual({
      class: 'transient',
      code: 'EBUSY',
    })
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'file not found', 'EUNKNOWN'))).toEqual({
      class: 'transient',
      code: 'EUNKNOWN',
    })
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'no such file', 'EIO'))).toEqual({
      class: 'permanent',
      reason: 'io',
      detail: 'EIO',
    })
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'x', 'EUNKNOWN')).class).toBe('transient')
  })

  it('a read before any filesystem is installed is transient', async () => {
    const { unconfiguredFs } = await import('../utils/fs/runtimeFs')
    let thrown: unknown
    try {
      await unconfiguredFs.readFile(FILE, { encoding: 'utf-8' })
    } catch (error) {
      thrown = error
    }
    expect(classifySettingsReadError(thrown)).toEqual({ class: 'transient', code: 'fs_not_configured' })
  })

  it('an answer whose binary part never arrived is transient', () => {
    expect(classifySettingsReadError(bridgeError('bridge_binary_error', 'binary result timed out'))).toEqual({
      class: 'transient',
      code: 'bridge_binary_error',
    })
  })

  it('a wait aborted from its own notice returns without pacing', async () => {
    vi.useFakeTimers()
    const stop = new AbortController()
    let reads = 0
    const settled = readUntilSettled(
      async () => {
        reads += 1
        return { failure: { kind: 'transient' as const, path: FILE, code: 'x' } }
      },
      { signal: stop.signal, onWaiting: () => stop.abort() },
    )
    await vi.advanceTimersByTimeAsync(0)
    await expect(settled).resolves.toBeDefined()
    expect(reads).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  it('a runtime connection that timed out, lost its host or dropped the request is transient', () => {
    for (const code of ['timeout', 'host_unavailable', 'cancelled']) {
      expect(classifySettingsReadError(bridgeError(code, 'file not found'))).toEqual({ class: 'transient', code })
    }
  })

  it('an envelope code the host filesystem did not send is never missing, whatever its message', () => {
    expect(classifySettingsReadError(bridgeError('not_found', 'session not found'))).toEqual({
      class: 'permanent',
      reason: 'io',
      detail: 'not_found',
    })
    expect(classifySettingsReadError(bridgeError('NOT_IMPLEMENTED', 'no such file route')).class).toBe('permanent')
  })

  it('a filesystem shut with its reader ends the wait at the first read', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gone = new DOMException('Runtime scope was disposed.', 'AbortError')
    expect(classifySettingsReadError(gone)).toEqual({ class: 'transient', code: 'reader_gone' })

    const { fs, reads } = scriptedFs(gone, gone, gone)
    const waiting: unknown[] = []
    const result = await readLayerSettled('userSettings', { homeDir: HOME }, fs, {
      onWaiting: failure => waiting.push(failure),
    })

    expect(result.failure).toEqual({ kind: 'transient', path: FILE, code: 'reader_gone' })
    expect(reads()).toBe(1)
    expect(waiting).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an errno-style envelope code decides like an errno code', () => {
    expect(classifySettingsReadError(bridgeError('ENOENT', '/home/u/.velloc/settings.json'))).toEqual({ class: 'missing' })
    expect(classifySettingsReadError(bridgeError('EACCES', 'file not found'))).toEqual({
      class: 'permanent',
      reason: 'access',
      detail: 'EACCES',
    })
  })

  it('a request that got no answer is transient', () => {
    for (const code of ['transport_disposed', 'bridge_timeout', 'bridge_transport_error']) {
      expect(classifySettingsReadError(bridgeError(code, 'port replaced'))).toEqual({ class: 'transient', code })
    }
    expect(classifySettingsReadError(new Error('Worker was disposed')).class).toBe('transient')
  })

  it('an error with no code falls back to its message, and is permanent when that says nothing', () => {
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'ENOENT: no such file'))).toEqual({ class: 'missing' })
    expect(classifySettingsReadError(new Error('File not found'))).toEqual({ class: 'missing' })
    expect(classifySettingsReadError(bridgeError('FS_ERROR', 'something else'))).toEqual({
      class: 'permanent',
      reason: 'io',
      detail: 'FS_ERROR',
    })
  })
})

describe('a settings file read', () => {
  it('a missing file is defaults, with nothing unread', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = scriptedFs(bridgeError('FS_ERROR', 'gone', 'ENOENT'))
    const result = await readLayerFresh('userSettings', { homeDir: HOME }, fs)
    expect(result).toEqual({ settings: { version: 1 }, source: 'default' })
  })

  it('names the file and the cause of each permanent failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const denied = await readLayerFresh('userSettings', { homeDir: HOME }, scriptedFs(bridgeError('FS_ERROR', 'denied', 'EACCES')).fs)
    expect(denied.unread).toBe(true)
    expect(denied.failure).toEqual({ kind: 'permanent', path: FILE, reason: 'access', detail: 'EACCES' })

    const malformed = await readLayerFresh('userSettings', { homeDir: HOME }, scriptedFs('{ not json').fs)
    expect(malformed.failure).toMatchObject({ kind: 'permanent', path: FILE, reason: 'malformed' })

    const version = await readLayerFresh('userSettings', { homeDir: HOME }, scriptedFs(JSON.stringify({ version: 99 })).fs)
    expect(version.failure).toEqual({ kind: 'permanent', path: FILE, reason: 'version', detail: '99' })
  })

  it('a transient failure is marked so, and is not cached: the next read asks the file again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, reads } = scriptedFs(bridgeError('transport_disposed', 'port replaced'), GOOD)
    const first = await readLayer('userSettings', { homeDir: HOME }, fs)
    expect(first.failure).toEqual({ kind: 'transient', path: FILE, code: 'transport_disposed' })
    const second = await readLayer('userSettings', { homeDir: HOME }, fs)
    expect(second.source).toBe('file')
    expect(second.failure).toBeUndefined()
    expect(reads()).toBe(2)
  })
})

describe('readLayerSettled', () => {
  it('reads again after a replaced port and ends with what a prompt read gives', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prompt = await readLayerFresh('userSettings', { homeDir: HOME }, scriptedFs(GOOD).fs)
    wipeSettingsMemos()

    const { fs, reads } = scriptedFs(
      bridgeError('transport_disposed', 'port replaced'),
      bridgeError('FS_ERROR', 'locked', 'EBUSY'),
      GOOD,
    )
    const waiting: SettingsReadFailure[] = []
    const settled = readLayerSettled('userSettings', { homeDir: HOME }, fs, { onWaiting: f => waiting.push(f) })
    await vi.advanceTimersByTimeAsync(SETTINGS_REREAD_CAP_MS)
    expect(await settled).toEqual(prompt)
    expect(reads()).toBe(3)
    expect(waiting).toEqual([{ kind: 'transient', path: FILE, code: 'transport_disposed' }])
  })

  it('has no deadline: ten minutes of transient failures, then the file', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let answer: string | Error = bridgeError('bridge_timeout', 'no answer')
    const fs = {
      async readFile() {
        if (answer instanceof Error) throw answer
        return answer
      },
    } as unknown as RuntimeFs
    const done = vi.fn()
    const settled = readLayerSettled('userSettings', { homeDir: HOME }, fs)
    void settled.then(done)

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(done).not.toHaveBeenCalled()

    answer = GOOD
    await vi.advanceTimersByTimeAsync(SETTINGS_REREAD_CAP_MS)
    expect((await settled).source).toBe('file')
  })

  it('a permanent failure is returned at once, never as defaults without its cause', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, reads } = scriptedFs(bridgeError('FS_ERROR', 'denied', 'EACCES'))
    const result = await readLayerSettled('userSettings', { homeDir: HOME }, fs)
    expect(result.failure).toMatchObject({ kind: 'permanent', reason: 'access' })
    expect(reads()).toBe(1)
  })

  it('an aborted wait returns the transient result it has and stops reading', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, reads } = scriptedFs(bridgeError('bridge_timeout', 'no answer'))
    const abort = new AbortController()
    const settled = readLayerSettled('userSettings', { homeDir: HOME }, fs, { signal: abort.signal })
    await vi.advanceTimersByTimeAsync(1_000)
    const before = reads()
    abort.abort()
    expect((await settled).failure?.kind).toBe('transient')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads()).toBe(before)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('readUntilSettled', () => {
  it('paces the attempts with a doubling wait up to the cap', async () => {
    vi.useFakeTimers()
    const at: number[] = []
    const start = Date.now()
    let n = 0
    const settled = readUntilSettled(async () => {
      at.push(Date.now() - start)
      n += 1
      return n < 8 ? { failure: { kind: 'transient' as const, path: FILE, code: 'x' } } : {}
    })
    await vi.advanceTimersByTimeAsync(60_000)
    await settled
    expect(at).toEqual([0, 250, 750, 1750, 3750, 7750, 12750, 17750])
  })
})
