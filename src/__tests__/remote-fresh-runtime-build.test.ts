// @vitest-environment happy-dom
/**
 * A remote page whose desktop came back as a restarted runtime (F-24): when that runtime runs another
 * build, the page moves to that build's entry rather than booting again on its own build, whose chunks
 * the relaunched listener may no longer serve; a chunk that fails to load after such a restart moves
 * the page instead of showing the dead "couldn't load" overlay.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  armBuildSwitchRecovery,
  freshRuntimeBuild,
  settleBuildSwitchRecovery,
} from '../browser/boot/remoteBoot'
import {
  CHUNK_FAILURE_OVERLAY_ID,
  installChunkLoadFailureOverlay,
  setChunkLoadRecovery,
} from '../browser/boot/chunkLoadFailure'
import type { RuntimeConnection } from '../browser/runtimeClient/RuntimeConnection'

const ORIGIN = 'http://192.168.1.10:47615'
const OWN = '20261120T080000000Z'
const NEW = '20261128T100000000Z'

function runtimeAnswering(answer: () => Promise<unknown>): Pick<RuntimeConnection, 'request'> {
  return { request: vi.fn(async () => answer()) } as unknown as Pick<RuntimeConnection, 'request'>
}

function preloadError(): void {
  const event = new Event('vite:preloadError', { cancelable: true }) as Event & { payload?: unknown }
  event.payload = new TypeError('Failed to fetch dynamically imported module: /runtime/v1/assets/x.js')
  window.dispatchEvent(event)
}

describe('freshRuntimeBuild', () => {
  it("names the restarted runtime's entry on this page's origin when its build differs", async () => {
    const conn = runtimeAnswering(async () => ({
      build: NEW,
      entryUrl: `https://beta.velloc.app/runtime/v1/b/${NEW}/`,
    }))
    expect(await freshRuntimeBuild(conn, OWN, ORIGIN)).toEqual({
      kind: 'other',
      target: `${ORIGIN}/runtime/v1/b/${NEW}/`,
    })
    expect(conn.request).toHaveBeenCalledWith(
      'runtime.getBuildEntry', undefined, { timeoutMs: expect.any(Number) },
    )
    const [, , opts] = (conn.request as ReturnType<typeof vi.fn>).mock.calls[0] as [string, unknown, { timeoutMs: number }]
    expect(opts.timeoutMs).toBeGreaterThan(0)
    expect(opts.timeoutMs).toBeLessThanOrEqual(5_000)
  })

  it('reports the same build when nothing changed', async () => {
    const conn = runtimeAnswering(async () => ({ build: OWN, entryUrl: `https://x/runtime/v1/b/${OWN}/` }))
    expect(await freshRuntimeBuild(conn, OWN, ORIGIN)).toEqual({ kind: 'same' })
  })

  it('is unknown when the runtime cannot say', async () => {
    expect(await freshRuntimeBuild(runtimeAnswering(async () => { throw new Error('unknown_route') }), OWN, ORIGIN))
      .toEqual({ kind: 'unknown' })
    expect(await freshRuntimeBuild(runtimeAnswering(async () => ({ build: NEW, entryUrl: null })), OWN, ORIGIN))
      .toEqual({ kind: 'unknown' })
    expect(await freshRuntimeBuild(runtimeAnswering(async () => ({ build: NEW, entryUrl: 'x' })), '', ORIGIN))
      .toEqual({ kind: 'unknown' })
  })
})

describe('chunk-load failure after a restart onto another build', () => {
  let stop: (() => void) | null = null
  afterEach(() => {
    stop?.()
    stop = null
    setChunkLoadRecovery(null)
    document.getElementById(CHUNK_FAILURE_OVERLAY_ID)?.remove()
  })

  it('moves the page to the new build instead of covering it with the overlay', () => {
    stop = installChunkLoadFailureOverlay(window)
    const switchTo = vi.fn(() => true)
    armBuildSwitchRecovery(`${ORIGIN}/runtime/v1/b/${NEW}/`, switchTo)
    preloadError()
    expect(switchTo).toHaveBeenCalledWith(`${ORIGIN}/runtime/v1/b/${NEW}/`)
    expect(document.getElementById(CHUNK_FAILURE_OVERLAY_ID)).toBeNull()
    // Already moving: a second failure neither moves again nor shows the overlay.
    preloadError()
    expect(switchTo).toHaveBeenCalledTimes(1)
    expect(document.getElementById(CHUNK_FAILURE_OVERLAY_ID)).toBeNull()
  })

  it('still shows the overlay when the move is refused (a switch loop)', () => {
    stop = installChunkLoadFailureOverlay(window)
    armBuildSwitchRecovery(null, () => false)
    preloadError()
    expect(document.getElementById(CHUNK_FAILURE_OVERLAY_ID)).not.toBeNull()
  })

  it('shows the overlay again once a boot finds the page on its own build', () => {
    stop = installChunkLoadFailureOverlay(window)
    const switchTo = vi.fn(() => true)
    armBuildSwitchRecovery(null, switchTo)
    settleBuildSwitchRecovery({ build: OWN }, OWN)
    preloadError()
    expect(switchTo).not.toHaveBeenCalled()
    expect(document.getElementById(CHUNK_FAILURE_OVERLAY_ID)).not.toBeNull()
  })

  it('keeps the recovery armed when the boot cannot tell or finds another build', () => {
    stop = installChunkLoadFailureOverlay(window)
    const switchTo = vi.fn(() => true)
    armBuildSwitchRecovery(null, switchTo)
    settleBuildSwitchRecovery(null, OWN)
    settleBuildSwitchRecovery({ build: NEW }, OWN)
    preloadError()
    expect(switchTo).toHaveBeenCalledTimes(1)
    expect(document.getElementById(CHUNK_FAILURE_OVERLAY_ID)).toBeNull()
  })

  it('shows the overlay when no recovery is armed', () => {
    stop = installChunkLoadFailureOverlay(window)
    preloadError()
    expect(document.getElementById(CHUNK_FAILURE_OVERLAY_ID)).not.toBeNull()
  })
})
