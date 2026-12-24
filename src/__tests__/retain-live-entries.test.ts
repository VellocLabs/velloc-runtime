/**
 * G-3, F-24: a preview deploy keeps the builds the site served, so a desktop still running one can
 * open its entry; a build the site no longer has whole is left out, and an unreadable site stops the deploy.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// @ts-expect-error — plain .mjs build script, no types
import { GoneError, entriesToKeep, retainLiveEntries } from '../../scripts/retain_live_entries.mjs'

const ORIGIN = 'https://preview.velloc.app'
const BASE = `${ORIGIN}/runtime/v3/`
const OLDER = '20261223T174546712Z'
const LIVE = '20261223T215547367Z'
const NEXT = '20261224T041922204Z'

const isoOf = (key: string) =>
  key.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/, '$1-$2-$3T$4:$5:$6.$7Z')
const page = (key: string) => `<meta name="nexus-build-time" content="${isoOf(key)}">`

let siteDir: string
let live: Map<string, string>
let warnings: string[]

const inTree = (...parts: string[]) => join(siteDir, 'runtime', 'v3', ...parts)
const put = (path: string, body: string) => {
  mkdirSync(dirname(inTree(path)), { recursive: true })
  writeFileSync(inTree(path), body)
}
const serve = (key: string, assets: string[]) => {
  live.set(`${BASE}b/${key}/`, page(key))
  live.set(`${BASE}b/${key}/mobile`, page(key))
  live.set(`${BASE}b/${key}/assets-manifest.json`, JSON.stringify({ assets: assets.map(url => ({ url })) }))
  for (const url of assets) live.set(BASE + url, `live ${url}`)
}
const run = (extra: Record<string, unknown> = {}): Promise<string[]> => retainLiveEntries({
  siteDir, origin: ORIGIN, version: '3',
  read: async (url: string) => {
    const body = live.get(url)
    if (body === undefined) throw new GoneError(`${url} answers 404`)
    return Buffer.from(body)
  },
  warn: (message: string) => { warnings.push(message) },
  ...extra,
})

beforeEach(() => {
  siteDir = mkdtempSync(join(tmpdir(), 'retain-live-'))
  live = new Map()
  warnings = []
  put('build-info.json', JSON.stringify({ buildKey: NEXT, candidateId: 'candidate-v3-abcdef0-1' }))
  put(`b/${NEXT}/index.html`, page(NEXT))
  put('assets/shared.js', 'staged shared')
  live.set(`${BASE}build-info.json`, JSON.stringify({ buildKey: LIVE, keptEntries: [OLDER] }))
  serve(LIVE, ['assets/shared.js', 'assets/live.js'])
  serve(OLDER, ['assets/locales/en-older.json'])
})
afterEach(() => rmSync(siteDir, { recursive: true, force: true }))

describe('retainLiveEntries', () => {
  it('keeps the served build and the ones it kept, whole, and names them for the next deploy', async () => {
    expect(await run()).toEqual([LIVE, OLDER])
    for (const key of [LIVE, OLDER]) {
      expect(readFileSync(inTree('b', key, 'index.html'), 'utf8')).toBe(page(key))
      expect(readFileSync(inTree('b', key, 'mobile.html'), 'utf8')).toBe(page(key))
      expect(existsSync(inTree('b', key, 'assets-manifest.json'))).toBe(true)
    }
    expect(readFileSync(inTree('assets/live.js'), 'utf8')).toBe('live assets/live.js')
    expect(existsSync(inTree('assets/locales/en-older.json'))).toBe(true)
    // The staged site's own files stay as they are.
    expect(readFileSync(inTree('assets/shared.js'), 'utf8')).toBe('staged shared')
    expect(JSON.parse(readFileSync(inTree('build-info.json'), 'utf8')))
      .toEqual({ buildKey: NEXT, candidateId: 'candidate-v3-abcdef0-1', keptEntries: [LIVE, OLDER] })
    expect(warnings).toEqual([])
  })

  it('leaves out a build with a missing asset or a page of another build, and keeps the rest', async () => {
    live.delete(`${BASE}assets/live.js`)
    expect(await run()).toEqual([OLDER])
    expect(existsSync(inTree('b', LIVE))).toBe(false)
    live.set(`${BASE}b/${OLDER}/mobile`, page(NEXT))
    rmSync(inTree('b', OLDER), { recursive: true })
    expect(await run()).toEqual([])
    expect(warnings).toHaveLength(3)
  })

  it('leaves out a build whose manifest does not parse, and keeps the rest', async () => {
    live.set(`${BASE}b/${LIVE}/assets-manifest.json`, '<!doctype html>')
    expect(await run()).toEqual([OLDER])
    expect(warnings).toHaveLength(1)
  })

  it('writes nothing outside the site for a manifest path that climbs', async () => {
    serve(LIVE, ['assets/../../../../escaped.js'])
    expect(await run()).toEqual([OLDER])
    expect(warnings[0]).toContain('escaped.js')
  })

  it('stops before the site passes the file limit', async () => {
    // Three staged files; the served build adds one asset and three entry files.
    expect(await run({ maxFiles: 7 })).toEqual([LIVE])
    expect(warnings).toHaveLength(1)
  })

  // What a deploy leaves out is gone for good, so a failed read must not look like a missing build.
  it.each(['build-info.json', `b/${OLDER}/`, 'assets/live.js'])('rejects when %s cannot be read', async path => {
    await expect(run({
      read: async (url: string) => {
        if (url === BASE + path) throw new Error('answers 503')
        return Buffer.from(live.get(url)!)
      },
    })).rejects.toThrow('503')
  })

  it('still names a build the candidate already holds, for a later candidate that does not', async () => {
    put(`b/${LIVE}/index.html`, page(LIVE))
    for (const url of [...live.keys()].filter(url => url.includes(LIVE))) live.delete(url)
    expect(await run()).toEqual([LIVE, OLDER])
    expect(warnings).toEqual([])
  })

  it('a site that names no build stops nothing', async () => {
    live.clear()
    expect(await run()).toEqual([])
    expect(warnings).toHaveLength(1)
  })
})

describe('entriesToKeep', () => {
  it('takes the newest, once each, never its own build or a malformed key', () => {
    const info = { buildKey: LIVE, keptEntries: [LIVE, OLDER, NEXT, '../x', 7] }
    expect(entriesToKeep(info, NEXT)).toEqual([LIVE, OLDER])
    expect(entriesToKeep(info, NEXT, 1)).toEqual([LIVE])
    expect(entriesToKeep(null, NEXT)).toEqual([])
  })
})

describe('deploy-staging.yml', () => {
  it('keeps the served builds on the preview before the deploy, and opens them after it', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '../../.github/workflows/deploy-staging.yml')
    const steps = parse(readFileSync(file, 'utf8')).jobs.stage.steps as { run?: string; if?: string }[]
    const keep = steps.findIndex(step => step.run?.includes('retain_live_entries.mjs'))
    const deploy = steps.findIndex(step => step.run?.includes('"$WRANGLER_PKG" deploy'))
    expect(keep).toBeGreaterThan(-1)
    expect(deploy).toBeGreaterThan(keep)
    expect(steps[keep]!.if).toContain("env.SITE == 'preview'")
    const check = steps.findIndex(step => step.run?.includes('.keptEntries[]'))
    expect(check).toBeGreaterThan(deploy)
    expect(steps[check]!.if).toContain("env.SITE == 'preview'")
  })
})
