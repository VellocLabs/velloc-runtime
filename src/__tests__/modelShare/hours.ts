import { vi } from 'vitest'

/**
 * Hours that pass in a moment. Timers and the clock are fake; what takes real time, the keys of
 * the channel and the ports between pages, is waited for after each timer, so that no answer
 * comes late only because the hours are short.
 */
export type Hours = {
  /** Lets `ms` pass, one timer after the other. */
  pass(ms: number): Promise<void>
  /** Everything under way that waits for no timer is over. */
  settle(): Promise<void>
  end(): void
}

const nextTurn = globalThis.setImmediate
/** Turns of the event loop without a call of the key functions; a port's message takes one or two. */
const QUIET_TURNS = 12

export function fakeHours(): Hours {
  let busy = 0
  const { subtle } = crypto
  const spies = (['generateKey', 'exportKey', 'importKey', 'sign', 'verify', 'deriveBits', 'deriveKey', 'digest', 'encrypt', 'decrypt'] as const).map(name => {
    const call = (subtle[name] as (...args: unknown[]) => Promise<unknown>).bind(subtle)
    const counted = (...args: unknown[]): Promise<unknown> => {
      busy += 1
      return call(...args).finally(() => (busy -= 1))
    }
    return vi.spyOn(subtle as unknown as Record<string, typeof counted>, name).mockImplementation(counted)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  const settle = async (): Promise<void> => {
    for (let quiet = 0; quiet < QUIET_TURNS; quiet = busy > 0 ? 0 : quiet + 1) await new Promise<void>(resolve => nextTurn(() => resolve()))
  }
  return {
    settle,
    async pass(ms) {
      await settle()
      let isOver = false
      setTimeout(() => (isOver = true), ms)
      while (!isOver) {
        vi.advanceTimersToNextTimer()
        await settle()
      }
    },
    end() {
      vi.useRealTimers()
      for (const spy of spies) spy.mockRestore()
    },
  }
}
