/** The rules of a card Button and of a blurred Box in a mod's tree (F-25). Pure. */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** What holds a node: a Box (or the root), a Text, a Button (or a Box of its
 *  card), or a Text inside a Button. */
export type Within = 'block' | 'text' | 'button' | 'buttonText'

/** What a child of a `type` node held `within` is held by. */
export function holdsOf(type: string, within: Within): Within {
  if (within === 'buttonText') return 'buttonText'
  if (within === 'button') return type === 'Text' ? 'buttonText' : 'button'
  if (type === 'Button') return 'button'
  return within === 'text' || type === 'Text' ? 'text' : 'block'
}

/** What a card Button holds beside strings and Texts. */
export const CARD_ELEMENTS: ReadonlySet<string> = new Set(['Box', 'Image', 'Svg'])

const BOX_OFFSETS = ['top', 'left', 'right', 'bottom'] as const
const isNegative = (value: unknown): boolean => typeof value === 'number' && value < 0

/** Why a Box or an Svg may not stand in a card Button, whose whole face is one
 *  press; null when it may. */
export function cardPartProblem(type: string, props: unknown): string | null {
  if (!isRecord(props)) return null
  if (type === 'Svg') return props.isInteractive === true ? 'a Button holds an interactive Svg' : null
  if (type !== 'Box') return null
  if (props.overflowX === 'scroll' || props.overflowY === 'scroll') return 'a Button holds a Box that scrolls'
  if (props.blur !== undefined) return 'a Button holds a Box with a blur'
  if (props.position === 'absolute') return 'a Button holds a Box drawn position: "absolute"'
  if (BOX_OFFSETS.some(side => props[side] !== undefined)) return 'a Button holds a Box with an offset'
  if (Object.keys(props).some(name => /^(margin|padding|gap|columnGap|rowGap)/.test(name) && isNegative(props[name]))) {
    return 'a Button holds a Box with negative spacing'
  }
  if (isRecord(props.hover) && props.hover.display !== undefined) return 'a Button holds a Box with a hover display'
  return null
}

/** Whether a Button's children make it a card: a Box, a picture or a drawing among them. */
export function isCardButton(children: unknown): boolean {
  return Array.isArray(children) && children.some(child => isRecord(child) && CARD_ELEMENTS.has(child.type as string))
}

/** A card's words: its texts and its pictures' `alt`s in order, a space apart. */
export function cardWords(children: unknown): string {
  const words: string[] = []
  const visit = (node: unknown): string => {
    if (typeof node === 'string') return node
    if (!isRecord(node)) return ''
    if (node.type === 'Text') return (Array.isArray(node.children) ? node.children : []).map(visit).join('')
    if (node.type === 'Image' || node.type === 'Svg') return isRecord(node.props) && typeof node.props.alt === 'string' ? node.props.alt : ''
    for (const child of Array.isArray(node.children) ? node.children : []) keep(child)
    return ''
  }
  const keep = (node: unknown): void => {
    const word = visit(node).trim()
    if (word !== '') words.push(word)
  }
  for (const child of Array.isArray(children) ? children : []) keep(child)
  return words.join(' ')
}

/** The most Boxes with a `blur` one tree holds, and its largest value, in cells. */
export const RENDER_MAX_BLURS = 4
export const RENDER_MAX_BLUR = 4

/**
 * Why a tree's blurred Boxes stand where they may not (F-25): past the count,
 * beside a drawing of the engine's own, not taken out of the flow, or holding
 * anything but fills, texts and still drawings. Null when they may.
 */
export function blurProblem(tree: unknown): string | null {
  let blurs = 0
  let engines = 0
  let problem: string | null = null
  const visit = (node: unknown, inBlur: boolean): void => {
    if (problem !== null || !isRecord(node)) return
    if (node.type === 'engine') engines += 1
    const props = isRecord(node.props) ? node.props : {}
    const isBlurred = node.type === 'Box' && props.blur !== undefined
    const children = Array.isArray(node.children) ? node.children : []
    if (inBlur) {
      if (node.type !== 'Box' && node.type !== 'Text' && node.type !== 'Svg') problem = `a Box with a blur holds a ${String(node.type)}`
      else if (node.type === 'Svg' && props.isInteractive === true) problem = 'a Box with a blur holds an interactive Svg'
      else if (isBlurred) problem = 'a Box with a blur holds another'
      else if (props.overflowX === 'scroll' || props.overflowY === 'scroll') problem = 'a Box with a blur holds a Box that scrolls'
      else if (node.type === 'Box' && props.overflow === 'hidden') problem = 'a Box with a blur holds a Box with overflow: "hidden"'
      else if (isRecord(props.hover) && props.hover.display !== undefined) problem = 'a Box with a blur holds a hover display'
    }
    if (isBlurred) {
      blurs += 1
      if (typeof props.blur !== 'number' || !(props.blur >= 0 && props.blur <= RENDER_MAX_BLUR)) {
        problem ??= `Box's blur is not a number from 0 to ${RENDER_MAX_BLUR}`
      }
      const floats = (each: unknown): boolean => isRecord(each) && isRecord(each.props) && each.props.position === 'absolute'
      if (!floats(node) && !children.some(floats)) problem ??= 'a Box with a blur is position: "absolute" or has a child that is'
    }
    for (const child of children) visit(child, inBlur || isBlurred)
  }
  visit(tree, false)
  if (problem !== null || blurs === 0) return problem
  if (blurs > RENDER_MAX_BLURS) return `the tree holds more than ${RENDER_MAX_BLURS} Boxes with a blur`
  return engines > 0 ? "a tree with a blur holds a drawing of the engine's own" : null
}
