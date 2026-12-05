/**
 * `$.theme.set` / `$.theme.clear` (F-25): the session's one theme, the latest
 * set by any plugin; a set replaces it whole, a plugin's clear removes its own.
 * Op events: a hook above may rewrite, deny or answer them. Display only, and
 * gone with the plugin that set it.
 * Security: shape and size are checked here alone; `colors` is held as bounded
 * JSON and never read, and the page judges every value it paints.
 */

import { isPaneId } from './modRender'
import {
  fail,
  gradientOf,
  groundColorOf,
  isNumberIn,
  isRawThemeColor,
  isRecord,
  onlyKeys,
  vectorOf,
  type ThemeGradient,
  type ThemeVector,
} from './modThemeGround'
import { themeSoundOf, type ThemeSound } from './modThemeSound'
import { themeStyleOf, type ThemeStyle } from './modThemeStyle'

export {
  THEME_COLOR_NAMES,
  isPathData,
  isRawThemeColor,
  isThemeColor,
  type ThemeGradientStop,
  type ThemeTiling,
  type ThemeVectorPath,
} from './modThemeGround'
export type { ThemeSound } from './modThemeSound'
export type { ThemeStyle } from './modThemeStyle'

export type ThemeGlass = { blur?: number; tint?: string; opacity?: number }

export type ThemeScene = { scene: string; glass?: ThemeGlass | false }
export type ThemeGround = { color: string } | { gradient: ThemeGradient } | { vector: ThemeVector }

/** `$.theme.set`'s argument, checked. `backdrop: false` is the app's own. */
export type ThemeSetArgs = {
  backdrop?: ThemeScene | ThemeGround | false
  overrideColorScheme?: 'light' | 'dark'
  colors?: Record<string, unknown>
  sound?: ThemeSound
  style?: ThemeStyle
}

/** What `$.theme.set` / `$.theme.clear` resolve to. */
export type ThemeResult =
  | { isDrawn: true; requestId: string }
  | { isDrawn: false; requestId?: string; reason: string }

/** A scene's glass with the defaults filled in, or `false`. */
export type ThemeFilledGlass = { blur: number; tint?: string; opacity: number } | false

/** The standing theme as a page reads it: who set it, and what it holds. A
 *  scene carries its glass filled in; `backdrop: false` is left out. */
export type ModThemeSnapshot = {
  plugin: string
  requestId: string
  backdrop?: { scene: string; glass: ThemeFilledGlass } | ThemeGround
  overrideColorScheme?: 'light' | 'dark'
  colors?: Record<string, unknown>
  sound?: ThemeSound
  style?: ThemeStyle
}

/** `RenderPropsOf['Backdrop']`. */
export type BackdropRenderProps = {
  scene: string
  plugin: string
  glass: ThemeFilledGlass
  overrideColorScheme?: 'light' | 'dark'
}

/** `ui.pointer`'s `e`: a click on a scene's bare backdrop, and where. Every
 *  key is the engine's; `x` and `y` run from the left and top edge (0) to
 *  the right and bottom (1), in steps of 1/64. */
export type UiPointerInput = {
  surface: 'desktop'
  component: 'Backdrop'
  requestId: string
  scene: string
  type: 'click'
  x: number
  y: number
}

/** The `requestId` of a scene's `ui.render` instance, and of a theme with none. */
export const BACKDROP_REQUEST_ID = 'backdrop'
export const THEME_REQUEST_ID = 'theme'

export const THEME_GLASS_DEFAULT = { blur: 16, opacity: 0.6 } as const

/** Velloc's bound on the whole theme as JSON text, so each published ui state
 *  stays small. */
export const THEME_MAX_JSON_CHARS = 262_144
const COLORS_MAX_DEPTH = 8
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function glassOf(value: unknown): ThemeGlass | false {
  if (value === false) return false
  if (!isRecord(value)) fail('backdrop.glass must be { blur?, tint?, opacity? } or false')
  onlyKeys(value, ['blur', 'tint', 'opacity'], 'backdrop.glass')
  const glass: ThemeGlass = {}
  if (value.blur !== undefined) {
    if (!isNumberIn(value.blur, 0, 64)) fail('backdrop.glass.blur must be from 0 to 64')
    glass.blur = value.blur
  }
  if (value.tint !== undefined) {
    if (!isRawThemeColor(value.tint)) fail('backdrop.glass.tint must be a raw color: #hex, or an rgb, rgba, hsl or hsla function of numbers')
    glass.tint = value.tint
  }
  if (value.opacity !== undefined) {
    if (!isNumberIn(value.opacity, 0, 1)) fail('backdrop.glass.opacity must be from 0 to 1')
    glass.opacity = value.opacity
  }
  return glass
}

const GROUND_KEYS = ['color', 'gradient', 'vector'] as const

/** Why a picture ground is refused, and what to give instead. */
export const THEME_IMAGE_GROUND_REFUSED =
  "backdrop takes no { image } ground: a backdrop is pure vector, so redraw the picture as a scene's Svg or as a { vector } ground"

function backdropOf(value: unknown): ThemeScene | ThemeGround | false {
  if (value === false) return false
  if (!isRecord(value)) fail('backdrop must be a scene, a still ground or false')
  if (value.image !== undefined) fail(THEME_IMAGE_GROUND_REFUSED)
  const kinds = ['scene', ...GROUND_KEYS].filter(key => value[key] !== undefined)
  if (kinds.length !== 1) fail('backdrop must name exactly one of scene, color, gradient or vector')
  const kind = kinds[0]
  if (kind === 'scene') {
    // `id` is accepted as an alias of `scene` for mods that target several engines, and ignored.
    onlyKeys(value, ['scene', 'glass', 'id'], 'backdrop')
    if (!isPaneId(value.scene)) fail('backdrop.scene must be 1-64 of letters, digits, _ and -')
    return value.glass === undefined ? { scene: value.scene } : { scene: value.scene, glass: glassOf(value.glass) }
  }
  onlyKeys(value, [kind!], 'backdrop')
  if (kind === 'color') return { color: groundColorOf(value.color, 'backdrop.color') }
  if (kind === 'gradient') return { gradient: gradientOf(value.gradient, 'backdrop.gradient', groundColorOf) }
  return { vector: vectorOf(value.vector, 'backdrop.vector', groundColorOf) }
}

/** `colors` held to bounded JSON data: no unsafe key, no named key on a list. */
function boundedJsonProblem(value: unknown, depth: number): string | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return undefined
  if (typeof value === 'number') return Number.isFinite(value) ? undefined : 'holds a number that is not finite'
  if (depth > COLORS_MAX_DEPTH) return `nests deeper than ${COLORS_MAX_DEPTH}`
  if (Array.isArray(value)) {
    const keys = Object.keys(value)
    if (keys.length !== value.length || keys.some((key, index) => key !== String(index))) return 'has a named key on a list'
    for (const item of value) {
      const problem = boundedJsonProblem(item, depth + 1)
      if (problem) return problem
    }
    return undefined
  }
  if (typeof value !== 'object') return 'holds a value that is not JSON data'
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return 'holds an object that is not plain data'
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) return `has the key "${key}"`
    const problem = boundedJsonProblem((value as Record<string, unknown>)[key], depth + 1)
    if (problem) return problem
  }
  return undefined
}

const ATTRIBUTES = ['backdrop', 'overrideColorScheme', 'colors', 'sound', 'style'] as const

/** `$.theme.set`'s argument checked: an unknown attribute is refused by name. */
export function themeSetArgsOf(value: unknown): ThemeSetArgs {
  if (!isRecord(value)) fail(`takes one object of attributes: ${ATTRIBUTES.join(', ')}`)
  for (const key of Object.keys(value)) {
    if (!(ATTRIBUTES as readonly string[]).includes(key)) fail(`unknown attribute "${key}"`)
  }
  const args: ThemeSetArgs = {}
  if (value.backdrop !== undefined) args.backdrop = backdropOf(value.backdrop)
  if (value.overrideColorScheme !== undefined) {
    if (value.overrideColorScheme !== 'light' && value.overrideColorScheme !== 'dark') {
      fail('overrideColorScheme must be "light" or "dark"')
    }
    args.overrideColorScheme = value.overrideColorScheme
  }
  if (value.colors !== undefined) {
    if (!isRecord(value.colors)) fail('colors must be an object')
    const problem = boundedJsonProblem(value.colors, 0)
    if (problem) fail(`colors ${problem}`)
    args.colors = value.colors
  }
  if (value.sound !== undefined) args.sound = themeSoundOf(value.sound)
  if (value.style !== undefined) args.style = themeStyleOf(value.style)
  if (Object.keys(args).length === 0) fail('names no attribute')
  if (JSON.stringify(args).length > THEME_MAX_JSON_CHARS) fail(`the theme is longer than ${THEME_MAX_JSON_CHARS} characters as JSON`)
  return args
}

/** Whether a hook's answer is one `theme.set` / `theme.clear` takes. */
export function isThemeResult(value: unknown): value is ThemeResult {
  if (!isRecord(value)) return false
  if (value.isDrawn === true) return typeof value.requestId === 'string' && value.requestId !== ''
  return (
    value.isDrawn === false &&
    typeof value.reason === 'string' &&
    (value.requestId === undefined || (typeof value.requestId === 'string' && value.requestId !== ''))
  )
}

function snapshotOf(plugin: string, args: ThemeSetArgs): ModThemeSnapshot {
  const backdrop = args.backdrop
  const isScene = backdrop !== undefined && backdrop !== false && 'scene' in backdrop
  const snapshot: ModThemeSnapshot = { plugin, requestId: isScene ? BACKDROP_REQUEST_ID : THEME_REQUEST_ID }
  if (isScene) {
    const glass = backdrop.glass
    snapshot.backdrop = {
      scene: backdrop.scene,
      glass:
        glass === false
          ? false
          : {
              blur: glass?.blur ?? THEME_GLASS_DEFAULT.blur,
              ...(glass?.tint !== undefined ? { tint: glass.tint } : {}),
              opacity: glass?.opacity ?? THEME_GLASS_DEFAULT.opacity,
            },
    }
  } else if (backdrop !== undefined && backdrop !== false) {
    snapshot.backdrop = backdrop
  }
  if (args.overrideColorScheme) snapshot.overrideColorScheme = args.overrideColorScheme
  if (args.colors) snapshot.colors = args.colors
  if (args.sound) snapshot.sound = args.sound
  if (args.style) snapshot.style = args.style
  return snapshot
}

/**
 * The session's one theme; `changed` runs after each change. The theme each
 * other plugin last set is kept behind it, so when the standing theme's
 * plugin unloads the latest of those stands again.
 */
export class ModThemeState {
  private standing: ModThemeSnapshot | undefined
  /** Replaced themes, one per plugin, oldest first. */
  private behind: ModThemeSnapshot[] = []

  constructor(private readonly changed: () => void) {}

  current(): ModThemeSnapshot | undefined {
    return this.standing
  }

  /** Whether the standing theme draws a scene. */
  hasScene(): boolean {
    const backdrop = this.standing?.backdrop
    return backdrop !== undefined && 'scene' in backdrop
  }

  /** `plugin`'s theme replaces whatever stood. */
  set(plugin: string, args: ThemeSetArgs): ModThemeSnapshot {
    const replaced = this.standing
    this.behind = this.behind.filter(each => each.plugin !== plugin && each.plugin !== replaced?.plugin)
    if (replaced && replaced.plugin !== plugin) this.behind.push(replaced)
    this.standing = snapshotOf(plugin, args)
    this.changed()
    return this.standing
  }

  /** Clears the standing theme, whoever set it, and every theme behind it. Whether one stood. */
  clear(): boolean {
    this.behind = []
    if (!this.standing) return false
    this.standing = undefined
    this.changed()
    return true
  }

  /** `plugin` unloaded or cleared its own: its theme goes, and the latest theme behind it stands. Whether the standing theme changed. */
  clearPlugin(plugin: string): boolean {
    this.behind = this.behind.filter(each => each.plugin !== plugin)
    if (this.standing?.plugin !== plugin) return false
    this.standing = this.behind.pop()
    this.changed()
    return true
  }
}

export const THEME_UNDRAWN_REASON = 'no page draws this session'
export const THEME_CLEARED_REASON = 'the theme was cleared'

/** Core of `theme.set`: the theme stands; it is drawn where a page draws the
 *  session, and waits for one otherwise. */
export function themeSetCore(state: ModThemeState, plugin: string, args: ThemeSetArgs, drawn: boolean): ThemeResult {
  const { requestId } = state.set(plugin, args)
  return drawn ? { isDrawn: true, requestId } : { isDrawn: false, requestId, reason: THEME_UNDRAWN_REASON }
}

/** Core of `theme.clear`: `plugin`'s own theme goes, as on its unload; another
 *  plugin's standing theme stays. `onStandingChanged` runs when the standing theme changed. */
export function themeClearCore(state: ModThemeState, plugin: string, onStandingChanged?: () => void): ThemeResult {
  if (state.clearPlugin(plugin)) onStandingChanged?.()
  return { isDrawn: false, reason: THEME_CLEARED_REASON }
}
