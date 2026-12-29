/**
 * Contract: asks the relay whether this computer's own connection to it still
 * works (F-47). The relay answers itself and passes nothing on, so the other
 * person's computer is not asked, and what the relay forwards is data alone.
 */
import type { SocketSurface } from '../runtimeTransport'

export const RELAY_BEAT_MS = 45_000
export const RELAY_PING = 'ping'
export const RELAY_PONG = 'pong'

/** Asks every `everyMs` until the socket closes; closes it when an answer did not come before the next question. */
export function watchRelay(socket: SocketSurface, everyMs = RELAY_BEAT_MS): void {
  let isAnswered = true
  const onMessage = (event: MessageEvent): void => {
    if (event.data === RELAY_PONG) isAnswered = true
  }
  const timer = setInterval(() => {
    if (!isAnswered) return socket.close(1000)
    isAnswered = false
    socket.send(RELAY_PING)
  }, everyMs)
  socket.addEventListener('message', onMessage)
  socket.addEventListener('close', () => clearInterval(timer))
}

/** Resolves with the relay's answer; rejects when the socket closes or `timeoutMs` pass first. */
export function askRelay(socket: SocketSurface, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (done: () => void): void => {
      clearTimeout(timer)
      socket.removeEventListener('message', onMessage)
      socket.removeEventListener('close', onClose)
      done()
    }
    const fail = (): void => settle(() => reject(new Error('the relay does not answer')))
    const onClose = (): void => fail()
    const onMessage = (event: MessageEvent): void => {
      if (event.data === RELAY_PONG) settle(resolve)
    }
    const timer = setTimeout(fail, timeoutMs)
    socket.addEventListener('message', onMessage)
    socket.addEventListener('close', onClose)
    if (socket.readyState === 1) socket.send(RELAY_PING)
    else fail()
  })
}
