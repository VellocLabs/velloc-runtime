/**
 * The limits a backdrop scene's SVG is drawn within (F-25): how deep its tags
 * and brackets nest, and how many filters, linked parts and custom properties
 * it holds. A scan of the source text; nothing is parsed into a document.
 */

export const SCENE_MAX_TAG_DEPTH = 128
export const SCENE_MAX_FILTER_TAGS = 512
/** Patterns, masks, clip paths and markers together. */
export const SCENE_MAX_LINKED_PARTS = 256
/** Tag depth times links. */
export const SCENE_MAX_DEPTH_TIMES_LINKS = 4_096
export const SCENE_MAX_BRACKET_DEPTH = 128
/** Bracket depth times custom properties. */
export const SCENE_MAX_BRACKETS_TIMES_PROPERTIES = 2_048

const LINKED_PARTS = new Set(['pattern', 'mask', 'clippath', 'marker'])
/** A tag's text holds no `<`, so a scan from one `<` ends at the next one. */
const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:"[^"<]*"|'[^'<]*'|[^<>"'])*)>/g

/** `source` without its comments; a comment left open keeps the rest. */
function withoutComments(source: string): string {
  let text = ''
  let from = 0
  for (;;) {
    const open = source.indexOf('<!--', from)
    if (open < 0) break
    const close = source.indexOf('-->', open + 4)
    if (close < 0) break
    text += source.slice(from, open)
    from = close + 3
  }
  return text + source.slice(from)
}

function bracketDepthOf(source: string): number {
  let depth = 0
  let deepest = 0
  for (const char of source) {
    if (char === '(' || char === '[' || char === '{') deepest = Math.max(deepest, ++depth)
    else if ((char === ')' || char === ']' || char === '}') && depth > 0) depth -= 1
  }
  return deepest
}

/**
 * Why a scene's SVG `source` is past the limits, as one line saying what to
 * change; null when it is within them. Tags are counted as written, so an
 * attribute value with no quotes around it can count a flat scene as nested.
 */
export function sceneLimitProblem(source: string): string | null {
  const text = withoutComments(source)
  let depth = 0
  let deepest = 0
  let filters = 0
  let linked = 0
  let uses = 0
  let ids = 0
  for (const tag of text.matchAll(TAG)) {
    const name = tag[2]!.toLowerCase()
    const rest = tag[3] ?? ''
    if (tag[1] === '/') {
      if (depth > 0) depth -= 1
      continue
    }
    if (/\sid\s*=/.test(rest)) ids += 1
    if (name.startsWith('fe')) filters += 1
    if (LINKED_PARTS.has(name)) linked += 1
    if (name === 'use') uses += 1
    if (rest.trimEnd().endsWith('/')) {
      deepest = Math.max(deepest, depth + 1)
      continue
    }
    deepest = Math.max(deepest, ++depth)
  }
  if (deepest > SCENE_MAX_TAG_DEPTH) return `the scene nests its tags ${deepest} deep, past ${SCENE_MAX_TAG_DEPTH}: flatten its groups`
  if (filters > SCENE_MAX_FILTER_TAGS) return `the scene holds ${filters} filter tags, past ${SCENE_MAX_FILTER_TAGS}: use fewer filters`
  if (linked > SCENE_MAX_LINKED_PARTS) {
    return `the scene holds ${linked} patterns, masks, clip paths and markers, past ${SCENE_MAX_LINKED_PARTS}: use fewer`
  }
  const links = Math.min(linked + uses, ids)
  if (deepest * links > SCENE_MAX_DEPTH_TIMES_LINKS) {
    return `the scene's tag depth (${deepest}) times its links (${links}) is past ${SCENE_MAX_DEPTH_TIMES_LINKS}: nest less, or link fewer parts`
  }
  const brackets = bracketDepthOf(text)
  if (brackets > SCENE_MAX_BRACKET_DEPTH) return `the scene nests its brackets ${brackets} deep, past ${SCENE_MAX_BRACKET_DEPTH}: simplify its expressions`
  const properties = new Set(text.match(/(?<![\w-])--[A-Za-z_][\w-]*(?=\s*:)/g) ?? []).size
  if (brackets * properties > SCENE_MAX_BRACKETS_TIMES_PROPERTIES) {
    return `the scene's bracket depth (${brackets}) times its custom properties (${properties}) is past ${SCENE_MAX_BRACKETS_TIMES_PROPERTIES}: use fewer of either`
  }
  return null
}

/** The first `Svg` of `tree` past the scene limits, as its reason; null when none is. */
export function sceneTreeProblem(tree: unknown): string | null {
  if (typeof tree !== 'object' || tree === null) return null
  const node = tree as { type?: unknown; props?: { source?: unknown }; children?: unknown }
  if (node.type === 'Svg' && typeof node.props?.source === 'string') return sceneLimitProblem(node.props.source)
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const problem = sceneTreeProblem(child)
      if (problem) return problem
    }
  }
  return null
}

/** Whether any Box of `tree` sets a `blur`. */
export function holdsBlur(tree: unknown): boolean {
  if (typeof tree !== 'object' || tree === null) return false
  const node = tree as { props?: { blur?: unknown } | null; children?: unknown }
  return node.props?.blur !== undefined || (Array.isArray(node.children) && node.children.some(holdsBlur))
}
