import type * as React from "react";

import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import { NEXUS_MODEL_CONFIG } from "../../../../../config/nexusModelConfig";
import { entryId } from "../../../../../config/nexusModelConfig/modelEntries";
import { installedEntries } from "../../../../../models/drivers/modelEntryCatalog";
import type { NexusProviderConfig } from "../../../../../settings/settingsTypes";
import { providerAuthVerify } from "../../../nexusBridgeActions";
import type { NexusSettingsBridge } from "../../../nexusSettingsBridge";
import { providersSetActive, providersUpsert } from "../../clients";
import { mergeProviderConfigForSave } from "../../providerConfigMerge";

/** Where a provider on this computer answers unless the person says otherwise. */
export function usualLocalAddress(providerId: string, listed: string | undefined): string {
  return NEXUS_MODEL_CONFIG.providers.find((provider) => provider.providerId === providerId)?.defaultBaseUrl ?? listed ?? "";
}

/** One server's address in one spelling. */
function spelled(address: string): string {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (url?.hostname === "127.0.0.1") url.hostname = "localhost";
  return (url?.href ?? address).replace(/\/+$/, "");
}

export interface LocalServerConnectArgs {
  providerId: string;
  typed: NexusProviderConfig;
  saved: NexusProviderConfig | undefined;
  usualAddress: string;
  bridge: NexusSettingsBridge;
  transport: BrowserBridgeTransport;
  /** New sessions already start with another provider's model. */
  hasOtherDefault: boolean;
  /** Whether this provider's form is still the one on screen. */
  isShown: () => boolean;
  setVerifyError: (code: string | null) => void;
  setForm: React.Dispatch<React.SetStateAction<NexusProviderConfig>>;
  reload: () => Promise<void>;
}

/**
 * Asks the server at the form's address and, once it answers with a model to
 * chat with, stores the address and the models it has (F-12). Nothing is
 * stored otherwise. The person's own choice of models stands while the address does.
 * Resolves with whether the server was stored.
 */
export async function connectLocalServer({
  providerId, typed, saved, usualAddress, bridge, transport, hasOtherDefault, isShown, setVerifyError, setForm, reload,
}: LocalServerConnectArgs): Promise<boolean> {
  const address = typed.baseUrl?.trim() || usualAddress;
  const answer = await providerAuthVerify(transport, providerId, { api_key: typed.apiKey ?? "", base_url: address })
    .catch(() => ({ success: false }) as Awaited<ReturnType<typeof providerAuthVerify>>);
  const entries = installedEntries(providerId, (answer.models ?? []).map((model) => model.id));
  if (!answer.success || !entries[0]) {
    if (isShown()) setVerifyError(answer.success ? "discovery_no_models" : (answer.errorCode ?? "system_unexpected"));
    return false;
  }
  const isSameServer = spelled(saved?.baseUrl || usualAddress) === spelled(address);
  const { modelEntries, enabledModels, defaultModel, model } = saved ?? {};
  const first = entryId(entries[0]);
  const models = isSameServer && (modelEntries || enabledModels?.length)
    ? { modelEntries, enabledModels, defaultModel, model }
    : { modelEntries: entries, // Listed empty, for the host keeps the last list it was given.
      enabledModels: enabledModels && [], defaultModel: first, model: first };
  await providersUpsert(bridge, providerId, mergeProviderConfigForSave({
    form: { ...typed, ...models, baseUrl: address },
    saved,
    providerId,
    verifiedAtMs: answer.verifiedAtMs ?? Date.now(),
  }));
  if (!hasOtherDefault) await providersSetActive(bridge, providerId).catch(() => {});
  // The stored address is on screen too, or it would read as an edit.
  if (isShown()) setForm((form) => ((form.baseUrl ?? "") === (typed.baseUrl ?? "") ? { ...form, baseUrl: address } : form));
  await reload();
  return true;
}
