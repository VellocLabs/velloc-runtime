/**
 * The system's default browser (F-24): its name read from the URL
 * association, and a URL opened through an argv spawn — never a shell, and
 * only for http and https.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  browserNameOfProgId,
  createSystemBrowser,
  progIdOfRegOutput,
  type ArgvSpawner,
} from '../browser/runtimeHub/systemBrowser'

function spawnerAnswering(stdout: string, exitCode = 0) {
  const calls: Array<{ file: string; args: string[] }> = []
  const spawn: ArgvSpawner = async (spec, handlers) => {
    calls.push(spec)
    queueMicrotask(() => {
      handlers.onOutput?.('stdout', new TextEncoder().encode(stdout))
      handlers.onExit?.({ exitCode } as never)
    })
    return {} as never
  }
  return { spawn, calls }
}

describe('the default browser', () => {
  it('is named from its ProgId', () => {
    expect(browserNameOfProgId('ChromeHTML')).toBe('Google Chrome')
    expect(browserNameOfProgId('MSEdgeHTM')).toBe('Microsoft Edge')
    expect(browserNameOfProgId('FirefoxURL-308046B0AF4A39CB')).toBe('Firefox')
    expect(browserNameOfProgId('SomethingElse')).toBeNull()
  })

  it('reads the ProgId from reg query output', () => {
    const out = '\r\nHKEY_CURRENT_USER\\...\\UserChoice\r\n    ProgId    REG_SZ    ChromeHTML\r\n\r\n'
    expect(progIdOfRegOutput(out)).toBe('ChromeHTML')
    expect(progIdOfRegOutput('ERROR: not found')).toBeNull()
  })

  it('name() queries the https association', async () => {
    const { spawn, calls } = spawnerAnswering('    ProgId    REG_SZ    MSEdgeHTM\r\n')
    expect(await createSystemBrowser(() => spawn).name()).toBe('Microsoft Edge')
    expect(calls[0]!.file).toBe('reg.exe')
    expect(calls[0]!.args).toContain('ProgId')
  })

  it('name() is null without a host or when the query fails', async () => {
    expect(await createSystemBrowser(() => null).name()).toBeNull()
    const { spawn } = spawnerAnswering('', 1)
    expect(await createSystemBrowser(() => spawn).name()).toBeNull()
  })

  it('open() hands an http(s) URL to the shell URL handler as one argument', async () => {
    const { spawn, calls } = spawnerAnswering('')
    expect(await createSystemBrowser(() => spawn).open('https://example.test/x?y=1#k')).toBe(true)
    expect(calls).toEqual([{ file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', 'https://example.test/x?y=1#k'] }])
  })

  it('a child still running at the timeout is killed and released', async () => {
    vi.useFakeTimers()
    try {
      const kill = vi.fn(async () => true)
      const detach = vi.fn()
      const spawn: ArgvSpawner = async () => ({ kill, detach }) as never
      const pending = createSystemBrowser(() => spawn).name()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await pending).toBeNull()
      await vi.runAllTimersAsync()
      expect(kill).toHaveBeenCalledTimes(1)
      expect(detach).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('open() refuses any other scheme without spawning', async () => {
    const spawn = vi.fn() as unknown as ArgvSpawner
    const browser = createSystemBrowser(() => spawn)
    expect(await browser.open('file:///C:/Windows/System32/calc.exe')).toBe(false)
    expect(await browser.open('not a url')).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  })
})
