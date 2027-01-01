// Contract: a client moves only to a build newer than its own (F-33), so a site
// must never go back in build time. Run on the unzipped site right before every
// deploy: when the site serves a newer build than the one about to replace it
// (a rollback), the staged build is given a new build time. Only the time
// changes, in the pages, the manifest, build-info.json and the entry's folder
// name; no asset does, and `candidateId` still names the candidate.
//   node restamp_older_build.mjs --site <dir> --origin <https origin> --version <N>
// - The site serves an older build, this one, or none: nothing is changed.
// - It serves the same candidate under a later time: that time is taken over.
// - It cannot be read: a new time is given, since the build may be older.
// Imports nothing of this repo: the workflows fetch this one file.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const FETCH_ATTEMPTS = 3
const FETCH_TIMEOUT_MS = 20_000
const PAGES = ['index.html', 'mobile.html']
const META = /(<meta\s+name="nexus-build-time"\s+content=")([^"]*)(")/
const KEY = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/

const keyOf = iso => iso.replace(/[-:.]/g, '')
const isoOf = key => key.replace(KEY, '$1-$2-$3T$4:$5:$6.$7Z')

/**
 * The time to give a staged build, or null to keep its own. `live` is the
 * site's build-info.json, null when the site has none, undefined when it could
 * not be read.
 */
export function newBuildTime(staged, live, now) {
  if (live === null) return null
  const liveKey = KEY.test(live?.buildKey ?? '') ? live.buildKey : null
  if (liveKey !== null) {
    if (liveKey <= staged.buildKey) return null
    if (live.candidateId && live.candidateId === staged.candidateId) return isoOf(liveKey)
  }
  const floor = Math.max(...[staged.buildKey, liveKey].filter(Boolean).map(key => Date.parse(isoOf(key))))
  return new Date(Math.max(now, floor + 1)).toISOString()
}

/** Gives the build staged in `tree` (`<site>/runtime/v<N>`) the build time `iso`. */
export function restamp(tree, iso) {
  const infoPath = path.join(tree, 'build-info.json')
  const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'))
  const key = keyOf(iso)
  const pages = PAGES.filter(name => fs.existsSync(path.join(tree, name))).map(name => {
    const html = fs.readFileSync(path.join(tree, name), 'utf8')
    if (keyOf(META.exec(html)?.[2] ?? '') !== info.buildKey) {
      throw new Error(`${name} does not carry the build time of build-info.json (${info.buildKey})`)
    }
    return [name, html.replace(META, `$1${iso}$3`)]
  })
  const manifest = JSON.parse(fs.readFileSync(path.join(tree, 'assets-manifest.json'), 'utf8'))
  const files = [...pages, ['assets-manifest.json', JSON.stringify({ ...manifest, buildId: iso })]]
  // The entry under the old time stays: a window may still run from it.
  const entry = path.join(tree, 'b', key)
  fs.mkdirSync(entry, { recursive: true })
  for (const [name, body] of files) {
    fs.writeFileSync(path.join(tree, name), body)
    fs.writeFileSync(path.join(entry, name), body)
  }
  fs.writeFileSync(infoPath, JSON.stringify({
    ...info,
    buildKey: key,
    entryPath: info.entryPath.replace(info.buildKey, key),
    restampedFrom: info.restampedFrom ?? info.buildKey,
  }, null, 2) + '\n')
}

/** The site's build-info.json; null when it has none, undefined when it cannot be read. */
export async function readLiveInfo(url, { get = fetch, wait = 1_000 } = {}) {
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt += 1) {
    try {
      const response = await get(url, {
        headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (response.status === 404) return null
      if (response.ok) return await response.json()
    } catch { /* tried again */ }
    await new Promise(resolve => setTimeout(resolve, wait * attempt))
  }
  return undefined
}

async function main() {
  const arg = name => process.argv[process.argv.indexOf(`--${name}`) + 1] ?? ''
  const [siteDir, origin, version] = [arg('site'), arg('origin'), arg('version')]
  if (!fs.existsSync(siteDir) || !/^https:\/\/[a-z.]+$/.test(origin) || !/^[0-9]+$/.test(version)) {
    console.error('usage: restamp_older_build.mjs --site <dir> --origin <https origin> --version <N>')
    process.exit(1)
  }
  const tree = path.join(siteDir, 'runtime', `v${version}`)
  const staged = JSON.parse(fs.readFileSync(path.join(tree, 'build-info.json'), 'utf8'))
  if (!KEY.test(staged.buildKey ?? '')) throw new Error('the staged build-info.json names no buildKey')
  const live = await readLiveInfo(`${origin}/runtime/v${version}/build-info.json`)
  if (live === undefined) console.warn(`::warning::${origin} could not be read: the build gets a new time`)
  const iso = newBuildTime(staged, live, Date.now())
  if (iso === null) {
    console.log(`restamp: ${staged.buildKey} keeps its time (the site serves ${live?.buildKey ?? 'no build'})`)
    return
  }
  restamp(tree, iso)
  console.log(`restamp: ${staged.buildKey} is now ${keyOf(iso)} (the site serves ${live?.buildKey ?? 'an unknown build'})`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
