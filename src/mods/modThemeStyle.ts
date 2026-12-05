/**
 * The `style` attribute of `$.theme.set` (F-25): how a surface draws the
 * conversation's own rows, as a rule for the words of a message, its
 * headings, each kind of message and a tool call's row. Pure checks: a value
 * out of range is refused naming the key and its range.
 * Security: shape, range and size only; the page judges what it paints.
 */

import {
  fail,
  gradientOf,
  isNumberIn,
  isRecord,
  isThemeColor,
  onlyKeys,
  vectorOf,
  type ColorCheck,
  type ThemeGradient,
  type ThemeVector,
} from './modThemeGround'

/** The message colors a palette may give for each mode, beside the names a
 *  ground takes. */
export const THEME_MESSAGE_COLOR_NAMES = [
  'bg-user-message',
  'text-user-message',
  'bg-assistant-message',
  'text-assistant-message',
] as const
export const THEME_GENERIC_FONTS = ['sans', 'serif', 'mono', 'code', 'cursive'] as const
export const THEME_FONT_WEIGHTS = ['regular', 'medium', 'semibold', 'bold'] as const

/** One part's rule, checked: the keys its part takes, each in range. */
export type ThemeStyleRule = Record<string, unknown> & {
  fill?: { gradient: ThemeGradient } | { vector: ThemeVector }
}
export type ThemeStyle = {
  Text?: ThemeStyleRule
  Heading?: ThemeStyleRule
  UserMessage?: ThemeStyleRule | ThemeStyleRule[]
  AssistantMessage?: ThemeStyleRule | ThemeStyleRule[]
  ToolUse?: ThemeStyleRule
}

/** The most primitive values a style holds, and its most characters as JSON. */
export const THEME_STYLE_MAX_VALUES = 1_500
export const THEME_STYLE_MAX_JSON_CHARS = 65_536
/** The most rules a message takes as a list. */
const MESSAGE_RULES_MAX = 4

const TYPE_KEYS = ['color', 'fontFamily', 'fontSize', 'fontWeight', 'italic', 'letterSpacing', 'lineHeight'] as const
const PADDING_KEYS = ['padding', 'paddingX', 'paddingY', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const
const BOX_KEYS = ['backgroundColor', 'fill', 'radius', 'borderColor', 'borderWidth', 'shadow', ...PADDING_KEYS] as const

const styleColorOf: ColorCheck = (value, where) => {
  if (!isThemeColor(value) && !(THEME_MESSAGE_COLOR_NAMES as readonly unknown[]).includes(value)) {
    fail(`${where} must be a raw color, "transparent", a design-system color name or a message color name`)
  }
  return value as string
}

function numberOf(rule: Record<string, unknown>, key: string, low: number, high: number, where: string): void {
  if (rule[key] !== undefined && !isNumberIn(rule[key], low, high)) fail(`${where}.${key} must be from ${low} to ${high}`)
}

function fontFamilyOf(rule: Record<string, unknown>, where: string): void {
  if (rule.fontFamily === undefined) return
  const family = rule.fontFamily
  if (!Array.isArray(family) || family.length !== 1 || !(THEME_GENERIC_FONTS as readonly unknown[]).includes(family[0])) {
    fail(`${where}.fontFamily must be a list of one of ${THEME_GENERIC_FONTS.join(', ')}`)
  }
}

function typeOf(rule: Record<string, unknown>, where: string): void {
  if (rule.color !== undefined) styleColorOf(rule.color, `${where}.color`)
  fontFamilyOf(rule, where)
  numberOf(rule, 'fontSize', 11, 28, where)
  if (rule.fontWeight !== undefined && !(THEME_FONT_WEIGHTS as readonly unknown[]).includes(rule.fontWeight)) {
    fail(`${where}.fontWeight must be one of ${THEME_FONT_WEIGHTS.join(', ')}`)
  }
  if (rule.italic !== undefined && typeof rule.italic !== 'boolean') fail(`${where}.italic must be a boolean`)
  numberOf(rule, 'letterSpacing', -1, 4, where)
  numberOf(rule, 'lineHeight', 12, 48, where)
  if (typeof rule.lineHeight === 'number' && typeof rule.fontSize === 'number' && rule.lineHeight < rule.fontSize) {
    fail(`${where}.lineHeight is points, not a multiple, and must be no less than fontSize`)
  }
}

function fillOf(value: unknown, where: string): { gradient: ThemeGradient } | { vector: ThemeVector } {
  if (!isRecord(value)) fail(`${where} must be { gradient } or { vector }`)
  onlyKeys(value, ['gradient', 'vector'], where)
  if ((value.gradient === undefined) === (value.vector === undefined)) fail(`${where} must name exactly one of gradient or vector`)
  return value.gradient !== undefined
    ? { gradient: gradientOf(value.gradient, `${where}.gradient`, styleColorOf) }
    : { vector: vectorOf(value.vector, `${where}.vector`, styleColorOf, true) }
}

function boxOf(rule: Record<string, unknown>, where: string): void {
  if (rule.backgroundColor !== undefined) styleColorOf(rule.backgroundColor, `${where}.backgroundColor`)
  if (rule.fill !== undefined) rule.fill = fillOf(rule.fill, `${where}.fill`)
  if (rule.radius !== undefined) {
    const radius = rule.radius
    const isOne = isNumberIn(radius, 0, 64)
    const isFour = Array.isArray(radius) && radius.length === 4 && radius.every(corner => isNumberIn(corner, 0, 64))
    if (!isOne && !isFour) fail(`${where}.radius must be from 0 to 64: one for every corner, or four`)
  }
  if (rule.borderColor !== undefined) styleColorOf(rule.borderColor, `${where}.borderColor`)
  numberOf(rule, 'borderWidth', 0, 8, where)
  if (rule.shadow !== undefined && rule.shadow !== 'none') {
    const shadow = rule.shadow
    if (!isRecord(shadow)) fail(`${where}.shadow must be { x?, y?, blur?, color } or "none"`)
    onlyKeys(shadow, ['x', 'y', 'blur', 'color'], `${where}.shadow`)
    numberOf(shadow, 'x', -16, 16, `${where}.shadow`)
    numberOf(shadow, 'y', -16, 16, `${where}.shadow`)
    numberOf(shadow, 'blur', 0, 32, `${where}.shadow`)
    styleColorOf(shadow.color, `${where}.shadow.color`)
  }
  for (const key of PADDING_KEYS) numberOf(rule, key, 0, 48, where)
}

type Part = 'type' | 'message' | 'tool'

/** One rule at `where`, as a copy holding its checked values. */
function ruleOf(value: unknown, where: string, part: Part): ThemeStyleRule {
  if (!isRecord(value)) fail(`${where} must be an object`)
  const rule: Record<string, unknown> = { ...value }
  if (part === 'type') {
    onlyKeys(rule, TYPE_KEYS, where)
    typeOf(rule, where)
  } else if (part === 'message') {
    onlyKeys(rule, [...TYPE_KEYS, ...BOX_KEYS, 'rotate'], where)
    typeOf(rule, where)
    boxOf(rule, where)
    numberOf(rule, 'rotate', -3, 3, where)
  } else {
    onlyKeys(rule, ['color', 'fontFamily', ...BOX_KEYS], where)
    if (rule.color !== undefined) styleColorOf(rule.color, `${where}.color`)
    fontFamilyOf(rule, where)
    boxOf(rule, where)
  }
  return rule as ThemeStyleRule
}

function messageOf(value: unknown, where: string): ThemeStyleRule | ThemeStyleRule[] {
  if (!Array.isArray(value)) return ruleOf(value, where, 'message')
  if (value.length < 1 || value.length > MESSAGE_RULES_MAX) fail(`${where} takes a list of 1 to ${MESSAGE_RULES_MAX} rules`)
  return value.map((rule: unknown, index: number) => ruleOf(rule, `${where}[${index}]`, 'message'))
}

function valuesIn(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + valuesIn(item), 0)
  if (isRecord(value)) return Object.values(value).reduce((sum: number, item) => sum + valuesIn(item), 0)
  return 1
}

/** `style` checked: a rule per part, each value in range, the whole bounded. */
export function themeStyleOf(value: unknown): ThemeStyle {
  if (!isRecord(value)) fail('style must be an object of Text, Heading, UserMessage, AssistantMessage, ToolUse')
  onlyKeys(value, ['Text', 'Heading', 'UserMessage', 'AssistantMessage', 'ToolUse'], 'style')
  const style: ThemeStyle = {}
  if (value.Text !== undefined) style.Text = ruleOf(value.Text, 'style.Text', 'type')
  if (value.Heading !== undefined) style.Heading = ruleOf(value.Heading, 'style.Heading', 'type')
  if (value.UserMessage !== undefined) style.UserMessage = messageOf(value.UserMessage, 'style.UserMessage')
  if (value.AssistantMessage !== undefined) style.AssistantMessage = messageOf(value.AssistantMessage, 'style.AssistantMessage')
  if (value.ToolUse !== undefined) style.ToolUse = ruleOf(value.ToolUse, 'style.ToolUse', 'tool')
  if (valuesIn(style) > THEME_STYLE_MAX_VALUES) fail(`style holds more than ${THEME_STYLE_MAX_VALUES} values: give it fewer rules, stops or paths`)
  if (JSON.stringify(style).length > THEME_STYLE_MAX_JSON_CHARS) {
    fail(`style is longer than ${THEME_STYLE_MAX_JSON_CHARS} characters as JSON: shorten its path data`)
  }
  return style
}
