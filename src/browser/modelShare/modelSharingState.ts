/**
 * Contract: names and shapes of the `modelSharing` capability (F-47), shared
 * by the runtime and the windows. Imports types only, so a window that shows
 * the state loads nothing of the sharer's half.
 */
import type { SharerView } from './sharer/sharerView'

export const MODEL_SHARING_CAPABILITY = 'modelSharing'
export const MODEL_SHARING_TOPIC = 'modelSharing/state'
export const MODEL_SHARING_EVENT = 'state'

/** `failed`: the half could not be loaded or could not read its state. */
export type ModelSharePhase = 'off' | 'starting' | 'running' | 'failed'
export type ModelShareStatus = { on: boolean; phase: ModelSharePhase }

/** What `modelSharing/state` carries. */
export type ModelSharingState = ModelShareStatus & {
  /** The person has read what sharing means for them. */
  noticeRead: boolean
  /** Null while the half is not loaded. With sharing off it is loaded once a window asks to see it. */
  sharing: SharerView | null
}
