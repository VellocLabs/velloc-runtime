/**
 * Seam supplying the realm's update service to the runtime hub (F-30). No
 * service configured: `available: false` and `appUpdate.relaunch` answers
 * `host_unavailable`.
 */
import type { AppUpdateService } from './AppUpdateService'
import type { UpdateNoticeService } from './UpdateNoticeService'
import { createRealmHolder } from '../utils/realmHolder'

/** The service that installs updates, or the one that only tells of them. */
export type RealmUpdateService = AppUpdateService | UpdateNoticeService

const holder = createRealmHolder<RealmUpdateService>('app-update')

/** Set (or, with `null`, clear) the service; listeners hear of the change. */
export function configureAppUpdateService(next: RealmUpdateService | null): void {
  holder.set(next)
}

export function currentAppUpdateService(): RealmUpdateService | null {
  return holder.get()
}

export function onAppUpdateServiceChanged(listener: () => void): () => void {
  return holder.onChanged(listener)
}
