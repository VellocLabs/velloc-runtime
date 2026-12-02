import { afterEach, describe, expect, it, vi } from 'vitest'
import { LONG_WAIT_WARNING_MS, warnWhenLong } from '../utils/warnWhenLong'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('warnWhenLong', () => {
  it('says nothing about a wait that ends before the warning is due, and leaves no timer', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(warnWhenLong('a file', Promise.resolve('read'))).resolves.toBe('read')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(LONG_WAIT_WARNING_MS * 10)
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once, names what it waits for, and goes on waiting for the answer', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let answer!: (value: string) => void
    const settled = vi.fn()
    const waited = warnWhenLong('the host home', new Promise<string>(resolve => { answer = resolve }))
    void waited.then(settled)

    await vi.advanceTimersByTimeAsync(LONG_WAIT_WARNING_MS * 20)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('the host home')
    expect(settled).not.toHaveBeenCalled()

    answer('late')
    await expect(waited).resolves.toBe('late')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('passes a failure on unchanged', async () => {
    vi.useFakeTimers()
    const failure = new Error('port retired')
    await expect(warnWhenLong('x', Promise.reject(failure))).rejects.toBe(failure)
    expect(vi.getTimerCount()).toBe(0)
  })
})
