/**
 * Contract: what a caller holds one routed call to (F-27, F-47). The terms
 * belong to the call's request-context object: the router is shown only the
 * providers they name, and each send is told to the caller instead of being
 * written to the request log.
 *
 * Security: the terms are looked up by the identity of that object, held in
 * memory, so nothing that arrives as data can set or widen them.
 */
import type { RequestLogRow } from '../usage/requestLogStore'

export type RouteTerms = {
  /** The only provider instances the call may be sent to. */
  readonly providers: ReadonlySet<string>
  /** The tier the call names is the one sent; the router's own is not used. */
  readonly keepsTier: boolean
  /** Told once per send, when it is over. */
  sent(row: RequestLogRow): void
}

const termsOf = new WeakMap<object, RouteTerms>()

export function setRouteTerms(requestContext: object, terms: RouteTerms): void {
  termsOf.set(requestContext, terms)
}

export function routeTermsOf(requestContext: object | undefined): RouteTerms | undefined {
  return requestContext && termsOf.get(requestContext)
}
