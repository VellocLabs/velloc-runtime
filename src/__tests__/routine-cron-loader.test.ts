/**
 * The cron parser is loaded at its first use (F-15). A registry admits an
 * enabled cron routine only once the parser is loaded, through `load`,
 * `create` and `update`, so fire times stay synchronous; a registry with no
 * enabled cron routine never loads it; a failed load admits nothing and is
 * not kept by the loader. The routine runtime boots once even when storage is reported
 * ready again while the boot runs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'
import {
  ManagerBootServices,
  type ManagerBootServicesHost,
} from '../browser/worker/ManagerBootServices'
import type { RoutineRegistry } from '../routines/RoutineRegistry'
import { getRoutinesLogPath } from '../routines/routinePaths'
import type {
  CronRoutine,
  Routine,
  RoutineLogEntry,
} from '../routines/routineTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

const routineBoot = vi.hoisted(() => ({ initialize: vi.fn() }))

vi.mock('../routines/routineRuntime', () => ({
  initializeRoutineRuntime: routineBoot.initialize,
}))

const LOG_PATH = getRoutinesLogPath('/base')

function makeFs(log?: string): { fs: RuntimeFs; files: Map<string, string> } {
  const files = new Map<string, string>()
  if (log !== undefined) files.set(LOG_PATH, log)
  const fs = {
    readFile: async (path: string) => {
      const c = files.get(path)
      if (c === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return c
    },
    writeFile: async (path: string, content: string) => {
      files.set(path, content)
    },
    mkdir: async () => {},
  } as unknown as RuntimeFs
  return { fs, files }
}

function logOf(...entries: RoutineLogEntry[]): string {
  return entries.map(entry => `${JSON.stringify(entry)}\n`).join('')
}

function cron(over: Partial<CronRoutine> = {}): CronRoutine {
  return {
    kind: 'cron',
    id: 'rt_cron',
    name: 'hourly-check',
    schedule: '0 */1 * * *',
    timezone: 'UTC',
    prompt: 'check the queue',
    notifyOn: 'on_error',
    createdAt: Date.UTC(2026, 10, 11, 4, 58),
    createdBySessionId: 'S1',
    delivery: { mode: 'session', sessionId: 'S1' },
    enabled: true,
    ...over,
  }
}

const trigger: Routine = {
  kind: 'remote_trigger',
  id: 'rt_hook',
  name: 'on-push',
  prompt: 'run the smoke tests',
  notifyOn: 'on_error',
  createdAt: 1000,
  createdBySessionId: 'S1',
  enabled: true,
  trigger: { type: 'manual' },
}

type RoutineModules = {
  loader: typeof import('../routines/cronLoader')
  registry: typeof import('../routines/RoutineRegistry')
  fireTime: typeof import('../routines/routineFireTime')
  timers: typeof import('../routines/sessionTimers')
}

/** The routine modules on a module graph of their own, so the parser starts out not loaded. */
async function freshRoutineModules(): Promise<RoutineModules> {
  vi.resetModules()
  return {
    loader: await import('../routines/cronLoader'),
    registry: await import('../routines/RoutineRegistry'),
    fireTime: await import('../routines/routineFireTime'),
    timers: await import('../routines/sessionTimers'),
  }
}

describe('a routine fire time', () => {
  it('cannot be computed before the parser is loaded, and can after', async () => {
    const { loader, fireTime } = await freshRoutineModules()
    const once = cron({ oneShot: true })

    expect(loader.loadedCronExpression()).toBeNull()
    expect(() => fireTime.computeRoutineFireAt(once, once.createdAt)).toThrow(/not loaded/)

    const loaded = await loader.loadCronExpression()
    expect(loader.loadedCronExpression()).toBe(loaded)
    expect(fireTime.computeRoutineFireAt(once, once.createdAt)).toBe(Date.UTC(2026, 10, 11, 5))
  })
})

describe('a registry with no enabled cron routine', () => {
  it.each([
    ['no log', undefined],
    ['a remote trigger only', logOf({ type: 'routine', routine: trigger })],
    [
      'a finished one-shot left disabled',
      logOf({ type: 'routine', routine: cron({ oneShot: true, enabled: false }) }),
    ],
    [
      'a cron routine disabled by a later entry',
      logOf(
        { type: 'routine', routine: cron() },
        { type: 'update', id: 'rt_cron', patch: { enabled: false } },
      ),
    ],
    [
      'a deleted cron routine',
      logOf(
        { type: 'routine', routine: cron() },
        { type: 'tombstone', id: 'rt_cron', deletedAt: 5 },
      ),
    ],
  ])('loaded from %s lists without loading the parser', async (_label, log) => {
    const { loader, registry, timers } = await freshRoutineModules()

    const reg = await registry.RoutineRegistry.load(makeFs(log).fs, '/base')

    expect(reg.list({ kind: 'cron', enabledOnly: true })).toEqual([])
    expect(timers.listSessionTimers(reg.list())).toEqual([])
    expect(loader.loadedCronExpression()).toBeNull()
  })

  it('stays without the parser through writes that enable no cron routine', async () => {
    const { loader, registry } = await freshRoutineModules()
    const reg = await registry.RoutineRegistry.load(makeFs().fs, '/base')

    await reg.create(trigger)
    await reg.create(cron({ enabled: false }))
    await reg.update('rt_cron', { lastRunAt: 5 })
    await reg.update('rt_cron', { enabled: false })
    await reg.update('rt_hook', { enabled: true })

    expect(reg.list()).toHaveLength(2)
    expect(loader.loadedCronExpression()).toBeNull()
  })
})

describe('a registry admits an enabled cron routine with the parser loaded', () => {
  it.each([
    ['an enabled cron routine', logOf({ type: 'routine', routine: cron() })],
    [
      'a cron routine enabled by a later entry',
      logOf(
        { type: 'routine', routine: cron({ enabled: false }) },
        { type: 'update', id: 'rt_cron', patch: { enabled: true } },
      ),
    ],
  ])('load() of a log with %s', async (_label, log) => {
    const { loader, registry, timers } = await freshRoutineModules()

    const reg = await registry.RoutineRegistry.load(makeFs(log).fs, '/base')

    expect(loader.loadedCronExpression()).not.toBeNull()
    expect(timers.listSessionTimers(reg.list()).map(timer => timer.id)).toEqual(['rt_cron'])
  })

  it('create() of an enabled cron routine', async () => {
    const { loader, registry, timers } = await freshRoutineModules()
    const reg = await registry.RoutineRegistry.load(makeFs().fs, '/base')
    const loadedAtChange: boolean[] = []
    reg.onChange(() => loadedAtChange.push(loader.loadedCronExpression() !== null))
    expect(loader.loadedCronExpression()).toBeNull()

    await reg.create(cron())

    expect(loadedAtChange).toEqual([true])
    expect(timers.listSessionTimers(reg.list()).map(timer => timer.id)).toEqual(['rt_cron'])
  })

  it('update() that enables a disabled cron routine', async () => {
    const { loader, registry, timers } = await freshRoutineModules()
    const reg = await registry.RoutineRegistry.load(makeFs().fs, '/base')
    await reg.create(cron({ enabled: false }))
    const loadedAtChange: boolean[] = []
    reg.onChange(() => loadedAtChange.push(loader.loadedCronExpression() !== null))
    expect(loader.loadedCronExpression()).toBeNull()

    await reg.update('rt_cron', { enabled: true })

    expect(loadedAtChange).toEqual([true])
    expect(timers.listSessionTimers(reg.list()).map(timer => timer.id)).toEqual(['rt_cron'])
  })
})

describe('when the parser cannot be loaded', () => {
  let attempts = 0

  beforeEach(() => {
    attempts = 0
    vi.doMock('../routines/cronExpression', () => {
      attempts += 1
      throw new Error('offline')
    })
  })

  afterEach(() => {
    vi.doUnmock('../routines/cronExpression')
  })

  it('create() of an enabled cron routine rejects and appends nothing', async () => {
    const { registry } = await freshRoutineModules()
    const { fs, files } = makeFs()
    const reg = await registry.RoutineRegistry.load(fs, '/base')

    await expect(reg.create(cron())).rejects.toThrow()

    expect(files.has(LOG_PATH)).toBe(false)
    expect(reg.list()).toEqual([])
  })

  it('update() that enables a cron routine rejects and leaves it disabled', async () => {
    const { registry } = await freshRoutineModules()
    const { fs, files } = makeFs()
    const reg = await registry.RoutineRegistry.load(fs, '/base')
    await reg.create(cron({ enabled: false }))
    const logBefore = files.get(LOG_PATH)

    await expect(reg.update('rt_cron', { enabled: true })).rejects.toThrow()

    expect(files.get(LOG_PATH)).toBe(logBefore)
    expect(reg.get('rt_cron')?.enabled).toBe(false)
  })

  it('load() of a log with an enabled cron routine rejects', async () => {
    const { registry } = await freshRoutineModules()
    const { fs } = makeFs(logOf({ type: 'routine', routine: cron() }))

    await expect(registry.RoutineRegistry.load(fs, '/base')).rejects.toThrow()
  })

  it('CronCreate answers that the routine was not registered and creates nothing', async () => {
    const { registry } = await freshRoutineModules()
    const { ScheduleAddTool } = await import('../toolkit/builtin/cronCreate')
    const created: Routine[] = []
    registry.setRoutineRegistry({
      list: () => [],
      create: async (routine: Routine) => {
        created.push(routine)
      },
    } as unknown as RoutineRegistry)
    const context = { options: { sessionId: 'sess' } } as unknown as ToolCallContext

    const outcome = await ScheduleAddTool.call(
      { name: 'morning', schedule: '0 9 * * *', prompt: 'ping' } as never,
      context,
      async () => ({ behavior: 'allow' }) as never,
      undefined as never,
    )

    expect(outcome.data).toMatch(/^Failed to register routine: /)
    expect(created).toEqual([])
  })

  it('the loader keeps no failed load: the next call imports again', async () => {
    const { loader } = await freshRoutineModules()

    await expect(loader.loadCronExpression()).rejects.toThrow()
    await expect(loader.loadCronExpression()).rejects.toThrow()
    expect(attempts).toBe(2)
    expect(loader.loadedCronExpression()).toBeNull()

    vi.doUnmock('../routines/cronExpression')
    const loaded = await loader.loadCronExpression()
    expect(loaded.validateCronExpression('0 9 * * *', 'UTC')).toEqual({ ok: true })
    expect(loader.loadedCronExpression()).toBe(loaded)
  })
})

describe('the routine runtime boot', () => {
  function rig(): { boot: () => Promise<void>; traces: string[] } {
    const transport = {
      async request(req: { id: string; route: unknown }) {
        return { id: req.id, route: req.route, ok: true, result: {} }
      },
      subscribeEvents: () => () => {},
    } as unknown as DirectPortBridgeTransport
    const traces: string[] = []
    let n = 0
    const host: ManagerBootServicesHost = {
      getDirectBridgeTransport: () => transport,
      createBridgeRequestId: () => `r-${++n}`,
      getHomeDir: () => null,
      getHostManifest: () => null,
      storageRoot: () => '/base',
      spawnHeadlessSession: (() => null) as never,
      deliverRoutineToSession: (() => false) as never,
      canDeliverRoutineToSession: (() => false) as never,
      scheduleSummary: () => {},
      isAnySessionBusy: () => false,
      trace: event => {
        traces.push(event)
      },
    }
    const services = new ManagerBootServices(host) as unknown as {
      bootRoutineRuntimeOnce(): Promise<void>
    }
    return { boot: () => services.bootRoutineRuntimeOnce(), traces }
  }

  beforeEach(() => {
    routineBoot.initialize.mockReset()
  })

  it('is joined by a second call while it runs, and is not started again once it succeeded', async () => {
    const { boot } = rig()
    let finish!: (handle: unknown) => void
    routineBoot.initialize.mockImplementationOnce(
      () => new Promise<unknown>(resolve => (finish = resolve)),
    )

    const first = boot()
    const second = boot()
    expect(routineBoot.initialize).toHaveBeenCalledTimes(1)

    finish({ registry: { onChange: () => () => {} } })
    await Promise.all([first, second])
    await boot()
    expect(routineBoot.initialize).toHaveBeenCalledTimes(1)
  })

  it('is started again by the next call after it failed', async () => {
    const { boot, traces } = rig()
    let fail!: (error: Error) => void
    routineBoot.initialize.mockImplementationOnce(
      () => new Promise<unknown>((_resolve, reject) => (fail = reject)),
    )

    const first = boot()
    const second = boot()
    fail(new Error('offline'))
    await Promise.all([first, second])
    expect(routineBoot.initialize).toHaveBeenCalledTimes(1)
    expect(traces).toContain('nexus_routine_runtime_boot_failed')

    routineBoot.initialize.mockResolvedValueOnce({ registry: { onChange: () => () => {} } })
    await boot()
    expect(routineBoot.initialize).toHaveBeenCalledTimes(2)
  })
})
