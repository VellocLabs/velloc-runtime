import { describe, expect, it } from 'vitest'

import { createSendingLine } from '../../../browser/modelShare/consumer/sendingLine'
import { quiet } from '../channel/harness'

const going = new AbortController().signal

const slow = () => {
  let finish!: () => void
  const over = new Promise<void>(resolve => (finish = resolve))
  return { finish, over }
}

describe('the sending line', () => {
  it('runs a person\u2019s tasks one at a time in order, and others beside them', async () => {
    const inLine = createSendingLine()
    const order: string[] = []
    const first = slow()
    const all = [
      inLine('ada', going, async () => { order.push('1'); await first.over }),
      inLine('ada', going, async () => void order.push('2')),
      inLine('ada', going, async () => void order.push('3')),
      inLine('bob', going, async () => void order.push('bob')),
    ]
    await quiet(5)
    expect(order).toEqual(['1', 'bob'])
    first.finish()
    await Promise.all(all)
    expect(order).toEqual(['1', 'bob', '2', '3'])
  })

  it('drops one that is given up while it waits, and keeps the others behind the first', async () => {
    const inLine = createSendingLine()
    const order: string[] = []
    const first = slow()
    const abort = new AbortController()
    const one = inLine('ada', going, () => first.over)
    const two = inLine('ada', abort.signal, async () => void order.push('2'))
    const three = inLine('ada', going, async () => void order.push('3'))
    abort.abort()
    expect(await two).toBeNull()
    await quiet(5)
    expect(order).toEqual([])
    first.finish()
    await Promise.all([one, three])
    expect(order).toEqual(['3'])
  })

  it('goes on after a task that failed', async () => {
    const inLine = createSendingLine()
    const failed = inLine('ada', going, async () => { throw new Error('no') })
    const next = inLine('ada', going, async () => 'yes')
    await expect(failed).rejects.toThrow('no')
    expect(await next).toBe('yes')
  })
})
