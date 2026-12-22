/**
 * Contract: the `Image` element of a `ui.render` tree (F-25): a still picture in
 * a box of cells, with the words a surface that cannot draw it shows instead.
 * Checks the props and says which sources the page can draw. Pure.
 */

/** The most bytes of picture one tree carries, all its Images together. */
export const PICTURE_MAX_BYTES = 2 * 1_048_576
/** The longest side the page draws, in pixels; a larger picture shows its `alt`. */
export const PICTURE_MAX_SIDE = 4_096
/** An Image's `columns` and `rows`, at most. */
export const PICTURE_MAX_CELLS = 255
const PICTURE_ALT_MAX_CHARS = 10_000
const PICTURE_NAME_MAX_CHARS = 4_096

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The bytes `text` decodes to, or null when it is no padded base64. */
export function base64Length(text: string): number | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null
  return (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0)
}

const isCount = (value: unknown, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max

/** How many bytes a source carries (0 for a named one), or why it is refused. */
function sourceBytes(source: unknown): number | string {
  if (!isRecord(source)) return 'Image has no source'
  const kinds = ['png', 'rgba', 'file', 'shm'].filter(kind => source[kind] !== undefined)
  if (kinds.length !== 1) return "Image's source is one of { png }, { rgba }, { file } or { shm }"
  const kind = kinds[0]!
  const value = source[kind]
  if (typeof value !== 'string' || value === '') return `Image's source.${kind} is not a non-empty string`
  const isSized = kind === 'rgba' || (kind === 'shm' || kind === 'file' ? source.format !== 'png' : false)
  if (isSized && !(isCount(source.width, Number.MAX_SAFE_INTEGER) && isCount(source.height, Number.MAX_SAFE_INTEGER))) {
    return "Image's source needs a width and a height in whole pixels"
  }
  if (kind === 'file' || kind === 'shm') {
    if (value.length > PICTURE_NAME_MAX_CHARS) return `Image's source.${kind} is longer than ${PICTURE_NAME_MAX_CHARS} characters`
    const formats = kind === 'file' ? ['png', 'rgba', 'rgb'] : ['rgba', 'rgb']
    if (!formats.includes(source.format as string)) return `Image's source.format is not one of ${formats.join(', ')}`
    return 0
  }
  // Checked by length first: a source past the bound is never scanned.
  if (value.length > Math.ceil(PICTURE_MAX_BYTES / 3) * 4) return `Image's source is over ${PICTURE_MAX_BYTES} bytes`
  const bytes = base64Length(value)
  if (bytes === null) return `Image's source.${kind} is not base64`
  if (kind === 'rgba' && bytes !== (source.width as number) * (source.height as number) * 4) {
    return "Image's source.rgba is not width × height × 4 bytes"
  }
  return bytes
}

/** The bytes an Image's props carry, or `{ problem }` saying why they are refused. */
export function checkPicture(props: unknown): { bytes: number } | { problem: string } {
  if (!isRecord(props)) return { problem: 'Image has no props' }
  for (const size of ['columns', 'rows'] as const) {
    if (!isCount(props[size], PICTURE_MAX_CELLS)) return { problem: `Image's ${size} is not a whole number from 1 to ${PICTURE_MAX_CELLS}` }
  }
  if (typeof props.alt !== 'string') return { problem: 'Image has no alt' }
  if (props.alt.length > PICTURE_ALT_MAX_CHARS) return { problem: `Image's alt is longer than ${PICTURE_ALT_MAX_CHARS} characters` }
  const bytes = sourceBytes(props.source)
  return typeof bytes === 'string' ? { problem: bytes } : { bytes }
}

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n'

/** The size a PNG's header states, or null when the bytes do not open as one. */
export function pngSize(base64: string): { width: number; height: number } | null {
  let head: string
  try {
    head = atob(base64.slice(0, 32))
  } catch {
    return null
  }
  if (head.length < 24 || !head.startsWith(PNG_SIGNATURE) || head.slice(12, 16) !== 'IHDR') return null
  const at = (offset: number): number =>
    ((head.charCodeAt(offset) << 24) | (head.charCodeAt(offset + 1) << 16) | (head.charCodeAt(offset + 2) << 8) | head.charCodeAt(offset + 3)) >>> 0
  return { width: at(16), height: at(20) }
}

/** The picture the page can draw from a checked source, or null: its `alt` shows. */
export type DrawablePicture = { kind: 'png'; base64: string } | { kind: 'rgba'; base64: string; width: number; height: number }

export function drawablePicture(source: unknown): DrawablePicture | null {
  if (!isRecord(source)) return null
  const fits = (width: number, height: number): boolean =>
    width >= 1 && height >= 1 && width <= PICTURE_MAX_SIDE && height <= PICTURE_MAX_SIDE
  if (typeof source.png === 'string') {
    const size = pngSize(source.png)
    return size && fits(size.width, size.height) ? { kind: 'png', base64: source.png } : null
  }
  if (typeof source.rgba === 'string' && typeof source.width === 'number' && typeof source.height === 'number') {
    return fits(source.width, source.height) ? { kind: 'rgba', base64: source.rgba, width: source.width, height: source.height } : null
  }
  return null
}

/**
 * `tree` with each Image's bytes left out, so it shows its `alt`: what a client
 * on another device is sent. The same object when it holds none.
 */
export function withoutPictureBytes<T>(tree: T): T {
  if (!isRecord(tree)) return tree
  if (tree.type === 'Image') {
    const props = isRecord(tree.props) ? tree.props : {}
    return { ...tree, props: { ...props, source: null } }
  }
  if (!Array.isArray(tree.children)) return tree
  const children = tree.children.map(withoutPictureBytes)
  return children.some((child, i) => child !== (tree.children as unknown[])[i]) ? { ...tree, children } : tree
}
