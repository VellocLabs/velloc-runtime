/**
 * Security: the one way a model request leaves without this person's masking
 * (F-39). It carries another person's words (F-47): replacing or logging them
 * would alter that person's request and record it here. The mark is the
 * identity of a request-context object, held in memory, so nothing that
 * arrives as data can carry it.
 */
const exempt = new WeakSet<object>()

export function exemptFromMasking(requestContext: object): void {
  exempt.add(requestContext)
}

export function isExemptFromMasking(requestContext: object | undefined): boolean {
  return requestContext !== undefined && exempt.has(requestContext)
}
