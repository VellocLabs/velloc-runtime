/**
 * The vector parts of a theme (F-25): colors, gradients and drawings in path
 * data, as a still ground and as the fill behind a styled row. Pure checks:
 * each throws a `TypeError` naming the key at fault and what it must be.
 * Security: shape and range only; the page judges every value it paints.
 */

/** The design system's color names a still ground may use for a color. */
export const THEME_COLOR_NAMES = [
  'surface-0', 'surface-1', 'surface-2', 'surface-3',
  'text-primary', 'text-secondary', 'text-muted', 'text-disabled',
  'fill-primary', 'on-primary', 'border', 'border-strong', 'border-stronger',
  'fill-accent', 'text-accent', 'bg-accent', 'on-accent', 'border-accent',
  'fill-danger', 'text-danger', 'bg-danger', 'on-danger', 'border-danger',
  'fill-success', 'text-success', 'bg-success', 'on-success', 'border-success',
  'fill-warning', 'text-warning', 'bg-warning', 'on-warning', 'border-warning',
  'fill-pro', 'text-pro', 'bg-pro', 'on-pro', 'border-pro',
] as const

export type ThemeTiling = { size?: [number, number]; repeat?: boolean }
export type ThemeGradientStop = string | { at: number; color: string }
export type ThemeVectorPath = string | { d: string; strokeWidth?: number; color?: string }
export type ThemeGradient = ThemeTiling & { stops: ThemeGradientStop[]; angle?: number; shape?: 'linear' | 'radial' }
export type ThemeVector = ThemeTiling & {
  viewBox: number | [number, number]
  paths: ThemeVectorPath[]
  color?: string
  /** A fill's alone: the insets that cut the drawing in nine. */
  slice?: number | [number, number, number, number]
}

const PATH_MAX_CHARS = 16_384
const PATH_MAX_NUMBER = 1_000_000

const RAW_HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const RAW_FUNCTION = /^(?:rgba?|hsla?)\(\s*[-+0-9.eE%\s,/]*(?:deg)?[-+0-9.eE%\s,/]*\)$/
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function fail(message: string): never {
  throw new TypeError(`$.theme.set: ${message}`)
}

export function isNumberIn(value: unknown, low: number, high: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high
}

/** A color written as is: `#hex`, or an rgb, rgba, hsl or hsla function of numbers. */
export function isRawThemeColor(value: unknown): value is string {
  return typeof value === 'string' && (RAW_HEX.test(value) || RAW_FUNCTION.test(value))
}

/** A ground's color: raw, `transparent`, or a design-system name. */
export function isThemeColor(value: unknown): value is string {
  return (
    isRawThemeColor(value) ||
    value === 'transparent' ||
    (typeof value === 'string' && (THEME_COLOR_NAMES as readonly string[]).includes(value))
  )
}

export function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${where} takes no key named "${key}"`)
  }
}

/** Checks one color at `where`, or throws. */
export type ColorCheck = (value: unknown, where: string) => string

export const groundColorOf: ColorCheck = (value, where) => {
  if (!isThemeColor(value)) fail(`${where} must be a raw color, "transparent" or a design-system color name`)
  return value
}

function tilingOf(value: Record<string, unknown>, where: string): ThemeTiling {
  const out: ThemeTiling = {}
  if (value.size !== undefined) {
    const size = value.size
    if (!Array.isArray(size) || size.length !== 2 || !size.every(side => isNumberIn(side, 1, 256))) {
      fail(`${where}.size must be [width, height], each from 1 to 256`)
    }
    out.size = [size[0] as number, size[1] as number]
  }
  if (value.repeat !== undefined) {
    if (typeof value.repeat !== 'boolean') fail(`${where}.repeat must be a boolean`)
    out.repeat = value.repeat
  }
  return out
}

/** A gradient at `where`, its colors held to `colorOf`. */
export function gradientOf(value: unknown, where: string, colorOf: ColorCheck): ThemeGradient {
  if (!isRecord(value)) fail(`${where} must be an object`)
  onlyKeys(value, ['stops', 'angle', 'shape', 'size', 'repeat'], where)
  const stops = value.stops
  if (!Array.isArray(stops) || stops.length < 2 || stops.length > 16) fail(`${where}.stops must hold 2 to 16 colors`)
  let last = -1
  const checked: ThemeGradientStop[] = stops.map((stop: unknown, index: number) => {
    if (isRecord(stop)) {
      onlyKeys(stop, ['at', 'color'], `${where}.stops[${index}]`)
      if (!isNumberIn(stop.at, 0, 1)) fail(`${where}.stops[${index}].at must be from 0 to 1`)
      if (stop.at < last) fail(`${where}.stops must run in order`)
      last = stop.at
      return { at: stop.at, color: colorOf(stop.color, `${where}.stops[${index}].color`) }
    }
    const at = index / (stops.length - 1)
    if (at < last) fail(`${where}.stops must run in order`)
    last = at
    return colorOf(stop, `${where}.stops[${index}]`)
  })
  const gradient: ThemeGradient = { stops: checked, ...tilingOf(value, where) }
  if (value.angle !== undefined) {
    if (!isNumberIn(value.angle, -360, 360)) fail(`${where}.angle must be from -360 to 360`)
    gradient.angle = value.angle
  }
  if (value.shape !== undefined) {
    if (value.shape !== 'linear' && value.shape !== 'radial') fail(`${where}.shape must be "linear" or "radial"`)
    gradient.shape = value.shape
  }
  return gradient
}

/** Whole SVG path data: path letters and numbers alone, bounded. */
export function isPathData(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > PATH_MAX_CHARS) return false
  if (!PATH_DATA.test(value) || !/^\s*[Mm]/.test(value)) return false
  const numbers = value.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []
  return numbers.every(text => Math.abs(Number(text)) <= PATH_MAX_NUMBER)
}

/** The most a `slice` inset may be once drawn, in points. */
const SLICE_MAX_POINTS = 48

/**
 * A drawing at `where`, its colors held to `colorOf`. `fill`: the drawing is
 * a styled row's fill, which may be sliced, strokes from 0.1, and whose every
 * path needs a color, its own or the drawing's.
 */
export function vectorOf(value: unknown, where: string, colorOf: ColorCheck, fill = false): ThemeVector {
  if (!isRecord(value)) fail(`${where} must be an object`)
  onlyKeys(value, ['viewBox', 'paths', 'color', 'size', 'repeat', ...(fill ? ['slice'] : [])], where)
  const box = value.viewBox
  const viewBox =
    isNumberIn(box, 1, 256)
      ? box
      : Array.isArray(box) && box.length === 2 && box.every(side => isNumberIn(side, 1, 256))
        ? ([box[0], box[1]] as [number, number])
        : fail(`${where}.viewBox must be a side, or [width, height], from 1 to 256`)
  const paths = value.paths
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 64) fail(`${where}.paths must hold 1 to 64 paths`)
  const strokeLow = fill ? 0.1 : 0
  const checked: ThemeVectorPath[] = paths.map((path: unknown, index: number) => {
    const at = `${where}.paths[${index}]`
    if (typeof path === 'string') {
      if (!isPathData(path)) fail(`${at} is not whole path data`)
      if (fill && value.color === undefined) fail(`${at} has no color: give the path one, or ${where}.color`)
      return path
    }
    if (!isRecord(path)) fail(`${at} must be path data or { d, strokeWidth?, color? }`)
    onlyKeys(path, ['d', 'strokeWidth', 'color'], at)
    if (!isPathData(path.d)) fail(`${at}.d is not whole path data`)
    const out: { d: string; strokeWidth?: number; color?: string } = { d: path.d }
    if (path.strokeWidth !== undefined) {
      if (!isNumberIn(path.strokeWidth, strokeLow, 64) || path.strokeWidth === 0) {
        fail(fill ? `${at}.strokeWidth must be from 0.1 to 64` : `${at}.strokeWidth must be above 0 and at most 64`)
      }
      out.strokeWidth = path.strokeWidth
    }
    if (path.color !== undefined) out.color = colorOf(path.color, `${at}.color`)
    else if (fill && value.color === undefined) fail(`${at} has no color: give the path one, or ${where}.color`)
    return out
  })
  const vector: ThemeVector = { viewBox, paths: checked, ...tilingOf(value, where) }
  if (value.color !== undefined) vector.color = colorOf(value.color, `${where}.color`)
  if (value.slice !== undefined) {
    const slice = value.slice
    const sides =
      typeof slice === 'number'
        ? [slice, slice, slice, slice]
        : Array.isArray(slice) && slice.length === 4
          ? (slice as unknown[])
          : fail(`${where}.slice must be one inset, or [top, right, bottom, left]`)
    const [boxWidth, boxHeight] = typeof viewBox === 'number' ? [viewBox, viewBox] : viewBox
    const scale = [
      (vector.size?.[1] ?? boxHeight) / boxHeight,
      (vector.size?.[0] ?? boxWidth) / boxWidth,
    ]
    sides.forEach((side, index) => {
      const points = typeof side === 'number' && Number.isFinite(side) ? side * scale[index % 2]! : Number.NaN
      if (!(points >= 0 && points <= SLICE_MAX_POINTS)) {
        fail(`${where}.slice must be insets of 0 or more that draw at ${SLICE_MAX_POINTS} points at most`)
      }
    })
    vector.slice = typeof slice === 'number' ? slice : (sides as [number, number, number, number])
  }
  return vector
}
