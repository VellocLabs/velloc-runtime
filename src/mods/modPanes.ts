/**
 * The panes a slot's plugins opened (F-25): one per (plugin, id), in open order.
 * `isPlaced` and `isShown` come from the seats clients report (`mods.seat`); with no
 * seat ever reported, all are placed. An asked or focused open is published state
 * the client acts on, not a call into it.
 */

import { isRawThemeColor } from './modTheme'

export type ModPaneOpenArgs = {
  id: string
  title?: string
  focus?: true
  closeOnEscape?: true
  holdToasts?: true
  /** What the surface paints under the body while the pane is shown: a theme
   *  key, a raw color or `transparent`. Each open sets it anew. */
  backgroundColor?: string
  /** `widget`: a request for the small form of a minimized pane. Velloc's
   *  surface has no widgets and opens the pane as if it were absent. `full`:
   *  the whole window while the person asked for it, has not left it and
   *  nothing asks them (F-25). */
  placement?: 'widget' | 'full'
  /** The call resolves once the pane has closed ({@link ModPaneClosed}). */
  wait?: true
  rows?: number
  columns?: number
}

const THEME_KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/

/** A pane's `backgroundColor`: a raw color, `transparent`, or a theme key
 *  (a key the surface has no counterpart for keeps the surface's own look). */
export function isPaneBackground(value: unknown): value is string {
  return isRawThemeColor(value) || (typeof value === 'string' && THEME_KEY.test(value))
}

/** `$.ui.open`'s answer (the contract's `UiOpenResult`). */
export type ModPaneOpenResult = { isPlaced: true } | { isPlaced: false; reason: string }

/** A waited open's answer: whose close ended it and the JSON `value` it
 *  carried, absent where it carried none. */
export type ModPaneClosed = { isPlaced: true; origin: { kind: ModPaneCloseOrigin }; value?: unknown }

/** The longest `value` a close carries, as JSON text (characters). */
export const PANE_CLOSE_VALUE_MAX_CHARS = 100_000

/** Whether `value` is plain JSON data a close may carry: finite numbers,
 *  strings, booleans, null, arrays and plain objects, at most
 *  {@link PANE_CLOSE_VALUE_MAX_CHARS} as JSON text. */
export function isPaneCloseValue(value: unknown): boolean {
  const plain = (each: unknown, depth: number): boolean => {
    if (depth > 64) return false
    if (each === null || typeof each === 'string' || typeof each === 'boolean') return true
    if (typeof each === 'number') return Number.isFinite(each)
    if (Array.isArray(each)) return each.every(item => plain(item, depth + 1))
    if (typeof each !== 'object') return false
    const proto: unknown = Object.getPrototypeOf(each)
    if (proto !== Object.prototype && proto !== null) return false
    return Object.values(each as Record<string, unknown>).every(item => plain(item, depth + 1))
  }
  return plain(value, 0) && JSON.stringify(value).length <= PANE_CLOSE_VALUE_MAX_CHARS
}

export type ModPane = {
  plugin: string
  id: string
  title: string
  /** True for the pane in front of the roster; the rest are tabs. Where a
   *  client sees it is the seats' ({@link ModPaneRegistry.listFor}). */
  isShown: boolean
  /** "True while the person has given it the keyboard." Velloc's client
   *  reports no keyboard ownership yet: always false. */
  isFocused: boolean
  isPlaced: boolean
  closeOnEscape: boolean
  holdToasts: boolean
  /** Whether an open of the person's (a command, a prompt, a press) is
   *  still to be shown: a docked client answers it by showing the pane. Set
   *  until a seat shows the pane, so a later unasked open keeps it. */
  asked: boolean
  /** Whether an open with `focus` is still to be shown, which a docked
   *  client answers as it does an asked one. Set until a seat shows the
   *  pane. */
  focus: boolean
  /** Its latest open's place in the slot's opens, from 1. */
  openSeq: number
  /** Its latest open asked for the whole window (`placement: 'full'`). */
  wantsFull: boolean
  /** Seated in the whole window now: asked by the person, not left, and
   *  nothing asking them. At most one pane of a slot at a time. */
  isFull: boolean
  rows?: number
  columns?: number
  backgroundColor?: string
}

export type ModPaneCloseOrigin = 'plugin' | 'person' | 'unload'

/** Where one client draws a session's panes (`mods.seat`). `dock-visible`
 *  names the pane whose tab is active, absent when another tab is.
 *  `dock-hidden` names the mod's own opens it would bring into view
 *  (`places`: all, or the listed panes), absent for none. */
export type ModPaneSeat =
  | { kind: 'inline' }
  | { kind: 'dock-visible'; showing?: { plugin: string; id: string } }
  | { kind: 'dock-hidden'; places?: 'all' | readonly { plugin: string; id: string }[] }

/** Why an unasked open waits: no window showing the session has its panes
 *  in view; it is seated when one that does attaches. */
export const PANE_WAITS_REASON =
  'no window showing this session has its panes in view; the pane is placed when one does'

/** Why a `focus` open waits: no window shows the session. */
export const FOCUS_PANE_WAITS_REASON = 'no window shows this session; the pane is placed when one does'

/** A pane's identity across plugins: two plugins may each open `clock`. */
export function paneKeyOf(plugin: string, id: string): string {
  return `${plugin}\u0000${id}`
}

export class ModPaneRegistry {
  private readonly panes = new Map<string, ModPane>()
  private shown: string | undefined
  /** The panes opened with `focus`: "a pane opened with `focus` … takes the
   *  keys", so `$.ui.focus` may move its ring (`modPage.ts`). */
  private readonly keyed = new Set<string>()
  /** Each client's seat, by its connection id. */
  private readonly seats = new Map<string, ModPaneSeat>()
  /** Whether any client ever reported a seat: until one does, every pane is
   *  placed and the front one shown (a headless run, a test). */
  private seatsKnown = false
  private opens = 0
  /** Something is asking the person (a `$.ui.ask`, a permission prompt):
   *  no pane is seated full meanwhile. */
  private asking = false
  /** The waited opens of each pane, settled when it closes. */
  private readonly waiters = new Map<string, Array<(closed: ModPaneClosed) => void>>()

  constructor(private readonly onChanged: () => void = () => {}) {}

  list(): ModPane[] {
    return [...this.panes.values()]
  }

  /** "Lists this plugin's own open panes … in open order, placed ones
   *  first" — `isShown` as the seats see it. Copies. */
  listFor(plugin: string): ModPane[] {
    const own = this.list().filter(pane => pane.plugin === plugin)
    return [...own.filter(pane => pane.isPlaced), ...own.filter(pane => !pane.isPlaced)].map(pane => ({
      ...pane,
      isShown: this.isSeen(pane),
    }))
  }

  get(plugin: string, id: string): ModPane | undefined {
    return this.panes.get(paneKeyOf(plugin, id))
  }

  /** `$.ui.open`: a new pane, in front; an open id retitled in place, and
   *  brought to the front when `focus` asks for it or the person did.
   *  `asked`: the person's command, prompt or press is behind it. */
  open(plugin: string, args: ModPaneOpenArgs, asked = false): ModPaneOpenResult {
    const key = paneKeyOf(plugin, args.id)
    const title = typeof args.title === 'string' && args.title !== '' ? args.title : args.id
    const held = this.panes.get(key)
    const placeable =
      asked || this.placesUnasked(plugin, args.id) || (args.focus === true && this.placesFocused())
    this.opens += 1
    if (args.focus) this.keyed.add(key)
    const wantsFull = args.placement === 'full'
    // Only the person's ask earns the whole window; an unasked open keeps a
    // standing one (a retitle) and an open without `full` gives it up.
    const earnsFull = wantsFull && asked && !this.asking
    if (held) {
      held.title = title
      held.closeOnEscape = args.closeOnEscape === true
      held.holdToasts = args.holdToasts === true
      held.isPlaced ||= placeable
      held.asked ||= asked
      held.focus ||= args.focus === true
      held.openSeq = this.opens
      held.wantsFull = wantsFull
      if (!wantsFull) held.isFull = false
      else if (earnsFull) held.isFull = true
      if (args.rows !== undefined) held.rows = args.rows
      if (args.columns !== undefined) held.columns = args.columns
      if (args.backgroundColor !== undefined) held.backgroundColor = args.backgroundColor
      else delete held.backgroundColor
      if (args.focus || asked) this.show(key)
    } else {
      this.panes.set(key, {
        plugin,
        id: args.id,
        title,
        isShown: false,
        isFocused: false,
        isPlaced: placeable,
        closeOnEscape: args.closeOnEscape === true,
        holdToasts: args.holdToasts === true,
        asked,
        focus: args.focus === true,
        openSeq: this.opens,
        wantsFull,
        isFull: earnsFull,
        ...(args.rows !== undefined ? { rows: args.rows } : {}),
        ...(args.columns !== undefined ? { columns: args.columns } : {}),
        ...(args.backgroundColor !== undefined ? { backgroundColor: args.backgroundColor } : {}),
      })
      // A new pane is the one in front — what the person asked for, or what
      // a plugin just put up.
      this.show(key)
    }
    if (this.panes.get(key)!.isFull) this.onlyFull(key)
    this.settleShown()
    this.onChanged()
    // A `focus` open is placed only while a window shows the session, a pane
    // placed earlier included.
    if (args.focus === true && !placeable) return { isPlaced: false, reason: FOCUS_PANE_WAITS_REASON }
    return this.panes.get(key)!.isPlaced ? { isPlaced: true } : { isPlaced: false, reason: PANE_WAITS_REASON }
  }

  /** Removes the pane; true when one was there. Its waited opens resolve
   *  with `origin` and `value`. The event around it (`ui.close`) is the
   *  runtime's. */
  close(plugin: string, id: string, origin: ModPaneCloseOrigin = 'plugin', value?: unknown): boolean {
    const key = paneKeyOf(plugin, id)
    if (!this.panes.delete(key)) return false
    this.keyed.delete(key)
    this.settleWaits(key, origin, value)
    if (this.shown === key) {
      this.shown = undefined
      const last = [...this.panes.keys()].pop()
      if (last !== undefined) this.show(last)
    }
    this.onChanged()
    return true
  }

  /** Resolves once the open pane closes; a pane not open resolves at once
   *  as closed by `unload`. */
  waitClose(plugin: string, id: string): Promise<ModPaneClosed> {
    const key = paneKeyOf(plugin, id)
    if (!this.panes.has(key)) return Promise.resolve({ isPlaced: true, origin: { kind: 'unload' } })
    return new Promise(resolve => {
      this.waiters.set(key, [...(this.waiters.get(key) ?? []), resolve])
    })
  }

  /** The person left the whole window (Escape, back): the pane returns to
   *  its dock or inline seat. True when it changed. */
  leaveFull(plugin: string, id: string): boolean {
    const pane = this.panes.get(paneKeyOf(plugin, id))
    if (!pane?.isFull) return false
    pane.isFull = false
    this.onChanged()
    return true
  }

  /** The person gives a pane whose latest open asked for the whole window
   *  that seat again; refused while something asks them. True when it
   *  changed. */
  enterFull(plugin: string, id: string): boolean {
    const key = paneKeyOf(plugin, id)
    const pane = this.panes.get(key)
    if (!pane || !pane.wantsFull || pane.isFull || this.asking) return false
    pane.isFull = true
    this.onlyFull(key)
    this.show(key)
    this.onChanged()
    return true
  }

  /** Something began (true) or stopped (false) asking the person. Its start
   *  returns every full pane to its seat; its end seats none full again. */
  setAsking(asking: boolean): void {
    this.asking = asking
    if (!asking) return
    let changed = false
    for (const pane of this.panes.values()) {
      if (!pane.isFull) continue
      pane.isFull = false
      changed = true
    }
    if (changed) this.onChanged()
  }

  /** The person clicked a tab: that pane is in front. */
  showPane(plugin: string, id: string): boolean {
    const key = paneKeyOf(plugin, id)
    if (!this.panes.has(key) || this.shown === key) return false
    this.show(key)
    this.onChanged()
    return true
  }

  /** A client's seat for this session (`mods.seat`); null when it no longer
   *  draws the session (it left, or shows another one). A seat that places
   *  panes places every waiting one; a seat whose panes are out of view
   *  places the waiting `focus` ones. */
  setSeat(client: string, seat: ModPaneSeat | null): void {
    if (seat) {
      this.seats.set(client, seat)
      this.seatsKnown = true
    } else {
      this.seats.delete(client)
    }
    const focused = this.placesFocused()
    let placed = false
    for (const pane of this.panes.values()) {
      if (pane.isPlaced || !(this.placesUnasked(pane.plugin, pane.id) || (pane.focus && focused))) continue
      pane.isPlaced = true
      placed = true
    }
    if (this.settleShown() || placed) this.onChanged()
  }

  /** The plugin is gone (unloaded, its worker lost): its panes with it —
   *  "`unload` drops a pane nothing draws any more … it is gone before the
   *  hooks hear of it". Returns the ids dropped. */
  clearPlugin(plugin: string): string[] {
    const dropped: string[] = []
    for (const [key, pane] of [...this.panes]) {
      if (pane.plugin !== plugin) continue
      this.panes.delete(key)
      this.keyed.delete(key)
      this.settleWaits(key, 'unload')
      dropped.push(pane.id)
      if (this.shown === key) this.shown = undefined
    }
    if (dropped.length === 0) return dropped
    if (this.shown === undefined) {
      const last = [...this.panes.keys()].pop()
      if (last !== undefined) this.show(last)
    }
    this.onChanged()
    return dropped
  }

  clear(): void {
    if (this.panes.size === 0) return
    for (const key of this.panes.keys()) this.settleWaits(key, 'unload')
    this.panes.clear()
    this.keyed.clear()
    this.shown = undefined
    this.onChanged()
  }

  /** Whether the pane was opened with `focus`, so it holds the keys. */
  takesKeys(plugin: string, id: string): boolean {
    return this.keyed.has(paneKeyOf(plugin, id))
  }

  /** Whether an unasked open of this pane is placed now: some client draws
   *  panes or would bring this one into view, or none ever said where it
   *  does. */
  private placesUnasked(plugin: string, id: string): boolean {
    if (!this.seatsKnown) return true
    for (const seat of this.seats.values()) {
      if (seat.kind !== 'dock-hidden') return true
      const places = seat.places
      if (places === 'all') return true
      if (places?.some(pane => pane.plugin === plugin && pane.id === id)) return true
    }
    return false
  }

  /** Whether a `focus` open is placed now: some client shows the session,
   *  its panes in view or not, or none ever said where it does. */
  private placesFocused(): boolean {
    return !this.seatsKnown || this.seats.size > 0
  }

  /** Whether some client shows the pane now. */
  private isSeen(pane: ModPane): boolean {
    if (!pane.isPlaced) return false
    if (!this.seatsKnown) return pane.isShown
    for (const seat of this.seats.values()) {
      if (seat.kind === 'inline' && pane.isShown) return true
      if (seat.kind === 'dock-visible' && seat.showing?.plugin === pane.plugin && seat.showing.id === pane.id) {
        return true
      }
    }
    return false
  }

  /** Clears `asked` and `focus` on the panes a seat shows now: those opens
   *  are answered. True when any changed. */
  private settleShown(): boolean {
    if (!this.seatsKnown) return false
    let changed = false
    for (const pane of this.panes.values()) {
      if ((pane.asked || pane.focus) && this.isSeen(pane)) {
        pane.asked = false
        pane.focus = false
        changed = true
      }
    }
    return changed
  }

  private settleWaits(key: string, origin: ModPaneCloseOrigin, value?: unknown): void {
    const waiting = this.waiters.get(key)
    if (!waiting) return
    this.waiters.delete(key)
    const closed: ModPaneClosed = { isPlaced: true, origin: { kind: origin }, ...(value !== undefined ? { value } : {}) }
    for (const resolve of waiting) resolve(closed)
  }

  /** One pane of the slot holds the whole window: `key` keeps it. */
  private onlyFull(key: string): void {
    for (const [each, pane] of this.panes) if (each !== key) pane.isFull = false
  }

  private show(key: string): void {
    for (const [each, pane] of this.panes) pane.isShown = each === key
    this.shown = key
  }
}
