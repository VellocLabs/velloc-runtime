// The auto-compact window choices (context/compaction/windowChoice): where
// each compacts, which fixed windows a model offers, and the snapshot view
// that decides whether the choice may change (pickAutoCompactView). The window
// is the token count to compact at, capped at the model's own threshold.
// Behaviour spec: F-3.
import { describe, expect, it } from 'vitest'
import { fixedWindowOptions, recommendedWindow, shownChoice, thresholdForChoice } from '../context/compaction/windowChoice'
import { foldTriggerTokens } from '../context/compaction/triggerThreshold'
import { pickAutoCompactView } from '../browser/worker/workerSnapshot'

const ONE_M = 'test-model[1m]' // 1M window, 20K reserve: ceiling 967K, auto 400K
const FALLBACK = undefined // no model → the 200K fallback window: auto at 167K

describe('auto-compact window as the compaction point', () => {
  it('compacts at the window itself', () => {
    expect(foldTriggerTokens(ONE_M, undefined, 500_000)).toBe(500_000)
    expect(foldTriggerTokens(ONE_M, undefined, 100_000)).toBe(100_000)
    expect(thresholdForChoice(400_000, ONE_M)).toBe(400_000)
  })

  it("is capped at the model's own threshold; auto is 400K on a >500K model", () => {
    expect(foldTriggerTokens(ONE_M)).toBe(400_000)
    expect(thresholdForChoice('auto', ONE_M)).toBe(400_000)
    expect(foldTriggerTokens(ONE_M, undefined, 1_000_000)).toBe(967_000)
    expect(foldTriggerTokens(FALLBACK, undefined, 500_000)).toBe(167_000)
    expect(thresholdForChoice('auto', FALLBACK)).toBe(167_000)
  })
})

describe('auto-compact window options', () => {
  it('offers the fixed windows the model holds, widest first', () => {
    expect(fixedWindowOptions(ONE_M)).toEqual([1_000_000, 500_000, 400_000, 300_000, 200_000, 100_000])
    expect(fixedWindowOptions(FALLBACK)).toEqual([200_000, 100_000])
  })

  it('recommends 400K, or the widest window a smaller model holds', () => {
    expect(recommendedWindow(ONE_M)).toBe(400_000)
    expect(recommendedWindow(FALLBACK)).toBe(200_000)
  })

  it('names the recommended window while unsaved only where it compacts at the model threshold', () => {
    expect(shownChoice('auto', ONE_M)).toBe(400_000)
    expect(shownChoice('auto', FALLBACK)).toBe(200_000)
    expect(shownChoice(300_000, ONE_M)).toBe(300_000)
  })
})

describe('auto-compact snapshot view', () => {
  it('is editable when the window comes from the user file or nowhere', () => {
    expect(pickAutoCompactView({ enabled: true }, true, undefined)).toEqual({
      enabled: true,
      canSave: true,
    })
    expect(
      pickAutoCompactView(
        { enabled: true, windowTokens: 300_000, windowSource: 'userSettings', windowScope: 'model' },
        true,
        undefined,
      ),
    ).toEqual({ enabled: true, windowTokens: 300_000, canSave: true })
  })

  it('is locked by a project, local, policy or flag file', () => {
    for (const source of ['projectSettings', 'localSettings', 'policySettings', 'flagSettings'] as const) {
      const view = pickAutoCompactView(
        { enabled: true, windowTokens: 300_000, windowSource: source, windowScope: 'allModels' },
        true,
        undefined,
      )
      expect(view.lockedBy).toBe(source)
    }
  })

  it('carries a failed save and the host without a settings file', () => {
    expect(pickAutoCompactView({ enabled: true }, false, 'EACCES')).toEqual({
      enabled: true,
      canSave: false,
      saveError: 'EACCES',
    })
  })
})
