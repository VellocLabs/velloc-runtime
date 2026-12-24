// Contract: carries the builds a site serves now into the site that replaces
// it, so a desktop still running one of them can open its entry (F-24). For a
// site deployed on every merge, whose candidates retain only what production
// and beta serve (G-3).
//   node scripts/retain_live_entries.mjs --site <dir> --origin <https origin> --version <N>
// Adds files, never replaces one, except `keptEntries` in the staged
// build-info.json: the build keys carried, newest first, read back by the next
// run. An entry is added only whole: its pages and every asset its manifest
// names. One that cannot be read is left out with a warning; the exit status
// is 0. Plain .mjs with no src/ imports: it runs under plain Node in CI.
import fs from 'node:fs'
import path from 'node:path'

import { readBuildKeyFromIndexHtml } from './lib/buildKey.mjs'
import { isMainModule } from './lib/isMainModule.mjs'

/** How many earlier builds stay served. */
export const KEPT_ENTRIES = 30

/** Workers static assets refuse a site of more than 20,000 files. */
export const MAX_SITE_FILES = 19_000

const PARALLEL_FETCHES = 16
const FETCH_ATTEMPTS = 3
const FETCH_TIMEOUT_MS = 30_000
const ENTRY_FILES = ['index.html', 'mobile.html', 'assets-manifest.json']
const BUILD_KEY = /^[0-9]{8}T[0-9]{9}Z$/
// Security: a manifest path becomes a file path, so no `..` and no other root.
const ASSET_PATH = /^assets\/(?!.*\.\.)[\w.~@+/-]+$/

/** The builds to carry: what the site serves, then what it carried, newest first. */
export function entriesToKeep(liveInfo, stagedKeys, limit = KEPT_ENTRIES) {
  const kept = Array.isArray(liveInfo?.keptEntries) ? liveInfo.keptEntries : []
  const keys = [liveInfo?.buildKey, ...kept]
    .filter(key => typeof key === 'string' && BUILD_KEY.test(key) && !stagedKeys.has(key))
  return [...new Set(keys)].sort().reverse().slice(0, limit)
}

function countFiles(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).length
}

/** Runs `task` over `items`, a few at a time; rejects at the first failure. */
async function forEachParallel(items, task) {
  const queue = [...items]
  await Promise.all(Array.from({ length: PARALLEL_FETCHES }, async () => {
    while (queue.length > 0) await task(queue.shift())
  }))
}

/**
 * Carries the live builds of `origin` into `siteDir`. `read(url)` answers a
 * file's bytes or throws. Returns the build keys carried, newest first.
 */
export async function retainLiveEntries({
  siteDir, origin, version, read, warn = console.warn,
  limit = KEPT_ENTRIES, maxFiles = MAX_SITE_FILES,
}) {
  const treePath = `runtime/v${version}`
  const tree = path.join(siteDir, treePath)
  const base = `${origin}/${treePath}/`
  const infoPath = path.join(tree, 'build-info.json')
  const stagedInfo = JSON.parse(fs.readFileSync(infoPath, 'utf8'))
  const entriesDir = path.join(tree, 'b')
  const staged = new Set(fs.existsSync(entriesDir) ? fs.readdirSync(entriesDir) : [])

  let keys = []
  try {
    keys = entriesToKeep(JSON.parse(String(await read(`${base}build-info.json`))), staged, limit)
  } catch (error) {
    warn(`the live site names no build: ${error.message}`)
  }

  const carried = []
  let files = countFiles(siteDir)
  for (const key of keys) {
    try {
      const pages = new Map()
      for (const name of ENTRY_FILES) {
        // The site answers `index.html` and `mobile.html` with a redirect to these.
        const served = name === 'index.html' ? '' : name.replace(/\.html$/, '')
        pages.set(name, await read(`${base}b/${key}/${served}`))
      }
      for (const name of ['index.html', 'mobile.html']) {
        if (readBuildKeyFromIndexHtml(String(pages.get(name))) !== key) {
          throw new Error(`${name} is of another build`)
        }
      }
      const { assets } = JSON.parse(String(pages.get('assets-manifest.json')))
      const wanted = assets.map(asset => asset.url)
      const bad = wanted.find(url => !ASSET_PATH.test(url))
      if (bad !== undefined) throw new Error(`the manifest names '${bad}'`)
      const missing = [...new Set(wanted)].filter(url => !fs.existsSync(path.join(tree, url)))
      if (files + missing.length + ENTRY_FILES.length > maxFiles) {
        warn(`build ${key} and older are not kept: the site would pass ${maxFiles} files`)
        break
      }
      const bodies = new Map()
      await forEachParallel(missing, async url => { bodies.set(url, await read(base + url)) })
      for (const [url, body] of bodies) {
        fs.mkdirSync(path.dirname(path.join(tree, url)), { recursive: true })
        fs.writeFileSync(path.join(tree, url), body)
      }
      const entryDir = path.join(entriesDir, key)
      fs.mkdirSync(entryDir, { recursive: true })
      for (const [name, body] of pages) fs.writeFileSync(path.join(entryDir, name), body)
      files += missing.length + ENTRY_FILES.length
      carried.push(key)
    } catch (error) {
      warn(`build ${key} is not kept: ${error.message}`)
    }
  }
  fs.writeFileSync(infoPath, JSON.stringify({ ...stagedInfo, keptEntries: carried }, null, 2) + '\n')
  return carried
}

/** A file's bytes from the live site; a refusal is final, a failure is tried again. */
async function readLive(url) {
  for (let attempt = 1; ; attempt += 1) {
    let refused = false
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      refused = response.status >= 400 && response.status < 500
      if (!response.ok) throw new Error(`${url} answers ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (refused || attempt === FETCH_ATTEMPTS) throw error
      await new Promise(resolve => setTimeout(resolve, 1_000 * attempt))
    }
  }
}

async function main() {
  const arg = name => process.argv[process.argv.indexOf(`--${name}`) + 1]
  const [siteDir, origin, version] = [arg('site'), arg('origin'), arg('version')]
  if (!fs.existsSync(siteDir) || !/^https:\/\/[a-z.]+$/.test(origin) || !/^[0-9]+$/.test(version)) {
    console.error('usage: retain_live_entries.mjs --site <dir> --origin <https origin> --version <N>')
    process.exit(1)
  }
  const carried = await retainLiveEntries({
    siteDir, origin, version, read: readLive,
    warn: message => console.warn(`::warning::${message}`),
  })
  console.log(`retain_live_entries: ${carried.length} earlier builds kept: ${carried.join(' ')}`)
}

if (isMainModule(import.meta.url)) await main()
