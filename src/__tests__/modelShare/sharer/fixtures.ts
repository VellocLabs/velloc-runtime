import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import type { InviteDraft, ShareContext, Change } from '../../../browser/modelShare/sharer/people'
import { createShareIdentity, type ShareFiles } from '../../../browser/modelShare/sharer/shareStore'
import { emptyShareState, type ShareState } from '../../../browser/modelShare/sharer/shareState'

export const NOW = 1_800_000_000
export const DAY = 24 * 3600

let minted = 0
/** Distinct, well-formed ids in a fixed order. */
export function mint(byteLength: number): string {
  minted += 1
  const bytes = new Uint8Array(byteLength)
  new DataView(bytes.buffer).setUint32(0, minted)
  return base64UrlEncode(bytes)
}

export const at = (now: number): ShareContext => ({ now, random: mint })

/** Shaped like a device key; not a point on the curve. */
export const deviceKeyText = (seed: number): string => base64UrlEncode(new Uint8Array(65).fill(seed))

export const draft = (patch: Partial<InviteDraft> = {}): InviteDraft => ({
  label: 'Ada',
  places: 1,
  needsApproval: false,
  tier: 'regular',
  dailyAllowance: 30_000,
  sharingEnds: 0,
  ...patch,
})

export async function freshState(patch: Partial<ShareState> = {}): Promise<ShareState> {
  return { ...emptyShareState(await createShareIdentity()), sharerName: 'Sam', ...patch }
}

export function must<T>(change: Change<T>): { state: ShareState; value: T } {
  if (!change.ok) throw new Error(`refused: ${change.reason}`)
  return change
}

export type MemoryFiles = ShareFiles & { stored: Uint8Array | null; aside: Uint8Array | null; writes: number; failing: boolean; writeMs: number }

export function memoryFiles(stored: unknown = null): MemoryFiles {
  const files: MemoryFiles = {
    stored: stored === null ? null : new TextEncoder().encode(typeof stored === 'string' ? stored : JSON.stringify(stored)),
    aside: null,
    writes: 0,
    failing: false,
    writeMs: 0,
    read: async () => files.stored,
    async write(bytes) {
      if (files.writeMs > 0) await new Promise(resolve => setTimeout(resolve, files.writeMs))
      if (files.failing) throw new Error('disk full')
      files.writes += 1
      files.stored = bytes
    },
    async setAside(bytes) {
      files.aside = bytes
    },
  }
  return files
}

export const storedJson = (files: MemoryFiles): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(files.stored!)) as Record<string, unknown>
