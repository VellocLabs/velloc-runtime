/** What a consumer makes of a sharer who says nothing of a space that they can read, and of one who cannot say it yet. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { addShared, consumerRig, sharerRig, type ConsumerRig, type SharerRig } from './rig'

const open = vi.hoisted(() => vi.fn<() => Promise<unknown>>())
vi.mock('../../../browser/modelShare/sharer/sharedSpaces', () => ({
  createSharedSpaces: () => ({ open, take: async () => [], ended: () => undefined, tell: () => undefined, dispose: async () => undefined }),
}))

let sharer: SharerRig
let consumer: ConsumerRig
beforeEach(async () => {
  sharer = await sharerRig()
  consumer = await consumerRig(sharer)
})
afterEach(async () => {
  consumer.service.dispose()
  await sharer.dispose()
})

it('is told that the versions do not fit when the sharer names no space', async () => {
  open.mockResolvedValue('of another version')
  const id = await addShared(sharer, consumer)
  expect(await consumer.service.check(id, true)).toEqual({ status: 'version_mismatch' })
})

it('is not told so when the sharer could not begin this time', async () => {
  open.mockRejectedValue(new Error('locked'))
  const id = await addShared(sharer, consumer)
  expect((await consumer.service.check(id, true)).status).not.toBe('version_mismatch')
})
