import { cn } from '@/lib/utils'
import { tokenWarningLevel } from '../../engine/tokenCounts'

export type UsageLevel = ReturnType<typeof tokenWarningLevel>

/** The level of a used share (0–100), on the context window's thresholds. */
export function usedPercentLevel(usedPercent: number): UsageLevel {
  return tokenWarningLevel(usedPercent, { modelOptions: { contextWindowSize: 100 } })
}

const SIZE = 14.4
const STROKE = 2
const RADIUS = (SIZE - STROKE) / 2
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

/**
 * The composer's progress ring, shared by context and provider quota.
 * `fillPercent` is the drawn arc; `level` picks its colour, and
 * `limitReached` turns arc and track red.
 */
export function UsageRing({
  fillPercent,
  level,
  limitReached = false,
  testId,
}: {
  fillPercent: number
  level: UsageLevel
  limitReached?: boolean
  testId?: string
}) {
  const fill = Math.min(1, Math.max(0, fillPercent / 100))
  return (
    <svg
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="shrink-0 -rotate-90"
      aria-hidden="true"
      data-testid={testId}
    >
      <circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        strokeWidth={STROKE}
        className={limitReached ? 'stroke-destructive/30' : 'stroke-muted'}
      />
      {/* No arc at zero: a round cap would still paint a dot. */}
      {fill > 0 && (
      <circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="none"
        strokeWidth={STROKE}
        strokeLinecap="round"
        strokeDasharray={CIRCUMFERENCE}
        strokeDashoffset={CIRCUMFERENCE * (1 - fill)}
        className={cn(
          'transition-[stroke-dashoffset] duration-300',
          limitReached || level === 'danger'
            ? 'stroke-destructive'
            : level === 'warning'
              ? 'stroke-warning'
              : 'stroke-primary',
        )}
      />
      )}
    </svg>
  )
}

export function ProgressBar({
  pct,
  tone = 'normal',
  label,
}: {
  pct: number
  tone?: 'normal' | 'warning' | 'destructive'
  label: string
}) {
  const clamped = Math.min(100, Math.max(0, pct))
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          'h-full rounded-full transition-[width] duration-300',
          tone === 'destructive'
            ? 'bg-destructive'
            : tone === 'warning'
              ? 'bg-warning'
              : 'bg-info',
        )}
        style={{ width: `${clamped}%` }}
      />
    </div>
  )
}

