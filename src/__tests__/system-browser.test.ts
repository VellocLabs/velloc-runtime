/**
 * The system's default browser (F-24): its name read from the URL
 * association, and a URL opened through an argv spawn — never a shell, and
 * only for http and https.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  browserNameOfProgId,
  createSystemBrowser,
  progIdOfOutput,
  type ArgvSpawner,
} from '../browser/runtimeHub/systemBrowser'

function spawnerAnswering(stdout: string, exitCode = 0) {
  const calls: Array<{ file: string; args: string[]; env?: Record<string, string> }> = []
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

  it('reads the ProgId from the first printed line', () => {
    expect(progIdOfOutput('\r\nChromeHTML\r\n')).toBe('ChromeHTML')
    expect(progIdOfOutput('  \r\n')).toBeNull()
  })

  // The host's shell service runs only allow-listed tool ids (powershell, pwsh, cmd, …):
  // anything else, such as reg.exe or rundll32.exe, is refused before it starts.
  it('name() reads the https association through powershell', async () => {
    const { spawn, calls } = spawnerAnswering('MSEdgeHTM\r\n')
    expect(await createSystemBrowser(() => spawn).name()).toBe('Microsoft Edge')
    expect(calls[0]!.file).toBe('powershell')
    expect(calls[0]!.args.at(-1)).toContain('UrlAssociations\\https\\UserChoice')
  })

  it('name() is null without a host or when the query fails', async () => {
    expect(await createSystemBrowser(() => null).name()).toBeNull()
    const { spawn } = spawnerAnswering('', 1)
    expect(await createSystemBrowser(() => spawn).name()).toBeNull()
  })

  it('open() passes the URL only in the environment, never in the command text', async () => {
    const { spawn, calls } = spawnerAnswering('')
    const url = "https://example.test/x?y=1&z='a';calc#k"
    expect(await createSystemBrowser(() => spawn).open(url)).toEqual({ opened: true })
    expect(calls[0]!.file).toBe('powershell')
    expect(calls[0]!.env).toEqual({ VELLOC_OPEN_URL: new URL(url).href })
    expect(calls[0]!.args.join(' ')).not.toContain('example.test')
    expect(calls[0]!.args.at(-1)).toBe('Start-Process -FilePath $env:VELLOC_OPEN_URL -ErrorAction Stop')
  })

  it('open() says why it failed, without the URL', async () => {
    const { spawn } = spawnerAnswering('', 1)
    expect(await createSystemBrowser(() => spawn).open('https://example.test/')).toEqual({ opened: false, reason: 'exit:1' })
    const refused: ArgvSpawner = async () => {
      throw Object.assign(new Error('not allowed'), { code: 'COMMAND_NOT_ALLOWED' })
    }
    expect(await createSystemBrowser(() => refused).open('https://example.test/')).toEqual({
      opened: false,
      reason: 'refused:COMMAND_NOT_ALLOWED',
    })
    expect(await createSystemBrowser(() => null).open('https://example.test/')).toEqual({ opened: false, reason: 'no_host' })
  })

  it('a child still running at the timeout is killed and released', async () => {
    vi.useFakeTimers()
    try {
      const kill = vi.fn(async () => true)
      const detach = vi.fn()
      const spawn: ArgvSpawner = async () => ({ kill, detach }) as never
      const pending = createSystemBrowser(() => spawn).name()
      await vi.advanceTimersByTimeAsync(10_000)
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
    expect(await browser.open('file:///C:/Windows/System32/calc.exe')).toEqual({ opened: false, reason: 'bad_url' })
    expect(await browser.open('not a url')).toEqual({ opened: false, reason: 'bad_url' })
    expect(spawn).not.toHaveBeenCalled()
  })
})
