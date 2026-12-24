/**
 * Opening a session straight into voice (F-24): the desktop's composer opens
 * the remote page in a browser window with the session, and whether to talk or
 * dictate, named in the link's fragment beside the pairing. The page keeps the
 * request for the tab until that session's composer takes it, once.
 * Security: the request names a session to show and starts listening in it, with
 * no press where this address may already use the microphone. The pairing
 * decides what the page may do.
 */
export type VoiceLaunchMode = 'talk' | 'dictate'
export type VoiceLaunch = { sessionId: string; mode: VoiceLaunchMode }

const SESSION_PARAM = 'voice'
const MODE_PARAM = 'voiceMode'
const STORAGE_KEY = 'nexus.voiceLaunch'
// The page may reload once while it boots; a request older than this is not acted on.
const KEPT_MS = 2 * 60_000

/** `value` as a launch, or null when it is not one. */
export function voiceLaunchOf(value: unknown): VoiceLaunch | null {
  if (typeof value !== 'object' || value === null) return null
  const { sessionId, mode } = value as Record<string, unknown>
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return null
  if (mode !== 'talk' && mode !== 'dictate') return null
  return { sessionId, mode }
}

/** The fragment parameters that carry `launch`, to follow the pairing's. */
export function voiceLaunchFragment(launch: VoiceLaunch): string {
  return new URLSearchParams({ [SESSION_PARAM]: launch.sessionId, [MODE_PARAM]: launch.mode }).toString()
}

/** Keeps the launch a location hash names, for this tab. */
export function keepVoiceLaunch(hash: string | undefined, now = Date.now()): void {
  const params = new URLSearchParams((hash ?? '').replace(/^#/, ''))
  const launch = voiceLaunchOf({ sessionId: params.get(SESSION_PARAM), mode: params.get(MODE_PARAM) })
  if (launch) keep(launch, now)
}

function keep(launch: VoiceLaunch, now: number): void {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify({ ...launch, until: now + KEPT_MS }))
  } catch {
    // Without storage the page opens where it was and waits for a press.
  }
}

let received = 0
const receivers = new Set<() => void>()

/** Keeps a launch that reached the page while it was up, and tells its composers. */
export function receiveVoiceLaunch(launch: VoiceLaunch, now = Date.now()): void {
  keep(launch, now)
  received += 1
  for (const receiver of [...receivers]) receiver()
}

export function subscribeVoiceLaunches(receiver: () => void): () => void {
  receivers.add(receiver)
  return () => {
    receivers.delete(receiver)
  }
}

/** How many launches `receiveVoiceLaunch` has kept: a new one is looked for when it changes. */
export function voiceLaunchesReceived(): number {
  return received
}

function keptLaunch(now: number): VoiceLaunch | null {
  try {
    const kept: unknown = JSON.parse(globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? 'null')
    return Number((kept as { until?: unknown } | null)?.until) > now ? voiceLaunchOf(kept) : null
  } catch {
    return null
  }
}

/** The session this tab was opened for, until its composer takes the launch; it comes before the one last shown. */
export function voiceLaunchSession(now = Date.now()): string | null {
  return keptLaunch(now)?.sessionId ?? null
}

/** Whether `sessionId` was opened for `mode`; true once, then the request is gone. */
export function takeVoiceLaunch(sessionId: string | undefined, mode: VoiceLaunchMode, now = Date.now()): boolean {
  const launch = keptLaunch(now)
  if (!launch || launch.sessionId !== sessionId || launch.mode !== mode) return false
  try {
    globalThis.sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // It runs out by itself.
  }
  return true
}
