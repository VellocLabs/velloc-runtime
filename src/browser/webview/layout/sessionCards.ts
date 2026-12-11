/**
 * The session card stack's model (F-9): which information cards exist, the
 * person's order and Show choices for them, and the figures each card reads
 * from the session's change history. Pure; the stack component and the
 * layout blob share it.
 */

/** The information cards, in their default order. Mod panes are not here:
 *  they always follow these cards and are neither hidden nor reordered. */
export const SESSION_CARD_IDS = ['environment', 'context', 'outputs', 'changes', 'connectors', 'tasks'] as const
export type SessionCardId = (typeof SESSION_CARD_IDS)[number]

/** The person's choices: `order` names every card once; `hidden` the ones
 *  unticked in the Show menu. */
export type SessionCardPrefs = {
  order: SessionCardId[]
  hidden: SessionCardId[]
  /** The topbar toggle: whether the stack docks at the transcript's corner. */
  shown: boolean
}

export function isSessionCardId(value: unknown): value is SessionCardId {
  return typeof value === 'string' && (SESSION_CARD_IDS as readonly string[]).includes(value)
}

export function defaultSessionCardPrefs(): SessionCardPrefs {
  return { order: [...SESSION_CARD_IDS], hidden: [], shown: true }
}

/**
 * Security: the prefs come from client storage, so anything may be there.
 * Unknown ids and repeats are dropped; a card the stored order does not name
 * (one added after it was written) joins at its default position.
 */
export function sanitizeSessionCardPrefs(raw: unknown): SessionCardPrefs {
  if (typeof raw !== 'object' || raw === null) return defaultSessionCardPrefs()
  const obj = raw as Record<string, unknown>
  const order: SessionCardId[] = []
  if (Array.isArray(obj.order)) {
    for (const id of obj.order) {
      if (isSessionCardId(id) && !order.includes(id)) order.push(id)
    }
  }
  SESSION_CARD_IDS.forEach((id, defaultIndex) => {
    if (order.includes(id)) return
    order.splice(Math.min(defaultIndex, order.length), 0, id)
  })
  const hidden: SessionCardId[] = []
  if (Array.isArray(obj.hidden)) {
    for (const id of obj.hidden) {
      if (isSessionCardId(id) && !hidden.includes(id)) hidden.push(id)
    }
  }
  return { order, hidden, shown: obj.shown !== false }
}

export function setSessionCardHidden(
  prefs: SessionCardPrefs,
  id: SessionCardId,
  hidden: boolean,
): SessionCardPrefs {
  const isHidden = prefs.hidden.includes(id)
  if (isHidden === hidden) return prefs
  return {
    ...prefs,
    hidden: hidden ? [...prefs.hidden, id] : prefs.hidden.filter(each => each !== id),
  }
}

/**
 * Move the card at `from` to `to` among `shown` (the cards drawn now, in
 * order). Cards not drawn keep their slots in `order`, so a card that is
 * empty today comes back where the person last left it.
 */
export function moveShownSessionCard(
  prefs: SessionCardPrefs,
  shown: readonly SessionCardId[],
  from: number,
  to: number,
): SessionCardPrefs {
  if (from === to || from < 0 || to < 0 || from >= shown.length || to >= shown.length) return prefs
  const moved = [...shown]
  const [card] = moved.splice(from, 1)
  moved.splice(to, 0, card)
  const shownSet = new Set(shown)
  let next = 0
  const order = prefs.order.map(id => (shownSet.has(id) ? moved[next++] : id))
  return { ...prefs, order }
}

export { sessionChangeFigures, type SessionChangeFigures } from '@/utils/sessionChangeDigest'

/** How many rows a card list shows before Show more (Outputs files, Changes sub-agents). */
export const CARD_LIST_FOLDED_LIMIT = 5

export type OutputFileKind = 'code' | 'image' | 'note' | 'file'

const IMAGE_SUFFIXES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'])
const NOTE_SUFFIXES = new Set(['md', 'mdx', 'markdown', 'rst'])
const CODE_SUFFIXES = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift',
  'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'cs', 'm', 'mm', 'php', 'lua', 'dart', 'scala',
  'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'sql', 'html', 'htm', 'css', 'scss', 'less',
  'vue', 'svelte', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'gn', 'gni', 'mojom', 'proto',
])

/** The icon kind for a file by its suffix; anything unknown is a plain file. */
export function outputFileKind(path: string): OutputFileKind {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return 'file'
  const suffix = name.slice(dot + 1).toLowerCase()
  if (IMAGE_SUFFIXES.has(suffix)) return 'image'
  if (NOTE_SUFFIXES.has(suffix)) return 'note'
  if (CODE_SUFFIXES.has(suffix)) return 'code'
  return 'file'
}

/** The prefs with the stack toggle set; the same object when unchanged. */
export function setSessionCardsShown(prefs: SessionCardPrefs, shown: boolean): SessionCardPrefs {
  return prefs.shown === shown ? prefs : { ...prefs, shown }
}
