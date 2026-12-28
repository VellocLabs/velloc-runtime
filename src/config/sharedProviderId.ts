/**
 * Contract: how a provider that another person shares (F-47) is told from
 * every other one: by its id, `shared.<slot>`. No built-in, custom provider or
 * provider mod has an id of that form, and nothing stored in a provider's
 * settings entry changes the answer.
 */
export const SHARED_PROVIDER_ID_PREFIX = 'shared.'

export function isSharedProviderId(providerId: string | undefined): boolean {
  return providerId !== undefined && providerId.startsWith(SHARED_PROVIDER_ID_PREFIX)
}

/** What stands in for a brand mark: nothing says whose models a shared provider's are. */
export const SHARED_PROVIDER_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" '
  + 'stroke="currentColor" stroke-width="1.75" stroke-linecap="round" '
  + 'stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/>'
  + '<circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4"/><path d="m15.4 6.5-6.8 4"/></svg>'
