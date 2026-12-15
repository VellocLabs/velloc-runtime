// The context popover's auto-compact handle: its range, snapping and where
// it sits (context/compaction/windowSlider), and the snapshot view that
// decides whether it may move (pickAutoCompactView). The window it sets is
// the token count to compact at, as is, capped at the model's own threshold.
// Behaviour spec: F-3.
import { describe, expect, it } from 'vitest'
import {
  choiceAtFraction,
  fractionForChoice,
  normalizeWindowChoice,
  stepChoice,
  thresholdForChoice,
  windowSliderScale,
  windowSliderMarks,
  windowSliderScaleFor,
} from '../context/compaction/windowSlider'
import { foldTriggerTokens } from '../context/compaction/triggerThreshold'
import { pickAutoCompactView } from '../browser/worker/workerSnapshot'

const ONE_M = 'claude-opus[1m]' // 1M window, 20K reserve: ceiling 967K, auto 400K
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

describe('auto-compact handle range', () => {
  it("runs from the 100K window to the model's ceiling, auto at the default", () => {
    expect(windowSliderScale(ONE_M)).toEqual({
      modelWindow: 1_000_000,
      autoThreshold: 400_000,
      ceiling: 967_000,
      minWindow: 100_000,
      maxFixedWindow: 967_000,
      usable: true,
    })
    expect(windowSliderScale(FALLBACK).maxFixedWindow).toBe(167_000)
    expect(windowSliderScale(FALLBACK).autoThreshold).toBe(167_000)
  })

  it('offers fixed windows above auto on a >500K model', () => {
    const scale = windowSliderScale(ONE_M)
    expect(normalizeWindowChoice(700_000, scale)).toBe(700_000)
    expect(normalizeWindowChoice(990_000, scale)).toBe(965_000)
    expect(normalizeWindowChoice(400_000, scale)).toBe('auto')
    expect(choiceAtFraction(0.7, scale, 0)).toBe(700_000)
    expect(choiceAtFraction(0.41, scale, 0)).toBe('auto')
    expect(fractionForChoice('auto', scale)).toBeCloseTo(0.4)
    expect(fractionForChoice(700_000, scale)).toBeCloseTo(0.7)
    expect(stepChoice('auto', 5_000, scale)).toBe(405_000)
    expect(stepChoice('auto', -5_000, scale)).toBe(395_000)
    expect(stepChoice(405_000, -5_000, scale)).toBe('auto')
    expect(stepChoice(500_000, Infinity, scale)).toBe(965_000)
    expect(stepChoice(500_000, -Infinity, scale)).toBe(100_000)
  })

  it('marks Default first, then the 200K–500K windows the range holds as fixed', () => {
    // 1M: 400K is where auto compacts, so that tick is Default itself.
    expect(windowSliderMarks(windowSliderScale(ONE_M))).toEqual([
      { choice: 'auto', fraction: 0.4 },
      { choice: 200_000, fraction: 0.2 },
      { choice: 300_000, fraction: 0.3 },
      { choice: 500_000, fraction: 0.5 },
    ])
    // 200K: every tick is at or past auto, so Default alone.
    expect(windowSliderMarks(windowSliderScale(FALLBACK)).map(mark => mark.choice)).toEqual(['auto'])
    // 2M: ticks 5% apart, so every other one gives way to keep labels apart.
    expect(windowSliderMarks(windowSliderScaleFor(2_000_000, 1_967_000)).map(mark => mark.choice))
      .toEqual(['auto', 200_000, 400_000])
    expect(windowSliderMarks(windowSliderScaleFor(128_000, 95_000))).toEqual([])
  })

  it('is unusable when the model threshold leaves nothing to choose', () => {
    expect(windowSliderScaleFor(32_000, 19_000).usable).toBe(false)
    expect(windowSliderScaleFor(128_000, 95_000).usable).toBe(false)
    expect(windowSliderScaleFor(200_000, 167_000).usable).toBe(true)
  })

  it('stops fixed windows at 1M on a wider model; past that is auto', () => {
    const scale = windowSliderScaleFor(2_000_000, 1_967_000)
    expect(scale.maxFixedWindow).toBe(1_000_000)
    expect(normalizeWindowChoice(995_000, scale)).toBe(995_000)
    expect(normalizeWindowChoice(1_400_000, scale)).toBe('auto')
    expect(stepChoice('auto', -5_000, scale)).toBe(995_000)
  })

  it('clamps to the minimum, steps by 5K, and turns the widest end into auto', () => {
    const scale = windowSliderScale(ONE_M)
    expect(normalizeWindowChoice(40_000, scale)).toBe(100_000)
    expect(normalizeWindowChoice(301_234, scale)).toBe(300_000)
    expect(normalizeWindowChoice(960_000, scale)).toBe(960_000)
    const small = windowSliderScale(FALLBACK)
    expect(normalizeWindowChoice(166_000, small)).toBe(165_000)
    expect(normalizeWindowChoice(167_000, small)).toBe('auto')
  })

  it('sits at the window on the bar and reads it back', () => {
    const scale = windowSliderScale(ONE_M)
    expect(fractionForChoice(400_000, scale)).toBeCloseTo(0.4)
    expect(fractionForChoice(300_000, scale)).toBeCloseTo(0.3)
    expect(fractionForChoice('auto', scale)).toBeCloseTo(0.4)
    expect(choiceAtFraction(0.6, scale, 0)).toBe(600_000)
    expect(choiceAtFraction(0.272, scale, 0)).toBe(270_000)
    // Off the left end → the minimum; near the auto position → auto.
    expect(choiceAtFraction(0, scale, 0)).toBe(100_000)
    expect(choiceAtFraction(0.39, scale, 0)).toBe('auto')
    expect(choiceAtFraction(0.95, scale, 0)).toBe(950_000)
  })

  it('holds just above the current usage when the pointer is near it', () => {
    const scale = windowSliderScale(ONE_M)
    expect(choiceAtFraction(0.305, scale, 302_000)).toBe(305_000)
    expect(choiceAtFraction(0.29, scale, 300_000)).toBe(305_000)
    // Clear of the detent the pointer goes below usage freely.
    expect(choiceAtFraction(0.2, scale, 300_000)).toBe(200_000)
  })

  it('steps by keyboard from auto, and Home / End jump to the ends', () => {
    const scale = windowSliderScale(FALLBACK)
    expect(stepChoice('auto', -5_000, scale)).toBe(165_000)
    expect(stepChoice('auto', -50_000, scale)).toBe(120_000)
    expect(stepChoice(165_000, 5_000, scale)).toBe('auto')
    expect(stepChoice('auto', 5_000, scale)).toBe('auto')
    expect(stepChoice(150_000, -Infinity, scale)).toBe(100_000)
    expect(stepChoice(150_000, Infinity, scale)).toBe('auto')
    expect(stepChoice(100_000, -5_000, scale)).toBe(100_000)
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
