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
