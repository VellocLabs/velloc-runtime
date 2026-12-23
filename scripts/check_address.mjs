// Whether a deployed site answers with every file of a candidate (G-3).
// Right after an upload Cloudflare misses some files for minutes, so files
// that do not load are asked again until all do or --minutes run out.
// Flags: --site <dir holding the candidate's site/ tree> --commit <sha>
//   --candidate-id <id> --version <N> [--minutes 10] [--parallel 16]
// Env: ADDRESS, the origin. Security: never printed, nor any error that may
// quote it; the log is public and the address names the account.
// Exit 0: all there. Exit 1: not.
import fs from 'node:fs'
import path from 'node:path'

import { isMainModule } from './lib/isMainModule.mjs'
import { parseArgs } from './pack_artifact.mjs'

/** URL paths of the files under `dir`, but for those Cloudflare reads and never serves as they are. */
export function sitePaths(dir) {
  const out = []
  const walk = rel => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const at = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(at)
      else if (!['_headers', '_redirects', '404.html', '.assetsignore'].includes(at)) out.push(at)
    }
  }
  walk('')
  // `<dir>/index.html` is served at `<dir>/`.
  return out.map(p => p.replace(/(^|\/)index\.html$/, '$1')).sort()
}

/** The entries of `paths` for which `ok(path)` is not true, asked `parallel` at a time; once `late()`, the rest unasked. */
export async function missingPaths(paths, ok, parallel, late = () => false) {
  const missing = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(parallel, paths.length) }, async () => {
    while (next < paths.length) {
      const at = paths[next++]
      if (late() || await ok(at) !== true) missing.push(at)
    }
  }))
  return missing.sort()
}

/**
 * Asks for `paths` in rounds, each round only what the last one missed, until
 * nothing is missing or `deadline` (ms, by `now`) passed. Resolves what is
 * still missing. The rounds after a miss are `waitMs` apart.
 */
export async function untilServed({ paths, ok, parallel, deadline, now = Date.now, wait, waitMs = 20_000, log = () => {} }) {
  let missing = paths
  for (;;) {
    const asked = missing.length
    missing = await missingPaths(missing, ok, parallel, () => now() > deadline)
    log(`${asked - missing.length} of ${asked} file(s) answered`)
    if (!missing.length || now() + waitMs > deadline) return missing
    await wait(waitMs)
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const origin = process.env.ADDRESS
  if (!origin) throw new Error('ADDRESS is not set')
  const url = p => new URL(p.split('/').map(encodeURIComponent).join('/'), origin.endsWith('/') ? origin : `${origin}/`)
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const deadline = Date.now() + Number(args.minutes ?? 10) * 60_000
  const get = p => fetch(url(p), {
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(Math.min(60_000, Math.max(1_000, deadline - Date.now()))),
  })

  const info = `runtime/v${args.version}/build-info.json`
  for (;;) {
    const got = await get(info).then(r => (r.ok ? r.json() : null)).catch(() => null)
    if (got?.sourceCommit === args.commit && got?.candidateId === args['candidate-id']) break
    if (Date.now() > deadline) throw new Error('the address does not serve the candidate')
    await wait(10_000)
  }
  console.log(`the address serves ${args['candidate-id']}`)

  const paths = sitePaths(String(args.site))
  if (!paths.length) throw new Error('the candidate has no files')
  const ok = p => get(p).then(async r => {
    // Read to its end: a body that breaks off is a file that did not load.
    await r.arrayBuffer()
    return r.ok
  }).catch(() => false)
  const missing = await untilServed({
    paths, ok, parallel: Number(args.parallel ?? 16), deadline, wait, log: line => console.log(line),
  })
  if (missing.length) {
    console.log(`e.g. ${missing.slice(0, 5).join(', ')}`)
    throw new Error(`${missing.length} of ${paths.length} files do not load`)
  }
  console.log(`all ${paths.length} files load`)
}

if (isMainModule(import.meta.url)) {
  main().catch(error => {
    const origin = process.env.ADDRESS
    const text = String(error?.message ?? error)
    console.error(`::error::${origin ? text.split(origin).join('(address)') : text}`)
    process.exitCode = 1
  })
}
