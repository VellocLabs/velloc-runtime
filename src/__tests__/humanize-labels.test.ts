import { describe, expect, it } from 'vitest'
import { compactCount } from '../utils/humanize/compactCount'
import { durationLabel } from '../utils/humanize/durationLabel'
import { messageAge, messageTimeText } from '../utils/humanize/messageAge'

// Short human labels shown in the transcript, status bar, Background Tasks
// drawer and debug dumps: token counts ("159.2k"), elapsed spans ("1m 11s")
// and message ages ("3d ago").

describe('compactCount', () => {
  it('prints small counts as-is, with at most one decimal', () => {
    expect(compactCount(0)).toBe('0')
    expect(compactCount(7)).toBe('7')
    expect(compactCount(12.5)).toBe('12.5')
    expect(compactCount(999)).toBe('999')
    expect(compactCount(999.4)).toBe('999.4')
  })

  it('abbreviates thousands and up with a lower-case suffix', () => {
    expect(compactCount(1321)).toBe('1.3k')
    expect(compactCount(1050)).toBe('1.1k')
    expect(compactCount(159_200)).toBe('159.2k')
    expect(compactCount(1_234_567)).toBe('1.2m')
    expect(compactCount(2.5e12)).toBe('2.5t')
  })

  it('drops a zero decimal, including after rounding up', () => {
    expect(compactCount(999.96)).toBe('1k')
    expect(compactCount(1000)).toBe('1k')
    expect(compactCount(1049)).toBe('1k')
    expect(compactCount(9_999)).toBe('10k')
    expect(compactCount(10_000)).toBe('10k')
    expect(compactCount(99_950)).toBe('100k')
    expect(compactCount(100_000)).toBe('100k')
    expect(compactCount(999_999)).toBe('1m')
    expect(compactCount(1_000_000)).toBe('1m')
    expect(compactCount(1e9)).toBe('1b')
  })

  it('keeps the sign of negative counts', () => {
    expect(compactCount(-12)).toBe('-12')
    expect(compactCount(-1500)).toBe('-1.5k')
    expect(compactCount(-2000)).toBe('-2k')
  })
})

describe('durationLabel', () => {
  it('renders sub-minute spans as whole seconds', () => {
    expect(durationLabel(0)).toBe('0s')
    expect(durationLabel(30.5)).toBe('0s')
    expect(durationLabel(999)).toBe('0s')
    expect(durationLabel(12_000)).toBe('12s')
    expect(durationLabel(59_400)).toBe('59s')
    expect(durationLabel(59_999.9)).toBe('59s')
  })

  it('shows one decimal for spans under a millisecond, negatives included', () => {
    expect(durationLabel(0.5)).toBe('0.0s')
    expect(durationLabel(-5)).toBe('-0.0s')
    expect(durationLabel(-5000)).toBe('-5.0s')
  })

  it('renders every unit from the largest down once past a minute', () => {
    expect(durationLabel(60_000)).toBe('1m 0s')
    expect(durationLabel(71_000)).toBe('1m 11s')
    expect(durationLabel(3_600_000)).toBe('1h 0m 0s')
    expect(durationLabel(3_661_000)).toBe('1h 1m 1s')
    expect(durationLabel(90_061_000)).toBe('1d 1h 1m')
  })

  it('rounds to the nearest second and carries into larger units', () => {
    expect(durationLabel(119_600)).toBe('2m 0s')
    expect(durationLabel(3_599_500)).toBe('1h 0m 0s')
    expect(durationLabel(86_399_600)).toBe('1d 0h 0m')
  })

  it('largest mode keeps only the biggest non-zero unit', () => {
    expect(durationLabel(71_000, 'largest')).toBe('1m')
    expect(durationLabel(3_661_000, 'largest')).toBe('1h')
    expect(durationLabel(7_200_000, 'largest')).toBe('2h')
    expect(durationLabel(86_399_600, 'largest')).toBe('1d')
    expect(durationLabel(90_061_000, 'largest')).toBe('1d')
  })

  it('largest mode leaves sub-minute labels unchanged', () => {
    expect(durationLabel(0, 'largest')).toBe('0s')
    expect(durationLabel(59_999, 'largest')).toBe('59s')
    expect(durationLabel(0.5, 'largest')).toBe('0.0s')
  })
})

describe('messageAge', () => {
  const now = new Date(2026, 5, 4, 12, 0, 0)
  const ago = (ms: number) => new Date(now.getTime() - ms)
  const S = 1000
  const M = 60 * S
  const H = 60 * M

  it('reads under a minute, and a clock ahead, as now', () => {
    expect(messageAge(now, now)).toEqual({ kind: 'now' })
    expect(messageAge(ago(59 * S), now)).toEqual({ kind: 'now' })
    expect(messageAge(ago(-2 * H), now)).toEqual({ kind: 'now' })
  })

  it('counts whole minutes, then whole hours within the day', () => {
    expect(messageAge(ago(1 * M), now)).toEqual({ kind: 'minutes', n: 1 })
    expect(messageAge(ago(59 * M + 59 * S), now)).toEqual({ kind: 'minutes', n: 59 })
    expect(messageAge(ago(1 * H), now)).toEqual({ kind: 'hours', n: 1 })
    expect(messageAge(ago(11 * H + 59 * M), now)).toEqual({ kind: 'hours', n: 11 })
  })

  it('names the previous two calendar days, then counts days', () => {
    expect(messageAge(new Date(2026, 5, 3, 23, 0), now)).toEqual({ kind: 'yesterday' })
    expect(messageAge(new Date(2026, 5, 2, 1, 0), now)).toEqual({ kind: 'dayBeforeYesterday' })
    expect(messageAge(new Date(2026, 5, 1, 23, 0), now)).toEqual({ kind: 'days', n: 3 })
    expect(messageAge(new Date(2025, 5, 4, 12, 0), now)).toEqual({ kind: 'days', n: 365 })
  })

  it('words the hover time as date and minute in the locale', () => {
    const text = messageTimeText(new Date(2026, 11, 11, 9, 47, 30), 'zh')
    expect(text).toContain('2026年12月11日')
    expect(text).toContain('9:47')
    expect(text, 'no seconds').not.toContain(':30')
  })

  it('stays in minutes just after midnight', () => {
    const midnight = new Date(2026, 5, 4, 0, 10)
    expect(messageAge(new Date(2026, 5, 3, 23, 40), midnight)).toEqual({ kind: 'minutes', n: 30 })
  })
})
