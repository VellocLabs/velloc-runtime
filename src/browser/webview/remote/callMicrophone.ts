/**
 * The microphone of a voice conversation (F-24): opened by the page with the
 * widest echo cancellation the browser has, so that the reply read aloud is
 * taken out of the sound before it is recognised. Where the browser cancels
 * nothing the recognizer opens its own microphone, and the call does not
 * listen while it reads.
 * Security: the page holds the microphone from `open` to `close`; the sound
 * goes to the browser's recognizer only, which may use the browser maker's
 * online service; this module neither stores nor sends it.
 */
import type { SpeechRecognizer } from './speechDictation'

// The rate every browser's recognizer takes. Edge's hears nothing usable at
// the 48 kHz a microphone usually has.
const RECOGNIZED_RATE = 16_000
// How long the sound's way to the recognizer may take to start.
const START_WAIT_MS = 1_000

/** The person or the system refused the page the microphone. */
export class MicrophoneRefused extends Error {}

export type CallMicrophone = {
  /** Opens the microphone anew. Rejects with `MicrophoneRefused` only. */
  open(): Promise<void>
  isOpen(): boolean
  /** Starts `recognizer` on this microphone; throws where the browser refuses. */
  start(recognizer: SpeechRecognizer): void
  /**
   * Whether a reading is taken out of what the recognizer hears.
   * `playedByBrowser`: the reading's sound is made by the browser itself, not
   * by a voice of the system.
   */
  removesReading(playedByBrowser: boolean): boolean
  close(): void
}

/**
 * Whether the browser recognises a track given to it and leaves out what it
 * plays itself: Chrome since it has on-device recognition. Edge says the same
 * of itself but has not been shown to.
 */
export function recognizesTracks(recognizer: unknown, userAgent = navigator.userAgent): boolean {
  return typeof (recognizer as { available?: unknown }).available === 'function' && !/\bEdg\//.test(userAgent)
}

type Capture = {
  stream: MediaStream
  source: MediaStreamTrack
  context: AudioContext
  heard: MediaStreamTrack
  /** Held so that the sound's way is not collected while it is in use. */
  nodes: AudioNode[]
}

/**
 * A call's microphone, or null in a browser that cannot open one for the
 * page. `takesTrack`: the browser is known to recognise a given track.
 * `onChange`: the microphone closed by itself, another one became the
 * default, or its sound started or stopped; recognition has to start over.
 */
export function createCallMicrophone(options: {
  takesTrack: boolean
  onChange: () => void
}): CallMicrophone | null {
  const devices = globalThis.navigator?.mediaDevices
  if (typeof devices?.getUserMedia !== 'function' || typeof globalThis.AudioContext !== 'function') return null

  let opened = false
  let capture: Capture | null = null
  let defaultInput: string | null = null
  // Bumped by each opening and closing, so that what an older one started is dropped.
  let turn = 0

  const stop = (stream: MediaStream) => stream.getTracks().forEach(track => track.stop())

  const lost = () => {
    opened = false
    options.onChange()
  }

  const readDefaultInput = async (): Promise<string | null> => {
    try {
      const all = await devices.enumerateDevices()
      return all.find(device => device.kind === 'audioinput' && device.deviceId === 'default')?.groupId ?? null
    } catch {
      return null
    }
  }

  const devicesChanged = async () => {
    const mine = turn
    const now = await readDefaultInput()
    if (mine !== turn || now === null || now === defaultInput) return
    defaultInput = now
    lost()
  }

  // The browser starts no sound before the person pressed something in the page.
  const pressed = () => {
    if (capture?.context.state === 'suspended') void capture.context.resume().catch(() => undefined)
  }

  const close = () => {
    turn += 1
    opened = false
    devices.removeEventListener?.('devicechange', devicesChanged)
    globalThis.removeEventListener?.('pointerup', pressed)
    globalThis.removeEventListener?.('keyup', pressed)
    const old = capture
    capture = null
    if (!old) return
    old.source.onended = null
    old.context.onstatechange = null
    stop(old.stream)
    void old.context.close().catch(() => undefined)
  }

  const connect = async (stream: MediaStream): Promise<Capture | null> => {
    let context: AudioContext | null = null
    try {
      context = new AudioContext({ sampleRate: RECOGNIZED_RATE })
      const out = context.createMediaStreamDestination()
      out.channelCount = 1
      const from = context.createMediaStreamSource(stream)
      from.connect(out)
      const [source] = stream.getAudioTracks()
      const [heard] = out.stream.getAudioTracks()
      if (!source || !heard) throw new Error('no audio track')
      await Promise.race([
        context.resume().catch(() => undefined),
        new Promise(resolve => setTimeout(resolve, START_WAIT_MS)),
      ])
      return { stream, source, context, heard, nodes: [from, out] }
    } catch {
      stop(stream)
      void context?.close().catch(() => undefined)
      return null
    }
  }

  const running = () => (opened && capture?.context.state === 'running' ? capture : null)

  return {
    async open() {
      close()
      const mine = turn
      let stream: MediaStream | null = null
      try {
        stream = await devices.getUserMedia({
          audio: {
            // A browser without this mode reads it as `true`.
            echoCancellation: 'all' as unknown as boolean,
            noiseSuppression: false,
            autoGainControl: false,
          },
        })
      } catch (error) {
        const name = (error as { name?: unknown } | null)?.name
        if (mine === turn && (name === 'NotAllowedError' || name === 'SecurityError')) throw new MicrophoneRefused()
      }
      const next = stream && mine === turn ? await connect(stream) : null
      if (mine !== turn) {
        if (stream) stop(stream)
        void next?.context.close().catch(() => undefined)
        return
      }
      opened = true
      if (!next) return
      capture = next
      next.source.onended = lost
      next.context.onstatechange = () => options.onChange()
      globalThis.addEventListener?.('pointerup', pressed)
      globalThis.addEventListener?.('keyup', pressed)
      devices.addEventListener?.('devicechange', devicesChanged)
      const input = await readDefaultInput()
      if (mine === turn) defaultInput = input
    },
    isOpen: () => opened,
    start(recognizer) {
      const now = running()
      if (now) recognizer.start(now.heard)
      else recognizer.start()
    },
    removesReading(playedByBrowser) {
      const now = running()
      if (!now) return false
      const mode = now.source.getSettings().echoCancellation as unknown
      if (mode === 'all') return true
      return mode === true && playedByBrowser && options.takesTrack
    },
    close,
  }
}
