/**
 * Contract: the person's names in the profile settings (F-48), as the runtime
 * itself reads and changes them. A change is told to the windows like one that
 * a window made.
 */
import { readLayerFresh, updateProfileSettings } from '../../settings/settingsStore'
import type { RuntimeContext } from '../runtimeHub/types'

export type ProfileNames = { fullName: string; callName: string }
/** `read` asks the file itself, which other profiles of the computer write too, and rejects when it cannot be read. */
export type ProfileNamesPort = { read(): Promise<ProfileNames>; write(patch: Partial<ProfileNames>): Promise<void> }

/** `home` resolves with the user's home once it is known. */
export function profileNamesOver(context: () => RuntimeContext, home: () => Promise<string>): ProfileNamesPort {
  return {
    async read() {
      const { settings: { profile }, unread } = await readLayerFresh('userSettings', { homeDir: await home() }, context().webUiBridge.fs)
      if (unread) throw new Error('the settings cannot be read now')
      return { fullName: profile?.fullName ?? '', callName: profile?.callName ?? '' }
    },
    async write(patch) {
      const { profile } = await updateProfileSettings(await home(), context().webUiBridge.fs, before => ({ ...before, ...patch }))
      const values = { fullName: profile?.fullName ?? '', callName: profile?.callName ?? '', workRole: profile?.workRole ?? '' }
      context().webUiBridge.broadcastEvent({ namespace: 'nexus', capability: 'profile', action: 'changed' } as never, { values })
    },
  }
}
