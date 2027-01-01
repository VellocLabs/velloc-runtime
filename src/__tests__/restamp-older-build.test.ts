/**
 * G-3, F-33: a client moves only to a newer build, so every deploy gives a build older than the one the site
 * serves a new build time; its code, and a build that is not older, are left as they are.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// @ts-expect-error — plain .mjs build script, no types
import { carryRestamped, newBuildTime, readLiveInfo, restamp } from '../../scripts/restamp_older_build.mjs'

const OLD = '20261230T101112131Z'
const LIVE = '20261231T235807113Z'
const NOW = Date.parse('2027-01-01T12:00:00.000Z')
const NOW_ISO = '2027-01-01T12:00:00.000Z'
const staged = { buildKey: OLD, candidateId: 'candidate-v4-aaaaaaa-1' }

describe('newBuildTime', () => {
  it('keeps the time of a build the site does not outrank', () => {
    expect(newBuildTime(staged, null, NOW)).toBeNull()
    expect(newBuildTime(staged, { buildKey: OLD }, NOW)).toBeNull()
    expect(newBuildTime({ ...staged, buildKey: LIVE }, { buildKey: OLD }, NOW)).toBeNull()
  })

  it('gives a rolled-back build the present time', () => {
    expect(newBuildTime(staged, { buildKey: LIVE, candidateId: 'candidate-v4-bbbbbbb-2' }, NOW)).toBe(NOW_ISO)
  })

  it('stays ahead of a site whose time is later than the clock', () => {
    const live = { buildKey: '20270101T120000500Z', candidateId: 'other' }
    expect(newBuildTime(staged, live, NOW)).toBe('2027-01-01T12:00:00.501Z')
  })

  it('takes over the time the site already gave the same candidate', () => {
    expect(newBuildTime(staged, { ...staged, buildKey: LIVE }, NOW)).toBe('2026-12-31T23:58:07.113Z')
  })

  it('gives a new time when the site cannot be read or names no build', () => {
    expect(newBuildTime(staged, undefined, NOW)).toBe(NOW_ISO)
    expect(newBuildTime(staged, {}, NOW)).toBe(NOW_ISO)
  })
})

describe('readLiveInfo', () => {
  it('tells a site without the build from one that cannot be read', async () => {
    const answer = (status: number) => async () => new Response('{"buildKey":"x"}', { status })
    expect(await readLiveInfo('u', { get: answer(200), wait: 0 })).toEqual({ buildKey: 'x' })
    expect(await readLiveInfo('u', { get: answer(404), wait: 0 })).toBeNull()
    expect(await readLiveInfo('u', { get: answer(503), wait: 0 })).toBeUndefined()
    expect(await readLiveInfo('u', { get: async () => { throw new TypeError('network') }, wait: 0 })).toBeUndefined()
  })
})

describe('restamp', () => {
  let tree: string
  const page = (iso: string) => `<head><meta name="nexus-build-time" content="${iso}"><script src="a.js"></script></head>`
  const read = (...at: string[]) => readFileSync(join(tree, ...at), 'utf8')

  beforeEach(() => {
    tree = mkdtempSync(join(tmpdir(), 'restamp-'))
    mkdirSync(join(tree, 'assets'))
    mkdirSync(join(tree, 'b', OLD), { recursive: true })
    for (const dir of ['', join('b', OLD)]) {
      writeFileSync(join(tree, dir, 'index.html'), page('2026-12-30T10:11:12.131Z'))
      writeFileSync(join(tree, dir, 'mobile.html'), page('2026-12-30T10:11:12.131Z'))
      writeFileSync(join(tree, dir, 'assets-manifest.json'),
        JSON.stringify({ buildId: '2026-12-30T10:11:12.131Z', assets: [{ url: 'assets/a.js', type: 'js' }] }))
    }
    writeFileSync(join(tree, 'assets', 'a.js'), 'code')
    writeFileSync(join(tree, 'build-info.json'),
      JSON.stringify({ ...staged, entryPath: `/runtime/v4/b/${OLD}/`, sourceCommit: 'aaaaaaa' }))
  })
  afterEach(() => { rmSync(tree, { recursive: true, force: true }) })

  it('changes the time everywhere it is written, and nothing else', () => {
    restamp(tree, NOW_ISO)
    const key = '20270101T120000000Z'
    for (const dir of ['', join('b', key)]) {
      expect(read(dir, 'index.html')).toBe(page(NOW_ISO))
      expect(read(dir, 'mobile.html')).toBe(page(NOW_ISO))
      expect(JSON.parse(read(dir, 'assets-manifest.json')))
        .toEqual({ buildId: NOW_ISO, assets: [{ url: 'assets/a.js', type: 'js' }] })
    }
    expect(JSON.parse(read('build-info.json'))).toEqual({
      ...staged, buildKey: key, entryPath: `/runtime/v4/b/${key}/`, sourceCommit: 'aaaaaaa', restamped: { [key]: OLD },
    })
    expect(read('assets', 'a.js')).toBe('code')
    // A window still running the build under its old time keeps its entry.
    expect(read('b', OLD, 'index.html')).toBe(page('2026-12-30T10:11:12.131Z'))
  })

  it('refuses a page of another build, before it writes anything', () => {
    writeFileSync(join(tree, 'mobile.html'), page('2026-12-29T00:00:00.000Z'))
    expect(() => restamp(tree, NOW_ISO)).toThrow(/mobile\.html/)
    expect(read('index.html')).toBe(page('2026-12-30T10:11:12.131Z'))
    expect(existsSync(join(tree, 'b', '20270101T120000000Z'))).toBe(false)
  })
})

describe('carryRestamped', () => {
  const FIRST = '20261230T101112131Z'
  const STAMPED = '20270101T120000000Z'
  let tree: string
  const page = (iso: string) => `<meta name="nexus-build-time" content="${iso}">`
  const info = () => JSON.parse(readFileSync(join(tree, 'build-info.json'), 'utf8'))

  beforeEach(() => {
    tree = mkdtempSync(join(tmpdir(), 'restamp-carry-'))
    mkdirSync(join(tree, 'b', FIRST), { recursive: true })
    for (const name of ['index.html', 'mobile.html']) {
      writeFileSync(join(tree, 'b', FIRST, name), page('2026-12-30T10:11:12.131Z'))
    }
    writeFileSync(join(tree, 'b', FIRST, 'assets-manifest.json'), '{"buildId":"2026-12-30T10:11:12.131Z","assets":[]}')
    writeFileSync(join(tree, 'build-info.json'), JSON.stringify({ buildKey: '20270102T000000000Z' }))
  })
  afterEach(() => { rmSync(tree, { recursive: true, force: true }) })

  it('serves a restamped build on after the next deploy, and the one after that', () => {
    for (let deploy = 0; deploy < 2; deploy += 1) {
      const live = deploy === 0 ? { restamped: { [STAMPED]: FIRST } } : info()
      rmSync(join(tree, 'b', STAMPED), { recursive: true, force: true })
      writeFileSync(join(tree, 'build-info.json'), JSON.stringify({ buildKey: '20270102T000000000Z' }))
      expect(carryRestamped(tree, live)).toEqual([STAMPED])
      expect(readFileSync(join(tree, 'b', STAMPED, 'mobile.html'), 'utf8')).toBe(page(NOW_ISO))
      expect(JSON.parse(readFileSync(join(tree, 'b', STAMPED, 'assets-manifest.json'), 'utf8')).buildId).toBe(NOW_ISO)
      expect(info()).toEqual({ buildKey: '20270102T000000000Z', restamped: { [STAMPED]: FIRST } })
    }
  })

  it('leaves out a build that is no longer staged, and anything that is not a build key', () => {
    const live = { restamped: { [STAMPED]: '20261101T000000000Z', '../../x': FIRST, '20270101T130000000Z': '../x' } }
    expect(carryRestamped(tree, live)).toEqual([])
    expect(carryRestamped(tree, null)).toEqual([])
    expect(carryRestamped(tree, undefined)).toEqual([])
    expect(info()).toEqual({ buildKey: '20270102T000000000Z' })
  })
})

describe('the workflows', () => {
  const workflows = join(dirname(fileURLToPath(import.meta.url)), '../../.github/workflows')
  it.each(['build-beta.yml', 'deploy-staging.yml', 'promote-production.yml', 'rollback-production.yml'])(
    '%s restamps the verified site before it deploys it', (name) => {
      const doc = parse(readFileSync(join(workflows, name), 'utf8')) as {
        jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>
      }
      const steps = Object.values(doc.jobs).map(job => job.steps ?? [])
        .find(list => list.some(step => /--config candidate\/wrangler\.toml/.test(step.run ?? '')))!
      const at = (pattern: RegExp) => steps.findIndex(step => pattern.test(step.run ?? ''))
      const stamp = at(/node restamp\.mjs --site candidate\/site/)
      expect(stamp).toBeGreaterThan(at(/sha256sum -c SHA256SUMS/))
      expect(stamp).toBeLessThan(at(/--config candidate\/wrangler\.toml/))
    })
})
