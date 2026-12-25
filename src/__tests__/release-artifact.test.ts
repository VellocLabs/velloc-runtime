import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

// @ts-expect-error — plain .mjs build script, no types
import { writeZip, readZip, zipDirectory, extractZip } from '../../scripts/lib/zip.mjs'
// @ts-expect-error — plain .mjs build script, no types
import { candidateId, computeAssetChurn, missingManifestAssets, parseArgs } from '../../scripts/pack_artifact.mjs'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs build script, no types
import { resolveRetentionBaseline, resolveRetentionBaselines, retainBaselineAssets, retainBaselineEntries, stageBuildEntry } from '../../scripts/stage_deploy.mjs'
// @ts-expect-error — plain .mjs build script, no types
import { buildKeyFromBuildTime as buildKeyMjs, readBuildKeyFromIndexHtml } from '../../scripts/lib/buildKey.mjs'
import { buildKeyFromBuildTime as buildKeyTs, BUILD_TIME_META_NAME } from '../branding/buildInfo'
// @ts-expect-error — plain .mjs build script, no types
import { deployOrderVerdict } from '../../scripts/beta_deploy_order.mjs'

/**
 * The build-once release artifact (G-3): the hand-rolled zip writer (deterministic, no stamped mtimes, so the
 * SHA-256 tracks the contents) and the workflow contract that production never rebuilds.
 */

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)), '..', '..')
const workflows = join(repoRoot, '.github', 'workflows')

let tmp: string

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'velloc-zip-test-'))
})
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const text = (s: string) => Buffer.from(s, 'utf8')

describe('zip writer', () => {
  it('round-trips entries through a real central directory', () => {
    const out = join(tmp, 'round.zip')
    writeZip([
      { name: 'site/index.html', data: text('<!doctype html>hello') },
      { name: 'wrangler.toml', data: text('name = "velloc-runtime"\n') },
    ], out)

    const back = readZip(out)
    expect(back.map((e: { name: string }) => e.name))
      .toEqual(['site/index.html', 'wrangler.toml'])
    expect(back[1].data.toString('utf8')).toBe('name = "velloc-runtime"\n')
  })

  it('is deterministic — identical content produces identical bytes', () => {
    // The release model treats the digest as the identity of the deploy. If
    // packing the same tree twice produced two hashes, every comparison in the
    // flow ("is production serving the artifact beta soaked?") would be noise.
    const entries = [
      { name: 'b.txt', data: text('second') },
      { name: 'a.txt', data: text('first') },
    ]
    const one = join(tmp, 'det-1.zip')
    const two = join(tmp, 'det-2.zip')
    writeZip(entries, one)
    writeZip([...entries].reverse(), two)
    expect(readFileSync(one).equals(readFileSync(two))).toBe(true)
  })

  it('stores incompressible data rather than growing it', () => {
    // Fonts and png assets are already compressed; deflating them costs bytes.
    const noise = Buffer.alloc(4096)
    for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 2654435761) & 0xff
    const out = join(tmp, 'noise.zip')
    writeZip([{ name: 'n.bin', data: noise }], out)
    expect(statSync(out).size).toBeLessThan(noise.length + 512)
    expect(readZip(out)[0].data.equals(noise)).toBe(true)
  })

  it('packs and extracts a directory tree', () => {
    const src = join(tmp, 'tree')
    mkdirSync(join(src, 'v1', 'assets'), { recursive: true })
    writeFileSync(join(src, 'index.html'), 'root')
    writeFileSync(join(src, 'v1', 'index.html'), '/v1/assets/app.js')
    writeFileSync(join(src, 'v1', 'assets', 'app.js'), 'console.log(1)')

    const out = join(tmp, 'tree.zip')
    zipDirectory(src, out, 'site')
    const dest = join(tmp, 'extracted')
    extractZip(out, dest)

    expect(readFileSync(join(dest, 'site', 'v1', 'assets', 'app.js'), 'utf8'))
      .toBe('console.log(1)')
  })

  it('refuses an entry that escapes the destination', () => {
    const out = join(tmp, 'evil.zip')
    writeZip([{ name: '../escaped.txt', data: text('no') }], out)
    expect(() => extractZip(out, join(tmp, 'dest'))).toThrow(/escapes/)
  })
})

describe('candidateId', () => {
  it('carries interface version, source commit and run id', () => {
    expect(candidateId({
      interfaceVersion: 1,
      sourceCommit: 'be4f115abcdef',
      runId: '18429376123',
    })).toBe('candidate-v1-be4f115-18429376123')
  })

  it('marks a local pack so it can never be mistaken for a CI candidate', () => {
    expect(candidateId({ interfaceVersion: 2, sourceCommit: 'abcdef1234' }))
      .toBe('candidate-v2-abcdef1-local')
  })
})

describe('computeAssetChurn', () => {
  // Filenames under assets/ are content hashes (Vite/Rollup `[hash]`), so a
  // url present in the current build but absent from the baseline already
  // means "new or changed" — the diff needs no extra hashing.
  const asset = (url: string, size: number) => ({ url, size, type: 'js' })

  // Every result carries the baseline identity too; these three keys are
  // asserted separately below, so the arithmetic cases stay readable.
  const churn = (current: unknown[], baseline: unknown[]) => {
    const {
      baselineRelease, baselineCommit, baselineCandidateId,
      contentCount, contentBytes, rewrittenCount, rewrittenBytes,
      newAssets, rewrittenAssets,
      ...counts
    } = computeAssetChurn(current, baseline)
    return counts
  }

  it('counts nothing changed when every url matches the baseline', () => {
    const current = [asset('assets/a.abc123.js', 100), asset('assets/b.def456.js', 200)]
    const baseline = [asset('assets/a.abc123.js', 100), asset('assets/b.def456.js', 200)]
    expect(churn(current, baseline)).toEqual({
      changedCount: 0, totalCount: 2, changedBytes: 0, totalBytes: 300,
    })
  })

  it('counts a url absent from the baseline as changed, by its current size', () => {
    // b's hash changed (content changed) and c is new — both are "not in
    // baseline", indistinguishable from each other and that is by design:
    // a changed file IS a new file under content hashing.
    const current = [
      asset('assets/a.abc123.js', 100),
      asset('assets/b.NEWHASH.js', 250),
      asset('assets/c.new.js', 50),
    ]
    const baseline = [
      asset('assets/a.abc123.js', 100),
      asset('assets/b.OLDHASH.js', 200),
    ]
    expect(churn(current, baseline)).toEqual({
      changedCount: 2, totalCount: 3, changedBytes: 300, totalBytes: 400,
    })
  })

  it('does not count a url the current build dropped', () => {
    // Removed-but-not-replaced assets are what retention (retainBaselineAssets
    // in stage_deploy.mjs) carries forward for open sessions — already
    // reported separately as retainedAssets, so churn must not double-count
    // them as "changed".
    const current = [asset('assets/a.abc123.js', 100)]
    const baseline = [asset('assets/a.abc123.js', 100), asset('assets/removed.js', 999)]
    expect(churn(current, baseline)).toEqual({
      changedCount: 0, totalCount: 1, changedBytes: 0, totalBytes: 100,
    })
  })

  it('reports the whole current build as changed against an empty baseline', () => {
    const current = [asset('assets/a.abc123.js', 100), asset('assets/b.def456.js', 200)]
    expect(churn(current, [])).toEqual({
      changedCount: 2, totalCount: 2, changedBytes: 300, totalBytes: 300,
    })
  })

  it('carries the baseline identity, so the figure can name what it measured against', () => {
    // Run 31392770174: a commit touching no bundled source reported 98/218
    // files (70.6%) because the baseline was the release production serves,
    // two commits back, with a module-splitting refactor in between. The
    // arithmetic was right; the report just never said what it compared to.
    const result = computeAssetChurn(
      [asset('assets/a.new.js', 100)],
      [asset('assets/a.old.js', 100)],
      {
        release: 'runtime-v1-2026.08.10.1',
        commit: '2f34d633e12a5b9b774b7c38417781be22cd7d84',
        candidateId: 'candidate-v1-2f34d63-31343916536',
      })
    expect(result.baselineRelease).toBe('runtime-v1-2026.08.10.1')
    expect(result.baselineCommit).toBe('2f34d633e12a5b9b774b7c38417781be22cd7d84')
    expect(result.baselineCandidateId).toBe('candidate-v1-2f34d63-31343916536')
  })

  it('leaves the new-code/re-emitted split null when given no reader', () => {
    // Classification needs both asset trees on disk. Without them the counts
    // must be null, not 0 — "not classified" and "nothing was new" are
    // different answers and the summary renders them differently.
    const result = computeAssetChurn([asset('assets/a.js', 10)], [])
    expect(result.contentCount).toBeNull()
    expect(result.rewrittenCount).toBeNull()
    expect(result.contentBytes).toBeNull()
    expect(result.rewrittenBytes).toBeNull()
    // The named lists follow the counts: null, never [], or a summary would
    // render an empty table as though nothing had been new.
    expect(result.newAssets).toBeNull()
    expect(result.rewrittenAssets).toBeNull()
  })

  it('separates genuinely new code from chunks re-emitted for reference updates', () => {
    // The b051c74…d660fab shape, in miniature: `app` really changed, and
    // `page` changed ONLY because the filename it imports moved. Counting
    // both as "changed" is true but reads as twice the change it is.
    // Filenames must carry a real `-<8+ char hash>.ext`: the classifier
    // neutralises only hashes it harvested from the two manifests, so a
    // fixture named `app.NEW.js` would exercise none of the normalisation.
    const current = [asset('assets/app-BBBBBBBB.js', 500), asset('assets/page-DDDDDDDD.js', 100)]
    const baseline = [asset('assets/app-AAAAAAAA.js', 400), asset('assets/page-CCCCCCCC.js', 100)]
    const files: Record<string, string> = {
      'assets/app-AAAAAAAA.js': 'export const shell = 1',
      'assets/app-BBBBBBBB.js': 'export const shell = 2',            // real edit
      'assets/page-CCCCCCCC.js': 'import "./app-AAAAAAAA.js"; run()',
      'assets/page-DDDDDDDD.js': 'import "./app-BBBBBBBB.js"; run()', // only the ref moved
    }
    const read = (url: string) => (files[url] ? Buffer.from(files[url]) : null)
    const result = computeAssetChurn(current, baseline, {}, { current: read, baseline: read })

    expect(result.changedCount).toBe(2)
    expect(result.contentCount).toBe(1)
    expect(result.contentBytes).toBe(500)
    expect(result.rewrittenCount).toBe(1)
    expect(result.rewrittenBytes).toBe(100)
  })

  it('names both sets, pairing each re-emitted asset with the twin it replaced', () => {
    // Counts say how big the churn was; only the names say what to do about
    // it. The `was` pairing is also what makes the report checkable by hand —
    // without it "89 re-emitted" has to be taken on trust.
    const current = [asset('assets/app-BBBBBBBB.js', 500), asset('assets/page-DDDDDDDD.js', 100)]
    const baseline = [asset('assets/app-AAAAAAAA.js', 400), asset('assets/page-CCCCCCCC.js', 100)]
    const files: Record<string, string> = {
      'assets/app-AAAAAAAA.js': 'export const shell = 1',
      'assets/app-BBBBBBBB.js': 'export const shell = 2',
      'assets/page-CCCCCCCC.js': 'import "./app-AAAAAAAA.js"; run()',
      'assets/page-DDDDDDDD.js': 'import "./app-BBBBBBBB.js"; run()',
    }
    const read = (url: string) => (files[url] ? Buffer.from(files[url]) : null)
    const result = computeAssetChurn(current, baseline, {}, { current: read, baseline: read })

    expect(result.newAssets).toEqual([
      { url: 'assets/app-BBBBBBBB.js', size: 500, cascadeCount: 1 },
    ])
    expect(result.rewrittenAssets).toEqual([
      { url: 'assets/page-DDDDDDDD.js', was: 'assets/page-CCCCCCCC.js', size: 100 },
    ])
  })

  it('counts the cascade transitively, not just direct importers', () => {
    // `page` imports `app`; `entry` imports `page` and never mentions `app`.
    // Editing `app` re-emitted both, so its blast radius is 2 — counting only
    // the chunks that name it would report 1 and understate every deep graph,
    // which is exactly the shape the real bundle has (27 direct importers
    // closing over 89).
    const current = [
      asset('assets/app-BBBBBBBB.js', 300),
      asset('assets/page-DDDDDDDD.js', 200),
      asset('assets/entry-FFFFFFFF.js', 100),
    ]
    const baseline = [
      asset('assets/app-AAAAAAAA.js', 300),
      asset('assets/page-CCCCCCCC.js', 200),
      asset('assets/entry-EEEEEEEE.js', 100),
    ]
    const files: Record<string, string> = {
      'assets/app-AAAAAAAA.js': 'export const shell = 1',
      'assets/app-BBBBBBBB.js': 'export const shell = 2',
      'assets/page-CCCCCCCC.js': 'import "./app-AAAAAAAA.js"',
      'assets/page-DDDDDDDD.js': 'import "./app-BBBBBBBB.js"',
      'assets/entry-EEEEEEEE.js': 'import "./page-CCCCCCCC.js"',
      'assets/entry-FFFFFFFF.js': 'import "./page-DDDDDDDD.js"',
    }
    const read = (url: string) => (files[url] ? Buffer.from(files[url]) : null)
    const result = computeAssetChurn(current, baseline, {}, { current: read, baseline: read })

    expect(result.contentCount).toBe(1)
    expect(result.newAssets?.[0]).toEqual({
      url: 'assets/app-BBBBBBBB.js', size: 300, cascadeCount: 2,
    })
  })

  it('ranks new code by cascade, so the chunk worth un-sharing is first', () => {
    // The ordering IS the finding: a 6 KiB chunk that re-emits the bundle
    // matters more than a large leaf that re-emits nothing, and a summary
    // that shows only the top rows must show the right ones.
    const current = [
      asset('assets/leaf-BBBBBBBB.js', 900),
      asset('assets/hub-DDDDDDDD.js', 10),
      asset('assets/page-FFFFFFFF.js', 50),
    ]
    // The baseline must list the hub too: hashes are harvested from the two
    // manifests, so a filename no manifest names is never neutralised and the
    // chunk importing it would look like new code.
    const baseline = [asset('assets/hub-CCCCCCCC.js', 10), asset('assets/page-EEEEEEEE.js', 50)]
    const files: Record<string, string> = {
      'assets/leaf-BBBBBBBB.js': 'export const leaf = 1',
      'assets/hub-CCCCCCCC.js': 'export const hub = 1',
      'assets/hub-DDDDDDDD.js': 'export const hub = 2',       // the real edit
      'assets/page-EEEEEEEE.js': 'import "./hub-CCCCCCCC.js"',
      'assets/page-FFFFFFFF.js': 'import "./hub-DDDDDDDD.js"', // only the ref moved
    }
    const read = (url: string) => (files[url] ? Buffer.from(files[url]) : null)
    const result = computeAssetChurn(current, baseline, {}, { current: read, baseline: read })

    // pack_artifact.mjs is untyped, so the entry shape is spelled out here.
    const ranked = (result.newAssets as Array<{ url: string; cascadeCount: number }>)
      .map(entry => [entry.url, entry.cascadeCount])
    expect(ranked).toEqual([
      ['assets/hub-DDDDDDDD.js', 1],
      ['assets/leaf-BBBBBBBB.js', 0],
    ])
  })

  it('does not let two rewritten chunks claim the same baseline twin', () => {
    // Both current chunks normalize to the same body. Only one baseline chunk
    // has it, so exactly one is a re-emit and the other is genuinely new --
    // otherwise duplicated boilerplate would silently absorb real additions.
    const current = [asset('assets/x-NEW22222.js', 10), asset('assets/y-NEW33333.js', 10)]
    const baseline = [asset('assets/x-OLD11111.js', 10)]
    const files: Record<string, string> = {
      'assets/x-OLD11111.js': 'import "./shared-OLD11111.js"',
      'assets/x-NEW22222.js': 'import "./shared-NEW22222.js"',
      'assets/y-NEW33333.js': 'import "./shared-NEW33333.js"',
    }
    const read = (url: string) => (files[url] ? Buffer.from(files[url]) : null)
    const result = computeAssetChurn(current, baseline, {}, { current: read, baseline: read })
    expect(result.rewrittenCount).toBe(1)
    expect(result.contentCount).toBe(1)
  })

  it('survives an asset the baseline tree does not actually hold', () => {
    // Retention means the baseline manifest and the baseline tree can
    // disagree. An unreadable file must degrade that one asset, not throw --
    // the pack must not fail over an informational report.
    const current = [asset('assets/a-NEW11111.js', 10)]
    const baseline = [asset('assets/a-OLD22222.js', 10), asset('assets/gone-OLD33333.js', 10)]
    const read = (url: string) =>
      (url === 'assets/gone-OLD33333.js' ? null : Buffer.from('same body'))
    expect(() => computeAssetChurn(current, baseline, {}, { current: read, baseline: read }))
      .not.toThrow()
    const result = computeAssetChurn(current, baseline, {}, { current: read, baseline: read })
    expect(result.rewrittenCount).toBe(1)
  })

  it('nulls the baseline identity rather than omitting it when unknown', () => {
    // A baseline release packed before build-info.json carried a sourceCommit
    // has counts but no identity. `null` says "looked, not there"; a missing
    // key would be indistinguishable from a renderer bug.
    const result = computeAssetChurn([asset('assets/a.js', 10)], [])
    expect(result).toHaveProperty('baselineRelease', null)
    expect(result).toHaveProperty('baselineCommit', null)
    expect(result).toHaveProperty('baselineCandidateId', null)
  })
})

describe('Workflow A gates the deploy, not the build', () => {
  const doc = parse(readFileSync(join(workflows, 'build-beta.yml'), 'utf8'))
  type Step = { id?: string, name?: string, uses?: string, run?: string, with?: Record<string, unknown>, env?: Record<string, string> }
  const jobs = doc.jobs as Record<string, {
    needs?: string | string[], permissions?: Record<string, string>, env?: Record<string, string>, steps: Step[]
  }>
  const needsOf = (job: string) => [jobs[job].needs ?? []].flat()
  const body = (job: string) => JSON.stringify(jobs[job].steps)

  it('deploys only after typecheck, every test shard and pack succeed', () => {
    expect(needsOf('deploy').sort()).toEqual(['pack', 'source', 'test', 'typecheck'])
    expect(jobs.order).toBeUndefined()
    for (const gate of ['typecheck', 'test', 'pack']) {
      expect(needsOf(gate)).toEqual(['source'])
    }
  })

  it('starts only by hand, never on a push', () => {
    // Security: no pull_request or pull_request_target, so neither a PR nor a
    // fork can start a run that holds the deploy secrets. No push either: a
    // beta deploy is always someone's dispatch.
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch'])
    expect(doc.on).not.toHaveProperty('push')
  })

  it('resolves the recorded source ref once, and every step reads that output', () => {
    const rev = jobs.source.steps.find(s => s.id === 'rev')!
    expect(rev.env?.SOURCE_REF).toBe('${{ inputs.ref || github.ref_name }}')
    expect(rev.run).toContain(`printf 'source_ref=%s\\n' "$SOURCE_REF" >> "$GITHUB_OUTPUT"`)
    expect(rev.run).toMatch(/''\|\*\$'\\n'\*\|\*\$'\\r'\*\) echo "::error::/)
    expect((doc.jobs.source.outputs as Record<string, string>).source_ref)
      .toBe('${{ steps.rev.outputs.source_ref || steps.adopt.outputs.source_ref }}')
    const readers = Object.values(jobs).flatMap(j => j.steps)
      .filter(s => s.env && 'SOURCE_REF' in s.env && s !== rev)
    expect(readers.length).toBeGreaterThanOrEqual(3)
    for (const s of readers) expect(s.env!.SOURCE_REF, s.name).toBe('${{ needs.source.outputs.source_ref }}')
    for (const job of Object.keys(jobs).filter(j => readers.some(s => jobs[j].steps.includes(s)))) {
      expect(needsOf(job), job).toContain('source')
    }
  })

  it('asserts the interface version only when a dispatch asked for one', () => {
    const pack = jobs.pack.steps.find(s => /pack_artifact\.mjs/.test(s.run ?? ''))!
    expect(pack.env?.EXPECT_VERSION).toBe('${{ inputs.runtime_version }}')
    expect(pack.run).toContain('if [ -n "$EXPECT_VERSION" ] && [ "$EXPECT_VERSION" != "auto" ]; then')
  })

  it('builds the dispatched ref, and a run without inputs builds its own commit', () => {
    expect(doc.on.workflow_dispatch.inputs.ref.default).toBe('main')
    // A re-run of a run started by a push carries no inputs. An empty checkout
    // ref would build the branch tip when it starts, not its own commit.
    const checkout = jobs.source.steps.find(s => /actions\/checkout/.test(s.uses ?? ''))
    expect(checkout?.with?.ref).toBe('${{ inputs.ref || github.sha }}')
    const raw = readFileSync(join(workflows, 'build-beta.yml'), 'utf8')
    expect(raw).not.toMatch(/\$\{\{\s*inputs\.ref\s*\}\}/)
    // One run deploys at a time, and none is cancelled mid-deploy.
    expect(doc.concurrency).toEqual({
      group: "${{ inputs.build_only && format('beta-build-{0}', github.run_id) || 'beta-deploy' }}",
      'cancel-in-progress': false,
    })
  })

  it('a build_only dispatch builds and uploads the candidate but never deploys', () => {
    expect(doc.on.workflow_dispatch.inputs.build_only).toMatchObject({ type: 'boolean', default: false })
    // A run without inputs has `!inputs.build_only` true, so it deploys.
    const deployIf = String((doc.jobs.deploy as Record<string, unknown>).if)
    expect(deployIf).toContain('!inputs.build_only')
    expect((doc.jobs.source as Record<string, unknown>).if).toBeUndefined()
    // The gates and pack are skipped only when a finished run's candidate is deployed.
    for (const job of ['typecheck', 'test', 'pack']) {
      expect((doc.jobs[job] as Record<string, unknown>).if, job).toBe('${{ !inputs.candidate_run }}')
    }
    // Every job past the gates waits for deploy, so it is skipped with it, and
    // only deploy reads a secret.
    const gates = ['source', 'typecheck', 'test', 'pack', 'deploy']
    const after = Object.keys(jobs).filter(j => !gates.includes(j))
    expect(after).toContain('retire')
    for (const job of after) expect(needsOf(job), job).toContain('deploy')
    for (const job of Object.keys(jobs).filter(j => j !== 'deploy')) {
      expect(JSON.stringify(doc.jobs[job]), job).not.toMatch(/secrets\./)
    }
  })

  it('touches beta from the deploy job alone', () => {
    for (const job of Object.keys(jobs)) {
      if (job === 'deploy') continue
      expect(body(job), `${job} must not deploy`).not.toMatch(/wrangler@/)
    }
    // One exact wrangler version, used by the background install and by the
    // npx fallback alike.
    expect(doc.jobs.deploy.env.WRANGLER_PKG).toMatch(/^wrangler@\d+\.\d+\.\d+$/)
    expect(body('deploy')).not.toMatch(/wrangler@\d/)
    const install = jobs.deploy.steps.find(s => /npm install --prefix/.test(s.run ?? ''))
    const deploy = jobs.deploy.steps.find(s => /--name velloc-runtime-beta/.test(s.run ?? ''))
    expect(install?.run).toContain('"$WRANGLER_PKG"')
    expect(deploy?.run).toContain('WRANGLER=(npx --yes "$WRANGLER_PKG")')
    expect(deploy?.run).toMatch(/"\$\{WRANGLER\[@\]\}" deploy \\\n\s*--config candidate\/wrangler\.toml/)
  })

  it('starts the wrangler install before the download it overlaps', () => {
    const steps = jobs.deploy.steps
    const install = steps.findIndex(s => /npm install --prefix[^\n]*&?/.test(s.run ?? ''))
    const download = steps.findIndex(s => s.uses?.startsWith('actions/download-artifact@'))
    expect(install).toBeGreaterThanOrEqual(0)
    expect(install).toBeLessThan(download)
    // Backgrounded, so the download step starts at once.
    expect(steps[install].run).toMatch(/\) > "\$WRANGLER_DIR\/install\.log" 2>&1 &\s*$/)
  })

  it('checks the candidate digest before unpacking it', () => {
    const verify = jobs.deploy.steps.find(s => /unzip -q artifact\/runtime\.zip/.test(s.run ?? ''))
    const run = verify?.run ?? ''
    expect(run.indexOf('sha256sum -c SHA256SUMS')).toBeGreaterThanOrEqual(0)
    expect(run.indexOf('sha256sum -c SHA256SUMS')).toBeLessThan(run.indexOf('unzip -q'))
  })

  it('builds and tests the one commit `source` resolved', () => {
    for (const job of ['typecheck', 'test', 'pack']) {
      const checkout = jobs[job].steps.find(s => s.uses?.startsWith('actions/checkout@'))
      expect(checkout?.with?.ref, job).toBe('${{ needs.source.outputs.commit }}')
    }
  })

  it('shards the tests with one retry, and lets every shard report', () => {
    const test = doc.jobs.test
    const shards: number[] = test.strategy.matrix.shard
    expect(shards).toEqual(shards.map((_, i) => i + 1))
    expect(test.strategy['fail-fast']).toBe(false)
    expect(body('test')).toContain(`--shard=\${{ matrix.shard }}/${shards.length} --retry=1`)
  })

  it('checks main has not moved past the commit inside deploy, before anything touches beta', () => {
    // In `deploy` itself, so "Re-run failed jobs" on `deploy` checks again
    // instead of reusing an earlier success.
    const steps = jobs.deploy.steps
    const at = steps.findIndex(s => /beta_deploy_order\.mjs/.test(s.run ?? ''))
    expect(at).toBeGreaterThan(-1)
    const step = steps[at]
    const checkout = steps.slice(0, at).find(s => s.uses?.startsWith('actions/checkout@'))
    expect(checkout?.with?.ref).toBe('${{ needs.source.outputs.commit }}')
    expect(checkout?.with?.['persist-credentials']).toBe(false)
    expect(step.run).toContain(`node ${checkout?.with?.path}/scripts/beta_deploy_order.mjs`)
    expect(step.env?.COMMIT).toBe('${{ needs.source.outputs.commit }}')
    expect(step.env?.DEPLOY_OLDER).toBe('${{ inputs.deploy_older || false }}')
    expect(step.run).toContain('--branch main')
    expect(step.run).toContain('--event "$GITHUB_EVENT_NAME"')
    expect(step.env).not.toHaveProperty('CLOUDFLARE_API_TOKEN')
    const deployAt = steps.findIndex(s => s.name === 'Deploy to beta')
    expect(at).toBeLessThan(deployAt)
    // Not best-effort: a refusal must fail the run, so promote refuses it.
    expect((doc.jobs.deploy as Record<string, unknown>)['continue-on-error']).toBeUndefined()
    expect((step as Record<string, unknown>)['continue-on-error']).toBeUndefined()
    expect(doc.on.workflow_dispatch.inputs.deploy_older).toMatchObject({ type: 'boolean', default: false })
  })

  it('keeps the deploy secrets in the deploy job alone', () => {
    const raw = readFileSync(join(workflows, 'build-beta.yml'), 'utf8')
    expect(raw.match(/secrets\./g)?.length).toBe(2)
    for (const job of Object.keys(jobs)) {
      if (job === 'deploy') continue
      expect(JSON.stringify(doc.jobs[job]), job).not.toMatch(/secrets\./)
    }
  })

  it('uploads `candidate` once, from pack, and deploys what it downloads', () => {
    const uploads = Object.entries(jobs).flatMap(([job, j]) => j.steps
      .filter(s => s.uses?.startsWith('actions/upload-artifact@'))
      .map(s => [job, s.with?.name]))
    expect(uploads).toEqual([['pack', 'candidate']])
    const download = jobs.deploy.steps.find(s => s.uses?.startsWith('actions/download-artifact@'))
    expect(download?.with?.name).toBe('candidate')
  })
})

describe('Workflow A deploys a tested candidate without rebuilding it', () => {
  const raw = readFileSync(join(workflows, 'build-beta.yml'), 'utf8')
  const doc = parse(raw)
  type Step = { id?: string, name?: string, if?: string, uses?: string, run?: string, with?: Record<string, unknown>, env?: Record<string, string> }
  const steps = (job: string) => doc.jobs[job].steps as Step[]
  const adopt = () => steps('source').find(s => s.id === 'adopt')!

  it('takes the finished run as an optional dispatch input', () => {
    expect(doc.on.workflow_dispatch.inputs.candidate_run).toMatchObject({ required: false, default: '' })
    expect(doc['run-name']).toContain("format('A · Deploy candidate run {0}', inputs.candidate_run)")
  })

  it('builds nothing and runs no gate when it deploys a finished run', () => {
    for (const job of ['typecheck', 'test', 'pack']) expect(doc.jobs[job].if, job).toBe('${{ !inputs.candidate_run }}')
    const checkout = steps('source').find(s => s.uses?.startsWith('actions/checkout@'))
    expect(checkout?.if).toBe('${{ !inputs.candidate_run }}')
    expect(adopt().if).toBe('${{ inputs.candidate_run }}')
    expect(raw.match(/upload-artifact@/g)?.length).toBe(1)
  })

  it('adopts only a successful run of this workflow whose verified candidate names it', () => {
    const run = adopt().run ?? ''
    expect(adopt().env?.CANDIDATE_RUN).toBe('${{ inputs.candidate_run }}')
    expect(run).toContain('*[!0-9]*) echo "::error::candidate_run must be a run id')
    expect(run).toContain('".github/workflows/build-beta.yml completed success") : ;;')
    expect(run.indexOf('sha256sum -c SHA256SUMS')).toBeLessThan(run.indexOf('OWN=$(jq'))
    expect(run).toContain('if [ "$OWN" != "$CANDIDATE_RUN" ]; then')
    expect(run).toContain('if [ "$V" -lt "$NEWEST" ]; then')
    expect(run).toContain('with build_only nothing would deploy')
    // The adopted commit and identity flow to every later reader.
    const out = doc.jobs.source.outputs as Record<string, string>
    expect(out.commit).toBe('${{ steps.rev.outputs.commit || steps.adopt.outputs.commit }}')
    expect(out.candidate_id).toBe('${{ steps.adopt.outputs.candidate_id }}')
  })

  it('deploys only when the gates passed here or the adopted run passed them', () => {
    const deployIf = String(doc.jobs.deploy.if)
    expect(deployIf).toContain("needs.source.result == 'success'")
    expect(deployIf).toContain("needs.typecheck.result == 'success' && needs.test.result == 'success' && needs.pack.result == 'success'")
    expect(deployIf).toMatch(/inputs\.candidate_run\s*\|\|/)
    expect(doc.jobs.retire.if).toBe("${{ !cancelled() && needs.deploy.result == 'success' }}")
  })

  it('downloads the adopted run\'s own candidate and checks it built that run', () => {
    const downloads = steps('deploy').filter(s => s.uses?.startsWith('actions/download-artifact@'))
    expect(downloads).toHaveLength(1)
    expect(downloads[0].if).toBeUndefined()
    expect(downloads[0].with).toMatchObject({ name: 'candidate', 'run-id': '${{ inputs.candidate_run || github.run_id }}' })
    const verify = steps('deploy').find(s => s.name === 'Verify artifact')!
    expect(verify.env?.BUILT_BY).toBe('${{ inputs.candidate_run || github.run_id }}')
    expect(verify.run).toContain(`test "$(jq -r '.workflowRunId | tostring' artifact/manifest.json)" = "$BUILT_BY"`)
  })

  it('names the adopted run for promote and for retention', () => {
    const prune = steps('retire').find(s => /prune_artifacts/.test(s.run ?? ''))!
    expect(prune.env?.DEPLOYED_RUN).toBe('${{ inputs.candidate_run || github.run_id }}')
    const promote = readFileSync(join(workflows, 'promote-production.yml'), 'utf8')
    expect(promote).toContain('select(.display_title == \\"A · Deploy candidate run $RUN_ID\\")')
  })
})

describe('promote input ergonomics', () => {
  // The operator names the soaked candidate: each dispatch redeploys beta, so
  // "the newest successful build" need not be the one that soaked. The tag stays
  // generated from the candidate's own manifest.
  const doc = parse(readFileSync(join(workflows, 'promote-production.yml'), 'utf8'))
  const inputs = doc.on.workflow_dispatch.inputs

  it('requires the candidate run id, with no default, and nothing else', () => {
    expect(inputs.candidate_run_id.required).toBe(true)
    expect(inputs.candidate_run_id).not.toHaveProperty('default')
    for (const name of Object.keys(inputs).filter(n => n !== 'candidate_run_id')) {
      expect(inputs[name].required, `${name} must be optional`).toBe(false)
    }
  })

  it('never picks a candidate for the operator', () => {
    const body = readFileSync(join(workflows, 'promote-production.yml'), 'utf8')
    expect(body).not.toMatch(/gh run list/)
    const step = doc.jobs.resolve.steps.find((s: { id?: string }) => s.id === 'run')
    expect(step.run).toMatch(/''\|\*\[!0-9\]\*\) echo "::error::candidate_run_id must be/)
    // The tag's version segment comes from the manifest, never from input.
    expect(body).toMatch(/runtime-v\$V-\$DATE\.\$N/)
  })

  it('names its candidate in the run title, where Workflow A reads it', () => {
    expect(doc['run-name']).toBe('B · Promote candidate run ${{ inputs.candidate_run_id }}')
  })

  it('gates only the irreversible half, after publishing what it will ship', () => {
    // The whole reason promote is two jobs: an environment's protection rules
    // fire BEFORE a job's first step, so a single job would show the approver
    // a button and nothing else. `resolve` must stay ungated and must write a
    // summary; `deploy` must be the one carrying the environment.
    expect(doc.jobs.resolve.environment).toBeUndefined()
    expect(doc.jobs.deploy.environment).toBe('production')
    expect(doc.jobs.deploy.needs).toContain('resolve')

    const resolveSteps = JSON.stringify(doc.jobs.resolve.steps)
    expect(resolveSteps).toContain('GITHUB_STEP_SUMMARY')
    // Nothing irreversible may sit in the ungated job. Scoped to the commands
    // that actually write: `resolve` legitimately names wrangler.toml (it
    // checks the archive carries one) and runs `gh release view` to find a
    // free tag — reading is the entire point of that job.
    expect(resolveSteps).not.toMatch(/wrangler@|gh release create|gh release edit/)
  })

  it('reports whether beta still serves the candidate, as a warning only', () => {
    // The operator named the candidate, and beta has usually moved on since
    // the soak, so a mismatch is shown to the approver rather than refused.
    const step = doc.jobs.resolve.steps.find(
      (s: { id?: string }) => s.id === 'beta')
    expect(step, 'resolve must cross-check beta').toBeDefined()
    expect(step.run).toContain('BETA_ORIGIN')
    expect(step.run).toContain('candidateId')
    expect(step.run).toMatch(/::warning::beta now serves/)
    expect(step.run).toMatch(/::warning::could not read/)
    expect(step.run).not.toMatch(/::error::/)
    expect(step.run).toContain('state=**MISMATCH**')
  })

  it('promotes only a completed, successful Workflow A run', () => {
    // A failed-gate run still holds a `candidate` (pack uploads it before the
    // gates finish), so the run's own state is what keeps it off production.
    const step = doc.jobs.resolve.steps.find(
      (s: { id?: string }) => s.id === 'run')
    expect(step, 'resolve must resolve the run').toBeDefined()
    const check = step.run.slice(step.run.indexOf('RUN_STATE='))
    expect(check).toMatch(/gh api "repos\/\$GITHUB_REPOSITORY\/actions\/runs\/\$RUN_ID"/)
    expect(check).toContain('"\\(.path) \\(.status) \\(.conclusion)"')
    expect(check).toContain('".github/workflows/build-beta.yml completed success") : ;;')
    expect(check).toMatch(/\*\) echo "::error::run \$RUN_ID is not a successful[^\n]*\n\s*exit 1/)
    // A build_only run is successful with `deploy` skipped; it never soaked.
    expect(check).toContain('actions/runs/$RUN_ID/jobs?per_page=100')
    expect(check).toContain('select(.name == "deploy")')
    expect(check).toMatch(/if \[ "\$DEPLOYED" != success \]; then\n[^\n]*::error::[^\n]*\n\s*exit 1/)
    expect(check.indexOf('DEPLOYED=')).toBeLessThan(check.indexOf('run_id=$RUN_ID'))
    // Before the run id is published to the deploy job.
    expect(check.indexOf('gh api')).toBeGreaterThanOrEqual(0)
    expect(check.indexOf('gh api')).toBeLessThan(check.indexOf('run_id=$RUN_ID'))
  })

  it('names the soak origin in exactly one place', () => {
    // The cross-check compares against whatever BETA_ORIGIN says. If a second
    // literal drifted from it, the check would verify a different origin than
    // the one it tells the operator to look at.
    expect(doc.env.BETA_ORIGIN).toBe('https://beta.velloc.app')
    const step = doc.jobs.resolve.steps.find(
      (s: { id?: string }) => s.id === 'beta')
    expect(step.run).not.toContain('https://beta.velloc.app')
  })

  it('touches every Release through one and the same identity', () => {
    // One token identity across the whole flow: `gh release view` decides a tag is free, so a check under a different
    // identity could hand back a tag that collides at `gh release create`.
    const steps = [...doc.jobs.resolve.steps, ...doc.jobs.deploy.steps]
      .filter((s: { run?: string }) => /gh release (create|edit|view)/.test(s.run ?? ''))
    // create, edit and view each appear at least once — otherwise this test
    // passes vacuously the day someone renames the commands.
    expect(steps.length).toBeGreaterThanOrEqual(3)
    const tokens = new Set(
      steps.map((s: { env?: Record<string, string> }) => s.env?.GH_TOKEN))
    expect(tokens.size, `one identity for all Release calls, saw ${[...tokens].join(', ')}`)
      .toBe(1)
    expect([...tokens][0]).toBeTruthy()
  })

  it('proves that identity can create a release before anything is deployed', () => {
    // The capability probe, not the token choice, is what catches this class
    // of failure — and it has to run in `resolve`, the job that changes
    // nothing, so a refusal is a clean failure rather than a 403 landing
    // between the deploy and the release. A DRAFT creates no tag and is
    // invisible in the releases list, so the probe leaves nothing behind.
    const step = doc.jobs.resolve.steps.find(
      (s: { name?: string }) => /^Preflight/.test(s.name ?? ''))
    expect(step, 'resolve must preflight release creation').toBeDefined()
    expect(step.run).toMatch(/releases" --method POST/)
    expect(step.run).toMatch(/-F draft=true/)
    expect(step.run).toMatch(/--method DELETE/)
    // Same identity as the steps that will really create the release.
    const create = doc.jobs.deploy.steps.find(
      (s: { run?: string }) => /gh release create/.test(s.run ?? ''))
    expect(step.env?.GH_TOKEN).toBe(create.env?.GH_TOKEN)
  })

  it('never passes a raw commit SHA as the release target', () => {
    // POST /releases with a 40-char SHA as target_commitish is rejected by
    // this repository — 404 for a user token, 403 "not accessible" for a PAT
    // or GITHUB_TOKEN. The same call with `main`, or with no target, is 201.
    // Five promotes failed on this and were misread as a permissions problem,
    // so the shape is pinned rather than left to be rediscovered.
    const body = readFileSync(join(workflows, 'promote-production.yml'), 'utf8')
    const code = body.split('\n').map(l => l.replace(/#.*$/, '')).join('\n')
    expect(code).not.toMatch(/--target/)
  })

  it('re-verifies the digest on the machine that deploys it', () => {
    // resolve and deploy run on different runners, so deploy re-downloads.
    // Carrying the digest across and comparing is what makes that re-download
    // a check rather than a second chance to get different bytes.
    const deploySteps = JSON.stringify(doc.jobs.deploy.steps)
    expect(deploySteps).toContain('sha256sum -c SHA256SUMS')
    expect(deploySteps).toMatch(/digest changed between resolve/)
  })
})

describe('the beta deploy order guard', () => {
  const commit = 'a'.repeat(40)
  const verdict = (status: string, event: string, deployOlder = false) =>
    deployOrderVerdict({ status, event, deployOlder, commit, branch: 'main' })

  it('deploys the branch tip, from a push or a dispatch', () => {
    expect(verdict('identical', 'push').deploy).toBe(true)
    expect(verdict('identical', 'workflow_dispatch').deploy).toBe(true)
  })

  it('refuses a push run, or a re-run of one, once main has moved on', () => {
    // A re-run keeps its event, so re-running an older push run lands here.
    for (const status of ['ahead', 'behind', 'diverged']) {
      const v = verdict(status, 'push')
      expect(v.deploy, status).toBe(false)
      expect(v.line).toMatch(/^::error::main has moved on/)
    }
    expect(verdict('ahead', 'push', true).deploy).toBe(false)
  })

  it('refuses a dispatch of a commit main has moved past unless deploy_older says so', () => {
    expect(verdict('ahead', 'workflow_dispatch')).toMatchObject({ deploy: false })
    expect(verdict('ahead', 'workflow_dispatch').line).toMatch(/^::error::main has moved past/)
    expect(verdict('ahead', 'workflow_dispatch', true)).toMatchObject({ deploy: true })
    expect(verdict('ahead', 'workflow_dispatch', true).line).toMatch(/^::warning::/)
  })

  it('deploys a dispatched ref that is not on main, such as a hotfix branch', () => {
    expect(verdict('behind', 'workflow_dispatch').deploy).toBe(true)
    expect(verdict('diverged', 'workflow_dispatch').deploy).toBe(true)
  })

  it('refuses a compare status it does not know', () => {
    expect(verdict('', 'workflow_dispatch').deploy).toBe(false)
    expect(verdict('weird', 'push').deploy).toBe(false)
  })
})

describe('retention baseline follows production, not the release list', () => {
  // A rollback deliberately leaves "newest release" and "what production
  // serves" apart — Workflow C restores an older release and does not move
  // GitHub's `latest` marker. Taking the newest release as the retention
  // baseline would then carry the wrong asset set forward, and the window in
  // which that is wrong is precisely the window in which a build is most
  // likely: just after a rollback, shipping the fix. Found by rehearsing
  // rollback rather than by reading the code.
  const body = readFileSync(join(workflows, 'build-beta.yml'), 'utf8')

  it('asks production what it serves', () => {
    expect(body).toMatch(/build-info\.json/)
    expect(body).toMatch(/candidateId/)
  })

  it('matches a release by candidateId, not by tag order', () => {
    // Tag order is a naming convention; the manifest is the only thing that
    // ties a release to the bytes it actually deployed.
    expect(body).toMatch(/manifest\.json/)
    expect(body).toMatch(/\$ID.*=.*\$LIVE|"\$ID" = "\$LIVE"/)
  })

  it('still builds when production cannot be read or does not match', () => {
    // The first build of an interface version has no release at all, and an
    // unreachable origin must not block a build — but both must say so.
    expect(body).toMatch(/::warning::could not read/)
    expect(body).toMatch(/::warning::production serves/)
    expect(body).toMatch(/Falling back to the newest release/)
  })
})

describe('asset churn report', () => {
  // The changed-file/changed-byte report riding alongside asset retention —
  // same baseline, same "null must stay distinguishable from zero" lesson
  // (see 'retention baseline follows production' above, run 31331435560).
  const betaBody = readFileSync(join(workflows, 'build-beta.yml'), 'utf8')
  const promoteBody = readFileSync(join(workflows, 'promote-production.yml'), 'utf8')

  it('beta summary reads assetChurn out of the packed manifest', () => {
    expect(betaBody).toMatch(/assetChurn\.changedCount/)
    expect(betaBody).toMatch(/assetChurn\.totalCount/)
    expect(betaBody).toMatch(/assetChurn\.changedBytes/)
    expect(betaBody).toMatch(/assetChurn\.totalBytes/)
    expect(betaBody).toMatch(/Changed assets/)
  })

  it('names the baseline in both summaries rather than implying "previous commit"', () => {
    // Run 31392770174 reported 98/218 (70.6%) for a commit that changed no
    // bundled source: the baseline was two commits back and a refactor sat
    // between. The number was right, the label was not — so the row must
    // carry the baseline release AND commit, and must NOT claim to be
    // measuring against the previous release.
    for (const [name, body] of [['beta', betaBody], ['promote', promoteBody]] as const) {
      expect(body, `${name}: must read the baseline commit`)
        .toMatch(/assetChurn\.baselineCommit|churn_base_commit/)
      expect(body, `${name}: must render the baseline beside the figure`)
        .toMatch(/— vs/)
      expect(body, `${name}: must not claim "vs previous release"`)
        .not.toMatch(/vs previous release/)
    }
  })

  it('beta summary distinguishes "no baseline" from "baseline predates this field"', () => {
    // Both are CHURN_TOTAL being empty, but for different reasons — collapsing
    // them to one "n/a" would read as "first deploy" when a same-version
    // rebuild against an old baseline is actually why the number is missing.
    expect(betaBody).toMatch(/no retention baseline \(first deploy of this version\)/)
    expect(betaBody).toMatch(/predates the asset-churn report/)
  })

  it('both summaries report the new-code / re-emitted split, not just the total', () => {
    // The total alone cannot distinguish a three-file UI edit from a
    // dependency bump: on b051c74…d660fab, 89 of 90 changed assets were
    // byte-identical code whose imports had moved.
    for (const [name, body] of [['beta', betaBody], ['promote', promoteBody]] as const) {
      expect(body, `${name}: must read the classification`)
        .toMatch(/assetChurn\.contentCount|churn_content/)
      expect(body, `${name}: must read the re-emitted count`)
        .toMatch(/assetChurn\.rewrittenCount|churn_rewritten/)
      expect(body, `${name}: must render the split`).toMatch(/re-emitted for reference updates/)
      // Rendered only when classification happened — an unclassified build
      // must not print an empty "of which" row.
      expect(body, `${name}: split row must be conditional`)
        .toMatch(/if \[ -n "\$CHURN_SPLIT" \]/)
    }
  })

  it('both summaries table the new chunks by name, ranked by cascade', () => {
    // "90 assets changed" tells nobody which chunk to un-share. The names and
    // the cascade column are what make a recurring offender visible across
    // builds — on b051c74…d660fab that is one row, MultiSessionShell → 89.
    for (const [name, body] of [['beta', betaBody], ['promote', promoteBody]] as const) {
      expect(body, `${name}: must read the named list`).toMatch(/newAssets/)
      expect(body, `${name}: must render the cascade column`)
        .toMatch(/cascadeCount/)
      expect(body, `${name}: must head the table`)
        .toMatch(/\| New code \| Size \| Re-emitted downstream \|/)
      // Same rule as the "of which" row: an unclassified build renders no
      // table at all rather than an empty one.
      expect(body, `${name}: table must be conditional`)
        .toMatch(/if \[ -n "\$CHURN_TABLE" \]/)
      // A capped list that does not say it is capped reads as complete.
      expect(body, `${name}: must count what it hid`).toMatch(/more in .manifest\.json/)
    }
  })

  it('promote summary carries the same churn fields through manifest.json, not a recompute', () => {
    // Promote never rebuilds and never re-derives the diff — it only reads
    // what pack_artifact.mjs already computed and beta already showed.
    expect(promoteBody).toMatch(/assetChurn\.changedCount/)
    expect(promoteBody).toMatch(/assetChurn\.totalCount/)
    expect(promoteBody).toMatch(/Changed assets/)
  })
})

describe('beta summary hands off to promote', () => {
  const betaBody = readFileSync(join(workflows, 'build-beta.yml'), 'utf8')

  it('links the promote workflow and offers a command that pins THIS candidate', () => {
    // The link opens the form, where the run id must be typed; the `gh`
    // command carries it, because GitHub cannot prefill workflow_dispatch
    // inputs from a URL.
    expect(betaBody).toMatch(/actions\/workflows\/promote-production\.yml/)
    expect(betaBody).toMatch(/gh workflow run promote-production\.yml/)
    expect(betaBody).toMatch(/candidate_run_id=\$PROMOTE_RUN/)
    expect(betaBody).toContain("PROMOTE_RUN: ${{ inputs.candidate_run || github.run_id }}")
    expect(betaBody).not.toMatch(/defaults to\s*"?\s*\n?\s*echo "the newest successful build/)
    expect(betaBody).not.toMatch(/both inputs can be/)
  })

  it('says why the link cannot carry the run id, so nobody re-adds a query string', () => {
    // Without the reason recorded, `?candidate_run_id=…` looks like an
    // obvious improvement — it would be silently ignored by GitHub, and the
    // operator would believe they had pinned a candidate when they had not.
    expect(betaBody).toMatch(/no\s*\n?\s*#?\s*way to prefill|cannot prefill|has no/)
    expect(betaBody).toMatch(/discussions\/28505/)
  })
})

describe('retention baseline', () => {
  // The baseline is the assets an already-open panel may still lazy-import
  // after a deploy replaces the bundle it booted from. Under build-once it
  // comes from the artifact in production; there is deliberately no git-side
  // fallback left, so all three outcomes have to be distinguishable.
  it('resolves to no baseline when unset — the first deploy of a version', () => {
    expect(resolveRetentionBaseline(undefined, 'v1')).toEqual({ dir: null })
    expect(resolveRetentionBaseline('', 'v1')).toEqual({ dir: null })
  })

  it('errors when the baseline is configured but absent, rather than retaining zero', () => {
    // This combination means the workflow believed a previous release existed
    // and failed to fetch it. Shipping anyway 404s every open session's next
    // lazy import, so it must abort rather than silently retain nothing.
    const missing = join(tmp, 'no-such-baseline')
    const result = resolveRetentionBaseline(missing, 'v1')
    expect(result.dir).toBeUndefined()
    expect(result.error).toMatch(/has no v1\/assets\//)
  })

  it('resolves to the version-scoped assets dir of a staged baseline tree', () => {
    // The shape Workflow A produces: `unzip runtime.zip` then point at site/.
    const root = join(tmp, 'baseline', 'site')
    mkdirSync(join(root, 'v1', 'assets'), { recursive: true })
    expect(resolveRetentionBaseline(root, 'v1'))
      .toEqual({ dir: join(root, 'v1', 'assets') })
  })

  it('scopes by interface version, so a bump correctly starts with none', () => {
    const root = join(tmp, 'baseline', 'site')
    mkdirSync(join(root, 'v1', 'assets'), { recursive: true })
    // A v1 baseline must not be offered to a v2 build: the hashes it carries
    // belong to a different wire contract's bundle.
    expect(resolveRetentionBaseline(root, 'v2').error).toMatch(/has no v2\/assets\//)
  })
})

describe('resolveRetentionBaselines — several baselines (WP-1b)', () => {
  // pack_artifact joins repeated --baseline flags with path.delimiter into
  // STAGE_RETENTION_BASELINE; stage_deploy splits them back here.
  const staged = (name: string) => {
    const root = join(tmp, 'multi-baseline', name, 'site')
    mkdirSync(join(root, 'v1', 'assets'), { recursive: true })
    return root
  }

  it('is empty when unset', () => {
    expect(resolveRetentionBaselines(undefined, 'v1')).toEqual({ baselines: [] })
    expect(resolveRetentionBaselines('', 'v1')).toEqual({ baselines: [] })
  })

  it('splits on the platform path delimiter, skipping empty segments', () => {
    // Windows paths carry a drive-letter colon, so the delimiter must be
    // path.delimiter (';' there), never a hard-coded ':'.
    const prod = staged('prod')
    const beta = staged('beta')
    const result = resolveRetentionBaselines(
      [prod, '', beta, ''].join(delimiter), 'v1')
    expect(result.error).toBeUndefined()
    expect(result.baselines).toEqual([
      { dir: join(prod, 'v1', 'assets') },
      { dir: join(beta, 'v1', 'assets') },
    ])
  })

  it('keeps the env order — production first — because order is precedence', () => {
    // stage_deploy retains baseline by baseline; the first to supply a path
    // wins it. pack_artifact passes production first, so a reorder here
    // would let a beta-only candidate's bytes shadow production's.
    const prod = staged('prod-order')
    const beta = staged('beta-order')
    expect(resolveRetentionBaselines([beta, prod].join(delimiter), 'v1').baselines)
      .toEqual([{ dir: join(beta, 'v1', 'assets') }, { dir: join(prod, 'v1', 'assets') }])
    expect(resolveRetentionBaselines([prod, beta].join(delimiter), 'v1').baselines)
      .toEqual([{ dir: join(prod, 'v1', 'assets') }, { dir: join(beta, 'v1', 'assets') }])
  })

  it('aborts when a SECOND baseline is set but missing, not just the first', () => {
    // A present first baseline must not mask a failed fetch of the second.
    const prod = staged('prod-missing')
    const missing = join(tmp, 'multi-baseline', 'never-fetched', 'site')
    const result = resolveRetentionBaselines([prod, missing].join(delimiter), 'v1')
    expect(result.baselines).toBeUndefined()
    expect(result.error).toContain(missing)
    expect(result.error).toMatch(/has no v1\/assets\//)
  })
})

describe('main carries no build output', () => {
  // The build-once flow. `deploy/v<N>/` was ~50 MB of minified
  // output committed to git, and it existed only because production
  // re-staged from the repo. Production now deploys a packed artifact, so a
  // re-committed snapshot would be dead weight whose merge conflicts are
  // unresolvable — and a second source of truth for what is live.
  it('deploy/ holds only the landing page, no v<N>/ bundle', () => {
    const entries = readdirSync(join(repoRoot, 'deploy'))
    expect(entries.filter(name => /^v\d+$/.test(name))).toEqual([])
    expect(entries).toContain('root-index.html')
  })

  it('has no snapshot or promote-verify scripts left to recreate one', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
    expect(Object.keys(pkg.scripts)).not.toContain('snapshot:update')
    expect(Object.keys(pkg.scripts)).not.toContain('promote:verify')
    const scripts = readdirSync(join(repoRoot, 'scripts'))
    expect(scripts).not.toContain('update_snapshot.mjs')
    expect(scripts).not.toContain('verify_promote.mjs')
  })

  it('stage_deploy has a single mode — no snapshot-only path', () => {
    // STAGE_BUILD_CURRENT=0 was how the production project asked for the
    // committed bytes instead of a build. With the snapshot gone that env var
    // could only mean "stage nothing", so it must not be readable any more.
    const body = readFileSync(join(repoRoot, 'scripts', 'stage_deploy.mjs'), 'utf8')
    expect(body).not.toMatch(/process\.env\.STAGE_BUILD_CURRENT/)
  })
})

describe('branch CI runs the gates Workflow A runs', () => {
  const ci = parse(readFileSync(join(workflows, 'ci.yml'), 'utf8'))
  const beta = parse(readFileSync(join(workflows, 'build-beta.yml'), 'utf8'))
  const runs = (doc: typeof ci, job: string): string[] =>
    doc.jobs[job].steps.map((s: { run?: string }) => s.run).filter(Boolean)

  it('runs on a push to a ci/<change> branch, and by hand', () => {
    expect(ci.on.push).toEqual({ branches: ['ci/**'] })
    expect(ci.on).toHaveProperty('workflow_dispatch')
    // Neither workflow runs on a push to main.
    expect(beta.on).not.toHaveProperty('push')
  })

  it('shards and retries the tests exactly as Workflow A does', () => {
    expect(ci.jobs.test.strategy.matrix.shard).toEqual(beta.jobs.test.strategy.matrix.shard)
    expect(ci.jobs.test.strategy['fail-fast']).toBe(false)
    expect(runs(ci, 'test')).toEqual(runs(beta, 'test'))
    expect(runs(ci, 'typecheck')).toEqual(runs(beta, 'typecheck'))
  })

  it('supersedes a run when the same branch is pushed again', () => {
    expect(ci.concurrency).toEqual({ group: 'ci-${{ github.ref }}', 'cancel-in-progress': true })
  })

  it('never deploys', () => {
    expect(readFileSync(join(workflows, 'ci.yml'), 'utf8')).not.toMatch(/wrangler|CLOUDFLARE_/)
  })
})

describe('release workflow contract', () => {
  const read = (name: string) => readFileSync(join(workflows, name), 'utf8')

  it('builds in exactly one workflow that ships', () => {
    // The single build point. If a second workflow ever compiles and ships,
    // "the bytes that soaked are the bytes that ship" stops being true and
    // nothing else in the flow would notice.
    const builds = readdirSync(workflows)
      .filter(name => /\.ya?ml$/.test(name))
      .filter(name => name !== 'ci.yml' && name !== 'release-e2e.yml')
      .filter(name => /npm run build|vite build|pack_artifact/.test(read(name)))
    expect(builds).toEqual(['build-beta.yml'])
  })

  it('release-e2e builds only for its own test run and never deploys', () => {
    // Security: its build is served on the runner and thrown away; it holds
    // no deploy credential and reaches no production host.
    const code = read('release-e2e.yml').split('\n').map(line => line.replace(/#.*$/, '')).join('\n')
    expect(code).not.toMatch(/wrangler|CLOUDFLARE_|pages deploy|secrets\.(CF|CLOUDFLARE|DEPLOY)/)
    expect(code).not.toMatch(/beta\.velloc\.app\/.*upload|app\.velloc\.app\/.*upload/)
  })

  it('ubuntu-e2e starts only when it is dispatched, in a group and on job slots of its own', () => {
    const doc = parse(read('ubuntu-e2e.yml'))
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch'])
    expect(doc.on.workflow_dispatch.inputs.package.required).toBe(true)
    expect(doc.concurrency).toEqual({ group: 'ubuntu-e2e', 'cancel-in-progress': false })
    expect(doc.permissions).toEqual({ contents: 'read', actions: 'read' })
    expect(doc.jobs.e2e.strategy['max-parallel']).toBe(4)
    for (const job of Object.values<any>(doc.jobs)) expect(job['runs-on']).toBe('ubuntu-24.04')
    // The scheduler reads from the title what was tested, whole or in part.
    expect(doc['run-name']).toBe("Ubuntu e2e: ${{ inputs.package }} ${{ inputs.channel }} runtime ${{ inputs.runtime || 'newest' }}"
      + " suite ${{ inputs.ref }}${{ inputs.grep != '@github-e2e' && ' selection' || '' }}${{ contains(inputs.shards, 'x') && format(' verify {0}', inputs.shards) || '' }}")
    expect(doc.on.workflow_dispatch.inputs.channel).toMatchObject({ options: ['beta', 'stable'], default: 'beta' })
  })

  it('ubuntu-e2e-start decides on main alone, tests nothing and uploads nothing', () => {
    const doc = parse(read('ubuntu-e2e-start.yml'))
    expect(Object.keys(doc.on)).toEqual(['schedule', 'workflow_dispatch'])
    expect(doc.permissions).toEqual({ contents: 'read', actions: 'write' })
    expect(doc.jobs.start.if).toContain("github.ref == 'refs/heads/main'")
    expect(doc.jobs.start.steps.filter((step: any) => step.run).map((step: any) => step.run))
      .toEqual(['node suite/github_e2e/scripts/ubuntu-due.ts --wait'])
    // It waits for up to 5 hours; a newer start replaces the one that waits.
    expect(doc.concurrency).toEqual({ group: 'ubuntu-e2e-start-${{ github.ref }}', 'cancel-in-progress': true })
    expect(doc.jobs.start['timeout-minutes']).toBeGreaterThan(310)
    expect(read('ubuntu-e2e-start.yml')).not.toMatch(/upload-artifact|cache/)
  })

  it('ubuntu-e2e keeps the private package out of public artifacts and its token away from the tests', () => {
    // Security: this repository is public. Anything uploaded here can be
    // downloaded by anyone who is signed in to GitHub.
    const doc = parse(read('ubuntu-e2e.yml'))
    const steps = Object.values<any>(doc.jobs).flatMap(job => job.steps)
    expect(read('ubuntu-e2e.yml')).not.toMatch(/release upload|release create|^\s*cache:/m)
    const uploads = steps.filter(step => /upload-artifact|cache/.test(step.uses ?? ''))
    expect(uploads.map(step => step.with.path)).toEqual(['candidate/runtime.zip', '${{ env.SUITE_DIR }}/sealed/'])
    const withToken = steps.filter(step => JSON.stringify(step)
      .replace("${{ secrets.E2E_PACKAGE_TOKEN != '' }}", '').includes('E2E_PACKAGE_TOKEN')
      && step.name !== 'Check configuration')
    expect(withToken.map(step => step.run)).toEqual([
      'bash "$SUITE_DIR/ci/run-ubuntu.sh" fetch', 'bash "$SUITE_DIR/ci/run-ubuntu.sh" fetch'])
    expect(steps.find(step => step.name === 'Check configuration').env.HAS_PACKAGE_TOKEN)
      .toBe("${{ secrets.E2E_PACKAGE_TOKEN != '' }}")
    expect(JSON.stringify([doc.env, ...Object.values<any>(doc.jobs).map(job => job.env)])).not.toContain('TOKEN')
  })

  it('release-e2e names a <jobs>x<repeats> verification run and keeps it out of a full run\'s group', () => {
    // A verification of one selection must neither be found as nor cancel the
    // full run of the same ref and target. Its group carries a short key of
    // the grep, since GitHub caps a group name at 400 characters.
    const body = read('release-e2e.yml')
    const runName = body.slice(body.indexOf('run-name:'), body.indexOf('\non:'))
    expect(runName).toMatch(/contains\(inputs\.shards[^)]*'x'\) && format\(' verify \{0\}'/)
    const group = /^\s+group: (.*)$/m.exec(body)?.[1] ?? ''
    expect(group).toContain(
      "format('-verify-{0}', inputs.verify_key || github.event.client_payload.verify_key || inputs.grep || github.event.client_payload.grep)")
    const doc = parse(body)
    expect(doc.on.workflow_dispatch.inputs.verify_key).toHaveProperty('default', '')
    expect(body).toContain('TEST_GREP: ${{ inputs.grep || github.event.client_payload.grep')
    expect(body).toContain('E2E_SHARDS: ${{ inputs.shards || github.event.client_payload.shards')
  })

  it('release-e2e starts each shard on the Windows version the suite planned, in a group of its own when asked for one', () => {
    const body = read('release-e2e.yml')
    const doc = parse(body)
    expect(doc.on.workflow_dispatch.inputs.os).toHaveProperty('default', '')
    expect(doc.env.E2E_OS).toBe("${{ inputs.os || github.event.client_payload.os || 'auto' }}")
    expect(doc.jobs.plan.outputs.os).toBe('${{ steps.plan.outputs.os }}')
    // An older suite plans no `os`: every shard stays on windows-latest.
    expect(doc.jobs.e2e['runs-on']).toBe(
      "${{ fromJson(needs.plan.outputs.os || '{}')[format('{0}', matrix.shard)] || 'windows-latest' }}")
    expect(doc.concurrency.group).toContain("format('-os-{0}', inputs.os || github.event.client_payload.os)")
  })

  it('release-e2e runs a part of a split under a title and a group of its own, planned like the other parts', () => {
    const body = read('release-e2e.yml')
    const doc = parse(body)
    for (const name of ['part', 'timings', 'of']) expect(doc.on.workflow_dispatch.inputs[name]).toHaveProperty('default', '')
    // The scheduler (the suite's run-report.ts) reads the state of its ring from this title.
    expect(doc['run-name']).toContain("inputs.part && format(' on {0} part {1}/{2} plan {3}', inputs.os, inputs.part, inputs.shards, inputs.timings)")
    expect(doc['run-name']).toContain("inputs.of && format(' of {0}', inputs.of)")
    expect(doc['run-name']).not.toMatch(/\}\} \$\{\{/)
    expect(doc.concurrency.group).toContain("format('-part-{0}', inputs.part)")
    expect(doc.concurrency.group).toContain("format('-of-{0}', inputs.of)")
    expect(doc.env.E2E_PART).toBe('${{ inputs.part }}')
  })

  it('release-e2e gives the stable interface the same runtime as the beta one', () => {
    const { runtime, e2e } = parse(read('release-e2e.yml')).jobs
    expect(runtime.if).toBe("${{ startsWith(needs.plan.outputs.mode, 'pinned') }}")
    expect(read('release-e2e.yml')).not.toMatch(/== 'pinned'|-eq 'pinned'/)
    expect(e2e.steps.find((s: { name?: string }) => s.name === 'Run shard').run).toContain("-like 'pinned*'")
  })

  it('release-e2e plans every shard from the one commit of recorded durations its plan job took, or from none', () => {
    const doc = parse(read('release-e2e.yml'))
    const checkout = (job: string) => doc.jobs[job].steps.find((s: { with?: { path?: string } }) => s.with?.path === 'records')
    // Without them a run still starts; a shard or a part that cannot get the planned ones fails.
    expect(checkout('plan')['continue-on-error']).toBe('${{ !inputs.part }}')
    expect(checkout('plan').with.ref).toBe("${{ inputs.timings || 'e2e-records' }}")
    expect(doc.jobs.plan.outputs.timings).toBe('${{ steps.timings.outputs.commit }}')
    expect(checkout('e2e')).not.toHaveProperty('continue-on-error')
    expect(checkout('e2e').if).toBe("${{ needs.plan.outputs.timings != '' }}")
    expect(checkout('e2e').with.ref).toBe('${{ needs.plan.outputs.timings }}')
    const file = "format('{0}/records/timings.json', github.workspace) || '' }}"
    expect(doc.jobs.plan.steps.find((s: { id?: string }) => s.id === 'plan').env.VELLOC_E2E_TIMINGS)
      .toBe('${{ steps.timings.outputs.commit && ' + file)
    expect(doc.jobs.e2e.env.VELLOC_E2E_TIMINGS).toBe('${{ needs.plan.outputs.timings && ' + file)
  })

  it('release-e2e reads the runtime from its own repository, whichever one runs it', () => {
    const body = read('release-e2e.yml')
    expect(parse(body).env.SOURCE_REPO).toBe('VellocLabs/velloc-runtime')
    expect(body).not.toContain('GITHUB_REPOSITORY')
    const build = parse(body).jobs.runtime.steps
      .filter((s: { uses?: string }) => s.uses?.startsWith('actions/checkout'))
    expect(build).toHaveLength(1)
    expect(build[0].with.repository).toBe('${{ env.SOURCE_REPO }}')
  })

  describe('release-e2e runtime job takes a candidate only of the asked commit', () => {
    // The environment must reach bash: a WSL bash on Windows drops it.
    const has = (cmd: string) => spawnSync('bash', ['-c', `[ "$CANDIDATE_PROBE" = 1 ] && command -v ${cmd}`], {
      env: { ...process.env, CANDIDATE_PROBE: '1' },
    }).status === 0
    const canRun = has('jq')
    const asked = 'a'.repeat(40)
    const other = 'b'.repeat(40)
    const step = () => {
      const doc = parse(read('release-e2e.yml'))
      return doc.jobs.runtime.steps.find((s: { id?: string }) => s.id === 'candidate')
    }

    // Each candidate is one Workflow A run: its id, and the manifest it uploaded.
    const runStep = (candidates: { run: string; sourceCommit: string; workflowRunId?: string; event?: string }[]) => {
      const dir = mkdtempSync(join(tmpdir(), 'release-e2e-candidate-'))
      const bin = join(dir, 'bin')
      mkdirSync(bin)
      for (const c of candidates) {
        const art = join(dir, 'runs', c.run)
        mkdirSync(art, { recursive: true })
        writeFileSync(join(art, 'runtime.zip'), c.run)
        writeFileSync(join(art, 'manifest.json'), JSON.stringify({
          sourceCommit: c.sourceCommit, workflowRunId: c.workflowRunId ?? c.run,
        }))
      }
      writeFileSync(join(bin, 'gh'), [
        '#!/usr/bin/env bash',
        'if [ "$1 $2" = "run list" ]; then',
        '  q=; prev=; for a in "$@"; do [ "$prev" = --jq ] && q=$a; prev=$a; done',
        '  printf "%s" "$FAKE_LIST" | jq -r "$q"; exit 0',
        'fi',
        'if [ "$1 $2" = "run download" ]; then',
        '  out=; prev=; for a in "$@"; do [ "$prev" = --dir ] && out=$a; prev=$a; done',
        '  [ -d "$FAKE_ROOT/$3" ] || exit 1',
        '  mkdir -p "$out" && cp "$FAKE_ROOT/$3"/* "$out"/; exit 0',
        'fi',
        'exit 2',
      ].join('\n') + '\n', { mode: 0o755 })
      const output = join(dir, 'github-output')
      writeFileSync(output, '')
      const ran = spawnSync('bash', ['-c', step().run], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          FAKE_LIST: JSON.stringify(candidates.map(c => ({ databaseId: Number(c.run), event: c.event ?? 'push' }))),
          FAKE_ROOT: join(dir, 'runs'),
          GITHUB_OUTPUT: output,
          SOURCE_REPO: 'owner/runtime',
          SHA: asked,
        },
      })
      const site = join(dir, 'out', 'runtime.zip')
      let taken: string | null = null
      try { taken = readFileSync(site, 'utf8') } catch { /* nothing taken */ }
      const result = { status: ran.status, stdout: ran.stdout, found: readFileSync(output, 'utf8').trim(), taken }
      rmSync(dir, { recursive: true, force: true })
      return result
    }

    it.skipIf(!canRun)('builds the commit when its only candidate was built from another commit', () => {
      const r = runStep([{ run: '101', sourceCommit: other }])
      expect(r.status).toBe(0)
      expect(r.found).toBe('found=false')
      expect(r.taken).toBeNull()
      expect(r.stdout).toContain(`run 101 built ${other}, not ${asked}`)
    })

    it.skipIf(!canRun)('takes a candidate built from the asked commit', () => {
      const r = runStep([{ run: '102', sourceCommit: asked }])
      expect(r.found).toBe('found=true')
      expect(r.taken).toBe('102')
    })

    it.skipIf(!canRun)('passes over a mismatched candidate to a matching one', () => {
      const r = runStep([{ run: '103', sourceCommit: other }, { run: '104', sourceCommit: asked }])
      expect(r.found).toBe('found=true')
      expect(r.taken).toBe('104')
    })

    it.skipIf(!canRun)('refuses a candidate whose manifest names another run', () => {
      const r = runStep([{ run: '105', sourceCommit: asked, workflowRunId: '999' }])
      expect(r.found).toBe('found=false')
      expect(r.taken).toBeNull()
      expect(r.stdout).toContain('run 105 uploaded a candidate of run 999; skipped')
    })

    it.skipIf(!canRun)('tries the dispatch runs listed under the commit', () => {
      const dispatches = ['106', '107', '108', '109']
        .map(run => ({ run, sourceCommit: other, event: 'workflow_dispatch' }))
      const r = runStep([...dispatches, { run: '111', sourceCommit: asked }])
      expect(r.found).toBe('found=true')
      expect(r.taken).toBe('111')
    })

    it.skipIf(!canRun)('builds the commit when it has no candidate at all', () => {
      const r = runStep([])
      expect(r.found).toBe('found=false')
      expect(r.taken).toBeNull()
    })
  })

  describe('release-e2e builds a commit with the interfaces it retains', () => {
    const has = (cmd: string) => spawnSync('bash', ['-c', `[ "$LEGACY_PROBE" = 1 ] && command -v ${cmd}`], {
      env: { ...process.env, LEGACY_PROBE: '1' },
    }).status === 0
    const canRun = has('jq') && has('sha256sum')
    const steps = () => parse(read('release-e2e.yml')).jobs.runtime.steps as Array<{
      id?: string, name?: string, if?: string, run: string, env?: Record<string, string>,
    }>

    // Runs the fetch step in <dir>/src against fake `gh` and `unzip`; each
    // release in `releases` holds a site with runtime/v<K>/index.html unless
    // `noIndex`, and `corrupt` breaks its checksum.
    const runFetch = (config: string | null, releases: Record<string, { noIndex?: boolean, corrupt?: boolean }>) => {
      const dir = mkdtempSync(join(tmpdir(), 'release-e2e-legacy-'))
      const src = join(dir, 'src')
      const bin = join(dir, 'bin')
      mkdirSync(join(src, 'deploy'), { recursive: true })
      mkdirSync(bin)
      if (config !== null) writeFileSync(join(src, 'deploy', 'retained-interfaces.json'), config)
      for (const [tag, r] of Object.entries(releases)) {
        const rel = join(dir, 'releases', tag)
        mkdirSync(rel, { recursive: true })
        writeFileSync(join(rel, 'runtime.zip'), r.noIndex ? 'empty' : 'site')
        writeFileSync(join(rel, 'manifest.json'), '{}')
        const sum = (f: string) => createHash('sha256').update(readFileSync(join(rel, f))).digest('hex')
        writeFileSync(join(rel, 'SHA256SUMS'),
          `${r.corrupt ? '0'.repeat(64) : sum('runtime.zip')}  runtime.zip\n${sum('manifest.json')}  manifest.json\n`)
      }
      writeFileSync(join(bin, 'gh'), [
        '#!/usr/bin/env bash',
        'echo "gh $*" >> "$FAKE_LOG"',
        '[ "$1 $2" = "release download" ] || exit 2',
        'out=; prev=; for a in "$@"; do [ "$prev" = --dir ] && out=$a; prev=$a; done',
        '[ -d "$FAKE_ROOT/$3" ] || exit 1',
        'mkdir -p "$out" && cp "$FAKE_ROOT/$3"/* "$out"/',
      ].join('\n') + '\n', { mode: 0o755 })
      // unzip -q <zip> -d <dir>: a "site" zip unpacks to site/runtime/v<K>/index.html.
      writeFileSync(join(bin, 'unzip'), [
        '#!/usr/bin/env bash',
        'zip=$2; out=$4; k=${out##*/v}',
        'mkdir -p "$out/site/runtime/v$k"',
        '[ "$(cat "$zip")" = site ] && echo ok > "$out/site/runtime/v$k/index.html"',
        'exit 0',
      ].join('\n') + '\n', { mode: 0o755 })
      const output = join(dir, 'github-output')
      const log = join(dir, 'gh.log')
      writeFileSync(output, '')
      writeFileSync(log, '')
      const step = steps().find(s => s.id === 'legacy')!
      const ran = spawnSync('bash', ['-c', step.run], {
        cwd: src,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          FAKE_ROOT: join(dir, 'releases'),
          FAKE_LOG: log,
          GITHUB_OUTPUT: output,
          SOURCE_REPO: 'owner/runtime',
          V: '3',
        },
      })
      const result = {
        status: ran.status,
        out: ran.stdout + ran.stderr,
        args: readFileSync(output, 'utf8').trim(),
        gh: readFileSync(log, 'utf8'),
        sites: (readFileSync(output, 'utf8').match(/^args=(.*)$/m)?.[1] ?? '').split(' ').filter(Boolean)
          .map(entry => existsSync(join(src, entry.replace(/^\d+=/, ''), 'runtime', `v${entry.split('=')[0]}`, 'index.html'))),
      }
      rmSync(dir, { recursive: true, force: true })
      return result
    }

    it('fetches before the build, only when no candidate was taken, and hands every site to pack_artifact', () => {
      const all = steps()
      const legacyIndex = all.findIndex(s => s.id === 'legacy')
      const buildIndex = all.findIndex(s => s.name === 'Build the commit')
      expect(legacyIndex).toBeGreaterThanOrEqual(0)
      expect(legacyIndex).toBeLessThan(buildIndex)
      expect(all[legacyIndex].if).toContain("steps.candidate.outputs.found == 'false'")
      expect(all[buildIndex].env?.LEGACY_SITES).toBe('${{ steps.legacy.outputs.args }}')
      expect(all[buildIndex].run).toMatch(/for L in \$LEGACY_SITES; do\s+ARGS\+=\(--legacy "\$L"\)/)
      expect(all[buildIndex].run).toMatch(/pack_artifact\.mjs "\$\{ARGS\[@\]\}"/)
    })

    it.skipIf(!canRun)('passes each pinned release as <K>=<unzipped site>', () => {
      const r = runFetch(JSON.stringify({ retained: { 2: 'runtime-v2-2026.12.04.1' } }),
        { 'runtime-v2-2026.12.04.1': {} })
      expect(r.status).toBe(0)
      expect(r.args).toBe('args=2=../legacy/v2/site')
      expect(r.sites).toEqual([true])
      expect(r.gh).toContain('release download runtime-v2-2026.12.04.1 --repo owner/runtime')
    })

    it.skipIf(!canRun)('retains nothing for a commit without the config or with an empty one', () => {
      for (const config of [null, JSON.stringify({ retained: {} })]) {
        const r = runFetch(config, {})
        expect(r.status).toBe(0)
        expect(r.args).toBe('args=')
        expect(r.gh).toBe('')
      }
    })

    it.skipIf(!canRun)('fails on a missing release, a bad checksum, a site without its index and a mismatched tag', () => {
      const cfg = (tag: string) => JSON.stringify({ retained: { 2: tag } })
      expect(runFetch(cfg('runtime-v2-x'), {}).status).not.toBe(0)
      expect(runFetch(cfg('runtime-v2-x'), { 'runtime-v2-x': { corrupt: true } }).status).not.toBe(0)
      expect(runFetch(cfg('runtime-v2-x'), { 'runtime-v2-x': { noIndex: true } }).status).not.toBe(0)
      const wrong = runFetch(cfg('runtime-v1-x'), { 'runtime-v1-x': {} })
      expect(wrong.status).not.toBe(0)
      expect(wrong.gh).toBe('')
    })
  })

  for (const name of ['promote-production.yml', 'rollback-production.yml']) {
    it(`${name} neither checks out source nor installs dependencies`, () => {
      const body = read(name)
      // Line-scoped so prose in the header comments cannot trip it; the
      // workflow's own runtime guard scans the whole file with fragments.
      const offenders = body.split('\n').filter(line => {
        const code = line.replace(/#.*$/, '')
        return /uses:\s*actions\/(checkout|setup-node)/.test(code)
          || /npm (ci|install)\b/.test(code)
          || /(npm run build|vite build)/.test(code)
      })
      expect(offenders).toEqual([])
    })
  }

  it('serialises everything that writes production', () => {
    for (const name of ['promote-production.yml', 'rollback-production.yml']) {
      expect(read(name)).toMatch(/group:\s*production-deploy/)
    }
  })

  it('declares permissions in every workflow, never inheriting them', () => {
    // The repository default must be read/write, because a workflow's
    // `permissions:` block cannot exceed it — with the restricted default,
    // promote's `contents: write` was a 403 when it tried to create the
    // Release (run 31333467818). That default then applies to any workflow
    // that stays silent, so silence is how a build job quietly acquires a
    // token that can push tags and publish releases.
    for (const name of readdirSync(workflows).filter(n => /\.ya?ml$/.test(n))) {
      expect(read(name), `${name} must declare permissions`)
        .toMatch(/^permissions:/m)
    }
  })

  it('grants actions: read to every workflow that downloads a run artifact', () => {
    // The repository is private, so `gh run download` needs `actions: read`;
    // `contents: read` alone is a 403. build-beta.yml's beta-baseline step
    // (WP-1b) had only `contents: read`, discarded gh's stderr and reported
    // every failure as "expired" — so no beta deploy ever retained the
    // previous beta candidate. Each one dropped the entry and the hashed
    // assets a still-running desktop booted from, and a remote client pairing
    // with that desktop 404'd its locale catalog and rendered raw keys.
    let seen = 0
    for (const name of readdirSync(workflows).filter(n => /\.ya?ml$/.test(n))) {
      const body = read(name)
      const downloads = body.split('\n')
        .map(line => line.replace(/#.*$/, ''))
        .some(line => /gh run download\b/.test(line))
      if (!downloads) continue
      seen += 1
      const doc = parse(body) as { permissions?: Record<string, string> }
      expect(doc.permissions?.actions, `${name} runs \`gh run download\``)
        .toMatch(/^(read|write)$/)
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('never discards the error of the beta-baseline download', () => {
    // A swallowed stderr is how the 403 above passed for "expired" on every
    // deploy. The warning must carry what gh actually said.
    const betaStep = read('build-beta.yml')
      .split(/\n\s*- name: /)
      .find(step => step.startsWith('Fetch beta retention baseline'))
    expect(betaStep).toBeDefined()
    const downloadLines = betaStep!.split('\n')
      .filter(line => /gh run download\b/.test(line.replace(/#.*$/, '')))
    expect(downloadLines.length).toBeGreaterThan(0)
    // The command's continuation lines up to the `then` of its `if`.
    const command = betaStep!.slice(betaStep!.indexOf('gh run download'))
      .split(/;\s*then/)[0]
    expect(command).not.toMatch(/2>\s*\/dev\/null/)
    expect(betaStep).not.toMatch(/is gone\s*"?\s*\\?\s*"?\s*\(expired\)/)
  })

  const betaBaselineStep = () => {
    const step = read('build-beta.yml')
      .split(/\n\s*- name: /)
      .find(s => s.startsWith('Fetch beta retention baseline'))
    expect(step).toBeDefined()
    return step!
  }

  it('reads the beta run id from a candidate id whose sha git lengthened', () => {
    // Resolve identity mints the id with `git rev-parse --short=7`, which is
    // a MINIMUM — git prints 8+ digits when 7 are ambiguous. An exact {7}
    // made such an id read as "no candidate": warn, exit 0, and the previous
    // beta candidate's entry and assets were dropped from the next deploy.
    // The sed -E pattern is also a valid JS pattern, so run it directly.
    const m = /BRUN=.*sed -nE 's\/(.+?)\/\\1\/p'/.exec(betaBaselineStep())
    expect(m, 'BRUN sed expression').not.toBeNull()
    const re = new RegExp(m![1])
    const runId = (id: string) => re.exec(id)?.[1] ?? ''
    expect(runId('candidate-v1-be4f115-18429376123')).toBe('18429376123')
    expect(runId('candidate-v1-be4f1150-18429376123')).toBe('18429376123')
    expect(runId(`candidate-v12-${'a'.repeat(40)}-7`)).toBe('7')
    expect(runId('candidate-v1-be4f11-18429376123')).toBe('')
    expect(runId('candidate-v1-be4f115-local')).toBe('')
  })

  it('degrades, not fails, when the beta candidate artifact will not unpack', () => {
    // The step runs under `set -e`, so any unzip outside an `if` condition
    // turns a corrupt or runtime.zip-less artifact into a failed build —
    // when it only means one baseline fewer. A partial extraction must also
    // go, or the pack step's `[ -d beta-baseline/site ]` passes half a tree.
    const code = betaBaselineStep().split('\n').map(l => l.replace(/#.*$/, ''))
    const unzips = code.filter(l => /\bunzip\b/.test(l))
    expect(unzips.length).toBeGreaterThan(0)
    for (const line of unzips) expect(line).toMatch(/^\s*if\b/)
    expect(code.join('\n')).toMatch(/rm -rf beta-baseline\b/)
    expect(code.join('\n')).toMatch(/::warning::could not unpack the beta candidate/)
  })

  it('uses only action majors whose runtime is Node 24', () => {
    // GitHub deprecated the Node 20 action runtime and currently force-runs
    // those actions on Node 24; when that forcing is withdrawn, a v4 action
    // stops working — and the workflow it lands in is the one that builds and
    // ships the runtime. The floor per action is the FIRST major that actually
    // runs on Node 24, which is not always the first that mentions it:
    // upload-artifact v5 shipped "preliminary support" while still defaulting
    // to Node 20, so v6 is its real floor.
    const floor: Record<string, number> = {
      'actions/checkout': 5,
      'actions/setup-node': 5,
      'actions/upload-artifact': 6,
      'actions/download-artifact': 7,
    }
    let seen = 0
    for (const name of readdirSync(workflows).filter(n => /\.ya?ml$/.test(n))) {
      for (const line of read(name).split('\n')) {
        const m = /^\s*-?\s*uses:\s*([\w.-]+\/[\w.-]+)@v(\d+)/.exec(
          line.replace(/#.*$/, ''))
        if (!m) continue
        seen += 1
        const [, action, major] = m
        // An unlisted action fails rather than passing unchecked — adding one
        // means deciding which of its majors is Node 24, which is the whole
        // point of this test.
        expect(floor[action], `${name}: unreviewed action ${action}`)
          .toBeDefined()
        expect(Number(major), `${name}: ${action}@v${major} predates Node 24`)
          .toBeGreaterThanOrEqual(floor[action])
      }
    }
    // A regex that silently matched nothing would make this test green for the
    // wrong reason — including on the day someone reformats a `uses:` line.
    expect(seen).toBeGreaterThan(0)
  })

  it('pins one wrangler version everywhere it deploys', () => {
    const pins = new Set<string>()
    for (const name of ['build-beta.yml', 'deploy-staging.yml', 'promote-production.yml', 'rollback-production.yml']) {
      for (const match of read(name).matchAll(/wrangler@([\d.]+)/g)) {
        pins.add(match[1])
      }
    }
    // A floating version would mean the deploy tool differs between the beta
    // upload and the production upload of the same artifact.
    expect([...pins]).toHaveLength(1)
  })

  it('deploys beta under the beta worker name and production under the config default', () => {
    // Production takes its worker name from the wrangler.toml sealed inside
    // the artifact, so the promoted config is the one that was soaked. Beta
    // overrides on the command line for exactly that reason.
    // Scoped to the wrangler invocation: `gh run download --name candidate`
    // is a different flag on a different tool.
    const wranglerCall = (name: string) =>
      read(name)
        .split('\n')
        .map(line => line.replace(/#.*$/, ''))
        .join('\n')
        .split(/wrangler@[\d.]+/)
        .slice(1)
        .join('\n')
    expect(wranglerCall('build-beta.yml')).toMatch(/--name velloc-runtime-beta/)
    expect(wranglerCall('promote-production.yml')).not.toMatch(/--name/)
    expect(wranglerCall('rollback-production.yml')).not.toMatch(/--name/)
  })

  it('stages a stored candidate on the staging or preview worker and nowhere else', () => {
    // Security: staging deploys an already-gated candidate to its own worker.
    // It builds nothing, never names the beta or production worker, never
    // retires a candidate, and admits only a successful build-beta.yml run.
    const code = read('deploy-staging.yml').split('\n').map(line => line.replace(/#.*$/, '')).join('\n')
    const deploys = [...code.matchAll(/\bdeploy --config[^\n]*/g)].map(m => m[0])
    expect(deploys).toHaveLength(1)
    expect(deploys[0]).toMatch(/--name "velloc-runtime-\$SITE"$/)
    expect(code).toMatch(/case "\$SITE" in\s+staging\|preview\) ;;\s+\*\)[^\n]*exit 1/)
    expect(code).not.toMatch(/velloc-runtime-beta|beta\.velloc\.app|app\.velloc\.app|gh run delete|actions:\s*write/)
    expect(code).toMatch(/\.github\/workflows\/build-beta\.yml/)
    expect(code).toMatch(/conclusion|CONCLUSION/)
    const doc = parse(read('deploy-staging.yml')) as {
      concurrency: {group: string}, on: {workflow_dispatch: {inputs: object}}, jobs: {stage: {env: {SITE: string}}}
    }
    expect(doc.concurrency.group).toBe("${{ inputs.site || 'staging' }}-deploy")
    // By hand it can only stage; preview.yml alone names the other site.
    expect(Object.keys(doc.on.workflow_dispatch.inputs)).toEqual(['candidate_run'])
    expect(doc.jobs.stage.env.SITE).toBe("${{ inputs.site || 'staging' }}")
  })

  describe('each build of main gets a fixed address for its e2e', () => {
    const raw = read('e2e-address.yml')
    const code = raw.split('\n').map(line => line.replace(/#.*$/, '')).join('\n')
    const steps = parse(raw).jobs.address.steps as { name?: string; run?: string; if?: string }[]
    const named = (name: string) => steps.find(s => s.name === name)!
    const tell = parse(raw).jobs.tell.steps[0] as { run: string; env: Record<string, string> }

    it('touches the e2e worker only, with a successful build, in this repository only', () => {
      expect(parse(raw).jobs.address.env.WORKER).toBe('velloc-runtime-e2e')
      const calls = [...code.matchAll(/"\$WRANGLER_PKG" (?:versions upload|deploy) [^\n]*/g)].map(m => m[0])
      expect(calls).toHaveLength(2)
      for (const call of calls) expect(call).toContain('--name "$WORKER"')
      expect(code).not.toMatch(/velloc-runtime-(beta|staging|preview)|velloc\.app|gh run delete/)
      expect(named('Check the candidate run').run).toContain("'.github/workflows/build-beta.yml completed success'")
      expect(parse(raw).jobs.address.if).toBe("${{ github.repository == 'VellocLabs/velloc-runtime' }}")
    })

    it('never shows the account\'s workers.dev name', () => {
      // Security: the log and the commit status are public, the name is not.
      const upload = named('Upload').run!
      const check = named('Check the candidate run').run!
      expect(check.indexOf('::add-mask::$SUB')).toBeGreaterThan(0)
      expect(check.indexOf('::add-mask::$SUB')).toBeLessThan(check.indexOf('GITHUB_ENV'))
      expect(check).not.toMatch(/echo "[^\n:]*\$SUB[^\n]*"\s*(\||$)/m)
      expect(upload.match(/> "\$RUNNER_TEMP\/\w+\.txt" 2>&1/g)).toHaveLength(2)
      expect(upload).not.toMatch(/cat .*\.txt|tail .*\.txt/)
      expect(tell.run).not.toMatch(/ADDRESS|SUB|workers\.dev/)
      expect(read('preview.yml')).not.toMatch(/workers\.dev/)
    })

    it('tells the commit the result whatever step failed, a timeout too', () => {
      const { jobs } = parse(raw)
      expect(steps.at(-1)!.name).toBe('Wait until every file loads')
      expect(jobs.tell).toMatchObject({ needs: 'address', if: "${{ always() && needs.address.result != 'skipped' }}", permissions: { statuses: 'write' } })
      expect(tell.env.STATE).toBe("${{ needs.address.result == 'success' && 'success' || 'failure' }}")
      // Known before any step ran.
      expect(tell.env.COMMIT).toBe('${{ inputs.commit }}')
      expect(tell.run).toContain('context=e2e-address')
    })

    it('leaves a working address to the build it has', () => {
      expect(parse(raw).concurrency.group).toBe('e2e-address-${{ inputs.commit }}')
      const [check, ...rest] = steps
      expect(check.run).toContain('has=true')
      for (const s of rest) expect(s.if).toBe('${{ !steps.check.outputs.has }}')
      if (spawnSync('bash', ['-c', 'command -v jq']).status !== 0) return
      const say = (env: Record<string, string>, opts: { has?: boolean; reads?: boolean; posts?: number } = {}) => {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-address-tell-'))
        const fake = (name: string, body: string) => writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
        fake('sleep', 'exit 0')
        fake('gh', [
          'if [ "$2" = -X ]; then echo "$*" >> "$FAKE_DIR/sent"; [ "$(wc -l < "$FAKE_DIR/sent")" -gt "$FAKE_REFUSED" ]; exit; fi',
          opts.reads === false ? 'exit 1' : `echo ${opts.has ? 1 : 0}`,
        ].join('\n'))
        const ran = spawnSync('bash', ['-c', tell.run], { encoding: 'utf8', env: {
          ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, FAKE_DIR: dir, FAKE_REFUSED: String(opts.posts ?? 0),
          GITHUB_REPOSITORY: 'o/r', GITHUB_SERVER_URL: 'https://g', GITHUB_RUN_ID: '1', GITHUB_STEP_SUMMARY: join(dir, 'summary'),
          COMMIT: 'a'.repeat(40), ID: 'candidate-v3-aaaaaaa-12', STATE: 'success', REFUSED: '', GONE: '', ...env,
        } })
        const sent = existsSync(join(dir, 'sent')) ? readFileSync(join(dir, 'sent'), 'utf8').trim().split('\n') : []
        rmSync(dir, { recursive: true, force: true })
        return { status: ran.status, states: sent.map(l => /state=(\w+)/.exec(l)?.[1]) }
      }
      expect(say({})).toEqual({ status: 0, states: ['success'] })
      expect(say({ STATE: 'failure', ID: '' })).toEqual({ status: 0, states: ['failure'] })
      expect(say({ STATE: 'failure' }, { has: true })).toEqual({ status: 0, states: [] })
      // One that no longer serves its build is replaced, whatever came of it.
      expect(say({ STATE: 'failure', GONE: 'true' }, { has: true })).toEqual({ status: 0, states: ['failure'] })
      expect(say({ STATE: 'failure', REFUSED: 'true' })).toEqual({ status: 1, states: [] })
      // GitHub not answering does not leave the commit without a word.
      expect(say({}, { reads: false, posts: 2 })).toEqual({ status: 0, states: ['success', 'success', 'success'] })
    })

    it('is asked for by each preview, which does not depend on it', () => {
      const { jobs } = parse(read('preview.yml'))
      expect(jobs.address.needs).toBe('build')
      expect(jobs.address.steps[0].run).toContain('/actions/workflows/e2e-address.yml/dispatches')
      expect(Object.keys(parse(raw).on.workflow_dispatch.inputs).sort()).toEqual(['candidate_run', 'commit'])
      for (const name of ['candidate_run', 'commit']) expect(jobs.address.steps[0].run).toContain(`inputs[${name}]=`)
      expect(jobs.deploy.needs).toBe('build')
    })

    it('is where release-e2e loads a pinned runtime from, without naming the host', () => {
      const { runtime, e2e, plan } = parse(read('release-e2e.yml')).jobs
      const step = runtime.steps[0]
      expect(step.id).toBe('address')
      expect(step.if).toBe('${{ needs.plan.outputs.fixed }}')
      expect(plan.outputs.fixed).toBe('${{ steps.fixed.outputs.can }}')
      expect(step.run).not.toMatch(/echo[^\n]*HOST[^\n]*\$HOST/)
      const canRun = spawnSync('bash', ['-c', 'command -v jq']).status === 0
      if (!canRun) return
      const sha = 'a'.repeat(40)
      const id = 'candidate-v3-aaaaaaa-12'
      const take = (opts: { host?: string; status?: string; serves?: string; part?: string; attempt?: string; unread?: boolean }) => {
        const dir = mkdtempSync(join(tmpdir(), 'release-e2e-address-'))
        const fake = (name: string, body: string) => writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
        fake('gh', opts.unread ? 'exit 1' : 'printf "%s" "$FAKE_STATUS" | jq -r "$4"')
        fake('sleep', 'exit 0')
        fake('curl', 'echo "$*" >> "$FAKE_DIR/asked"; printf "%s" "$FAKE_INFO"')
        writeFileSync(join(dir, 'out'), '')
        const ran = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: {
          ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, FAKE_DIR: dir, GITHUB_OUTPUT: join(dir, 'out'),
          HOST: opts.host ?? 'w.private.workers.dev', SHA: sha, V: '3', SOURCE_REPO: 'o/r',
          PART: opts.part ?? '', ATTEMPT: opts.attempt ?? '1',
          FAKE_STATUS: JSON.stringify({ statuses: [{ context: 'e2e-address', state: opts.status ?? 'success', description: id }] }),
          FAKE_INFO: JSON.stringify({ sourceCommit: opts.serves ?? sha, candidateId: id }),
        } })
        const result = { out: readFileSync(join(dir, 'out'), 'utf8').trim(), status: ran.status,
          asked: existsSync(join(dir, 'asked')) ? readFileSync(join(dir, 'asked'), 'utf8') : '' }
        expect((ran.stdout + ran.stderr).replace('::add-mask::private\n', '')).not.toContain('private')
        rmSync(dir, { recursive: true, force: true })
        return result
      }
      expect(take({})).toMatchObject({ status: 0, out: `candidate=${id}` })
      expect(take({}).asked).toContain('https://r-aaaaaaaa-w.private.workers.dev/runtime/v3/build-info.json')
      expect(take({ host: '' })).toEqual({ status: 0, out: '', asked: '' })
      expect(take({ status: 'failure' })).toEqual({ status: 0, out: '', asked: '' })
      expect(take({ serves: 'b'.repeat(40) })).toMatchObject({ status: 0, out: '' })
      expect(take({ unread: true })).toMatchObject({ status: 0, out: '' })
      // A part in doubt fails once, for the ring to run it again.
      for (const doubt of [{ unread: true }, { serves: 'b'.repeat(40) }]) {
        expect(take({ ...doubt, part: '1-5' })).toMatchObject({ status: 1, out: '' })
        expect(take({ ...doubt, part: '1-5', attempt: '2' })).toMatchObject({ status: 0, out: '' })
      }
      expect(take({ part: '1-5', status: 'failure' })).toMatchObject({ status: 0, out: '' })
      // With an address nothing is built, uploaded or downloaded.
      for (const s of runtime.steps.slice(1)) expect(s.if).toMatch(/!steps\.address\.outputs\.candidate|found == 'false'/)
      expect(e2e.steps.find((s: { with?: { name?: string } }) => s.with?.name === 'runtime-site').if)
        .toContain('!needs.runtime.outputs.address')
    })
  })

  it('previews each merge from a build that deploys nothing, in this repository only', () => {
    const doc = parse(read('preview.yml')) as {
      on: {push: {branches: string[]}}
      concurrency: {group: string, 'cancel-in-progress': boolean}
      jobs: {
        build: {if: string, steps: {run: string}[]}
        deploy: {uses: string, needs: string, with: Record<string, string>}
      }
    }
    expect(doc.on.push.branches).toEqual(['main'])
    expect(doc.concurrency).toEqual({group: 'preview', 'cancel-in-progress': false})
    expect(doc.jobs.build.if).toContain("github.repository == 'VellocLabs/velloc-runtime'")
    expect(doc.jobs.build.steps[0].run).toContain('build_only: "true"')
    expect(doc.jobs.deploy.uses).toBe('./.github/workflows/deploy-staging.yml')
    expect(doc.jobs.deploy.needs).toBe('build')
    expect(doc.jobs.deploy.with).toEqual({candidate_run: '${{ needs.build.outputs.run }}', site: 'preview'})
  })

  describe('e2e-of-main runs the scheduler of the suite', () => {
    const doc = () => parse(read('e2e-of-main.yml')) as {
      on: Record<string, unknown>
      concurrency: Record<string, unknown>
      permissions: Record<string, string>
      jobs: {start: {if: string, 'timeout-minutes': number, env: Record<string, string>,
        steps: {name?: string, uses?: string, run?: string, with?: Record<string, unknown>, env?: Record<string, string>}[]}}
    }
    const has = (cmd: string) => spawnSync('bash', ['-c', `[ "$MAIN_PROBE" = 1 ] && command -v ${cmd}`], {
      env: { ...process.env, MAIN_PROBE: '1' },
    }).status === 0

    it('leaves the home repository alone unless its variable asks', () => {
      expect(doc().jobs.start.if).toBe(
        "${{ github.repository != 'VellocLabs/velloc-runtime' || vars.E2E_OF_MAIN == 'on' }}")
    })

    it('has one scheduler at a time, which may outlive its 5 hours but not be cut by GitHub at 6', () => {
      expect(doc().concurrency).toEqual({ group: 'e2e-of-main', 'cancel-in-progress': false })
      expect(doc().permissions).toEqual({ contents: 'read', actions: 'write' })
      const minutes = doc().jobs.start['timeout-minutes']
      expect(minutes).toBeGreaterThan(320)
      expect(minutes).toBeLessThan(360)
    })

    it('gives the scheduler what it needs: the suite with its key kept, the reports\' key and the bell', () => {
      const steps = doc().jobs.start.steps
      expect(steps.find(s => s.with?.path === 'suite')!.with!['persist-credentials']).toBe(true)
      const round = steps.at(-1)!
      expect(round.run).toBe('node scripts/ring.ts')
      expect(Object.keys(round.env!).sort()).toEqual(['BELL_REPO', 'E2E_BELL_TOKEN', 'VELLOC_E2E_REPORT_KEY'])
      expect(doc().jobs.start.env.GH_TOKEN).toBe('${{ github.token }}')
    })

    it('is started by the end of every Release e2e run where it runs, without touching that run\'s verdict', () => {
      const release = parse(read('release-e2e.yml'))
      const next = release.jobs.next
      expect([...next.needs].sort()).toEqual(Object.keys(release.jobs).filter(j => j !== 'next').sort())
      expect(next.if).toBe(doc().jobs.start.if.replace('${{ ', '${{ always() && (').replace(' }}', ') }}'))
      expect(next.permissions).toEqual({ actions: 'write' })
      expect(next.steps).toHaveLength(1)
      expect(next.steps[0]['continue-on-error']).toBe(true)
      expect(next.steps[0].run).toContain('/actions/workflows/e2e-of-main.yml/dispatches')
      // A dispatch with an input the other file does not declare is refused.
      expect(next.steps[0].run).not.toContain('inputs[')
      // GitHub starts no workflow_run for a run that GITHUB_TOKEN dispatched.
      expect(doc().on).not.toHaveProperty('workflow_run')
    })

    it('is started for every merge once its address is decided, with a token of its own and none of this repository', () => {
      const own = parse(read('e2e-start.yml'))
      // A push alone has nothing to test yet.
      expect(Object.keys(own.on).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
      const address = parse(read('e2e-address.yml'))
      expect(address.jobs['start-e2e']).toMatchObject({
        needs: ['address', 'tell'], uses: './.github/workflows/e2e-start.yml', permissions: { actions: 'write' },
        // A failed address does not keep the commit from being tested.
        if: "${{ always() && needs.address.result != 'skipped' }}",
      })
      expect(own.permissions).toEqual({})
      const { start, ubuntu } = own.jobs
      expect(start).not.toHaveProperty('permissions')
      // Windows goes first, and a failed start of the tests on Ubuntu fails no caller.
      expect(ubuntu).toMatchObject({
        needs: 'start', if: "${{ always() && needs.start.result != 'skipped' }}", 'continue-on-error': true, permissions: { actions: 'write' },
      })
      expect(ubuntu.steps[0].env).toEqual({ GH_TOKEN: '${{ github.token }}' })
      expect(ubuntu.steps[0].run).toContain('/actions/workflows/ubuntu-e2e-start.yml/dispatches')
      expect(start.if).toBe("${{ github.repository == 'VellocLabs/velloc-runtime' && github.ref == 'refs/heads/main' }}")
      const tell = (token: string, code = 0) => {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-start-'))
        writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash\necho "$*" >> "${dir}/sent"\nexit ${code}\n`, { mode: 0o755 })
        writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\n', { mode: 0o755 })
        const res = spawnSync('bash', ['-c', start.steps[0].run], {
          encoding: 'utf8', env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, GH_TOKEN: token, E2E_REPO: 'o/fork' },
        })
        const sent = existsSync(join(dir, 'sent')) ? readFileSync(join(dir, 'sent'), 'utf8').trim() : ''
        rmSync(dir, { recursive: true, force: true })
        return { status: res.status, sent }
      }
      if (has('bash')) {
        expect(tell('')).toEqual({ status: 0, sent: '' })
        const call = 'api -X POST repos/o/fork/actions/workflows/e2e-of-main.yml/dispatches -f ref=main'
        expect(tell('t')).toEqual({ status: 0, sent: call })
        expect(tell('t', 1)).toEqual({ status: 1, sent: Array(4).fill(call).join('\n') })
      }
    })

    it('is followed by another one when it dies, later each time, but not when someone cancels it', () => {
      const round = doc().jobs.start.steps.at(-1) as { 'timeout-minutes'?: number }
      // The step's limit fails the job; the job's own would end it as cancelled.
      expect(round['timeout-minutes']).toBeGreaterThan(320)
      expect(round['timeout-minutes']).toBeLessThan(doc().jobs.start['timeout-minutes'])
      const { again } = parse(read('e2e-of-main.yml')).jobs
      expect(again.if).toBe("${{ !cancelled() && needs.start.result == 'failure' }}")
      if (!has('bash') || !has('jq')) return
      const go = (ended: string[], waiting = false, refusals = 0) => {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-again-'))
        const fake = (name: string, body: string) => writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
        const runs = ended.map((conclusion, i) => ({ id: 100 - i, conclusion }))
        for (const c of ['success', 'failure']) writeFileSync(join(dir, c), JSON.stringify({ workflow_runs: runs.filter(r => r.conclusion === c) }))
        writeFileSync(join(dir, 'now'), JSON.stringify({ workflow_runs: [{ status: 'in_progress' }, ...(waiting ? [{ status: 'pending' }] : [])] }))
        fake('sleep', 'echo "$1" >> "$FAKE/slept"')
        fake('gh', [
          'case "$*" in',
          '*dispatches*) echo x >> "$FAKE/sent"; [ "$(wc -l < "$FAKE/sent")" -gt "$REFUSALS" ] ;;',
          '*status=success*) jq -r "$4" "$FAKE/success" ;;',
          '*status=failure*) jq -r "$4" "$FAKE/failure" ;;',
          '*) jq -r "$4" "$FAKE/now" ;;',
          'esac',
        ].join('\n'))
        const res = spawnSync('bash', ['-c', again.steps[0].run], { encoding: 'utf8', env: {
          ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, FAKE: dir, REFUSALS: String(refusals),
          GITHUB_REPOSITORY: 'o/r', GITHUB_REF_NAME: 'main',
        } })
        const lines = (f: string) => existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim().split('\n').length : 0
        const out = { status: res.status, slept: lines('slept'), sent: lines('sent') }
        rmSync(dir, { recursive: true, force: true })
        return out
      }
      expect(go(['success', 'failure'])).toEqual({ status: 0, slept: 2, sent: 1 })
      expect(go(['failure', 'success', 'failure'])).toEqual({ status: 0, slept: 10, sent: 1 })
      expect(go(['failure', 'failure', 'failure'])).toEqual({ status: 0, slept: 40, sent: 1 })
      expect(go(['success'], true)).toEqual({ status: 0, slept: 0, sent: 0 })
      expect(go(['success'], false, 2)).toEqual({ status: 0, slept: 4, sent: 3 })
    })
  })
})

/**
 * Immutable build entry (F-24): `/v<N>/b/<buildKey>/` holds byte-identical index.html + assets-manifest.json so a
 * remote client can name a build by URL. Pins the key derivation, byte identity, inheritance and the recursive
 * retainBaselineAssets; the collision guard (process.exit) is asserted via a child process.
 */
describe('build key derivation (TS and stage-side twins agree)', () => {
  // The page reads its own nexus-build-time meta and derives a key with the TS
  // function; stage_deploy.mjs reads the same meta and derives the key with the
  // .mjs function. If they ever disagree, the entry the page points at is not
  // the one that was staged. Pin them equal over a shared input set.
  const inputs = [
    '2026-09-17T10:30:00.000Z',
    '2026-09-08T03:38:46.000Z',
    '2026-01-01T00:00:00.000Z',
    '',
    'garbage',
    '2026-09-17T10:30:00Z',
  ]

  it('produces byte-identical keys across the TS and .mjs implementations', () => {
    for (const iso of inputs) {
      expect(buildKeyMjs(iso), `mjs(${JSON.stringify(iso)})`).toBe(buildKeyTs(iso))
    }
  })

  it('reads the key out of a staged index.html meta tag', () => {
    const html = `<!doctype html><head><meta name="${BUILD_TIME_META_NAME}" content="2026-09-08T03:38:46.000Z"></head>`
    expect(readBuildKeyFromIndexHtml(html)).toBe('20260908T033846000Z')
  })

  it('the meta-name literal the .mjs greps for matches BUILD_TIME_META_NAME', () => {
    // The .mjs cannot import the TS constant (plain Node during staging), so it
    // greps the literal. If the constant is ever renamed, the grep silently
    // stops matching and every stage fails with "no valid meta" — this pins the
    // literal so the rename is caught here, not in CI.
    const html = `<meta name="${BUILD_TIME_META_NAME}" content="2026-01-01T00:00:00.000Z">`
    expect(readBuildKeyFromIndexHtml(html)).toBe('20260101T000000000Z')
  })
})

// A build key is a fixed-shape transform of a millisecond ISO timestamp; these
// two helpers convert between them so fixtures stay readable.
const keyFromIso = (iso: string) => iso.replace(/[-:.]/g, '')
const isoFromKey = (key: string) =>
  `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}T` +
  `${key.slice(9, 11)}:${key.slice(11, 13)}:${key.slice(13, 15)}.${key.slice(15, 18)}Z`

describe('stageBuildEntry', () => {
  const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

  // Stage a minimal v<N>/ tree whose index.html carries the given key's meta.
  const stageTree = (key: string) => {
    const dir = join(tmp, `stage-${key}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.html'),
      `<!doctype html><meta name="${BUILD_TIME_META_NAME}" content="${isoFromKey(key)}">`)
    writeFileSync(join(dir, 'mobile.html'), '<!doctype html><div id="app"></div>')
    writeFileSync(join(dir, 'assets-manifest.json'), '{"buildId":"x","assets":[]}\n')
    return dir
  }

  it('stages byte-identical index.html, mobile.html and manifest under b/<key>/', () => {
    const key = keyFromIso('2026-09-08T03:38:46.000Z')
    const dir = stageTree(key)
    const result = stageBuildEntry(dir)
    expect(result.key).toBe(key)
    // entryPath is built from the staged dir's basename — the dir staged above.
    expect(result.entryPath).toBe(`/${dir.split(/[\\/]/).pop()}/b/${key}/`)
    for (const name of ['index.html', 'mobile.html', 'assets-manifest.json']) {
      const a = readFileSync(join(dir, name))
      const b = readFileSync(join(dir, 'b', key, name))
      expect(sha256(b), name).toBe(sha256(a))
    }
  })
})

describe('retainBaselineEntries', () => {
  // Write an entry under `<root>/v<N>/b/<key>/`.
  const writeEntry = (versionedRoot: string, key: string, body: string) => {
    const dir = join(versionedRoot, 'b', key)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.html'), body)
    writeFileSync(join(dir, 'assets-manifest.json'), '{}')
  }

  it('inherits baseline entries the fresh build does not have', () => {
    const baselineRoot = join(tmp, 'rb-base')          // .../site
    const baselineV = join(baselineRoot, 'v1')
    const stagedV = join(tmp, 'rb-staged', 'v1')
    mkdirSync(baselineV, { recursive: true })
    mkdirSync(stagedV, { recursive: true })
    writeEntry(baselineV, 'K1', 'baseline-one')        // baseline has K1
    writeEntry(stagedV, 'K2', 'fresh-two')             // fresh build has K2

    const inherited = retainBaselineEntries(baselineRoot, 'v1', stagedV)
    expect(inherited).toBe(1)
    expect(readFileSync(join(stagedV, 'b', 'K1', 'index.html'), 'utf8')).toBe('baseline-one')
    expect(readFileSync(join(stagedV, 'b', 'K2', 'index.html'), 'utf8')).toBe('fresh-two')
  })

  it('returns 0 with no baseline and with a baseline that has no entries', () => {
    const stagedV = join(tmp, 'rb-empty', 'v1')
    mkdirSync(stagedV, { recursive: true })
    expect(retainBaselineEntries(null, 'v1', stagedV)).toBe(0)
    const baselineRoot = join(tmp, 'rb-emptybase')
    mkdirSync(join(baselineRoot, 'v1'), { recursive: true })
    expect(retainBaselineEntries(baselineRoot, 'v1', stagedV)).toBe(0)
  })

  it('treats a re-staged key with identical bytes as already present (no double count)', () => {
    // A rebuild of the SAME commit re-stages the SAME key. The baseline already
    // carries it with identical bytes — it must be skipped, not inherited anew.
    const baselineRoot = join(tmp, 'rb-same-base')
    const baselineV = join(baselineRoot, 'v1')
    const stagedV = join(tmp, 'rb-same-staged', 'v1')
    mkdirSync(baselineV, { recursive: true })
    mkdirSync(stagedV, { recursive: true })
    writeEntry(baselineV, 'K1', 'same-bytes')
    writeEntry(stagedV, 'K1', 'same-bytes')
    expect(retainBaselineEntries(baselineRoot, 'v1', stagedV)).toBe(0)
  })

  it('fails a same-key/different-bytes entry and names the rebuild as the likely cause', () => {
    // The key is the commit's build time, so the usual way to reach this is
    // rebuilding an already-deployed commit with non-reproducible output —
    // not two commits colliding. The old message only named the collision
    // and told the operator to amend a commit that was never the problem.
    const baselineRoot = join(tmp, 'rb-diff-base')
    const baselineV = join(baselineRoot, 'v1')
    const stagedV = join(tmp, 'rb-diff-staged', 'v1')
    mkdirSync(baselineV, { recursive: true })
    mkdirSync(stagedV, { recursive: true })
    writeEntry(baselineV, 'K1', 'deployed-bytes')
    writeEntry(stagedV, 'K1', 'rebuilt-bytes')
    const errors: string[] = []
    const err = vi.spyOn(console, 'error').mockImplementation((m: string) => { errors.push(m) })
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`)
    }) as never)
    try {
      expect(() => retainBaselineEntries(baselineRoot, 'v1', stagedV)).toThrow('exit 1')
    } finally {
      exit.mockRestore()
      err.mockRestore()
    }
    const message = errors.join('\n')
    expect(message).toMatch(/build-key collision on "K1"/)
    expect(message).toMatch(/REBUILD of an already-deployed commit/)
    expect(message).toMatch(/redeploy the candidate already built from that commit/)
    // The fresh entry is left as staged — never overwritten by the baseline.
    expect(readFileSync(join(stagedV, 'b', 'K1', 'index.html'), 'utf8')).toBe('rebuilt-bytes')
  })
})

describe('retainBaselineAssets — recursive to file level (locale hole)', () => {
  // Regression pin for the pre-recursion bug: it iterated TOP-level entries and
  // skipped any directory the fresh build also emitted, so assets/locales/ was
  // skipped whole and old locale catalogs were never retained. The recursive
  // walk must carry old locale files forward alongside the new ones.
  it('retains old locale catalogs under a directory the fresh build also emits', () => {
    const base = join(tmp, 'loc-baseline', 'assets')
    const staged = join(tmp, 'loc-staged', 'assets')
    mkdirSync(join(base, 'locales'), { recursive: true })
    mkdirSync(join(staged, 'locales'), { recursive: true })
    writeFileSync(join(base, 'locales', 'zh-OLD.json'), '{"old":true}')
    writeFileSync(join(base, 'locales', 'en-OLD.json'), '{"old":true}')
    writeFileSync(join(staged, 'locales', 'zh-NEW.json'), '{"new":true}')
    // A top-level file the fresh build dropped.
    writeFileSync(join(base, 'chunk-OLD.js'), 'old')

    const retained = retainBaselineAssets(base, staged)
    expect(retained).toBe(3) // zh-OLD + en-OLD + chunk-OLD
    expect(readFileSync(join(staged, 'locales', 'zh-OLD.json'), 'utf8')).toBe('{"old":true}')
    expect(readFileSync(join(staged, 'locales', 'en-OLD.json'), 'utf8')).toBe('{"old":true}')
    expect(readFileSync(join(staged, 'locales', 'zh-NEW.json'), 'utf8')).toBe('{"new":true}')
    expect(readFileSync(join(staged, 'chunk-OLD.js'), 'utf8')).toBe('old')
  })

  it('still carries a whole directory the fresh build never emitted', () => {
    // Top-level behaviour must not regress: a baseline-only directory is copied
    // intact, and its files are counted.
    const base = join(tmp, 'dir-baseline', 'assets')
    const staged = join(tmp, 'dir-staged', 'assets')
    mkdirSync(join(base, 'gone'), { recursive: true })
    mkdirSync(staged, { recursive: true })
    writeFileSync(join(base, 'gone', 'a.js'), 'a')
    writeFileSync(join(base, 'gone', 'b.js'), 'b')
    expect(retainBaselineAssets(base, staged)).toBe(2)
    expect(readFileSync(join(staged, 'gone', 'a.js'), 'utf8')).toBe('a')
  })
})

/**
 * WP-1b — beta's retention baseline is a UNION of the production release and
 * the previous beta candidate, so an entry/asset that only ever shipped on
 * beta survives the next beta deploy. parseArgs must accumulate a repeated
 * --baseline into a list (it used to overwrite, latter-wins), and the stage
 * side must retain the union across baselines.
 */
describe('parseArgs accumulates repeated flags (WP-1b)', () => {
  it('collects a repeated flag into an array, preserving order', () => {
    expect(parseArgs(['--baseline', 'a', '--baseline', 'b']).baseline)
      .toEqual(['a', 'b'])
  })

  it('keeps a flag given once a scalar, so single-value readers are unchanged', () => {
    const out = parseArgs(['--baseline', 'only', '--out', 'dest'])
    expect(out.baseline).toBe('only')
    expect(out.out).toBe('dest')
  })

  it('still treats a valueless flag as true', () => {
    expect(parseArgs(['--verbose', '--baseline', 'x']))
      .toEqual({ verbose: true, baseline: 'x' })
  })
})

describe('retention union across multiple baselines (WP-1b)', () => {
  const asset = (root: string, rel: string, body: string) => {
    const p = join(root, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, body)
  }
  const entry = (versionedRoot: string, key: string, body: string) => {
    asset(versionedRoot, join('b', key, 'index.html'), body)
    asset(versionedRoot, join('b', key, 'assets-manifest.json'), '{}')
  }

  it('retains assets and entries that are unique to EITHER baseline', () => {
    // Baseline A (production) has asset a + entry KA; baseline B (a beta-only
    // candidate) has asset b + entry KB. The fresh build has neither. The union
    // must carry all four forward — that is the whole point of WP-1b.
    const baseA = join(tmp, 'union-a')
    const baseB = join(tmp, 'union-b')
    const stagedV = join(tmp, 'union-staged', 'v1')
    mkdirSync(stagedV, { recursive: true })
    asset(baseA, join('v1', 'assets', 'a.js'), 'a')
    entry(join(baseA, 'v1'), 'KA', 'entry-a')
    asset(baseB, join('v1', 'assets', 'b.js'), 'b')
    entry(join(baseB, 'v1'), 'KB', 'entry-b')

    // Mirror stage_deploy's per-baseline loop: assets then entries, each root.
    let retained = 0
    let retainedEntries = 0
    for (const root of [baseA, baseB]) {
      retained += retainBaselineAssets(join(root, 'v1', 'assets'), join(stagedV, 'assets'))
      retainedEntries += retainBaselineEntries(root, 'v1', stagedV)
    }

    expect(retained).toBe(2) // a.js + b.js
    expect(retainedEntries).toBe(2) // KA + KB
    expect(readFileSync(join(stagedV, 'assets', 'a.js'), 'utf8')).toBe('a')
    expect(readFileSync(join(stagedV, 'assets', 'b.js'), 'utf8')).toBe('b')
    expect(readFileSync(join(stagedV, 'b', 'KA', 'index.html'), 'utf8')).toBe('entry-a')
    expect(readFileSync(join(stagedV, 'b', 'KB', 'index.html'), 'utf8')).toBe('entry-b')
  })
})

describe('missingManifestAssets', () => {
  it('names a listed url with no file under the staged directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'manifest-assets-'))
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'assets', 'kept-AAAAAAAA.js'), 'x')
    const manifest = { assets: [
      { url: 'assets/kept-AAAAAAAA.js', size: 1, type: 'js' },
      { url: 'assets/dropped-BBBBBBBB.js', size: 1, type: 'js' },
    ] }
    expect(missingManifestAssets(manifest, dir)).toEqual(['assets/dropped-BBBBBBBB.js'])
    rmSync(dir, { recursive: true, force: true })
  })

  it('is empty for a manifest with no assets', () => {
    expect(missingManifestAssets({ assets: [] }, tmpdir())).toEqual([])
  })
})
