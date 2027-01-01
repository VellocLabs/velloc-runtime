import * as React from "react";

import { useUnsavedEditsGate } from "@/glic/unsavedEditsGate";

import type { BrowserBridgeTransport } from "../../../bridge/browserBridgeProtocol";
import type {
  BrowserLlmCatalog,
  BrowserLlmProvider,
} from "../../../bridge/protocol/nexus_llm";
import type {
  CustomModelDef,
  NexusProviderConfig,
} from "../../../../settings/settingsTypes";
import type { ProviderAuthProviderInfo } from "../../../bridge/protocol/providerAuth";
import { useLocale, useT } from "../../i18n";
import { useSettingsBridge } from "../../nexusSettingsBridge";
import {
  providerAuthList,
  providerAuthReset,
  providerAuthVerify,
} from "../../nexusBridgeActions";
import {
  createProvidersReadGate,
  isProvidersChangedEvent,
  providersRemove,
  providersUpsert,
  providersSetActive,
  providersFreshModelIds,
} from "../clients";
import type { FreshModelIds } from "../providerModelAvailability";
import {
  providerSecretFields,
} from "../../../../models/drivers/driverRegistry";
import { ModProviderEditor, modProviderName } from "./ModProviderEditor";
import { isModProviderAdded, isModProviderConnected } from "../modProviderForm";
import { isManagedProvider, isPickableProvider } from "../../../../models/drivers/providerRouter";
import { isRouterMod, type RouterPeerRow } from "../modRouterView";
import { useRouterAppShortcut } from "./models/routerAppShortcut";
import { orderByProviderIds } from "../../modelCatalog";
import type { ProviderTrust } from "../../../../settings/providerTrust";
import {
  resolveProviderTrust,
} from "../../../../settings/providerTrust";
import {
  deriveProviderGating,
  isBuiltInProviderAdded,
  isBuiltInProviderConnected,
  isProviderFormDirty,
  providerBaseUrlPlaceholder,
  providerConnectionKind,
  shouldAutoConnect,
} from "../providerFormHelpers";
import {
  backendIdForCompatibility,
  canSubmitCustomProvider,
  draftFromRecord,
  emptyCustomProviderDraft,
  isCustomBackendId,
  isCustomDraftDirty,
  isModelComplete,
  isValidBaseUrl,
  listCustomProviderRecords,
  normaliseBaseUrl,
  isProviderNameTaken,
  resolveCustomProviderIconSvg,
  type CustomProviderDraft,
} from "../customProviderHelpers";
import {
  opencodeZenDraft,
} from "../opencodeZenPreset";
import { customProviderUserAgent } from "../../../../config/providerUserAgent";
import { AddModelDialog } from "./AddModelDialog";
import { SettingsSubpageLayout } from "../SettingsSubpageLayout";
import { settleEchoedOrder } from "./models/providerOrder";
import {
  useProviderOrderState,
  useProviderReorder,
} from "./models/useProviderReorder";
import {
  ADD_CUSTOM_PROVIDER_VALUE,
  ADD_OPENCODE_ZEN_VALUE,
  USE_SHARED_MODEL_VALUE,
  renderAddProviderMenu,
} from "./models/AddProviderMenu";
import type {
  PageView,
  AddedProviderRow,
  DeleteTarget,
  ProviderStatus,
  TestState,
  OAuthState,
} from "./models/modelsPageTypes";
import {
  renderProviderModelCount,
  picksNoModels,
  renderProviderListRow,
  renderProviderRowMenu,
} from "./models/ProviderListRow";
import { unreadableKeyNotice } from "./models/unreadableKeyNotice";
import type { ApiKeyRowState } from "./models/ApiKeyLabel";
import { isSharedProviderId } from "../../../../config/sharedProviderId";
import { SharedProviderPage } from "../../sharedProviders/SharedProviderPage";
import { useSharedProvidersConnection } from "../../sharedProviders/useSharedProviders";
import { ModelSharingContext } from "../../modelSharing/useModelSharing";
import { renderCustomProviderEditor } from "./models/CustomProviderEditor";
import { renderBuiltInProviderEditor } from "./models/BuiltInProviderEditor";
import { providerStatusPresentation } from "./models/providerStatusPresentation";
import { customProbeKey } from "./models/customProbeKey";
import { renderProvidersHome } from "./models/ProviderHome";
import { useConnectLanding, useConnectReport, type ConnectLandingActions } from "./models/connectLanding";
import { useConnectModel, type ConnectWay } from "../../connectModel";
import { groupProviders } from "./models/providerGroups";
import { useModelsLanding, type ModelsLandingActions, type ModelsLandingRequest } from "./models/modelsPageLanding";
import { renderProviderEditorHeader } from "./models/ProviderEditorHeader";
import {
  renderDeleteProviderDialog,
  renderDiscardChangesDialog,
  renderResetConnectionDialog,
} from "./models/ProviderConfirmDialogs";
import { connectionUnit, storedUnit, type FailedCheck, type WaitingTrust, createBuiltInProviderActions } from "./models/builtInProviderActions";
import { usualLocalAddress } from "./models/localServerConnect";
import { createProviderOAuthSignIn, hideSignIns } from "./models/providerOAuthSignIn";
import { createCustomProviderActions } from "./models/customProviderActions";

/** Debounce before an edit auto-triggers the verify+persist connection. */
const AUTO_CONNECT_DEBOUNCE_MS = 700;

/** How long the "<name> added." confirmation stays up. */
const ADDED_NOTICE_MS = 4000;

/** Which draft a create flow started from. */
type CreatePreset = "blank" | "opencode-zen";

function createPresetDraft(preset: CreatePreset): CustomProviderDraft {
  return preset === "opencode-zen"
    ? opencodeZenDraft()
    : emptyCustomProviderDraft();
}

/**
 * Provider connection page. Config goes through the worker `providers.*` capability
 * (settings.json `providers.configs`); OAuth, live verification and model counts go
 * through the C++ broker (`providerAuth`). A custom provider's probes address the
 * backend slot id for its wire dialect (`custom-openai` / `custom-anthropic`).
 * Views: HOME (added providers + "Add provider") and one provider's editor.
 */

export function ModelsSection({
  catalog,
  transport,
  onProviderConnected,
  footer,
  openProviderRequest,
  landingRequest,
}: {
  catalog: BrowserLlmCatalog | null | undefined;
  transport: BrowserBridgeTransport;
  /**
   * Open this provider's editor instead of the home list — the quick
   * picker's gear on a provider. `seq` changes on every request, so asking
   * for the same provider twice opens it twice.
   */
  openProviderRequest?: { providerId: string; seq: number } | null;
  /** Where a router's settings app asked the page to land (F-27). */
  landingRequest?: ModelsLandingRequest | null;
  /**
   * Fired when a connection completes without a `providers.changed` broadcast (OAuth
   * sign-in, which lives in the C++ broker), so the shell refreshes the catalog.
   */
  onProviderConnected?: () => void;
  /**
   * Rendered under the provider list on the home view only, and only once at
   * least one provider is added — the Models page puts Session models here,
   * which has nothing to choose from without a provider. Hidden in the
   * editor, which is a page of its own about one provider.
   */
  footer?: React.ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const bridge = useSettingsBridge();
  const [configs, setConfigs] = React.useState<
    Record<string, NexusProviderConfig>
  >({});
  const [activeProviderId, setActiveProviderId] = React.useState<
    string | undefined
  >(undefined);
  const [view, setView] = React.useState<PageView>("home");
  const providerOrderState = useProviderOrderState();
  const {
    order, setOrder, dragPreview, setDragPreview, draggingId, setDraggingId,
    dragRef, keyboardOrderRef, unechoedOrdersRef,
  } = providerOrderState;
  /**
   * Orders `providers.list` reads against `providers.changed` — a read that
   * saw an event land while it was in flight is dropped
   * (`createProvidersReadGate`).
   */
  const providersReadGate = React.useMemo(() => createProvidersReadGate(), []);
  /** The provider the editor is open on; `""` on the home view. */
  const [selectedId, setSelectedId] = React.useState<string>("");
  /** True once `providers.list` has answered (successfully or not). */
  const [configsLoaded, setConfigsLoaded] = React.useState(false);
  const [form, setForm] = React.useState<NexusProviderConfig>({});
  const [saving, setSaving] = React.useState(false);
  // The provider whose typed key the last save stored: the field empties
  // after a save, so this is the only sign a replacement key landed.
  const [keyStoredFor, setKeyStoredFor] = React.useState<string | null>(null);
  // Verify error code (set by `providerAuth.verify`); drives the "error"
  // status state + the reset-confirm dialog.
  const [verifyError, setVerifyError] = React.useState<string | null>(null);
  const [resetOpen, setResetOpen] = React.useState(false);
  // Provider registry (authMode/type/OAuth state) from the C++ guest route —
  // the bits settings.json doesn't carry. Empty when the route is unavailable,
  // in which case gating degrades to "show both fields" (graceful).
  const [registry, setRegistry] = React.useState<
    Record<string, ProviderAuthProviderInfo>
  >({});
  const [registryLoaded, setRegistryLoaded] = React.useState(false);
  // OAuth device-code scratch state for the in-progress sign-in.
  const [oauth, setOAuth] = React.useState<OAuthState>({ busy: false });

  // ── Custom-provider editor state ──────────────────────────────────────────
  const [creating, setCreating] = React.useState(false);
  const [createPreset, setCreatePreset] = React.useState<CreatePreset>("blank");
  const [draft, setDraft] = React.useState<CustomProviderDraft>(
    emptyCustomProviderDraft,
  );
  const [testState, setTestState] = React.useState<TestState>({
    status: "idle",
  });
  const [addModelOpen, setAddModelOpen] = React.useState(false);
  const [editingModel, setEditingModel] = React.useState<CustomModelDef | null>(
    null,
  );
  /** Model being promoted from the pending list via the "+" button. */
  const [pendingModel, setPendingModel] = React.useState<CustomModelDef | null>(
    null,
  );
  /**
   * Ephemeral list of model ids discovered from the endpoint. NOT persisted —
   * only models the user explicitly configures via the "+" → Add Model dialog
   * end up in `draft.models` (and thus settings.json).
   */
  const [discoveredIds, setDiscoveredIds] = React.useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteTarget | null>(
    null,
  );
  // A dirty custom draft is blocking the way back to home.
  const [leaveConfirmOpen, setLeaveConfirmOpen] = React.useState(false);
  const sharedConn = useSharedProvidersConnection();
  const canAddShared = sharedConn !== null;
  const startAddingShared = React.useContext(ModelSharingContext)?.adding?.start;
  const [addedNotice, setAddedNotice] = React.useState<string | null>(null);
  const [nameError, setNameError] = React.useState<string | null>(null);

  // Re-entrancy guard for the auto-connect debounce (see `save`), and a ref to
  // the latest `save` closure so the debounce effect — declared before the
  // early `!bridge` return — can call it without listing it as a dependency.
  const savingRef = React.useRef(false);
  const saveRef = React.useRef<(typed?: NexusProviderConfig) => void | Promise<void>>(() => {});

  // The trust value this page last WROTE for the selected provider, its id and the address it speaks for.
  // Snapshots arrive unordered, so this pins the trust field of every snapshot for
  // that provider at that address. Written with the marker; cleared on a provider switch or reset; never released on
  // confirmation (a stale snapshot can still follow).
  const enforcedTrust = React.useRef<{
    providerId: string;
    address: string;
    trust: ProviderTrust | undefined;
  } | null>(null);
  const pinEnforcedTrust = React.useCallback(
    (
      map: Record<string, NexusProviderConfig>,
    ): Record<string, NexusProviderConfig> => {
      const pinned = enforcedTrust.current;
      if (!pinned) return map;
      const config = map[pinned.providerId];
      if (!config || config.trust === pinned.trust || (config.baseUrl ?? "") !== pinned.address) return map;
      return {
        ...map,
        [pinned.providerId]: { ...config, trust: pinned.trust },
      };
    },
    [],
  );

  const providers = React.useMemo<BrowserLlmProvider[]>(
    () => catalog?.providers ?? [],
    [catalog],
  );

  const customRecords = React.useMemo(
    () => listCustomProviderRecords(configs),
    [configs],
  );
  const customIds = React.useMemo(
    () => new Set(customRecords.map((r) => r.id)),
    [customRecords],
  );
  const selectedRecord = React.useMemo(
    () => customRecords.find((r) => r.id === selectedId),
    [customRecords, selectedId],
  );
  const isCustomSelection = creating || !!selectedRecord;

  const reload = React.useCallback(async () => {
    if (!bridge) return;
    try {
      const result = await providersReadGate.read(bridge);
      // `null`: a `providers.changed` landed while the read was in flight and
      // already applied a state at least as new — this answer may be older.
      if (!result) return;
      setConfigs(pinEnforcedTrust(result.configs));
      setActiveProviderId(result.activeProviderId);
      setOrder(result.order ?? []);
    } finally {
      // Flipped even on failure: the initial-selection effect waits on this,
      // and a failed list must degrade to "pick the first provider", not to a
      // page stuck with nothing selected.
      setConfigsLoaded(true);
    }
  }, [bridge, pinEnforcedTrust, providersReadGate]);

  const loadRegistry = React.useCallback(async () => {
    try {
      const res = await providerAuthList(transport);
      const map: Record<string, ProviderAuthProviderInfo> = {};
      for (const p of res.providers ?? []) map[p.id] = p;
      setRegistry(map);
    } catch {
      /* route not in this binary — leave empty (no gating) */
    } finally {
      setRegistryLoaded(true);
    }
  }, [transport]);

  React.useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  React.useEffect(() => {
    void reload();
    if (!bridge) return;
    return bridge.subscribeEvents((envelope) => {
      if (isProvidersChangedEvent(envelope)) {
        providersReadGate.noteChanged();
        const payload = envelope.payload as {
          configs?: Record<string, NexusProviderConfig>;
          activeProviderId?: string;
          order?: string[];
        };
        if (payload.configs) setConfigs(pinEnforcedTrust(payload.configs));
        setActiveProviderId(payload.activeProviderId);
        // An arrow-key reorder still waiting to be written stays on screen,
        // and so does a newer order already written: the event describes
        // the order before either.
        if (Array.isArray(payload.order)) {
          const current = settleEchoedOrder(unechoedOrdersRef.current, payload.order);
          if (current && !keyboardOrderRef.current) setOrder(payload.order);
        }
      }
    });
  }, [bridge, reload, pinEnforcedTrust, providersReadGate]);

  /** The providers the page lists or offers. The `custom-*` backend ids are execution slots and never appear. */
  const builtInProviders = React.useMemo(
    () =>
      providers.filter((p) => !isCustomBackendId(p.id) && !customIds.has(p.id) && !isManagedProvider(p)),
    [providers, customIds],
  );

  // Home view: the providers the user has added (built-ins first, in catalog
  // order, then custom providers), and the built-ins the "Add provider"
  // dropdown still offers. No provider is selected until the user opens one —
  // selecting on load would run the custom editor's discovery probe, and the
  // built-in editor's seeding, for a provider nobody is looking at.
  // A provider a plugin adds is ADDED by its own rule (a key, a sign-in, the
  // keyless mode, or a kept entry whose plugin is gone); a built-in by the
  // broker's evidence too.
  const isProviderAdded = React.useCallback(
    (p: BrowserLlmProvider) =>
      p.shared
        ? true
        : p.mod
        ? p.mod.state === "plugin-missing" || isModProviderAdded(configs[p.id])
        : isBuiltInProviderAdded(configs[p.id], registry[p.id]),
    [configs, registry],
  );
  const addedRows = React.useMemo<AddedProviderRow[]>(
    () => [
      ...builtInProviders
        .filter((p) => isProviderAdded(p))
        .map((p) => ({
          id: p.id,
          label: p.mod ? modProviderName(p, locale) : p.label,
          iconSvg: p.iconSvg,
          custom: false,
          sharerName: p.shared?.sharerName,
          connected: p.shared
            ? true
            : p.mod
            ? isModProviderConnected(configs[p.id])
            : isBuiltInProviderConnected(configs[p.id], registry[p.id]),
          unreadableKey: unreadableKeyNotice(t, configs[p.id], p.mod ? modProviderName(p, locale) : p.label),
          isWithoutModels: picksNoModels(p, configs[p.id]),
          kind: p.shared
            ? ("shared" as const)
            : isRouterMod(p.mod)
            ? ("router" as const)
            : p.mod
              ? ("plugin" as const)
              : providerConnectionKind(registry[p.id], false),
        })),
      ...customRecords.map((record) => ({
        id: record.id,
        label: record.displayName,
        iconSvg: resolveCustomProviderIconSvg(record.providerIcon, catalog),
        custom: true,
        connected: false,
        unreadableKey: unreadableKeyNotice(t, configs[record.id], record.displayName),
        isWithoutModels: false,
        kind: providerConnectionKind(undefined, true),
      })),
    ],
    [builtInProviders, customRecords, configs, registry, catalog, locale, t, isProviderAdded],
  );
  const orderedRows = React.useMemo(
    () => orderByProviderIds(addedRows, dragPreview ?? order),
    [addedRows, dragPreview, order],
  );

  // Each row's model count: the quick picker's models for the provider,
  // checked against the provider's listing as fetched EACH TIME the home page
  // shows (the settings page opening, or the way back from an editor). A
  // settings change re-counts at once from the updated catalog. Red needs a
  // fresh, non-empty listing that holds none of the models
  // (settings/providerModelAvailability.ts).
  const [freshModelIds, setFreshModelIds] = React.useState<
    Record<string, FreshModelIds>
  >({});
  const addedIdsKey = addedRows.map((row) => row.id).join("\n");
  React.useEffect(() => {
    if (view !== "home" || !bridge || !configsLoaded || !addedIdsKey) return;
    let cancelled = false;
    for (const id of addedIdsKey.split("\n")) {
      // Its row says what the last check found; showing the page asks nobody.
      if (isSharedProviderId(id)) continue;
      void providersFreshModelIds(bridge, id)
        .catch(
          (error): FreshModelIds => ({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        .then((fresh) => {
          if (!cancelled) setFreshModelIds((prev) => ({ ...prev, [id]: fresh }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [view, bridge, configsLoaded, addedIdsKey]);
  const addableBuiltIns = React.useMemo(
    () => builtInProviders.filter((p) => !isProviderAdded(p)),
    [builtInProviders, isProviderAdded],
  );
  // A plugin's provider is offered once its plugin is there.
  const addGroups = React.useMemo(
    () => groupProviders(addableBuiltIns.filter((p) => !p.mod || p.mod.state === "ready"), registry),
    [addableBuiltIns, registry],
  );

  // Seed the editor from the selected provider's stored config — except while the
  // user has an UNSAVED base URL in the field (a write's broadcast would snap it back).
  const formRef = React.useRef(form);
  formRef.current = form;
  const seededProviderId = React.useRef<string | null>(null);
  const seededStamp = React.useRef<number | undefined>(undefined);
  // The stored connection the address on screen was typed over; null: nobody typed one into this form.
  const typedOver = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!selectedId) return;
    const switching = seededProviderId.current !== selectedId;
    seededProviderId.current = selectedId;
    // A different provider's stored value is the only truth we hold for it.
    if (switching && enforcedTrust.current?.providerId !== selectedId) {
      enforcedTrust.current = null;
    }
    // Decided inside the updater, against the LATEST queued form — not
    // `formRef`, which only moves on render. A `providers.changed` render can
    // commit, a URL keystroke then queue its new form, and only afterwards
    // React flush this effect for the earlier render: `formRef` still holds
    // the old URL there, the edit looked unmade, and the stored URL was queued
    // on top of the one just typed.
    const stored = configs[selectedId];
    const address = (stored?.baseUrl ?? "").trim();
    // A check the page gave up on may still have been passed and stored.
    const stamp = stored?.lastVerification?.verifiedAtMs;
    const late =
      !switching && stamp !== undefined && stamp !== seededStamp.current
      && failed.current?.providerId === selectedId && failed.current.isUnanswered
      && failed.current.address === (stored?.baseUrl ?? "").trim()
        ? failed.current.unit
        : null;
    seededStamp.current = stamp;
    if (late !== null) {
      failed.current = null;
      setVerifyError(null);
    }
    // Security: a box changed while its address was checked is written as soon as that is stored.
    let seed = stored ?? {};
    const waiting = switching ? undefined : waitingTrust.current.get(selectedId);
    if (bridge && stored && waiting?.has(address) && waiting.get(address) !== stored.trust) {
      const pin = { providerId: selectedId, address: stored.baseUrl ?? "", trust: waiting.get(address) };
      const unpin = () => {
        if (enforcedTrust.current !== pin) return;
        enforcedTrust.current = null;
        if (seededProviderId.current !== pin.providerId) return;
        // Another address on screen has a box of its own.
        setForm((form) =>
          form.trust === pin.trust && (form.baseUrl ?? "").trim() === address ? { ...form, trust: stored.trust } : form);
      };
      seed = { ...stored, trust: pin.trust };
      waiting.delete(address);
      enforcedTrust.current = pin;
      void providersUpsert(bridge, selectedId, { trust: pin.trust }, { patch: true, onlyAt: pin.address })
        .then(({ skipped }) => { if (skipped) unpin(); }, unpin);
    }
    // Nothing typed is left that the error could be about.
    if (!switching && !formRef.current.apiKey?.trim() && stored?.lastVerification && (formRef.current.baseUrl ?? "").trim() === (stored.baseUrl ?? "").trim()) {
      setVerifyError(null);
    }
    if (switching) {
      typedOver.current = null;
      // Set beside a form that is gone, unless its check still runs.
      if (!savingRef.current) waitingTrust.current.clear();
    }
    setForm((prev) => {
      // An address nobody typed here follows the stored one; one beside a typed key belongs to that key.
      const shown = (prev.baseUrl ?? "").trim();
      const urlEdited = shown !== address && (typedOver.current !== null || !!prev.apiKey?.trim());
      if (switching || connectionUnit(prev) === late) return seed;
      if (urlEdited) return prev;
      // A typed key stays until its own save takes it.
      return prev.apiKey?.trim() ? { ...seed, apiKey: prev.apiKey } : seed;
    });
  }, [selectedId, configs, bridge]);

  // Seed the custom draft whenever the selected custom provider changes. Keyed
  // on the id (not the record object) so a `providers.changed` broadcast that
  // re-creates an equivalent record does not clobber in-progress edits.
  const seededRecordId = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (creating) return;
    if (!selectedRecord) {
      seededRecordId.current = null;
      return;
    }
    if (seededRecordId.current === selectedRecord.id) return;
    seededRecordId.current = selectedRecord.id;
    setDraft(draftFromRecord(selectedRecord));
    setTestState({ status: "idle" });
    setNameError(null);
  }, [creating, selectedRecord]);

  // Reset transient per-provider UI state on provider switch — without this a
  // verify error or an in-flight OAuth sign-in from one provider bleeds into
  // the next (e.g. the new provider opens already showing the prior error).
  React.useEffect(() => {
    setVerifyError(null);
    setOAuth({ busy: false });
    hideSignIns();
    setKeyStoredFor(null);
  }, [selectedId]);

  // Auto-dismiss the "<name> added." confirmation.
  React.useEffect(() => {
    if (!addedNotice) return;
    const timer = window.setTimeout(
      () => setAddedNotice(null),
      ADDED_NOTICE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [addedNotice]);

  // A provider on this computer needs nothing typed: opening the form of one not set up yet asks it at once.
  const askedLocal = React.useRef("");
  React.useEffect(() => {
    if (view !== "edit") askedLocal.current = "";
    if (view !== "edit" || !bridge || !configsLoaded || registry[selectedId]?.type !== "local") return;
    if (askedLocal.current === selectedId) return;
    // One that is set up is not asked, also not after a reset: that would undo it.
    if (isBuiltInProviderAdded(configs[selectedId], registry[selectedId])) {
      askedLocal.current = selectedId;
      return;
    }
    let timer: number | undefined;
    const stored = configs[selectedId] ?? {};
    const ask = () => {
      if (savingRef.current) {
        timer = window.setTimeout(askLater, AUTO_CONNECT_DEBOUNCE_MS);
        return;
      }
      askedLocal.current = selectedId;
      void saveRef.current(stored);
    };
    // An address typed in the meantime is asked instead, as any edit is.
    const askLater = () => {
      if ((formRef.current.baseUrl ?? "") === (stored.baseUrl ?? "")) ask();
    };
    ask();
    return () => window.clearTimeout(timer);
  }, [view, bridge, configsLoaded, configs, registry, selectedId]);

  // The box as the person set it beside an address that is not saved yet, by provider. Neither a reseed nor another provider's form changes it.
  const waitingTrust = React.useRef(new Map<string, WaitingTrust>());
  // Counts the resets, so that a check begun before one says nothing after it.
  const resets = React.useRef(0);
  // Set when a check failed and nothing of it was stored: that same pair is not checked again by itself.
  const failed = React.useRef<FailedCheck | null>(null);
  // Auto-connect: once the form settles on a state worth verifying, debounce and run
  // the verify+persist `save` flow. Custom providers save explicitly instead.
  React.useEffect(() => {
    const hasFailed = () =>
      failed.current?.providerId === selectedId && failed.current.unit === connectionUnit(form);
    if (!hasFailed()) failed.current = null;
    if (!bridge) return;
    if (isCustomSelection) return;
    const { isOAuth, requiresApiKey } = deriveProviderGating(
      registry[selectedId],
      selectedId,
    );
    if (
      !shouldAutoConnect({
        form,
        saved: configs[selectedId],
        isOAuth,
        requiresApiKey,
        providerId: selectedId,
      })
    ) {
      return;
    }
    if (hasFailed()) return;
    // Security: a stored key is sent by itself only to an address typed over the connection it is in.
    const isOverAnother = () =>
      !form.apiKey?.trim()
      && !!(configs[selectedId]?.hasApiKey || registry[selectedId]?.hasStoredApiKey)
      && typedOver.current !== storedUnit(configs[selectedId]);
    // An edit made while a check runs waits for that check to end.
    const run = () => {
      if (savingRef.current) timer = window.setTimeout(run, AUTO_CONNECT_DEBOUNCE_MS);
      else if (hasFailed() || isOverAnother()) return;
      else void saveRef.current();
    };
    let timer = window.setTimeout(run, AUTO_CONNECT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [bridge, selectedId, form, configs, registry, isCustomSelection]);

  // Auto-discover pending models when the custom-provider editor is shown with
  // a valid base URL. Ephemeral — populates `discoveredIds` only; nothing is
  // persisted until the user promotes a model via the "+" → Add Model dialog.
  // Declared before the early `!bridge` return; uses a ref to reach the
  // `fetchModelIds` helper defined later in the body.
  const fetchModelIdsRef = React.useRef<
    (verifyRes: { models?: Array<{ id: string }>; modelCount?: number }) =>
      Promise<string[]>
  >(async () => []);
  React.useEffect(() => {
    // Reset the pending list whenever the provider / base URL changes.
    setDiscoveredIds([]);
    if (!isCustomSelection) return;
    if (!isValidBaseUrl(draft.baseUrl)) return;
    let cancelled = false;
    void (async () => {
      try {
        const backendId = backendIdForCompatibility(draft.apiCompatibility);
        const key = customProbeKey(draft, selectedRecord);
        const res = await providerAuthVerify(
          transport,
          backendId,
          {
            api_key: key.apiKey,
            base_url: normaliseBaseUrl(draft.baseUrl),
            // Always sent: the shared backend slot may still hold another
            // provider's User-Agent. '' = the host default.
            user_agent: customProviderUserAgent(draft.baseUrl) ?? "",
          },
          key.keyProviderId,
        );
        if (cancelled) return;
        if (!res.success) return;
        const ids = await fetchModelIdsRef.current(res);
        if (!cancelled) setDiscoveredIds(ids);
      } catch {
        /* endpoint unreachable — leave the pending list empty */
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-run only when the provider or its connection params change, NOT on
    // every keystroke (draft object identity changes each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCustomSelection, selectedId, draft.baseUrl, draft.apiCompatibility, transport]);

  // A router with a settings app opens that app instead of the editor.
  // Above the early return, so hook order holds.
  const openRouterApp = useRouterAppShortcut({ providers, configs, bridge, onChanged: reload });

  // The quick picker's gear opens the provider as a row click does: a
  // router with a settings app opens the app, any other its editor. Above the
  // early return, so hook order holds.
  const handledOpenRequest = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!openProviderRequest || handledOpenRequest.current === openProviderRequest.seq) return;
    handledOpenRequest.current = openProviderRequest.seq;
    openRouterApp(openProviderRequest.providerId, (id) => {
      setCreating(false);
      seededRecordId.current = null;
      setSelectedId(id);
      setView("edit");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openProviderRequest]);

  const [addMenuOpen, setAddMenuOpen] = React.useState(false);
  const [highlightAddMenu, setHighlightAddMenu] = React.useState(false);
  // The way a session's button asked for, while the menu it opened is open.
  const [askedWay, setAskedWay] = React.useState<ConnectWay | null>(null);
  const { request: connectRequest } = useConnectModel();
  const guidedEmptyProviders = React.useRef(false);
  React.useEffect(() => {
    if (!configsLoaded || !registryLoaded || !catalog || view !== "home" || openProviderRequest || landingRequest || connectRequest) return;
    if (guidedEmptyProviders.current || addedRows.length > 0 || catalog.providers.some(isPickableProvider)) return;
    guidedEmptyProviders.current = true;
    setHighlightAddMenu(true);
    setAddMenuOpen(true);
  }, [configsLoaded, registryLoaded, catalog, view, openProviderRequest, landingRequest, connectRequest, addedRows.length]);

  // A half-filled provider form — a built-in's key / URL, or a custom
  // provider's draft — lives only in this page: hold the background
  // updater's reload while the open editor is dirty (glic/unsavedEditsGate.ts).
  // Above the early return, so hook order holds.
  const editorHasUnsavedEdits =
    view === "edit" &&
    (isCustomSelection
      ? isCustomDraftDirty(
          draft,
          creating ? undefined : selectedRecord,
          creating ? createPresetDraft(createPreset) : undefined,
        )
      : isProviderFormDirty(form, configs[selectedId]));
  useUnsavedEditsGate(editorHasUnsavedEdits);

  // Filled below the early return, where the page's opens are defined.
  const landingActions = React.useRef<ModelsLandingActions | null>(null);
  useModelsLanding(
    landingRequest,
    Boolean(bridge && configsLoaded && registryLoaded && catalog),
    {
      added: addedRows.map((row) => row.id),
      addable: addableBuiltIns.map((p) => p.id),
      routers: builtInProviders.filter((p) => isRouterMod(p.mod)).map((p) => p.id),
    },
    landingActions,
    editorHasUnsavedEdits,
  );

  const connectActions = React.useRef<ConnectLandingActions | null>(null);
  useConnectLanding(
    Boolean(bridge && configsLoaded && registryLoaded && catalog),
    builtInProviders,
    connectActions,
  );
  const [modCheck, setModCheck] = React.useState<{ busy: boolean; failure: string | null }>({ busy: false, failure: null });
  useConnectReport(selectedId, saving || oauth.busy || modCheck.busy, verifyError ?? modCheck.failure);

  if (!bridge) {
    return (
      <SettingsSubpageLayout title={t("settings.models.title")}>
        <p className="text-muted-foreground text-sm">
          {t("settings.bridgeUnavailable")}
        </p>
      </SettingsSubpageLayout>
    );
  }

  const selectedProvider = providers.find((p) => p.id === selectedId);
  const saved = configs[selectedId];
  const dirty = isProviderFormDirty(form, saved);

  // ── Custom-provider derived state ─────────────────────────────────────────
  const builtInLabels = new Map(builtInProviders.map((p) => [p.id, p.label]));
  const draftNameTaken = isProviderNameTaken(
    draft.displayName,
    configs,
    builtInLabels,
    creating ? undefined : selectedRecord?.id,
  );
  const customDirty =
    isCustomSelection &&
    isCustomDraftDirty(
      draft,
      creating ? undefined : selectedRecord,
      creating ? createPresetDraft(createPreset) : undefined,
    );
  const canSubmitCustom = canSubmitCustomProvider({
    displayName: draft.displayName,
    nameTaken: draftNameTaken,
    baseUrl: draft.baseUrl,
    models: draft.models,
    defaultModelId: draft.defaultModel,
  });
  const completeModels = draft.models.filter(isModelComplete);
  /**
   * Ephemeral "Pending models": discovered ids not yet COMPLETE-configured. Never
   * persisted — only a model promoted via the Add Model dialog lands in settings.json.
   */
  const pendingModels = React.useMemo(() => {
    const configured = new Set(completeModels.map((m) => m.modelId));
    return discoveredIds
      .filter((id) => !configured.has(id))
      .map((id) => ({ modelId: id, incomplete: true } as CustomModelDef));
  }, [discoveredIds, completeModels]);
  const customBackendId = backendIdForCompatibility(draft.apiCompatibility);

  // Registry-driven field gating + OAuth state. Defaults (no registry) show
  // both fields, matching the pre-extension behavior. Shared with the
  // auto-connect effect above via `deriveProviderGating`.
  const info = registry[selectedId];
  const { isOAuth, supportsBaseUrl, supportsApiKey } = deriveProviderGating(
    info,
    selectedId,
  );
  const oauthConnected = !!info?.connected;
  // A key is stored for this provider — in settings.json or only in the
  // broker pref (launch prefs / the legacy path).
  const hasStoredKey = !!(saved?.hasApiKey || info?.hasStoredApiKey);
  // A rejected typed key falls back to the stored state; the status card says why.
  const keyRowState: ApiKeyRowState | null =
    (form.apiKey ?? "").trim() !== "" && !verifyError
      ? "saving"
      : hasStoredKey && keyStoredFor === selectedId && !form.apiKey
        ? "updated"
        : hasStoredKey
          ? "saved"
          : null;
  const secretFields = providerSecretFields(selectedId);
  // Provider note — mirrors the original `getProviderNote_` (the Ollama hint).
  const providerNote =
    info?.note ??
    (info?.type === "local" ? t("settings.models.localNote") : undefined);

  const unreadableKey = unreadableKeyNotice(t, saved, selectedProvider?.label ?? "");
  const status: ProviderStatus = verifyError
    ? "error"
    : saving || oauth.busy
      ? "verifying"
      : isOAuth
        ? oauthConnected
          ? "ready"
          : "idle"
        : dirty && (form.apiKey || saved?.hasApiKey)
          ? "draft"
          : unreadableKey
            ? "unreadableKey"
          : // The broker (registry `info`) is the authority: a provider's config
            // can live in the broker pref without a settings.json mirror.
            saved?.lastVerification || info?.isVerified
            ? "ready"
            : saved?.hasApiKey || info?.hasStoredApiKey
              ? "draft"
              : "idle";

  const modelCount =
    saved?.modelEntries?.length ??
    saved?.enabledModels?.length ??
    info?.enabledModels?.length ??
    selectedProvider?.models.length ??
    0;

  const usualAddress = info?.type === "local" ? usualLocalAddress(selectedId, info.baseUrl) : undefined;
  const localBaseUrl = usualAddress === undefined ? undefined : providerBaseUrlPlaceholder(form.baseUrl, usualAddress);
  const isInUse = (provider: BrowserLlmProvider) =>
    provider.id === activeProviderId && provider.id !== selectedId && provider.enabled && provider.models.some((model) => model.enabled) &&
    // A key that no check has proven leaves its provider enabled.
    (!!provider.mod || !registry[provider.id] || isBuiltInProviderConnected(configs[provider.id], registry[provider.id]));
  const STATUS_PRESENTATION = providerStatusPresentation({
    t,
    modelCount,
    selectedId,
    verifyError,
    isSigningIn: oauth.busy,
    localBaseUrl,
    unreadableKey,
  });
  const present = STATUS_PRESENTATION[status];

  const { save, saveTrust, saveSecret, onBaseUrlChange, onApiKeyChange, doReset } = createBuiltInProviderActions({
    selectedId,
    form,
    saved,
    bridge,
    transport,
    savingRef,
    formRef,
    enforcedTrust,
    setSaving,
    setVerifyError,
    setKeyStoredFor,
    setForm,
    setResetOpen,
    reload,
    loadRegistry,
    hasStoredKey,
    failed,
    typedOver,
    resets,
    waitingTrust,
    isShown: () => seededProviderId.current === selectedId,
    local: usualAddress === undefined ? undefined : {
      usualAddress,
      hasOtherDefault: providers.some(isInUse),
    },
  });
  // Keep the debounce effect (declared before the early return) pointed at the
  // latest `save` closure.
  saveRef.current = save;
  const checkAgain = localBaseUrl ? () => void save() : undefined;

  /**
   * "Official connection", showing the RESOLVED trust value. Unticked = a relay or
   * gateway is in between, and anything a teammate spawned here reads is uploaded to
   * that operator.
   */
  const officialConnectionCheckbox = selectedId ? (
    <label className="flex shrink-0 items-center gap-2 text-sm whitespace-nowrap">
      <input
        type="checkbox"
        className="size-4 accent-primary"
        data-testid="models-trust-official"
        checked={
          resolveProviderTrust({ configs: { [selectedId]: form } }, selectedId) ===
          "trusted"
        }
        onChange={(e) =>
          void saveTrust(e.target.checked ? "trusted" : "untrusted")
        }
      />
      <span>{t("settings.models.trustOfficial")}</span>
    </label>
  ) : null;

  const { signIn, cancelSignIn } = createProviderOAuthSignIn({
    selectedId,
    selectedProvider,
    transport,
    t,
    locale,
    setVerifyError,
    setOAuth,
    setAddedNotice,
    loadRegistry,
    reload,
    onProviderConnected,
  });

  // ── Custom-provider actions ───────────────────────────────────────────────

  const {
    fetchModelIds,
    testCustomConnection,
    submitCustomProvider,
    upsertDraftModel,
    removeDraftModel,
  } = createCustomProviderActions({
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
  });
  fetchModelIdsRef.current = fetchModelIds;

  const beginCreate = (preset: CreatePreset) => {
    setCreating(true);
    setCreatePreset(preset);
    seededRecordId.current = null;
    setSelectedId("");
    setDraft(createPresetDraft(preset));
    setTestState({ status: "idle" });
    setNameError(null);
    setView("edit");
  };

  /** Open one provider's editor — a home-page Settings click, or an add. */
  const openEditor = (id: string) => {
    setCreating(false);
    seededRecordId.current = null;
    setSelectedId(id);
    setView("edit");
  };

  /**
   * Back to the home list, dropping whatever the editor held. Clearing the
   * seed refs makes the next open of ANY provider — the same one included —
   * reseed from its stored config instead of resuming a stale form.
   */
  const goHome = () => {
    setLeaveConfirmOpen(false);
    setCreating(false);
    setCreatePreset("blank");
    seededRecordId.current = null;
    seededProviderId.current = null;
    setSelectedId("");
    setForm({});
    setDraft(emptyCustomProviderDraft());
    setTestState({ status: "idle" });
    setNameError(null);
    setView("home");
  };

  /** Editor → home, guarded by the unsaved-changes prompt. */
  const requestBack = () => {
    // An untouched create form has nothing to discard, so only a DIRTY draft
    // (in either mode) raises the prompt.
    if (isCustomSelection && customDirty) {
      setLeaveConfirmOpen(true);
      return;
    }
    goHome();
  };

  /** A pick from the home page's "Add provider" dropdown. */
  const addFromMenu = (value: string) => {
    if (value === ADD_CUSTOM_PROVIDER_VALUE) {
      beginCreate("blank");
      return;
    }
    if (value === ADD_OPENCODE_ZEN_VALUE) {
      beginCreate("opencode-zen");
      return;
    }
    if (value === USE_SHARED_MODEL_VALUE) {
      startAddingShared?.();
      return;
    }
    openRouterApp(value, openEditor, true);
  };
  const openProvider = (id: string) => openRouterApp(id, openEditor);
  landingActions.current = {
    edit: openEditor,
    menu: () => {
      goHome();
      setAddMenuOpen(true);
    },
    custom: () => beginCreate("blank"),
    home: goHome,
  };
  connectActions.current = {
    edit: (id) => {
      guidedEmptyProviders.current = true;
      openEditor(id);
    },
    menu: (way) => {
      guidedEmptyProviders.current = true;
      goHome();
      // All of that way are added: the list has the one to set up again.
      if (way && way !== "more" && addGroups[way].length === 0 && addedRows.length > 0) return;
      setAskedWay(way);
      setAddMenuOpen(true);
    },
  };

  const cancelCreate = goHome;

  const discardCustomChanges = () => {
    if (creating) {
      cancelCreate();
      return;
    }
    if (selectedRecord) setDraft(draftFromRecord(selectedRecord));
    setTestState({ status: "idle" });
    setNameError(null);
  };

  /**
   * The confirmed Delete (custom) / Remove (built-in). Either way the provider
   * leaves the home list and the page lands there — a deleted provider has no
   * editor left to stay on.
   */
  const confirmDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    // Best-effort broker-side cleanup: the keychain / verified state of a
    // built-in. A custom id is unknown to the host, so the route is a no-op
    // there — but it costs nothing and covers a build that DOES know the id
    // natively.
    // A shared provider has none: its key is the sharer's.
    if (!isSharedProviderId(target.id)) {
      await providerAuthReset(transport, target.id).catch(() => {
        /* route not in this binary — settings.json removal below still runs */
      });
    }
    await providersRemove(bridge, target.id);
    waitingTrust.current.delete(target.id);
    // The stored config is gone, so there is nothing left to enforce — see
    // `doReset`.
    if (enforcedTrust.current?.providerId === target.id) {
      enforcedTrust.current = null;
    }
    goHome();
    await reload();
    // A built-in's "added" evidence includes the broker's key / verified
    // flags, so the registry must be re-read too or the row would stay.
    if (!target.custom) await loadRegistry();
    onProviderConnected?.();
  };

  // ── Render ────────────────────────────────────────────────────────────────

  const {
    commitOrderRef, flushKeyboardOrder, stageKeyboardOrder, moveId, endDrag,
    providerRowAt,
  } = useProviderReorder(providerOrderState, { bridge, reload });
  /**
   * "Set as default" from a row's menu — the same `setActive` a save in the
   * editor performs, without making the user open the editor to reach it.
   * Optimistic like `commitOrder`; the re-read settles either outcome.
   */
  const makeDefault = (id: string) => {
    setActiveProviderId(id);
    void providersSetActive(bridge, id)
      .catch(() => {
        /* the re-read below puts the stored default back */
      })
      .then(() => reload());
  };

  const renderAddMenu = () =>
    renderAddProviderMenu(
      {
        addFromMenu, addMenuOpen, setAddMenuOpen, setHighlightAddMenu, t,
        highlightAddMenu,
        groups: addGroups,
        locale, canAddShared, askedWay, setAskedWay,
      },
    );

  // A router's possible targets: every provider on the page, by its shown
  // name, and the managed ones the card counts for their own router.
  const addedIds = new Set(addedRows.map((row) => row.id));
  const routerPeers: RouterPeerRow[] = [
    ...builtInProviders.map((p) => ({
      id: p.id,
      label: p.mod ? modProviderName(p, locale) : p.label,
      setUp: addedIds.has(p.id) && p.mod?.state !== "plugin-missing",
      router: isRouterMod(p.mod),
    })),
    ...providers
      .filter((p) => isManagedProvider(p))
      .map((p) => ({
        id: p.id,
        label: modProviderName(p, locale),
        setUp: isProviderAdded(p) && p.mod?.state !== "plugin-missing",
        router: false,
        managedBy: p.mod?.managedBy,
      })),
    ...customRecords.map((record) => ({
      id: record.id,
      label: record.displayName,
      setUp: true,
      router: false,
    })),
  ];
  /** Back to the list with the Add provider menu open: the one way to set up a provider. */
  const connectAnotherProvider = () => {
    goHome();
    setAddMenuOpen(true);
  };

  const renderModelCount = (row: AddedProviderRow) =>
    renderProviderModelCount(
      {
        catalog, freshModelIds, t, openProvider
      }, row,
    );

  const renderProviderRow = (row: AddedProviderRow) =>
    renderProviderListRow(
      {
        draggingId, t, dragRef, providerRowAt, moveId, setDragPreview,
        commitOrderRef, endDrag, orderedRows, setDraggingId,
        stageKeyboardOrder, flushKeyboardOrder, activeProviderId,
        renderModelCount, openProvider, renderRowMenu
      }, row,
    );

  const renderRowMenu = (row: AddedProviderRow) =>
    renderProviderRowMenu(
      {
        activeProviderId, t, makeDefault, setDeleteTarget
      }, row,
    );

  const renderHome = () =>
    renderProvidersHome({
      t, renderAddMenu, configsLoaded, catalog, addedRows, orderedRows,
      renderProviderRow,
    });

  const renderEditorHeader = () =>
    renderProviderEditorHeader({
      t, locale, creating, selectedRecord,
      selectedProvider, selectedId, draft, catalog, requestBack,
    });

  const renderCustomEditor = () =>
    renderCustomProviderEditor(
      {
        t, draft, setDraft, catalog, setNameError, draftNameTaken, nameError,
        setTestState, selectedRecord, testState, testCustomConnection,
        completeModels, setEditingModel, setPendingModel, setAddModelOpen,
        removeDraftModel, pendingModels, creating, setDeleteTarget,
        cancelCreate, customDirty, discardCustomChanges, canSubmitCustom,
        saving, submitCustomProvider
      },
    );

  // A provider a plugin adds has its own editor: it is drawn from the catalog
  // row (credential methods, prompts, declared secrets and settings) and does
  // not take the built-ins' auto-connect.
  const renderModEditor = (provider: BrowserLlmProvider) => (
    <ModProviderEditor
      provider={provider}
      saved={saved}
      bridge={bridge}
      onChanged={reload}
      peers={routerPeers}
      onConnectProvider={connectAnotherProvider}
      onCheck={setModCheck}
    />
  );

  const labelOf = (id: string) => providers.find((p) => p.id === id)?.label;
  const renderSharedPage = (provider: BrowserLlmProvider, sharerName: string) => (
    <SharedProviderPage
      key={provider.id}
      id={provider.id}
      name={provider.label}
      isNameTaken={(name) => isProviderNameTaken(name, configs, builtInLabels, provider.id)}
      labelOf={labelOf}
      onRename={(displayName) =>
        void providersUpsert(bridge, provider.id, { source: "shared", displayName }).finally(reload)
      }
      onRemove={() =>
        setDeleteTarget({ id: provider.id, name: provider.label, custom: false, sharerName })
      }
    />
  );

  const renderBuiltInEditor = () =>
    renderBuiltInProviderEditor(
      {
        selectedProvider, renderModEditor, isOAuth, oauthConnected, t, info,
        oauth, signIn, cancelSignIn, checkAgain, supportsBaseUrl, form, onBaseUrlChange, selectedId,
        officialConnectionCheckbox, supportsApiKey, keyRowState,
        setKeyStoredFor, onApiKeyChange, hasStoredKey, secretFields, saved,
        saveSecret, providerNote, bridge, status, reload, present,
        setResetOpen
      },
    );

  return (
    <SettingsSubpageLayout
      title={view === "home" ? t("settings.models.title") : undefined}
    >
      <div className="flex flex-col gap-4">
        {view === "home" ? renderHome() : renderEditorHeader()}

        {addedNotice ? (
          <p
            className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-success text-sm"
            data-testid="custom-provider-added-notice"
          >
            {addedNotice}
          </p>
        ) : null}

        {view === "home"
          ? null
          : isCustomSelection
            ? renderCustomEditor()
          : selectedProvider?.shared
            ? renderSharedPage(selectedProvider, selectedProvider.shared.sharerName)
            : selectedId
              ? renderBuiltInEditor()
              : null}

        {renderResetConnectionDialog({
          t,
          resetOpen,
          setResetOpen,
          selectedProvider,
          doReset,
        })}

        {renderDeleteProviderDialog({
          t,
          deleteTarget,
          setDeleteTarget,
          confirmDelete,
        })}

        {renderDiscardChangesDialog({
          t,
          leaveConfirmOpen,
          setLeaveConfirmOpen,
          name: creating
            ? t("settings.models.newCustomProvider")
            : (selectedRecord?.displayName ?? selectedProvider?.label ?? ""),
          goHome,
        })}

        <AddModelDialog
          open={addModelOpen}
          onOpenChange={(open) => {
            setAddModelOpen(open);
            if (!open) {
              setEditingModel(null);
              setPendingModel(null);
            }
          }}
          editingModel={editingModel}
          pendingModel={pendingModel}
          // Exclude the pending model's own id so promoting it doesn't trip the
          // duplicate-id check (it's already in draft.models as incomplete).
          existingModelIds={draft.models
            .filter((m) => m.modelId !== pendingModel?.modelId)
            .map((m) => m.modelId)}
          apiCompatibility={draft.apiCompatibility}
          onSubmit={upsertDraftModel}
        />
      </div>
      {view === "home" && configsLoaded && addedRows.length > 0
        ? footer
        : null}
    </SettingsSubpageLayout>
  );
}
