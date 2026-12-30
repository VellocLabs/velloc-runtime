/** `answer`, or `late` when none came within `ms`. A rejection passes through. */
export function answerWithin<T>(answer: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<T>(resolve => { timer = setTimeout(() => resolve(late), ms) })
  return Promise.race([answer, deadline]).finally(() => clearTimeout(timer))
}
