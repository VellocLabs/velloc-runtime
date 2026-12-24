/**
 * The system's default browser (F-24): its name read from the URL association
 * through PowerShell, and a URL opened by the host's `ui.openExternal` — only
 * http and https.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  browserNameOfProgId,
  createSystemBrowser,
  progIdOfOutput,
  type AppWindowHost,
  type ArgvSpawner,
  type ExternalOpener,
} from '../browser/runtimeHub/systemBrowser'

const HOME = () => 'C:\\Users\\u'

function spawnerAnswering(stdout: string, exitCode = 0) {
  const calls: Array<{ file: string; args: string[]; cwd: string }> = []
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

function browserWith(over: {
  spawn?: ArgvSpawner | null
  home?: string | null
  open?: ExternalOpener | null
  appWindows?: AppWindowHost | null
}) {
  return createSystemBrowser({
    spawner: () => over.spawn ?? null,
    homeDir: () => (over.home === undefined ? HOME() : over.home),
    opener: () => over.open ?? null,
    appWindows: () => over.appWindows ?? null,
  })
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

  // The host's shell service runs only allow-listed tool ids (powershell, pwsh, cmd, …)
  // and refuses a spawn without a valid cwd.
  it('name() reads the https association through powershell, in the home folder', async () => {
    const { spawn, calls } = spawnerAnswering('MSEdgeHTM\r\n')
    expect(await browserWith({ spawn }).name()).toBe('Microsoft Edge')
    expect(calls[0]!.file).toBe('powershell')
    expect(calls[0]!.cwd).toBe('C:\\Users\\u')
    expect(calls[0]!.args.at(-1)).toContain('UrlAssociations\\https\\UserChoice')
  })

  it('name() is null without a host, without a home, or when the query fails', async () => {
    expect(await browserWith({}).name()).toBeNull()
    const { spawn, calls } = spawnerAnswering('ChromeHTML')
    expect(await browserWith({ spawn, home: null }).name()).toBeNull()
    expect(calls).toEqual([])
    expect(await browserWith({ spawn: spawnerAnswering('', 1).spawn }).name()).toBeNull()
  })

  it('open() hands the URL to the host, never to a shell child', async () => {
    const open = vi.fn(async () => {})
    const spawn = vi.fn() as unknown as ArgvSpawner
    expect(await browserWith({ open, spawn }).open('https://example.test/x?y=1#k')).toEqual({ opened: true })
    expect(open).toHaveBeenCalledWith('https://example.test/x?y=1#k')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('open() says why it failed, without the URL', async () => {
    expect(await browserWith({}).open('https://example.test/')).toEqual({ opened: false, reason: 'no_host' })
    const open: ExternalOpener = async () => {
      throw Object.assign(new Error('only http'), { code: 'INVALID_ARGS' })
    }
    expect(await browserWith({ open }).open('https://example.test/')).toEqual({
      opened: false,
      reason: 'refused:INVALID_ARGS',
    })
  })

  it('a child still running at the timeout is killed and released', async () => {
    vi.useFakeTimers()
    try {
      const kill = vi.fn(async () => true)
      const detach = vi.fn()
      const spawn: ArgvSpawner = async () => ({ kill, detach }) as never
      const pending = browserWith({ spawn }).name()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await pending).toBeNull()
      await vi.runAllTimersAsync()
      expect(kill).toHaveBeenCalledTimes(1)
      expect(detach).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('open() refuses any other scheme without reaching the host', async () => {
    const open = vi.fn(async () => {})
    const browser = browserWith({ open })
    expect(await browser.open('file:///C:/Windows/System32/calc.exe')).toEqual({ opened: false, reason: 'bad_url' })
    expect(await browser.open('not a url')).toEqual({ opened: false, reason: 'bad_url' })
    expect(open).not.toHaveBeenCalled()
  })
})

describe('a browser app window', () => {
  const host = (over: Partial<AppWindowHost> = {}): AppWindowHost & { open: ReturnType<typeof vi.fn> } => {
    const open = vi.fn(async () => {})
    return { canFocus: () => true, list: async () => ['chrome', 'edge'], open, ...over } as AppWindowHost & { open: ReturnType<typeof vi.fn> }
  }

  it('appBrowsers() lists what the host has installed', async () => {
    expect(await browserWith({ appWindows: host() }).appBrowsers()).toEqual(['chrome', 'edge'])
    expect(await browserWith({ appWindows: host({ list: async () => ['edge'] }) }).appBrowsers()).toEqual(['edge'])
  })

  it('appBrowsers() is empty without a host that can, when the host fails, and drops unknown ids', async () => {
    expect(await browserWith({}).appBrowsers()).toEqual([])
    const failing = host({ list: async () => { throw new Error('boom') } })
    expect(await browserWith({ appWindows: failing }).appBrowsers()).toEqual([])
    const odd = host({ list: async () => ['chrome', 'firefox'] as never })
    expect(await browserWith({ appWindows: odd }).appBrowsers()).toEqual(['chrome'])
  })

  it('focusApp says whether a window came forward, and no when the host cannot tell', async () => {
    const focus = vi.fn(async () => true)
    const url = 'http://127.0.0.1:47615/'
    expect(await browserWith({ appWindows: host({ focus }) }).focusApp('edge', url, 1)).toBe(true)
    expect(focus).toHaveBeenCalledWith('edge', url, 1)
    expect(await browserWith({ appWindows: host({ focus }) }).focusApp('edge', 'file:///C:/x', 0)).toBe(false)
    expect(focus).toHaveBeenCalledTimes(1)
    const failing = host({ focus: async () => { throw new Error('boom') } })
    expect(await browserWith({ appWindows: failing }).focusApp('edge', url, 1)).toBe(false)
    expect(await browserWith({}).focusApp('edge', url, 1)).toBe(false)
    expect([host(), host({ canFocus: () => false })].map(appWindows => browserWith({ appWindows }).canFocusApp())).toEqual([true, false])
    expect(browserWith({}).canFocusApp()).toBe(false)
  })

  it('openApp() hands the browser id and the URL to the host, never to a shell child', async () => {
    const appWindows = host()
    const spawn = vi.fn() as unknown as ArgvSpawner
    const browser = browserWith({ appWindows, spawn })
    expect(await browser.openApp('edge', 'http://127.0.0.1:47615/#rt=abc')).toEqual({ opened: true })
    expect(appWindows.open).toHaveBeenCalledWith('edge', 'http://127.0.0.1:47615/#rt=abc')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('openApp() refuses another scheme and an unknown browser without reaching the host', async () => {
    const appWindows = host()
    const browser = browserWith({ appWindows })
    expect(await browser.openApp('chrome', 'file:///C:/Windows/System32/calc.exe')).toEqual({ opened: false, reason: 'bad_url' })
    expect(await browser.openApp('chrome', 'not a url')).toEqual({ opened: false, reason: 'bad_url' })
    expect(await browser.openApp('C:\\Windows\\System32\\calc.exe' as never, 'http://localhost:1/')).toEqual({
      opened: false,
      reason: 'bad_browser',
    })
    expect(appWindows.open).not.toHaveBeenCalled()
  })

  it('openApp() says why it failed, without the URL', async () => {
    expect(await browserWith({}).openApp('chrome', 'http://127.0.0.1:47615/#rt=abc')).toEqual({ opened: false, reason: 'no_host' })
    const refusing = host({
      open: async () => {
        throw Object.assign(new Error('not installed'), { code: 'UI_ERROR' })
      },
    })
    expect(await browserWith({ appWindows: refusing }).openApp('chrome', 'http://127.0.0.1:47615/#rt=abc')).toEqual({
      opened: false,
      reason: 'refused:UI_ERROR',
    })
  })
})
