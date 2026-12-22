/**
 * Contract: the `ui.render` tree validator on the `desktop` surface (F-25):
 * which element, prop and value a tree may hold, within the bounds
 * `modRender.ts` declares. An invalid tree is refused with its reason. Pure.
 */

import { buttonActionProblem } from './modEngineActions'
import { PICTURE_MAX_BYTES, checkPicture } from './modPicture'
import { CARD_ELEMENTS, blurProblem, cardPartProblem, cardWords, holdsOf, isCardButton, type Within } from './modRenderParts'
import { SHADER_MAX_VALUES } from './shader/shaderForm'
import {
  DESKTOP_ELEMENTS,
  RENDER_HREF_MAX_CHARS,
  RENDER_MAX_DEPTH,
  RENDER_MAX_NODES,
  RENDER_MAX_OPTIONS,
  RENDER_SVG_MAX_CHARS,
  RENDER_TEXT_MAX_CHARS,
  drawsContent,
  type RenderElement,
} from './modRender'

const BOX_PROPS: ReadonlySet<string> = new Set([
  'key',
  'hover',
  'position',
  'top',
  'left',
  'right',
  'bottom',
  'flexDirection',
  'flexGrow',
  'flexShrink',
  'flexWrap',
  'alignItems',
  'alignSelf',
  'justifyContent',
  'gap',
  'columnGap',
  'rowGap',
  'width',
  'height',
  'minWidth',
  'minHeight',
  'margin',
  'marginX',
  'marginY',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'padding',
  'paddingX',
  'paddingY',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'borderStyle',
  'borderColor',
  'borderDimColor',
  'backgroundColor',
  'overflow',
  'overflowX',
  'overflowY',
  'mono',
  'blur',
  'display',
  'anchor',
])

const TEXT_PROPS: ReadonlySet<string> = new Set([
  'hover',
  'color',
  'backgroundColor',
  'dimColor',
  'size',
  'weight',
  'mono',
  'tabular',
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'inverse',
  'wrap',
  'maxLines',
  'dir',
])

/** A Text's `size` steps and `weight`s. */
export const TEXT_SIZES = ['caption', 'footnote', 'body', 'heading', 'title'] as const
export const TEXT_WEIGHTS = ['regular', 'medium', 'semibold', 'bold'] as const

const HOVER_PROPS: ReadonlySet<string> = new Set([
  'scope',
  'borderStyle',
  'borderColor',
  'borderDimColor',
  'backgroundColor',
  'display',
  'top',
  'left',
  'right',
  'bottom',
  'color',
  'dimColor',
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'inverse',
])

const BUTTON_PROPS: ReadonlySet<string> = new Set([
  'key',
  'label',
  'hotkey',
  'action',
  'plain',
  'dimColor',
  'variant',
  'role',
  'autoFocus',
  'hover',
])
const INPUT_PROPS: ReadonlySet<string> = new Set([
  'key',
  'label',
  'placeholder',
  'value',
  'submitLabel',
  'autoFocus',
  'rows',
])
const SELECT_PROPS: ReadonlySet<string> = new Set(['key', 'label', 'options', 'value', 'autoFocus'])
const LINK_PROPS: ReadonlySet<string> = new Set(['href', 'label'])
const CODE_PROPS: ReadonlySet<string> = new Set(['source', 'language', 'path', 'startLine', 'format', 'wrap'])
const MARKDOWN_PROPS: ReadonlySet<string> = new Set(['key', 'text', 'dimColor', 'pressableLinks'])
const SVG_PROPS: ReadonlySet<string> = new Set(['source', 'alt', 'width', 'height', 'isInteractive'])
const PROGRESS_PROPS: ReadonlySet<string> = new Set(['label', 'value', 'max', 'valueText', 'color'])
const IMAGE_PROPS: ReadonlySet<string> = new Set(['source', 'columns', 'rows', 'alt'])
const SHADER_PROPS: ReadonlySet<string> = new Set(['module', 'values'])
/** The longest `module` path a Shader may name. */
export const SHADER_MODULE_MAX_CHARS = 1_024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `value` has the SHAPE of a render answer — an object with a string
 *  `type` — so the dispatcher counts it as an answer. The full check is
 *  `validateRenderTree`, whose refusal draws the engine's own. */
export function isRenderAnswer(value: unknown): boolean {
  return isRecord(value) && typeof value.type === 'string' && value.type !== ''
}

/** "`href` is `https:` (or `http://localhost`) and bounded, or the tree is
 *  refused." */
export function isAllowedHref(href: string): boolean {
  if (href.length > RENDER_HREF_MAX_CHARS) return false
  if (!/^[\x21-\x7e]+$/.test(href)) return false
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return false
  }
  if (url.username !== '' || url.password !== '') return false
  if (url.href !== href) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
}

/** One digit, lowercase letter or ASCII punctuation mark (`/`); anything
 *  else, a space or an uppercase letter included, is not a hotkey. */
export function isHotkey(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-z!-/:-@[-`{-~]$/.test(value)
}

/** The text a Text, Markdown or Code carries: bounded, "tab and newline its
 *  only control characters". */
function textProblem(text: string, what: string): string | null {
  if (text.length > RENDER_TEXT_MAX_CHARS) return `${what} is longer than ${RENDER_TEXT_MAX_CHARS} characters`
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return `${what} holds a control character`
  return null
}

type Problem = string

function propsProblem(
  props: unknown,
  allowed: ReadonlySet<string>,
  element: string,
): Problem | null {
  if (props === undefined || props === null) return null
  if (!isRecord(props)) return `${element}'s props are not an object`
  for (const key of Object.keys(props)) {
    const value = props[key]
    // A prop set to `undefined` (`color={cond ? 'red' : undefined}`) is an absent prop.
    if (value === undefined) continue
    // JSX puts `key` on any element: an identity hint wherever it is not required.
    if (key === 'key') {
      if (typeof value !== 'string' && typeof value !== 'number') return `${element}'s key is not a string or a number`
      continue
    }
    if (!allowed.has(key)) return `${element} does not take a prop named "${key}"`
    if (key === 'hover') {
      if (!isRecord(value)) return `${element}'s hover is not an object`
      for (const hoverKey of Object.keys(value)) {
        const hoverValue = value[hoverKey]
        if (hoverValue === undefined) continue
        if (!HOVER_PROPS.has(hoverKey)) return `${element}'s hover does not take "${hoverKey}"`
        if (typeof hoverValue !== 'string' && typeof hoverValue !== 'number' && typeof hoverValue !== 'boolean') {
          return `${element}'s hover.${hoverKey} is not a string, a number or a boolean`
        }
      }
      continue
    }
    if (key === 'options' || key === 'pressableLinks' || (element === 'Shader' && key === 'values') || (element === 'Image' && key === 'source')) continue
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      return `${element}'s ${key} is not a string, a number or a boolean`
    }
  }
  return null
}

function pressProblem(press: unknown, element: string): Problem | null {
  if (!isRecord(press)) return `${element} carries no handler (it was not built by the surface's table)`
  if (typeof press.plugin !== 'string' || press.plugin === '') return `${element}'s handler names no plugin`
  if (typeof press.handle !== 'number' || !Number.isInteger(press.handle)) return `${element}'s handler has no handle`
  return null
}

function keyProblem(props: Record<string, unknown>, element: string): Problem | null {
  if (typeof props.key !== 'string' || props.key === '') return `${element} has no key`
  if (props.key.length > 256) return `${element}'s key is longer than 256 characters`
  return null
}

/** `anchors`: whether a Box may carry `anchor` (a `BesidePrompt` cell's). */
type Walk = { nodes: number; anchors?: boolean; pictureBytes: number }

function partProblem(node: Record<string, unknown>, type: string): Problem | null {
  if (node.part === undefined) return null
  if (type !== 'Box' && type !== 'Text') return `${type} takes no part`
  const part = node.part
  if (!isRecord(part) || typeof part.plugin !== 'string' || part.plugin === '') return `${type}'s part names no plugin`
  return null
}

function nodeProblem(node: unknown, depth: number, walk: Walk, within: Within): Problem | null {
  if (typeof node === 'string') {
    return textProblem(node, 'a string')
  }
  if (!isRecord(node)) return 'a node is neither an element nor a string'
  walk.nodes += 1
  if (walk.nodes > RENDER_MAX_NODES) return `the tree holds more than ${RENDER_MAX_NODES} nodes`
  if (depth > RENDER_MAX_DEPTH) return `the tree nests deeper than ${RENDER_MAX_DEPTH}`
  const type = node.type
  if (typeof type !== 'string') return 'a node has no type'
  if (type === 'engine') {
    if (within === 'text') return 'a Text holds an engine node'
    if (within === 'button' || within === 'buttonText') return 'a Button holds an engine node'
    if (typeof node.ref !== 'number' || !Number.isInteger(node.ref) || node.ref < 0) {
      return 'an engine node has no ref'
    }
    return null
  }
  if (!(DESKTOP_ELEMENTS as readonly string[]).includes(type)) {
    return `this surface draws no element named "${type}"`
  }
  const children = node.children
  const isLeaf = type !== 'Box' && type !== 'Text' && type !== 'Link' && type !== 'Button' && type !== 'Shader'
  if (isLeaf && children !== undefined && !(Array.isArray(children) && children.length === 0)) {
    return `${type} takes no children`
  }
  if (within === 'text' && type !== 'Text' && type !== 'Link') {
    return `a Text holds a ${type}; a Text holds strings and inline elements`
  }
  if (within === 'buttonText' && type !== 'Text') return `a Text in a Button holds a ${type}; it holds strings and Texts`
  if (within === 'button' && type !== 'Text') {
    if (!CARD_ELEMENTS.has(type)) return `a Button holds a ${type}; a Button holds strings, Texts, Boxes, Images and still Svgs`
    const misfit = cardPartProblem(type, node.props)
    if (misfit) return misfit
  }
  const parted = partProblem(node, type)
  if (parted) return parted
  const props = node.props
  switch (type) {
    case 'Box': {
      const problem = propsProblem(props, BOX_PROPS, 'Box')
      if (problem) return problem
      if (isRecord(props) && props.anchor !== undefined) {
        if (!walk.anchors) return "Box's anchor is for the floating Box of a BesidePrompt cell alone"
        if (props.anchor !== 'above') return "Box's anchor is not 'above'"
      }
      if (isRecord(props)) {
        if (props.overflowX !== undefined && props.overflowX !== 'visible' && props.overflowX !== 'scroll') {
          return 'Box\'s overflowX is not "visible" or "scroll"'
        }
        if (props.overflowY !== undefined && props.overflowY !== 'scroll') return 'Box\'s overflowY is not "scroll"'
        if (props.mono !== undefined && typeof props.mono !== 'boolean') return "Box's mono is not a boolean"
      }
      break
    }
    case 'Text': {
      const problem = propsProblem(props, TEXT_PROPS, 'Text')
      if (problem) return problem
      if (isRecord(props)) {
        if (props.size !== undefined && !(TEXT_SIZES as readonly unknown[]).includes(props.size)) {
          return `Text's size is not one of ${TEXT_SIZES.join(', ')}`
        }
        if (props.weight !== undefined && !(TEXT_WEIGHTS as readonly unknown[]).includes(props.weight)) {
          return `Text's weight is not one of ${TEXT_WEIGHTS.join(', ')}`
        }
        if (props.maxLines !== undefined && !(typeof props.maxLines === 'number' && Number.isInteger(props.maxLines) && props.maxLines >= 1)) {
          return "Text's maxLines is not a whole number of at least 1"
        }
        if (props.dir !== undefined && props.dir !== 'ltr' && props.dir !== 'rtl') return 'Text\'s dir is not "ltr" or "rtl"'
      }
      break
    }
    case 'Button': {
      if (!isRecord(props)) return 'Button has no props'
      const problem = propsProblem(props, BUTTON_PROPS, 'Button') ?? keyProblem(props, 'Button')
      if (problem) return problem
      // A child other than a string or a Text is refused by the walk below.
      const labelled =
        Array.isArray(children) && children.some(child => drawsContent(child) || (isRecord(child) && child.type !== 'Text'))
      if (props.label !== undefined ? typeof props.label !== 'string' : !labelled) return 'Button has no label'
      if (props.label === undefined && isCardButton(children) && cardWords(children) === '') {
        return 'Button has no label, and its card no text or alt to name it by'
      }
      if (props.hotkey !== undefined && !isHotkey(props.hotkey)) {
        return 'Button\'s hotkey is not one digit, lowercase letter or ASCII punctuation mark'
      }
      if (props.variant !== undefined && props.variant !== 'primary' && props.variant !== 'secondary') {
        return 'Button\'s variant is not "primary" or "secondary"'
      }
      if (props.role !== undefined && props.role !== 'dismiss') return 'Button\'s role is not "dismiss"'
      const acting = buttonActionProblem(props.action)
      if (acting) return acting
      const pressing = pressProblem(node.press, 'Button')
      if (pressing) return pressing
      break
    }
    case 'Input': {
      if (!isRecord(props)) return 'Input has no props'
      const problem = propsProblem(props, INPUT_PROPS, 'Input') ?? keyProblem(props, 'Input')
      if (problem) return problem
      for (const field of ['label', 'placeholder', 'value', 'submitLabel'] as const) {
        const value = props[field]
        if (value === undefined) continue
        if (typeof value !== 'string') return `Input's ${field} is not a string`
        const bad = textProblem(value, `Input's ${field}`)
        if (bad) return bad
      }
      if (props.rows !== undefined && !(typeof props.rows === 'number' && Number.isInteger(props.rows) && props.rows >= 1)) {
        return 'Input\'s rows is not a whole number of at least 1'
      }
      const pressing = pressProblem(node.press, 'Input')
      if (pressing) return pressing
      break
    }
    case 'Select': {
      if (!isRecord(props)) return 'Select has no props'
      const problem = propsProblem(props, SELECT_PROPS, 'Select') ?? keyProblem(props, 'Select')
      if (problem) return problem
      const options = props.options
      if (!Array.isArray(options) || options.length === 0) return 'Select has no options'
      if (options.length > RENDER_MAX_OPTIONS) return `Select has more than ${RENDER_MAX_OPTIONS} options`
      const seen = new Set<string>()
      for (const option of options) {
        if (!isRecord(option) || typeof option.value !== 'string') return 'a Select option has no value'
        if (option.label !== undefined && typeof option.label !== 'string') return 'a Select option\'s label is not a string'
        if (seen.has(option.value)) return `Select's options repeat the value "${option.value}"`
        seen.add(option.value)
      }
      const pressing = pressProblem(node.press, 'Select')
      if (pressing) return pressing
      break
    }
    case 'Link': {
      if (!isRecord(props)) return 'Link has no props'
      const problem = propsProblem(props, LINK_PROPS, 'Link')
      if (problem) return problem
      if (typeof props.href !== 'string' || !isAllowedHref(props.href)) {
        return 'Link\'s href is not an https: URL (or http://localhost) spelled as new URL(href).href'
      }
      break
    }
    case 'Code': {
      if (!isRecord(props)) return 'Code has no props'
      const problem = propsProblem(props, CODE_PROPS, 'Code')
      if (problem) return problem
      if (typeof props.source !== 'string') return 'Code has no source'
      const bad = textProblem(props.source, 'Code\'s source')
      if (bad) return bad
      if (props.format !== undefined && props.format !== 'source' && props.format !== 'diff') {
        return 'Code\'s format is not "source" or "diff"'
      }
      if (props.wrap !== undefined && props.wrap !== 'wrap' && props.wrap !== 'truncate-end') {
        return 'Code\'s wrap is not "wrap" or "truncate-end"'
      }
      break
    }
    case 'Markdown': {
      if (!isRecord(props)) return 'Markdown has no props'
      const problem = propsProblem(props, MARKDOWN_PROPS, 'Markdown')
      if (problem) return problem
      if (typeof props.text !== 'string') return 'Markdown has no text'
      const bad = textProblem(props.text, 'Markdown\'s text')
      if (bad) return bad
      if (props.pressableLinks !== undefined) {
        const links = props.pressableLinks
        if (!Array.isArray(links) || links.length > 256 || links.some(l => typeof l !== 'string' || l.length > RENDER_HREF_MAX_CHARS)) {
          return 'Markdown\'s pressableLinks is not a list of at most 256 strings'
        }
      }
      if (node.press !== undefined) {
        const pressing = pressProblem(node.press, 'Markdown')
        if (pressing) return pressing
        const keyed = keyProblem(props, 'Markdown')
        if (keyed) return keyed
      }
      break
    }
    case 'Svg': {
      if (!isRecord(props)) return 'Svg has no props'
      const problem = propsProblem(props, SVG_PROPS, 'Svg')
      if (problem) return problem
      if (typeof props.source !== 'string') return 'Svg has no source'
      if (props.source.length > RENDER_SVG_MAX_CHARS) return `Svg's source is longer than ${RENDER_SVG_MAX_CHARS} characters`
      if (!/^\s*<svg(\s|>|\/)/i.test(props.source)) return 'Svg\'s source is not an <svg> document'
      if (typeof props.alt !== 'string') return 'Svg has no alt'
      break
    }
    case 'Image': {
      const problem = propsProblem(props, IMAGE_PROPS, 'Image')
      if (problem) return problem
      const checked = checkPicture(props)
      if ('problem' in checked) return checked.problem
      walk.pictureBytes += checked.bytes
      if (walk.pictureBytes > PICTURE_MAX_BYTES) return `the tree's Images carry more than ${PICTURE_MAX_BYTES} bytes together`
      break
    }
    case 'Shader': {
      const problem = shaderProblem(node, props)
      if (problem) return problem
      break
    }
    case 'Progress': {
      if (!isRecord(props)) return 'Progress has no props'
      const problem = propsProblem(props, PROGRESS_PROPS, 'Progress')
      if (problem) return problem
      if (typeof props.label !== 'string' || props.label.trim() === '') return 'Progress has no label'
      const badLabel = textProblem(props.label, 'Progress\'s label')
      if (badLabel) return badLabel
      for (const figure of ['value', 'max'] as const) {
        if (props[figure] !== undefined && typeof props[figure] !== 'number') return `Progress's ${figure} is not a number`
      }
      if (props.valueText !== undefined) {
        if (typeof props.valueText !== 'string') return 'Progress\'s valueText is not a string'
        const bad = textProblem(props.valueText, 'Progress\'s valueText')
        if (bad) return bad
      }
      if (props.color !== undefined && (typeof props.color !== 'string' || props.color === '')) return 'Progress\'s color is not a color'
      break
    }
  }
  if (children !== undefined) {
    if (!Array.isArray(children)) return `${type}'s children is not a list`
    for (const child of children) {
      const holds = holdsOf(type, within)
      const problem = nodeProblem(child, depth + 1, walk, holds)
      if (problem) return problem
    }
  }
  return null
}

/** What is wrong with a Shader node's props, stamp or children; null when
 *  nothing is. */
function shaderProblem(node: Record<string, unknown>, props: unknown): Problem | null {
  if (!isRecord(props)) return 'Shader has no props'
  const problem = propsProblem(props, SHADER_PROPS, 'Shader')
  if (problem) return problem
  if (typeof props.module !== 'string' || props.module === '') return 'Shader has no module'
  if (props.module.length > SHADER_MODULE_MAX_CHARS) return `Shader's module is longer than ${SHADER_MODULE_MAX_CHARS} characters`
  if (props.values !== undefined) {
    if (!isRecord(props.values)) return "Shader's values is not a record of numbers"
    const names = Object.keys(props.values)
    if (names.length > SHADER_MAX_VALUES) return `Shader's values names ${names.length} values; ${SHADER_MAX_VALUES} at most`
    for (const name of names) {
      const value = props.values[name]
      if (typeof value !== 'number' || !Number.isFinite(value)) return `Shader's value ${name} is not a finite number`
    }
  }
  if (node.shader !== undefined) {
    const stamp = node.shader
    if (!isRecord(stamp) || typeof stamp.plugin !== 'string' || stamp.plugin === '') return "Shader's stamp names no plugin"
  }
  const children = node.children
  if (!Array.isArray(children) || children.length !== 1 || !isRecord(children[0]) || children[0].type !== 'Svg') {
    return 'Shader holds one Svg, the scene it plays over'
  }
  return null
}

/**
 * Why a tree's Shaders stand where they may not (F-25): outside a
 * `Backdrop`, more than one, or one held by anything but Boxes from the root.
 * Null when they stand where they may.
 */
export function shaderPlacementProblem(tree: unknown, isBackdrop: boolean): Problem | null {
  let count = 0
  let misplaced = false
  const visit = (node: unknown, inBoxes: boolean, depth: number): void => {
    if (!isRecord(node) || depth > RENDER_MAX_DEPTH) return
    if (node.type === 'Shader') {
      count += 1
      if (!inBoxes) misplaced = true
      return
    }
    if (Array.isArray(node.children)) for (const child of node.children) visit(child, inBoxes && node.type === 'Box', depth + 1)
  }
  visit(tree, true, 0)
  if (count === 0) return null
  if (!isBackdrop) return 'a Shader draws in a Backdrop alone'
  if (count > 1) return 'a Backdrop draws one Shader at most'
  if (misplaced) return 'a Shader stands at the root or in a Box'
  return null
}

/** The tree's one Shader, if it holds one. */
export function shaderNodeIn(tree: unknown): (RenderElement & { type: 'Shader' }) | undefined {
  if (!isRecord(tree)) return undefined
  if (tree.type === 'Shader') return tree as RenderElement & { type: 'Shader' }
  if (!Array.isArray(tree.children)) return undefined
  for (const child of tree.children) {
    const found = shaderNodeIn(child)
    if (found) return found
  }
  return undefined
}

export type RenderValidation = { ok: true; tree: RenderElement } | { ok: false; reason: string }

/** Whether `tree` is one the desktop surface draws; the reason when not.
 *  `anchors`: a Box may carry `anchor` (a `BesidePrompt` cell). */
export function validateRenderTree(tree: unknown, options: { anchors?: boolean } = {}): RenderValidation {
  if (typeof tree === 'string') return { ok: false, reason: 'the answer is a string, not an element' }
  const problem =
    nodeProblem(tree, 0, { nodes: 0, pictureBytes: 0, ...(options.anchors ? { anchors: true } : {}) }, 'block') ?? blurProblem(tree)
  if (problem) return { ok: false, reason: problem }
  return { ok: true, tree: tree as RenderElement }
}
