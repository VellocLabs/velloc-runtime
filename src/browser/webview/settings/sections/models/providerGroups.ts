/** Contract: the groups of the "Add provider" menu: the three ways the first steps offer, in the same order and with the same names (F-17). */
import type { BrowserLlmProvider } from "../../../../bridge/protocol/nexus_llm";
import type { ProviderAuthProviderInfo } from "../../../../bridge/protocol/providerAuth";
import { QWEN_CODE_PROVIDER_MODEL_CONFIG } from "../../../../../config/nexusModelConfig/providers/qwenCode/config";
import { isRuntimeOnlyProvider } from "../../../../../models/drivers/driverRegistry";
import type { ConnectWay } from "../../../connectModel";
import type { MessageKey } from "../../../i18n/messages/en";
import { providerConnectionKind } from "../../providerFormHelpers";

export const PROVIDER_GROUPS: readonly { way: ConnectWay; label: MessageKey }[] = [
  { way: "subscription", label: "sessionSetup.model.signIn" },
  { way: "keyOrLocal", label: "sessionSetup.model.keyOrLocal" },
  { way: "more", label: "settings.models.moreModels" },
];

/** The providers listed by name, in the groups that hold any; the last group has none. */
export type GroupedProviders = Readonly<Record<Exclude<ConnectWay, "more">, readonly BrowserLlmProvider[]>>;

/** Its free sign-in ended. One already configured stays listed. */
const isOffered = ({ id }: BrowserLlmProvider): boolean => id !== QWEN_CODE_PROVIDER_MODEL_CONFIG.providerId;

/**
 * Sorts what can be added into the groups: the vendors with a key first, then
 * gateways, those on this computer, and plugins'. What is not offered any more is left out.
 */
export function groupProviders(
  providers: readonly BrowserLlmProvider[],
  registry: Readonly<Record<string, ProviderAuthProviderInfo>>,
): GroupedProviders {
  const kindOf = (provider: BrowserLlmProvider) => providerConnectionKind(registry[provider.id], false);
  const isSubscription = (provider: BrowserLlmProvider) => !provider.mod && kindOf(provider) === "subscription";
  const rank = (provider: BrowserLlmProvider) =>
    provider.mod ? 3 : kindOf(provider) === "local" ? 2 : isRuntimeOnlyProvider(provider.id) ? 1 : 0;
  const offered = providers.filter(isOffered);
  return {
    subscription: offered.filter(isSubscription),
    keyOrLocal: offered.filter((provider) => !isSubscription(provider)).sort((one, other) => rank(one) - rank(other)),
  };
}
