import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// @ts-expect-error — plain .mjs build script, no types
import { sitePaths, untilServed } from '../../scripts/check_address.mjs'

/** The check a commit's fixed address passes before its e2e starts (G-3). */
describe('check_address', () => {
  it('asks for every file of the site by the path it is served at', () => {
    const dir = mkdtempSync(join(tmpdir(), 'check-address-'))
    mkdirSync(join(dir, 'runtime/v3/assets'), { recursive: true })
    for (const f of ['_headers', '404.html', 'index.html', 'runtime/v3/index.html', 'runtime/v3/assets/a b.js']) {
      writeFileSync(join(dir, f), '')
    }
    expect(sitePaths(dir)).toEqual(['', 'runtime/v3/', 'runtime/v3/assets/a b.js'])
    rmSync(dir, { recursive: true, force: true })
  })

  const run = async (servedFrom: Record<string, number>, minutes: number) => {
    let clock = 0
    const asked: string[] = []
    const missing = await untilServed({
      paths: Object.keys(servedFrom), parallel: 2, deadline: minutes * 60_000, waitMs: 60_000,
      ok: async (p: string) => { asked.push(p); return clock >= servedFrom[p] * 60_000 },
      now: () => clock, wait: async (ms: number) => { clock += ms },
    })
    return { missing, asked }
  }

  it('asks again only for what did not load, until all of it does', async () => {
    const { missing, asked } = await run({ a: 0, b: 2, c: 0 }, 10)
    expect(missing).toEqual([])
    expect([...asked].sort()).toEqual(['a', 'b', 'b', 'b', 'c'])
  })

  it('gives up after its time and names what is missing', async () => {
    expect((await run({ a: 0, b: 99 }, 3)).missing).toEqual(['b'])
  })
  it('ends in time when every answer is slow, counting what was not asked as missing', async () => {
    let clock = 0
    const paths = Array.from({ length: 100 }, (_, i) => String(i))
    const asked: string[] = []
    const missing = await untilServed({
      paths, parallel: 1, deadline: 5 * 60_000, now: () => clock, wait: async (ms: number) => { clock += ms },
      ok: async (p: string) => { asked.push(p); clock += 60_000; return false },
    })
    expect(missing).toHaveLength(100)
    expect(asked).toHaveLength(6)
  })
})
