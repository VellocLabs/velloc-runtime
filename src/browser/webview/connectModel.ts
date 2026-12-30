/**
 * The way from "no model" to a model and back (F-17). The first screen names
 * the way chosen, Settings → Models opens on it, and once a model is usable the
 * window returns to the session. Page state only: nothing of it is remembered.
 */
import { useSyncExternalStore } from 'react'

export type ConnectWay = 'subscription' | 'keyOrLocal' | 'more'

/** `way`: null points none of them out. `providerId`: open this provider's form instead of the menu. */
export type ConnectRequest = { way: ConnectWay | null; providerId?: string }

/** What came of an invite, said under the message box until the next send or another session. */
export type InviteNotice = { kind: 'usable' | 'waiting' | 'replaced'; name: string; id: string } | { kind: 'notUsed' }

export type ConnectModelState = {
  /** Set until the Models page opened on it. */
  request: ConnectRequest | null
  /** A person sent to Settings by a request comes back once a model is usable. */
  returning: boolean
  /** A key or sign-in is being checked: what is listed meanwhile is not usable yet. */
  checking: boolean
  /** Providers whose last check failed during this visit to Settings: listed, perhaps, but no reason to return. */
  unproven: readonly string[]
  /** The provider the person connected last; a new object each time. */
  connected: { providerId: string } | null
  /** The provider whose key was last turned down. */
  rejected: string | null
  notice: InviteNotice | null
}

const NONE: readonly string[] = []
const START: ConnectModelState = { request: null, returning: false, checking: false, unproven: NONE, connected: null, rejected: null, notice: null }

let state = START
const listeners = new Set<() => void>()
const change = (patch: Partial<ConnectModelState>): void => {
  const keys = Object.keys(patch) as (keyof ConnectModelState)[]
  if (keys.every(key => state[key] === patch[key])) return
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const connectModelState = (): ConnectModelState => state
export const useConnectModel = (): ConnectModelState => useSyncExternalStore(subscribe, connectModelState, connectModelState)

/** Asks Settings → Models to open on `way`; the caller opens Settings. */
export function requestConnect(way: ConnectWay | null, providerId?: string): void {
  change({ request: { way, providerId }, returning: true })
}
/** The Models page opened on the request. */
export const connectLanded = (): void => change({ request: null })
/** Settings was left, by whichever way. */
export const endConnect = (): void => change({ request: null, returning: false, checking: false, unproven: NONE })
export const noteChecking = (checking: boolean): void => change({ checking })
export function noteProven(providerId: string, isProven: boolean): void {
  if (state.unproven.includes(providerId) !== isProven) return
  change({ unproven: isProven ? state.unproven.filter(id => id !== providerId) : [...state.unproven, providerId] })
}
/** The person's key, sign-in or server for the provider was accepted. */
export function noteConnected(providerId: string): void {
  noteProven(providerId, true)
  change({ connected: { providerId } })
}
export const noteKeyRejected = (providerId: string | null): void => change({ rejected: providerId })
export const noteInvite = (notice: InviteNotice | null): void => change({ notice })

/** Shows the first step of the session on screen and moves the focus to it. */
type ShowModelStep = () => void
const shown: ShowModelStep[] = []

/** The session on screen offers its model step until the returned release is called. */
export function offerModelStep(show: ShowModelStep): () => void {
  shown.push(show)
  return () => { shown.splice(shown.indexOf(show), 1) }
}

/** False when nothing on screen has the step. */
export function showModelStep(): boolean {
  const show = shown.at(-1)
  show?.()
  return show !== undefined
}

/** The message box on screen, if any. */
export function shownComposer(): HTMLElement | undefined {
  const boxes = document.querySelectorAll<HTMLElement>('[data-testid="composer-input"]')
  return [...boxes].find(box => box.offsetParent !== null)
}

/** Test seam. */
export function resetConnectModelForTest(): void {
  shown.length = 0
  change(START)
}
