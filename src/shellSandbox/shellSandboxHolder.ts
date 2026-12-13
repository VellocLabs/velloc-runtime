/**
 * Seam supplying the realm's shell-sandbox service (F-44) to the runtime hub,
 * the tool catalogue and the shell tools. No service configured: the setting
 * reads as off, and `shellSandbox.*` answers `host_unavailable`.
 */
import type { ShellSandboxService } from './ShellSandboxService'
import { createRealmHolder } from '../utils/realmHolder'

const holder = createRealmHolder<ShellSandboxService>('shell-sandbox')

/** Set (or, with `null`, clear) the service; listeners hear of the change. */
export function configureShellSandboxService(next: ShellSandboxService | null): void {
  holder.set(next)
}

export function currentShellSandboxService(): ShellSandboxService | null {
  return holder.get()
}

export function onShellSandboxServiceChanged(listener: () => void): () => void {
  return holder.onChanged(listener)
}
