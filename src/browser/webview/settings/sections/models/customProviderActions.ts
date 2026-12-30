import type * as React from "react";

import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import type { CustomModelDef, NexusProviderConfig } from "../../../../../settings/settingsTypes";
import type { NexusSettingsBridge } from "../../../nexusSettingsBridge";
import { noteConnected } from "../../../connectModel";
import type { TranslateFn } from "../../../i18n";
import { providerAuthRefresh, providerAuthVerify } from "../../../nexusBridgeActions";
import { providersSetActive, providersUpsert } from "../../clients";
import {
  configFromDraft,
  generateCustomProviderId,
  isModelComplete,
  isValidBaseUrl,
  normaliseBaseUrl,
  type CustomProviderDraft,
  type CustomProviderRecord,
} from "../../customProviderHelpers";
import { resolveOpencodeZenApiKey } from "../../opencodeZenPreset";
import { customProviderUserAgent } from "../../../../../config/providerUserAgent";
import { customProbeKey } from "./customProbeKey";
import type { TestState } from "./modelsPageTypes";

/** The state and setters of `ModelsSection` the custom-provider editor's actions use. */
export interface CustomProviderActionDeps {
  draft: CustomProviderDraft;
  selectedRecord: CustomProviderRecord | undefined;
  customBackendId: string;
  transport: BrowserBridgeTransport;
  bridge: NexusSettingsBridge;
  canSubmitCustom: boolean;
  creating: boolean;
  draftNameTaken: boolean;
  configs: Record<string, NexusProviderConfig>;
  testState: TestState;
  editingModel: CustomModelDef | null;
  pendingModel: CustomModelDef | null;
  savingRef: React.RefObject<boolean>;
  seededRecordId: React.RefObject<string | null>;
  t: TranslateFn;
  reload: () => Promise<void>;
  onProviderConnected?: () => void;
  setTestState: (state: TestState) => void;
  setDiscoveredIds: (ids: string[]) => void;
  setNameError: (error: string | null) => void;
  setSaving: (saving: boolean) => void;
  setCreating: (creating: boolean) => void;
  setSelectedId: (id: string) => void;
  setAddedNotice: (notice: string | null) => void;
  setDraft: React.Dispatch<React.SetStateAction<CustomProviderDraft>>;
  setEditingModel: (model: CustomModelDef | null) => void;
  setPendingModel: (model: CustomModelDef | null) => void;
}

/**
 * The custom-provider editor's actions: the endpoint probe and model
 * discovery, Test connection, the save, and the draft's model list (F-12).
 * Built per render, so every action sees that render's state.
 */
export function createCustomProviderActions({
  draft,
  selectedRecord,
  customBackendId,
  transport,
  bridge,
  canSubmitCustom,
  creating,
  draftNameTaken,
  configs,
  testState,
  editingModel,
  pendingModel,
  savingRef,
  seededRecordId,
  t,
  reload,
  onProviderConnected,
  setTestState,
  setDiscoveredIds,
  setNameError,
  setSaving,
  setCreating,
  setSelectedId,
  setAddedNotice,
  setDraft,
  setEditingModel,
  setPendingModel,
}: CustomProviderActionDeps) {
  /**
   * Run the transient verify probe against the DRAFT connection, addressed to
   * the backend slot for the chosen dialect. Shared by "Test connection" and
   * "Discover models" — the probe already returns the endpoint's model list.
   */
  const probeCustomEndpoint = async () => {
    const key = customProbeKey(draft, selectedRecord);
    return providerAuthVerify(
      transport,
      customBackendId,
      {
        api_key: key.apiKey,
        base_url: normaliseBaseUrl(draft.baseUrl),
        user_agent: customProviderUserAgent(draft.baseUrl) ?? "",
      },
      key.keyProviderId,
    );
  };

  /**
   * Fetch model ids from the endpoint. Tries `res.models` from the verify
   * result first; if the bridge stripped the array, falls back to
   * `providerAuth.refresh` with the actual provider id, then the backend
   * slot id. Returns whatever ids we could get.
   */
  const fetchModelIds = async (
    verifyRes: { models?: Array<{ id: string }>; modelCount?: number },
  ): Promise<string[]> => {
    let ids = (verifyRes.models ?? []).map((m) => m.id).filter(Boolean);
    if (ids.length > 0) return ids;
    if ((verifyRes.modelCount ?? 0) === 0) return ids;
    // The bridge may strip the complex `models` array while passing the
    // simple `modelCount`. Try refresh with the actual provider id first
    // (the broker registers existing custom providers under their own id),
    // then the backend slot id as a last resort.
    const candidates = [
      selectedRecord?.id,
      customBackendId,
    ].filter((v): v is string => !!v);
    for (const refreshId of candidates) {
      try {
        const refreshed = await providerAuthRefresh(transport, refreshId);
        ids = (refreshed.models ?? []).map((m) => m.id).filter(Boolean);
        if (ids.length > 0) return ids;
      } catch {
        /* try next candidate */
      }
    }
    return ids;
  };

  const testCustomConnection = async () => {
    if (!isValidBaseUrl(draft.baseUrl)) {
      setTestState({ status: "failed", errorCode: "config_invalid_base_url" });
      return;
    }
    setTestState({ status: "testing" });
    try {
      const res = await probeCustomEndpoint();
      if (res.success) {
        setTestState({
          status: "ok",
          modelCount: res.modelCount ?? res.models?.length,
          verifiedAtMs: res.verifiedAtMs,
        });
        const ids = await fetchModelIds(res);
        setDiscoveredIds(ids);
      } else {
        setTestState({ status: "failed", errorCode: res.errorCode });
      }
    } catch {
      setTestState({ status: "failed", errorCode: "network_unreachable" });
    }
  };

  const submitCustomProvider = async () => {
    if (!canSubmitCustom || savingRef.current) return;
    // Edit mode without a record would have nowhere to write — belt and
    // braces against a selection that changed under an in-flight click.
    if (!creating && !selectedRecord) return;
    if (draftNameTaken) {
      setNameError(
        t("settings.models.providerNameExists", { name: draft.displayName.trim() }),
      );
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const providerId = creating
        ? generateCustomProviderId(draft.displayName, Object.keys(configs))
        : selectedRecord!.id;
      const verifiedAtMs =
        testState.status === "ok" ? testState.verifiedAtMs : undefined;
      // A keyless Zen provider stores the anonymous `public` key, as
      // OpenCode sends it — unless a key of its own is already stored.
      const keepsStoredKey = !creating && !!selectedRecord?.hasApiKey;
      const config = configFromDraft(
        keepsStoredKey
          ? draft
          : {
              ...draft,
              apiKey: resolveOpencodeZenApiKey(draft.baseUrl, draft.apiKey),
            },
        providerId,
        verifiedAtMs,
      );
      await providersUpsert(bridge, providerId, config);
      // A newly created provider becomes the active one so new sessions pick
      // it up — same promotion the built-in save path performs.
      if (creating) {
        await providersSetActive(bridge, providerId).catch(() => {
          /* worker hasn't observed the upsert yet — auto-promote covers it */
        });
      }
      await reload();
      setCreating(false);
      seededRecordId.current = providerId;
      setSelectedId(providerId);
      if (creating) {
        setAddedNotice(
          t("settings.models.providerAdded", { name: draft.displayName.trim() }),
        );
      }
      // The catalog the shell holds is built from the host + this settings
      // map; a fresh custom provider only reaches the quick picker once it
      // re-reads it.
      onProviderConnected?.();
      noteConnected(providerId);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const upsertDraftModel = (model: CustomModelDef) => {
    setDraft((prev) => {
      // Promoting a pending model replaces its incomplete entry in place;
      // editing an existing configured model replaces that entry; otherwise
      // it's a brand-new add.
      const replaceId =
        (editingModel ?? pendingModel)?.modelId ?? null;
      const existingIndex = replaceId
        ? prev.models.findIndex((m) => m.modelId === replaceId)
        : -1;
      const models =
        existingIndex >= 0
          ? prev.models.map((m, i) => (i === existingIndex ? model : m))
          : [...prev.models, model];
      // Selecting the first complete model as the default saves the user a
      // step; every later add leaves their choice alone.
      const defaultModel =
        prev.defaultModel && models.some((m) => m.modelId === prev.defaultModel)
          ? prev.defaultModel
          : (models.find(isModelComplete)?.modelId ?? "");
      return { ...prev, models, defaultModel };
    });
    setEditingModel(null);
    setPendingModel(null);
  };

  const removeDraftModel = (modelId: string) => {
    setDraft((prev) => {
      const models = prev.models.filter((m) => m.modelId !== modelId);
      const defaultModel =
        prev.defaultModel === modelId
          ? (models.find(isModelComplete)?.modelId ?? "")
          : prev.defaultModel;
      return { ...prev, models, defaultModel };
    });
  };

  return {
    fetchModelIds,
    testCustomConnection,
    submitCustomProvider,
    upsertDraftModel,
    removeDraftModel,
  };
}
