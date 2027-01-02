/**
 * Notices that the host no longer serves a port whose page is gone. The port reports nothing itself:
 * the host may answer on it for a while longer and then stop. (P-3)
 */

const ASK_EVERY_MS = 2_000
/** Long enough for a busy host: an answer that comes later than this is not waited for. */
const SILENT_MS = 10_000

export type AskedHost = {
  readonly isOver: boolean
  /** Resolves with any answer of the host, or when the port is over. Calls made meanwhile wait for it. */
  askHost(): Promise<void>
}

/** Asks until the port is over, or runs `onSilent` once when an answer did not come in time. */
export async function watchHostPort(port: AskedHost, onSilent: () => void): Promise<void> {
  while (!port.isOver) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const silence = new Promise<'silent'>(resolve => {
      timer = setTimeout(() => resolve('silent'), SILENT_MS)
    })
    const heard = await Promise.race([port.askHost(), silence])
    clearTimeout(timer)
    if (port.isOver) return
    if (heard === 'silent') return onSilent()
    await new Promise(resolve => setTimeout(resolve, ASK_EVERY_MS))
  }
}
