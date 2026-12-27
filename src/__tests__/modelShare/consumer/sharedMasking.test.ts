import { afterEach, beforeEach, expect, it } from 'vitest'

import type { BridgeModelStreamChunk } from '../../../browser/bridge/browserBridgeProtocol'
import { SharedModelStream, type SharedModelSource } from '../../../models/drivers/sharedModelStream'
import { modelMasking } from '../../../models/masking/maskingHolder'
import { maskingRefusalOf } from '../../../utils/maskingRefusal'

beforeEach(() => modelMasking.configure({ enabled: true, rules: [{ match: 'AcmeCo', alias: 'Northwind' }] }))
afterEach(() => modelMasking.configure(undefined))

const read = async (run: SharedModelSource['run']): Promise<BridgeModelStreamChunk[]> => {
  const payload = { providerId: 'shared.a', model: 'row', messages: [{ role: 'user' as const, content: 'Ship AcmeCo' }] }
  const stream = new SharedModelStream({ run }, payload, 'row', { streamId: 's', unheldWaitMs: 5 })
  stream.start()
  const chunks: BridgeModelStreamChunk[] = []
  for (let done = false; !done;) {
    const got = await stream.read(1000)
    chunks.push(...got.chunks)
    done = got.done
  }
  return chunks
}
const textOf = (chunks: BridgeModelStreamChunk[]): string =>
  chunks.map(chunk => (chunk.delta as { text?: string } | undefined)?.text ?? '').join('')

it('gives the source the masked request and restores the reply', async () => {
  let sent = ''
  const chunks = await read(async (payload, _row, exchange) => {
    sent = JSON.stringify(payload)
    exchange.checkOutgoing(new TextEncoder().encode(sent))
    exchange.push([{ type: 'text_delta', text: 'North' }])
    exchange.push([{ type: 'text_delta', text: 'wind it is' }, { type: 'finish', finishReason: 'stop' }])
  })
  expect(sent).toContain('Ship Northwind')
  expect(sent).not.toContain('AcmeCo')
  expect(textOf(chunks)).toBe('AcmeCo it is')
})

it('loses nothing held back when the reply just ends', async () => {
  expect(textOf(await read(async (_payload, _row, exchange) => exchange.push([{ type: 'text_delta', text: 'Go North' }])))).toBe('Go North')
})

it('refuses a request that still holds a masked text', async () => {
  const chunks = await read(async (_payload, _row, exchange) => exchange.checkOutgoing(new TextEncoder().encode('{"a":"AcmeCo"}')))
  const error = chunks.find(chunk => chunk.type === 'error')?.error
  expect(error?.httpStatus).toBe(400)
  expect(maskingRefusalOf(error!.message)?.kind).toBe('residual')
})
