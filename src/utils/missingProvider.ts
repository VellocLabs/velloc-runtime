/**
 * The refusal of a request whose provider this runtime does not have (F-12):
 * removed, turned off, or not started yet. Nothing was sent. Written by the
 * transport, read back by the API-error card, whose text may have lost its
 * `provider_error: ` lead. Dependency-free: worker and webview.
 */
const SHARED = /^\s*(?:provider_error:\s*)?the shared provider \S+ is not available(?!\S)/
const OTHER = /^\s*(?:provider_error:\s*)?no runtime driver serves the provider \S+/

export const missingProviderMessage = (providerId: string | undefined, shared: boolean): string =>
  shared
    ? `the shared provider ${providerId} is not available`
    : `no runtime driver serves the provider ${providerId ?? '(none)'}`

/** A router's target without a driver: the session's own model is there, so it is not that refusal. */
export const missingRouteTargetMessage = (providerId: string): string =>
  `no runtime driver serves the routed provider ${providerId}`

/** Whether `details` of a failed request is that refusal. */
export const isMissingProvider = (details: string): boolean => SHARED.test(details) || OTHER.test(details)
