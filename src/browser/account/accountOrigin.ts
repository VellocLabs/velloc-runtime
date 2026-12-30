/** Contract: the address of the account service (F-48). */

/** The service this build signs in to; a constant and not a setting. */
export const ACCOUNT_SERVICE = 'https://account.velloc.app'

/**
 * Security: the service for development and tests. Only an address on this
 * machine is taken, so a written settings file cannot send a sign-in elsewhere.
 */
export function accountOriginFrom(override: unknown): string {
  const local = typeof override === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(override)
  return local ? override : ACCOUNT_SERVICE
}

export const isLocalOrigin = (origin: string): boolean => origin.startsWith('http://')
