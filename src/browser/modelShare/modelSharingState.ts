/**
 * Contract: names and shapes of the `modelSharing` capability (F-47), shared
 * by the runtime and the windows. Imports types only, so a window that shows
 * the state loads nothing of the sharer's half.
 */
import type { SharerView } from './sharer/sharerView'

export const MODEL_SHARING_CAPABILITY = 'modelSharing'
export const MODEL_SHARING_TOPIC = 'modelSharing/state'
export const MODEL_SHARING_EVENT = 'state'

/**
 * Why nobody can be let in and trying again does not help; the `code` of the
 * error a half does not start with. `state_unreadable`: what is stored cannot
 * be read. `key_unreadable`: this computer's key cannot be opened here any more.
 * `key_locked`: the system does not open it now. `client_outdated`: this client
 * keeps no such key.
 */
export const SHARING_PROBLEMS = ['state_unreadable', 'key_unreadable', 'key_locked', 'client_outdated'] as const
export type SharingProblem = (typeof SHARING_PROBLEMS)[number]

/** Whether beginning anew helps. */
export const endsByStartingOver = (problem: SharingProblem | null): boolean =>
  problem === 'state_unreadable' || problem === 'key_unreadable'

/** `failed`: the half could not be loaded or could not read its state. */
export type ModelSharePhase = 'off' | 'starting' | 'running' | 'failed'
export type ModelShareStatus = { on: boolean; phase: ModelSharePhase }

/** What `modelSharing/state` carries. */
export type ModelSharingState = ModelShareStatus & {
  /** Nothing can be shown or shared until it is gone. */
  problem: SharingProblem | null
  /** The person has read what sharing means for them. */
  noticeRead: boolean
  /**
   * The names of the shares that came back by themselves with this start of the app, until a window says so: the one
   * that `modelSharing.takeResumed` gives them to.
   */
  resumed: readonly string[]
  /** Null while the half does not run, as with sharing off. */
  sharing: SharerView | null
  /** The client keeps the app up after its last window closes for as long as something is shared. Absent: the background setting alone decides. */
  staysRunning?: true
}
