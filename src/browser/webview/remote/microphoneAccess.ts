/**
 * Why a voice conversation could not start (F-24), told from the recognizer's
 * error and the browser's microphone permission, and where that browser keeps
 * the permission.
 */

/**
 * `blocked`: the browser refuses this page the microphone. `dismissed`: the
 * prompt was closed unanswered. `microphone`: there is none, or the system
 * withholds it. `service`: the browser's speech service cannot be reached.
 */
export type VoiceProblem = 'blocked' | 'dismissed' | 'microphone' | 'service' | 'failed'

/** The page's microphone permission, or null where the browser does not tell. */
export async function microphonePermission(): Promise<PermissionStatus | null> {
  try {
    return await navigator.permissions.query({ name: 'microphone' as PermissionName })
  } catch {
    return null
  }
}

export function voiceProblemOf(error: string | undefined, permission: PermissionState | undefined): VoiceProblem {
  if (error === 'audio-capture') return 'microphone'
  if (error === 'network' || error === 'service-not-allowed') return 'service'
  if (error !== 'not-allowed') return 'failed'
  if (permission === 'prompt') return 'dismissed'
  return permission === 'granted' ? 'microphone' : 'blocked'
}

/**
 * The browser's own settings page for the microphone. An app window has no
 * address bar and no site controls, and a page cannot open this address, so
 * the person pastes it into a normal window.
 */
export function microphoneSettingsAddress(userAgent = navigator.userAgent): string {
  return `${/\bEdg\//.test(userAgent) ? 'edge' : 'chrome'}://settings/content/microphone`
}
