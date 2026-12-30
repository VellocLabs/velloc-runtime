import { withProviderSecretMirror } from '../../config/providerSecrets'
import { withProviderUserAgents } from '../../config/providerUserAgent'
import type { NexusProviderConfig } from '../../settings/settingsTypes'
import { withConcreteDefaultModels } from './modelEntryCatalog'
import { withDeclaredProviderHosts, withRuntimeProviderBaseUrls } from './runtimeProviders'

/** Stored provider configs as `model.publishProviderConfigs` takes them. */
export function hostProviderConfigs(
  configs: Record<string, NexusProviderConfig>,
): Record<string, NexusProviderConfig> {
  return withConcreteDefaultModels(
    withDeclaredProviderHosts(
      withRuntimeProviderBaseUrls(withProviderSecretMirror(withProviderUserAgents(configs))),
    ),
  )
}
