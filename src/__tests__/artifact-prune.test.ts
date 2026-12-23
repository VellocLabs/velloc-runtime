import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// @ts-expect-error — plain .mjs build script, no types
import { DEFAULT_RATIO, betaDeployedRunIds, directoryBytes, pendingPromoteRunIds, planKeepOnly, planPrune, planRetain, recentRunIds, unfinishedRunIds } from '../../scripts/prune_artifacts.mjs'

/**
 * Candidate storage pruning (G-3): before Workflow A uploads a candidate, the
 * oldest candidates are deleted once storage would pass 70% of the quota; after
 * beta serves the new candidate, all but the newest few, the one production
 * serves and any an unfinished promote names are deleted.
 */

const MB = 1_000_000

interface Artifact {
  id: number
  name: string
  size_in_bytes: number
  expired: boolean
  created_at: string
  workflow_run: { id: number } | null
}

let nextId = 1
function artifact(day: number, sizeMb: number, extra: Partial<Artifact> = {}): Artifact {
  const id = nextId++
  return {
    id,
    name: 'candidate',
    size_in_bytes: sizeMb * MB,
    expired: false,
    created_at: `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`,
    workflow_run: { id: 1000 + id },
    ...extra,
  }
}

const ids = (list: Artifact[]) => list.map(a => a.id)

describe('planPrune', () => {
  it('deletes nothing while live plus incoming fits the budget', () => {
    const plan = planPrune({
      artifacts: [artifact(1, 200), artifact(2, 200)],
      quotaBytes: 1000 * MB, incomingBytes: 200 * MB,
    })
    expect(DEFAULT_RATIO).toBe(0.7)
    expect(plan.budgetBytes).toBe(700 * MB)
    expect(plan.deletions).toEqual([])
    expect(plan.overBudget).toBe(false)
  })

  it('deletes the oldest first, and only as many as the budget needs', () => {
    const oldest = artifact(1, 200)
    const middle = artifact(5, 200)
    const recent = artifact(9, 200)
    const newest = artifact(12, 200)
    // Out of order on purpose: the API order is not a creation order.
    const plan = planPrune({
      artifacts: [recent, newest, oldest, middle],
      quotaBytes: 1000 * MB, incomingBytes: 200 * MB,
    })
    // 800 live + 200 incoming = 1000; two deletions bring it to 600 ≤ 700.
    expect(ids(plan.deletions)).toEqual([oldest.id, middle.id])
    expect(plan.projectedBytes).toBe(600 * MB)
    expect(plan.overBudget).toBe(false)
  })

  it('never deletes the newest candidate or a kept run, and reports what still does not fit', () => {
    const served = artifact(1, 300)
    const old = artifact(2, 300)
    const newest = artifact(3, 300)
    const plan = planPrune({
      artifacts: [served, old, newest],
      quotaBytes: 500 * MB, incomingBytes: 300 * MB,
      keepRunIds: [String(served.workflow_run!.id), ''],
    })
    expect(ids(plan.deletions)).toEqual([old.id])
    expect(plan.overBudget).toBe(true)
    expect(plan.projectedBytes).toBe(900 * MB)
  })

  it('counts other artifacts toward the total but never deletes them, and ignores expired ones', () => {
    const report = artifact(1, 300, { name: 'test-report' })
    const gone = artifact(2, 900, { expired: true })
    const old = artifact(3, 200)
    const orphan = artifact(4, 200, { workflow_run: null })
    const newest = artifact(5, 100)
    const plan = planPrune({
      artifacts: [report, gone, old, orphan, newest],
      quotaBytes: 1000 * MB, incomingBytes: 100 * MB,
    })
    // 800 live (the expired 900 holds nothing) + 100 incoming = 900.
    expect(plan.liveBytes).toBe(800 * MB)
    expect(ids(plan.deletions)).toEqual([old.id])
    expect(plan.projectedBytes).toBe(700 * MB)
  })

  it('rejects a missing quota or an out-of-range ratio', () => {
    expect(() => planPrune({ artifacts: [], quotaBytes: Number.NaN })).toThrow(/quotaBytes/)
    expect(() => planPrune({ artifacts: [], quotaBytes: MB, ratio: 0 })).toThrow(/ratio/)
    expect(() => planPrune({ artifacts: [], quotaBytes: MB, ratio: 1.5 })).toThrow(/ratio/)
  })
})

describe('planKeepOnly', () => {
  it('deletes every live candidate outside the kept runs, oldest first', () => {
    const later = artifact(7, 200)
    const orphan = artifact(3, 200, { workflow_run: null })
    const kept = artifact(9, 200)
    const report = artifact(1, 50, { name: 'test-report' })
    const gone = artifact(2, 200, { expired: true })
    const plan = planKeepOnly({
      artifacts: [later, kept, report, orphan, gone],
      keepRunIds: [String(kept.workflow_run!.id)],
    })
    expect(ids(plan.deletions)).toEqual([orphan.id, later.id])
  })

  it('refuses to run without a kept run, so it can never delete every candidate', () => {
    expect(() => planKeepOnly({ artifacts: [artifact(1, 10)], keepRunIds: [] })).toThrow(/--keep-run/)
    expect(() => planKeepOnly({ artifacts: [artifact(1, 10)], keepRunIds: [''] })).toThrow(/--keep-run/)
  })
})

describe('planRetain', () => {
  const runId = (a: Artifact) => a.workflow_run!.id

  it('keeps the newest N successful runs and deletes the rest, oldest first', () => {
    const runs = [1, 2, 3, 4, 5].map(day => artifact(day, 100))
    const plan = planRetain({
      artifacts: runs, successfulRunIds: runs.map(runId), newest: 3,
    })
    expect(ids(plan.deletions)).toEqual([runs[0].id, runs[1].id])
    expect(plan.kept).toEqual([runs[4], runs[3], runs[2]].map(a => String(runId(a))))
  })

  it('keeps a soaked candidate through pushes that land during its soak', () => {
    // Soaked run, then two pushes: all three survive at N = 3.
    const soaked = artifact(1, 100)
    const pushes = [artifact(2, 100), artifact(3, 100)]
    const plan = planRetain({
      artifacts: [soaked, ...pushes], successfulRunIds: [soaked, ...pushes].map(runId), newest: 3,
    })
    expect(plan.deletions).toEqual([])
  })

  it('never deletes a kept run, such as the one production serves, however old', () => {
    const prod = artifact(1, 100)
    const rest = [2, 3, 4, 5].map(day => artifact(day, 100))
    const plan = planRetain({
      artifacts: [prod, ...rest], successfulRunIds: [prod, ...rest].map(runId),
      newest: 3, keepRunIds: [String(runId(prod))],
    })
    expect(ids(plan.deletions)).toEqual([rest[0].id])
  })

  it('counts only successful runs that still hold a candidate toward N', () => {
    // A failed run's candidate is not among the newest successful, and a
    // successful run whose candidate is gone does not take a place.
    const ok = [1, 2, 3].map(day => artifact(day, 100))
    const failed = artifact(4, 100)
    const plan = planRetain({
      artifacts: [...ok, failed], successfulRunIds: [...ok.map(runId), 9999], newest: 3,
    })
    expect(ids(plan.deletions)).toEqual([failed.id])
  })

  it('orders run ids numerically, not as text', () => {
    const small = artifact(1, 100, { workflow_run: { id: 99 } })
    const big = artifact(2, 100, { workflow_run: { id: 100 } })
    const plan = planRetain({ artifacts: [small, big], successfulRunIds: [99, 100], newest: 1 })
    expect(ids(plan.deletions)).toEqual([small.id])
  })

  it('deletes nothing when nothing qualifies to be kept', () => {
    const plan = planRetain({ artifacts: [artifact(1, 100)], successfulRunIds: [], newest: 3 })
    expect(plan.deletions).toEqual([])
  })

  it('rejects a retention count below one', () => {
    expect(() => planRetain({ artifacts: [], successfulRunIds: [], newest: 0 })).toThrow(/--retain-newest/)
    expect(() => planRetain({ artifacts: [], successfulRunIds: [], newest: Number.NaN })).toThrow(/--retain-newest/)
  })
})

describe('pendingPromoteRunIds', () => {
  it('reads the candidate run id from each unfinished promote run title', () => {
    expect(pendingPromoteRunIds([
      { status: 'waiting', display_title: 'B · Promote candidate run 45854406322' },
      { status: 'in_progress', display_title: 'B · Promote candidate run 7' },
      { status: 'completed', display_title: 'B · Promote candidate run 8' },
      { status: 'queued', display_title: 'B · Promote Production' },
      { status: 'queued' },
    ])).toEqual(['45854406322', '7'])
  })

  it('matches the run-name promote-production.yml sets', () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const promote = parse(readFileSync(join(repoRoot, '.github', 'workflows', 'promote-production.yml'), 'utf8'))
    const title = String(promote['run-name']).replace('${{ inputs.candidate_run_id }}', '123')
    expect(pendingPromoteRunIds([{ status: 'waiting', display_title: title }])).toEqual(['123'])
  })
})

describe('unfinishedRunIds', () => {
  it('names every Workflow A run that has not completed', () => {
    expect(unfinishedRunIds([
      { id: 41, status: 'completed' },
      { id: 42, status: 'in_progress' },
      { id: 43, status: 'queued' },
      { id: 44, status: 'waiting' },
    ])).toEqual(['42', '43', '44'])
  })

  it('keeps an adopted candidate that four newer successful builds outrank', () => {
    const runs = [1, 2, 3, 4, 5].map(day => artifact(day, 100))
    const adopted = runs[0].workflow_run!.id
    const plan = planRetain({
      artifacts: runs, successfulRunIds: [...runs.map(a => a.workflow_run!.id), String(adopted)],
      newest: 3, keepRunIds: [String(adopted)],
    })
    expect(ids(plan.deletions)).toEqual([runs[1].id])
  })

  it('names the run an unfinished candidate_run deploy adopts', () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const build = parse(readFileSync(join(repoRoot, '.github', 'workflows', 'build-beta.yml'), 'utf8'))
    const title = String(build['run-name']).trim()
      .replace("${{ inputs.candidate_run && format('A · Deploy candidate run {0}', inputs.candidate_run) || 'A · Build & Deploy Beta' }}", 'A · Deploy candidate run 77')
    expect(unfinishedRunIds([
      { id: 90, status: 'in_progress', display_title: title },
      { id: 91, status: 'completed', display_title: 'A · Deploy candidate run 78' },
      { id: 92, status: 'queued', display_title: 'A · Build & Deploy Beta' },
    ])).toEqual(['90', '77', '92'])
  })

  it('keeps an in-progress run\'s candidate through a retire that runs beside it', () => {
    const done = [1, 2, 3, 4].map(day => artifact(day, 100))
    const building = artifact(5, 100)
    const runs = [
      ...done.map(a => ({ id: a.workflow_run!.id, status: 'completed' })),
      { id: building.workflow_run!.id, status: 'in_progress' },
    ]
    const plan = planRetain({
      artifacts: [...done, building], successfulRunIds: done.map(a => a.workflow_run!.id),
      newest: 3, keepRunIds: unfinishedRunIds(runs),
    })
    expect(ids(plan.deletions)).toEqual([done[0].id])
  })
})

describe('betaDeployedRunIds', () => {
  const run = (display_title: string, created_at: string, conclusion = 'success', status = 'completed') =>
    ({ display_title, created_at, conclusion, status })
  const since = Date.parse('2026-12-14T00:00:00Z')

  it('names each candidate a successful deploy put on beta since then, once', () => {
    expect(betaDeployedRunIds([
      run('A · Deploy candidate run 77', '2026-12-20T00:00:00Z'),
      run('A · Deploy candidate run 77', '2026-12-19T00:00:00Z'),
      run('A · Deploy candidate run 76', '2026-12-18T00:00:00Z', 'failure'),
      run('A · Deploy candidate run 75', '2026-12-01T00:00:00Z'),
      run('A · Build & Deploy Beta', '2026-12-20T00:00:00Z'),
    ], since, 1)).toEqual(['77'])
  })

  it('names the last two whatever their age, so that beta can go back to the one before', () => {
    expect(betaDeployedRunIds([
      run('A · Deploy candidate run 73', '2026-11-01T00:00:00Z'),
      run('A · Deploy candidate run 75', '2026-12-01T00:00:00Z'),
      run('A · Deploy candidate run 77', '2026-12-20T00:00:00Z'),
      run('A · Deploy candidate run 77', '2026-12-20T00:10:00Z'),
    ], since)).toEqual(['77', '75'])
  })

  it('keeps such a candidate through more merges than retire counts', () => {
    const runs = [1, 2, 3, 4, 5, 6].map(day => artifact(day, 100))
    const served = String(runs[0].workflow_run!.id)
    const plan = planPrune({
      artifacts: runs, quotaBytes: 300, incomingBytes: 100,
      keepRunIds: betaDeployedRunIds([run(`A · Deploy candidate run ${served}`, '2026-12-20T00:00:00Z')], since),
    })
    expect(ids(plan.deletions)).not.toContain(runs[0].id)
    expect(plan.deletions.length).toBeGreaterThan(0)
  })
})

describe('recentRunIds', () => {
  it('keeps a fresh candidate through the next build, until its days are over', () => {
    const [old, tested, incoming] = [artifact(1, 440), artifact(8, 440), artifact(9, 440)]
    const all = [old, tested, incoming, artifact(9, 1, { name: 'other' }), artifact(9, 1, { expired: true })]
    const keepRunIds = recentRunIds(all, Date.parse('2026-10-07T00:00:00Z'))
    expect(keepRunIds.map(String).sort()).toEqual([tested, incoming].map(a => String(a.workflow_run!.id)).sort())
    expect(ids(planPrune({ artifacts: all, quotaBytes: 500 * MB, keepRunIds }).deletions)).toEqual([old.id])
  })
})

describe('directoryBytes', () => {
  let tmp: string
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'velloc-prune-test-'))
  })
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('sums the files of a nested tree', () => {
    mkdirSync(join(tmp, 'a', 'b'), { recursive: true })
    writeFileSync(join(tmp, 'runtime.zip'), Buffer.alloc(1000))
    writeFileSync(join(tmp, 'a', 'b', 'manifest.json'), Buffer.alloc(234))
    expect(directoryBytes(tmp)).toBe(1234)
  })
})

describe('Workflow A prunes storage before the upload', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const doc = parse(readFileSync(join(repoRoot, '.github', 'workflows', 'build-beta.yml'), 'utf8'))
  const pack = doc.jobs.pack as {
    permissions: Record<string, string>
    steps: Array<{ id?: string, name?: string, uses?: string, run?: string, env?: Record<string, string> }>
  }

  it('runs the prune step after packing and right before the candidate upload', () => {
    const prune = pack.steps.findIndex(s => /node scripts\/prune_artifacts\.mjs/.test(s.run ?? ''))
    const upload = pack.steps.findIndex(s => s.uses?.startsWith('actions/upload-artifact@'))
    const packStep = pack.steps.findIndex(s => /node scripts\/pack_artifact\.mjs/.test(s.run ?? ''))
    expect(prune).toBeGreaterThan(packStep)
    expect(upload).toBe(prune + 1)
    expect(pack.steps[prune].run).toContain('--incoming artifact/')
  })

  it('keeps the candidate beta serves and any a pending promote names, and can delete the rest', () => {
    const prune = pack.steps.find(s => /prune_artifacts/.test(s.run ?? ''))!
    expect(prune.env?.BETA_RUN).toBe('${{ steps.beta_baseline.outputs.run_id }}')
    expect(prune.run).toContain('--keep-run "$BETA_RUN"')
    expect(prune.run).toContain('--protect-pending-promotes')
    expect(prune.run).toContain('--protect-unfinished-builds')
    expect(prune.run).toContain('--protect-beta-deploys 7 --protect-recent 3')
    const baseline = pack.steps.find(s => s.id === 'beta_baseline')!
    expect(baseline.run).toContain('echo "run_id=$BRUN" >> "$GITHUB_OUTPUT"')
    expect(pack.permissions).toEqual({ contents: 'read', actions: 'write' })
  })

  it('defaults the quota to the Free plan when the repository variable is unset', () => {
    const prune = pack.steps.find(s => /prune_artifacts/.test(s.run ?? ''))!
    expect(prune.env?.QUOTA).toBe("${{ vars.ARTIFACT_QUOTA_BYTES || '500000000' }}")
  })
})

describe('Workflow A retires superseded candidates after the beta deploy', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const doc = parse(readFileSync(join(repoRoot, '.github', 'workflows', 'build-beta.yml'), 'utf8'))
  const retire = doc.jobs.retire as {
    needs: string[]
    'continue-on-error'?: boolean
    permissions: Record<string, string>
    env: Record<string, string | number>
    steps: Array<{ id?: string, uses?: string, run?: string, with?: Record<string, string>, env?: Record<string, string> }>
  }

  it('runs only after deploy, on the commit `source` resolved', () => {
    expect([retire.needs].flat().sort()).toEqual(['deploy', 'pack', 'source'])
    const checkout = retire.steps.find(s => s.uses?.startsWith('actions/checkout@'))
    // Flags and script of one commit: an unknown flag is ignored, not refused.
    expect(checkout?.with?.ref).toBe('${{ github.sha }}')
    expect(retire.permissions).toEqual({ contents: 'read', actions: 'write' })
  })

  it('keeps the newest three, the one production serves and any a pending promote names', () => {
    expect(retire.env.RETAIN).toBe(3)
    const step = retire.steps.find(s => /prune_artifacts/.test(s.run ?? ''))!
    expect(step.run).toContain('--retain-newest "$RETAIN" --this-run "$DEPLOYED_RUN" --keep-run "$DEPLOYED_RUN" --protect-pending-promotes --protect-unfinished-builds --protect-beta-deploys 7 --protect-recent 3')
    expect(step.env?.DEPLOYED_RUN).toBe('${{ inputs.candidate_run || github.run_id }}')
    expect(step.run).toContain('--keep-run "$PROD_RUN"')
    expect(step.run).not.toContain('--keep-only')
    expect(step.env?.PROD_RUN).toBe('${{ steps.prod.outputs.run_id }}')
    // The run beta served before, read before the deploy replaces it.
    expect(step.env?.SERVED_RUN).toBe('${{ needs.deploy.outputs.served_run }}')
    expect(step.run).toContain('--keep-run "$SERVED_RUN"')
    const deploy = doc.jobs.deploy as { outputs: Record<string, string>; steps: { id?: string; name?: string }[] }
    expect(deploy.outputs.served_run).toBe('${{ steps.served.outputs.run_id }}')
    const at = (name: string) => deploy.steps.findIndex(s => s.name === name)
    expect(deploy.steps[at('Read the run beta serves until now')].id).toBe('served')
    expect(at('Read the run beta serves until now')).toBeLessThan(at('Deploy to beta'))
    const prod = retire.steps.find(s => s.id === 'prod')!
    expect(prod.env?.PROD_ORIGIN).toBe('https://app.velloc.app')
    expect(prod.run).toContain('$PROD_ORIGIN/runtime/v$V/build-info.json')
    expect(prod.run).toContain("sed -nE 's/^candidate-v[0-9]+-[0-9a-f]{7,}-([0-9]+)$/\\1/p'")
  })

  it('lets no failure in the job fail the run', () => {
    expect(retire['continue-on-error']).toBe(true)
  })
})
