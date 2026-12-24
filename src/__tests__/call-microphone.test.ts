/**
 * The microphone of a voice conversation (F-24): the page asks for the widest
 * echo cancellation, gives the recognizer the cleaned sound at 16 kHz, says
 * whether a reading is taken out of it, and tells when it closed or changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MicrophoneRefused,
  createCallMicrophone,
  recognizesTracks,
} from '../browser/webview/remote/callMicrophone'
import type { SpeechRecognizer } from '../browser/webview/remote/speechDictation'

type FakeTrack = {
  stop: ReturnType<typeof vi.fn>
  onended: (() => void) | null
  getSettings: () => { echoCancellation?: unknown }
}

const heardTrack = { id: 'heard' }
let echoCancellation: unknown
let startState: string
let contexts: FakeContext[]
let tracks: FakeTrack[]
let input: string
let deviceListeners: Set<() => void>
let getUserMedia: ReturnType<typeof vi.fn>

class FakeContext {
  state = startState
  onstatechange: (() => void) | null = null
  destination = { channelCount: 2, stream: { getAudioTracks: () => [heardTrack] } }
  close = vi.fn(async () => {
    this.state = 'closed'
  })
  resume = vi.fn(async () => {})
  options: { sampleRate?: number }
  constructor(options: { sampleRate?: number }) {
    this.options = options
    contexts.push(this)
  }
  createMediaStreamDestination() {
    return this.destination
  }
  createMediaStreamSource() {
    return { connect: vi.fn() }
  }
  run(state: string) {
    this.state = state
    this.onstatechange?.()
  }
}

const recognizer = () => ({ start: vi.fn() }) as unknown as SpeechRecognizer & { start: ReturnType<typeof vi.fn> }

function setup({ takesTrack = true } = {}) {
  const onChange = vi.fn()
  return { mic: createCallMicrophone({ takesTrack, onChange })!, onChange }
}

beforeEach(() => {
  echoCancellation = 'all'
  startState = 'running'
  contexts = []
  tracks = []
  input = 'headset'
  deviceListeners = new Set()
  getUserMedia = vi.fn(async () => {
    const track: FakeTrack = { stop: vi.fn(), onended: null, getSettings: () => ({ echoCancellation }) }
    tracks.push(track)
    return { getTracks: () => [track], getAudioTracks: () => [track] }
  })
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('navigator', {
    userAgent: 'Chrome/150',
    mediaDevices: {
      getUserMedia,
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'default', groupId: input }],
      addEventListener: (_: string, listener: () => void) => deviceListeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => deviceListeners.delete(listener),
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

describe('the microphone of a call', () => {
  it('asks for the cancellation of everything played, and gives the cleaned sound at 16 kHz', async () => {
    const { mic } = setup()
    expect(mic.isOpen()).toBe(false)
    await mic.open()
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: expect.objectContaining({ echoCancellation: 'all' }),
    })
    expect(contexts[0]!.options.sampleRate).toBe(16_000)
    expect(contexts[0]!.destination.channelCount).toBe(1)
    const to = recognizer()
    mic.start(to)
    expect(to.start).toHaveBeenCalledWith(heardTrack)
    expect(mic.isOpen()).toBe(true)
    expect(mic.removesReading(false)).toBe(true)
  })

  it('removes only what the browser plays where that is all it cancels, and nothing in a browser not known to', async () => {
    echoCancellation = true
    const chrome = setup().mic
    await chrome.open()
    expect(chrome.removesReading(true)).toBe(true)
    expect(chrome.removesReading(false)).toBe(false)
    const other = setup({ takesTrack: false }).mic
    await other.open()
    expect(other.removesReading(true)).toBe(false)
    echoCancellation = false
    expect(chrome.removesReading(true)).toBe(false)
  })

  it('leaves the recognizer its own microphone where the page cannot open one', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
    const { mic } = setup()
    await mic.open()
    const to = recognizer()
    mic.start(to)
    expect(to.start).toHaveBeenCalledWith()
    expect(mic.isOpen()).toBe(true)
    expect(mic.removesReading(true)).toBe(false)
  })

  it('says when it is refused', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    await expect(setup().mic.open()).rejects.toBeInstanceOf(MicrophoneRefused)
  })

  it('stops everything on close, one still being opened too', async () => {
    const { mic, onChange } = setup()
    await mic.open()
    mic.close()
    expect(tracks[0]!.stop).toHaveBeenCalled()
    expect(contexts[0]!.close).toHaveBeenCalled()
    expect(deviceListeners.size).toBe(0)
    const late = mic.open()
    mic.close()
    await late
    expect(tracks[1]!.stop).toHaveBeenCalled()
    expect(mic.isOpen()).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('uses its own sound once the browser starts it, on a press', async () => {
    vi.useFakeTimers()
    startState = 'suspended'
    const { mic, onChange } = setup()
    const opened = mic.open()
    await vi.advanceTimersByTimeAsync(1_000)
    await opened
    const to = recognizer()
    mic.start(to)
    expect(to.start).toHaveBeenCalledWith()
    expect(mic.removesReading(true)).toBe(false)
    contexts[0]!.run('running')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(mic.removesReading(false)).toBe(true)
  })

  it('tells when it is unplugged, and when another one becomes the default', async () => {
    const { mic, onChange } = setup()
    await mic.open()
    for (const listener of deviceListeners) listener()
    await settle()
    expect(onChange).not.toHaveBeenCalled()
    input = 'laptop'
    for (const listener of deviceListeners) listener()
    await settle()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(mic.isOpen()).toBe(false)
    await mic.open()
    tracks[1]!.onended?.()
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(mic.isOpen()).toBe(false)
  })

  it('is not there in a browser that cannot open one', () => {
    vi.stubGlobal('AudioContext', undefined)
    expect(createCallMicrophone({ takesTrack: true, onChange: () => {} })).toBeNull()
  })

  it('counts on a given track in Chrome that has on-device recognition, not in Edge', () => {
    const recent = Object.assign(() => {}, { available: () => {} })
    expect(recognizesTracks(recent, 'Chrome/150')).toBe(true)
    expect(recognizesTracks(recent, 'Chrome/150 Edg/150')).toBe(false)
    expect(recognizesTracks(() => {}, 'Chrome/130')).toBe(false)
  })
})
