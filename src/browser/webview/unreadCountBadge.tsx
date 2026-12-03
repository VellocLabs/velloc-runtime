import { useLayoutEffect, useRef, useSyncExternalStore, type FC } from 'react'
import { useT } from './i18n'
import { useModUi } from '../../components/assistant-ui/mod-ui-context'

/**
 * A session row's unread reply count (F-17): a ring and number in the
 * theme's red, `1`–`9`, then `9+`. Where that red would not stand out from
 * the row's ground (contrast under 3:1 against the sidebar or the hovered
 * row), ring and number take the sidebar's text colour instead.
 */

export type Rgb = readonly [number, number, number]

/** WCAG relative luminance of an sRGB colour (0–255 channels). */
function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two opaque colours, 1–21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The least contrast a badge colour needs against each ground it sits on. */
export const BADGE_MIN_CONTRAST = 3

/** Whether the red stands out from every ground; else the text colour is used. */
export function redStandsOut(red: Rgb, grounds: readonly Rgb[]): boolean {
  return grounds.every(ground => contrastRatio(red, ground) >= BADGE_MIN_CONTRAST)
}

let canvasContext: CanvasRenderingContext2D | null | undefined

/** Sets the fill to `value`; false when the canvas does not parse it (the fill would keep its old value). */
function setFill(ctx: CanvasRenderingContext2D, value: string): boolean {
  ctx.fillStyle = 'black'
  ctx.fillStyle = value
  const overBlack = ctx.fillStyle
  ctx.fillStyle = 'white'
  ctx.fillStyle = value
  return ctx.fillStyle === overBlack
}

/** `layers` (CSS colours, bottom first) painted over white, read back as sRGB; null where there is no canvas or a layer does not parse. */
function paintedRgb(layers: readonly string[]): Rgb | null {
  if (canvasContext === undefined) {
    canvasContext =
      typeof document === 'undefined'
        ? null
        : (document.createElement('canvas').getContext('2d', { willReadFrequently: true }) ?? null)
  }
  const ctx = canvasContext
  if (!ctx) return null
  ctx.clearRect(0, 0, 1, 1)
  for (const layer of ['white', ...layers]) {
    if (!setFill(ctx, layer)) return null
    ctx.fillRect(0, 0, 1, 1)
  }
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return [r, g, b]
}

const RED = 'var(--destructive)'
const TEXT = 'var(--sidebar-foreground)'
const choices = new Map<string, string>()

/** The badge colour for the tokens in effect at `element`, cached by their values. */
function badgeColorAt(element: HTMLElement): string {
  const style = getComputedStyle(element)
  const read = (name: string) => style.getPropertyValue(name).trim()
  const red = read('--destructive')
  const page = read('--background')
  const sidebar = read('--sidebar')
  const hover = read('--sidebar-row-hover')
  const key = `${red}|${page}|${sidebar}|${hover}`
  const known = choices.get(key)
  if (known) return known
  let choice = RED
  if (red && sidebar) {
    // A translucent sidebar shows the page beneath it.
    const base = page ? [page, sidebar] : [sidebar]
    const ground = paintedRgb(base)
    const redRgb = paintedRgb([...base, red])
    const hoverRgb = hover ? paintedRgb([...base, hover]) : null
    if (ground && redRgb) {
      const grounds = hoverRgb ? [ground, hoverRgb] : [ground]
      if (!redStandsOut(redRgb, grounds)) choice = TEXT
    }
  }
  choices.set(key, choice)
  return choice
}

// A host theme lands as inline tokens and a class on <html>: re-check then.
let themeVersion = 0
const themeListeners = new Set<() => void>()
let themeObserver: MutationObserver | null = null

function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener)
  if (!themeObserver && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      themeVersion += 1
      for (const l of themeListeners) l()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
  }
  return () => {
    themeListeners.delete(listener)
    if (themeListeners.size === 0) {
      themeObserver?.disconnect()
      themeObserver = null
    }
  }
}

export const UnreadCountBadge: FC<{ count: number }> = ({ count }) => {
  const t = useT()
  const ref = useRef<HTMLSpanElement | null>(null)
  // Re-checked when the host theme (tokens on <html>) or the mod theme changes.
  const version = useSyncExternalStore(subscribeTheme, () => themeVersion, () => 0)
  const modTheme = useModUi().theme
  useLayoutEffect(() => {
    const element = ref.current
    if (element) element.style.setProperty('--unread-badge', badgeColorAt(element))
  }, [version, modTheme])
  return (
    <span
      ref={ref}
      data-slot="session-row-unread"
      data-count={count}
      className="-ms-1 mt-0.5 inline-flex h-4 min-w-4 shrink-0 self-start items-center justify-center rounded-full border-[1.5px] border-current px-1 text-[10px] font-medium leading-none tabular-nums text-(--unread-badge)"
    >
      <span aria-hidden>{count > 9 ? '9+' : count}</span>
      <span className="sr-only">{t('sidebar.unreadCount', { count })}</span>
    </span>
  )
}
