/**
 * Contract: lets one task of a person run at a time, in the order they came
 * (F-47). One whose signal aborts while it waits is never run and gives null;
 * the others keep their order.
 */
export type SendingLine = <T>(person: string, signal: AbortSignal, task: () => Promise<T>) => Promise<T | null>

export function createSendingLine(): SendingLine {
  /** Resolves when everyone who is in line now is through. */
  const ends = new Map<string, Promise<void>>()

  return async (person, signal, task) => {
    const before = ends.get(person)
    let leave!: () => void
    const mine = new Promise<void>(resolve => (leave = resolve))
    const end = (before ?? Promise.resolve()).then(() => mine)
    ends.set(person, end)
    void end.then(() => {
      if (ends.get(person) === end) ends.delete(person)
    })
    try {
      if (before) {
        let stop!: () => void
        const aborted = new Promise<void>(resolve => (stop = resolve))
        signal.addEventListener('abort', stop, { once: true })
        if (signal.aborted) stop()
        await Promise.race([before, aborted])
        signal.removeEventListener('abort', stop)
      }
      return signal.aborted ? null : await task()
    } finally {
      leave()
    }
  }
}
