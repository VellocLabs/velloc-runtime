import type * as React from "react";

import type { NexusProviderConfig } from "../../../../../settings/settingsTypes";
import type { NexusSettingsBridge } from "../../../nexusSettingsBridge";
import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import { providerAuthReset, providerAuthVerify } from "../../../nexusBridgeActions";
import { providersConnect, providersRemove, providersSetActive, providersUpsert } from "../../clients";
import { verifiesInRuntime } from "../../../../../models/drivers/driverRegistry";
import { getProviderUsageStore } from "../../../providerUsageStore";
import type { ProviderTrust } from "../../../../../settings/providerTrust";
import { noteConnected, noteKeyRejected } from "../../../connectModel";
import { isProviderFormDirty } from "../../providerFormHelpers";
import { isKeyRejection } from "./connectLanding";
import { connectLocalServer } from "./localServerConnect";
import { defaultProviderTrust } from "../../../../../settings/providerTrust";

/** Key and address of a form, to tell whether that pair was checked already. */
export const connectionUnit = (form: NexusProviderConfig): string => JSON.stringify([form.apiKey ?? "", (form.baseUrl ?? "").trim()]);

/** The box by the address it was set beside. */
export type WaitingTrust = Map<string, ProviderTrust | undefined>;

/** A check that failed with nothing stored. `isUnanswered`: the page stopped waiting, so it may still be stored. */
export interface FailedCheck {
  providerId: string;
  unit: string;
  address: string;
  isUnanswered?: boolean;
}

/** The stored connection as the page can tell it from another; `""`: no key is stored. */
export const storedUnit = (saved: NexusProviderConfig | undefined): string => saved?.connectionId ?? "";

/** No connection has this id: the key typed beside the address was taken back. */
const TAKEN_BACK = "taken-back";

/** The state and setters of `ModelsSection` the built-in editor's actions read and write. */
export interface BuiltInProviderActionDeps {
  selectedId: string;
  form: NexusProviderConfig;
  saved: NexusProviderConfig | undefined;
  bridge: NexusSettingsBridge;
  transport: BrowserBridgeTransport;
  savingRef: React.RefObject<boolean>;
  formRef: React.RefObject<NexusProviderConfig>;
  enforcedTrust: React.RefObject<{
    providerId: string;
    address: string;
    trust: ProviderTrust | undefined;
  } | null>;
  setSaving: (saving: boolean) => void;
  setVerifyError: (code: string | null) => void;
  setKeyStoredFor: (providerId: string | null) => void;
  setForm: React.Dispatch<React.SetStateAction<NexusProviderConfig>>;
  setResetOpen: (open: boolean) => void;
  reload: () => Promise<void>;
  loadRegistry: () => Promise<void>;
  /** The host or settings hold a key of the provider. */
  hasStoredKey: boolean;
  /** The connection whose check failed last and that is still only in the form. */
  failed: React.RefObject<FailedCheck | null>;
  /** The `storedUnit` the address on screen was typed over; null: nobody typed one into this form. */
  typedOver: React.RefObject<string | null>;
  /** Whether this provider's form is still the one on screen. */
  isShown: () => boolean;
  /** Counts the resets. */
  resets: React.RefObject<number>;
  /** The box as the person set it beside an address that is not saved yet, by provider. */
  waitingTrust: React.RefObject<Map<string, WaitingTrust>>;
  /** For a provider on this computer: its usual address, whether its form is still open, and whether new sessions have another provider's model. */
  local: { usualAddress: string; hasOtherDefault: boolean } | undefined;
}

/**
 * The built-in provider editor's writes: connect (verify + persist), the trust
 * marker, extra credentials, the base URL edit, and Reset connection (F-12).
 * Built per render, so every action sees that render's state.
 */
export function createBuiltInProviderActions({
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
  isShown,
  local,
}: BuiltInProviderActionDeps) {
  /** The marker goes with an address of its own; beside the stored address the box has its own write. */
  const markerOf = (typed: NexusProviderConfig): { trust?: ProviderTrust } =>
    typed.trust && (!saved || (typed.baseUrl ?? "").trim() !== (saved.baseUrl ?? "").trim()) ? { trust: typed.trust } : {};

  /**
   * The marker went to disk with its address: snapshots older than that must not
   * bring another back. A box changed while the check ran is written now; one
   * written by itself since then (`before`: the pin of that time) stands.
   */
  const followMarker = async (typed: NexusProviderConfig, before: typeof enforcedTrust.current) => {
    if (!markerOf(typed).trust) return;
    const address = typed.baseUrl ?? "";
    const pin = enforcedTrust.current;
    if (pin && pin !== before && pin.providerId === selectedId && pin.address === address) return;
    const waiting = waitingTrust.current.get(selectedId);
    const trust = waiting?.has(address) ? waiting.get(address) : typed.trust;
    waiting?.delete(address);
    if (trust === typed.trust) pinTrust(address, trust);
    else await writeTrust(address, trust);
  };

  /** What the page shows for this provider until the snapshots have it; another one's pin stays. */
  const pinTrust = (address: string, trust: ProviderTrust | undefined) => {
    if (isShown() || enforcedTrust.current?.providerId === selectedId) enforcedTrust.current = { providerId: selectedId, address, trust };
  };

  const writeTrust = async (address: string, trust: ProviderTrust | undefined) => {
    pinTrust(address, trust);
    await providersUpsert(bridge, selectedId, { trust }, { patch: true, onlyAt: address })
      .catch(() => { if (enforcedTrust.current?.providerId === selectedId) enforcedTrust.current = null; });
  };

  const failedCheck = (typed: NexusProviderConfig): FailedCheck =>
    ({ providerId: selectedId, unit: connectionUnit(typed), address: typed.baseUrl ?? "" });

  /**
   * What was typed is stored: the key's field shows that one now, unless the key or its
   * address was changed meanwhile. With the key unchanged, an address typed since is over
   * the new entry; else it is over another key.
   */
  const takeTyped = (typed: NexusProviderConfig, connectionId?: string) => {
    if (!isShown()) return;
    // Nothing on screen is unsaved any more: the form follows the stored entry again.
    const isAllStored = connectionUnit(formRef.current) === connectionUnit(typed);
    if (isAllStored) typedOver.current = null;
    if (typed.apiKey) {
      setForm((form) => (connectionUnit(form) === connectionUnit(typed) ? { ...form, apiKey: undefined } : form));
    } else if (!isAllStored && typedOver.current === storedUnit(saved)) {
      typedOver.current = connectionId ?? TAKEN_BACK;
    }
  };

  /** Connects with the form on screen, or with `typed` while that still shows another provider. */
  const save = async (entered: NexusProviderConfig = form) => {
    if (!selectedId) return;
    const typed = entered.baseUrl === undefined ? entered : { ...entered, baseUrl: entered.baseUrl.trim() };
    // Re-entrancy guard: the auto-connect debounce can fire again while a
    // previous probe is still in flight (the user kept typing). A second
    // overlapping verify+persist would race the `saved` reload and could
    // resurrect a stale state, so skip while one is running.
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setVerifyError(null);
    setKeyStoredFor(null);
    const keyTyped = (typed.apiKey ?? "").trim() !== "";
    const pinBefore = enforcedTrust.current;
    const resetsBefore = resets.current;
    const over = typedOver.current ?? storedUnit(saved);
    let isProven = false;
    try {
      if (local) {
        isProven = await connectLocalServer({ providerId: selectedId, typed, saved, bridge, transport, setVerifyError, setForm, reload, isShown, ...local });
        if (!isProven) return;
        takeTyped(typed);
        // The whole form was stored as the check began: a box changed since is written again.
        const pin = enforcedTrust.current;
        const address = typed.baseUrl ?? "";
        const waiting = waitingTrust.current.get(selectedId);
        const isPinned = pin !== pinBefore && pin?.providerId === selectedId && pin.address.trim() === address;
        if (waiting?.has(address) || isPinned) {
          const trust = waiting?.has(address) ? waiting.get(address) : pin?.trust;
          waiting?.delete(address);
          await writeTrust(address || local.usualAddress, trust);
          await reload();
        }
        return;
      }
      // A provider verified in the runtime is checked there, over a key the
      // host fills in, and stored there once it passed: key, address and
      // marker in one write. A stored connection stays when it did not.
      if (verifiesInRuntime(selectedId)) {
        const res = await providersConnect(bridge, {
          id: selectedId,
          ...(keyTyped ? { apiKey: typed.apiKey } : over ? { over } : {}),
          baseUrl: typed.baseUrl ?? "",
          ...markerOf(typed),
        }).catch(() => ({ ok: false as const, errorCode: "system_unexpected", kept: false, isOutdated: undefined }));
        if (resets.current !== resetsBefore) return;
        // Nothing was tried: the page only has to see what is stored by now.
        if (!res.ok && res.isOutdated) {
          await reload();
          return;
        }
        if (!res.ok) {
          // A form that is back at a connection that works has nothing wrong in it.
          if (res.kept || !saved?.lastVerification || isProviderFormDirty(formRef.current, saved)) setVerifyError(res.errorCode);
          if (keyTyped && !saved?.lastVerification && isKeyRejection(res.errorCode)) noteKeyRejected(selectedId);
          // The runtime took a stored key that never worked out again.
          if (hasStoredKey && !saved?.lastVerification && isKeyRejection(res.errorCode)) await loadRegistry();
          if (!res.kept) {
            failed.current = { ...failedCheck(typed), isUnanswered: res.errorCode === "network_timeout" };
            return;
          }
          takeTyped(typed);
          await followMarker(typed, pinBefore);
          await reload();
          return;
        }
        takeTyped(typed, res.connectionId);
        await followMarker(typed, pinBefore);
        await providersSetActive(bridge, selectedId).catch(() => {});
        await reload();
        isProven = true;
        if (keyTyped) setKeyStoredFor(selectedId);
        return;
      }
      // Live verify probe (providerAuth.verify) — a transient connection test
      // that does NOT write prefs. Build-gated: if the route is unavailable,
      // persist unverified (the broker uses the key on the next request once
      // published).
      let verifiedAtMs: number | undefined;
      try {
        const res = await providerAuthVerify(transport, selectedId, {
          api_key: typed.apiKey ?? "",
          base_url: typed.baseUrl ?? "",
        });
        if (!res.success) {
          setVerifyError(res.errorCode ?? "system_unexpected");
          if (keyTyped && isKeyRejection(res.errorCode)) noteKeyRejected(selectedId);
          failed.current = failedCheck(typed);
          return;
        }
        verifiedAtMs = res.verifiedAtMs;
      } catch {
        // Not checked at all: a first key is stored unverified, a stored connection stays.
        if (hasStoredKey) {
          setVerifyError("system_unexpected");
          failed.current = failedCheck(typed);
          return;
        }
      }
      // One write over the entry as stored by then; without a stamp the
      // runtime drops the one of the connection before.
      const written = await providersUpsert(bridge, selectedId, {
        ...(keyTyped ? { apiKey: typed.apiKey } : {}),
        baseUrl: typed.baseUrl ?? "",
        ...markerOf(typed),
        ...(verifiedAtMs ? { lastVerification: { providerId: selectedId, verifiedAtMs } } : {}),
      }, { patch: true, ...(!keyTyped && over ? { over } : {}) });
      // Another key was stored during the check: that one was not checked at this address.
      if (written.skipped) {
        await reload();
        return;
      }
      takeTyped(typed, written.configs?.[selectedId]?.connectionId);
      await followMarker(typed, pinBefore);
      // Make the just-configured provider the active/default one so the quick
      // model picker (and new sessions) default to it with its highest model.
      // Best-effort: a setActive failure must not undo the persisted config.
      await providersSetActive(bridge, selectedId).catch(() => {
        /* provider not yet visible to the worker — adapter auto-promote on
           the upsert above is the fallback */
      });
      await reload();
      isProven = true;
      if (keyTyped) setKeyStoredFor(selectedId);
    } finally {
      // Last, and also when the page was left meanwhile.
      if (isProven) noteConnected(selectedId);
      // The box of an address that was not stored and is not on screen any more means nothing.
      const tried = (typed.baseUrl ?? "").trim();
      if (!failed.current?.isUnanswered && (formRef.current.baseUrl ?? "").trim() !== tried) {
        waitingTrust.current.get(selectedId)?.delete(tried);
      }
      savingRef.current = false;
      setSaving(false);
    }
  };

  /**
   * Persist the trust toggle at once, on its own. Security: the marker speaks for
   * the address on screen: beside one that is not saved yet it waits and is saved
   * with it, and it is written only while the stored address is still the one shown.
   */
  const saveTrust = async (trust: ProviderTrust | undefined) => {
    if (!selectedId) return;
    const current = formRef.current;
    const address = saved?.baseUrl ?? "";
    setForm({ ...current, trust });
    const shown = (current.baseUrl ?? "").trim();
    if (shown !== address.trim()) {
      waitingTrust.current.set(selectedId, new Map(waitingTrust.current.get(selectedId)).set(shown, trust));
      return;
    }
    waitingTrust.current.get(selectedId)?.delete(shown);
    // Recorded BEFORE the await so a second edit compares against it.
    const pin = { providerId: selectedId, address, trust };
    enforcedTrust.current = pin;
    try {
      const { skipped } = await providersUpsert(bridge, selectedId, { trust }, { patch: true, onlyAt: address });
      if (skipped) throw new Error("the stored address is another one by now");
    } catch {
      // The box shows what is stored.
      if (enforcedTrust.current === pin) enforcedTrust.current = null;
      if (isShown()) setForm((form) => (form.trust === trust ? { ...form, trust: current.trust } : form));
    }
    await reload();
  };

  /**
   * Store (or, with `""`, remove) one of the provider's extra credentials
   * (`ProviderDefinition.secrets`), alone: a half-typed base URL or an
   * unprobed key in the form must not ride along. Then the usage is re-read at once — the secret's whole
   * point (OpenRouter's account balance) shows there.
   */
  const saveSecret = async (name: string, value: string) => {
    if (!selectedId) return;
    await providersUpsert(bridge, selectedId, { secrets: { [name]: value } }, { patch: true });
    await reload();
    getProviderUsageStore().refresh(selectedId, true);
  };

  /**
   * A base URL edit re-derives the *Official connection* box from the new address.
   * Nothing is written: disk keeps the marker of the address it holds, and the
   * new one is saved with its own.
   */
  const onBaseUrlChange = (baseUrl: string) => {
    if (!selectedId) return;
    // Security: one chosen for the address that is being checked still goes with it.
    if (!savingRef.current) waitingTrust.current.delete(selectedId);
    const waiting = waitingTrust.current.get(selectedId);
    const address = baseUrl.trim();
    // Beside a running check the stored address counts as typed: another may be stored by it.
    typedOver.current = savingRef.current || !isStoredAddress(baseUrl) ? storedUnit(saved) : null;
    const derived = withAddress(formRef.current, baseUrl);
    const next = waiting?.has(address) ? { ...derived, trust: waiting.get(address) } : derived;
    setForm(next);
    dropErrorOf(next);
  };

  /**
   * A typed key. Security: an address typed beside a key was meant for that key,
   * so when the field is emptied the stored key is not sent there by itself.
   */
  const onApiKeyChange = (apiKey: string) => {
    const current = formRef.current;
    const isEmptied = apiKey.trim() === "" && (current.apiKey ?? "").trim() !== "";
    // An address nobody typed was only held for the key.
    const isHeld = isEmptied && typedOver.current === null;
    if (isEmptied && !isHeld) typedOver.current = TAKEN_BACK;
    const next = { ...(isHeld ? withAddress(current, saved?.baseUrl ?? "") : current), apiKey };
    setForm(next);
    dropErrorOf(next);
  };

  /** A form back at a stored connection that works shows that one: the error was about what was typed. */
  const dropErrorOf = (next: NexusProviderConfig) => {
    if (saved?.lastVerification && !isProviderFormDirty(next, saved)) setVerifyError(null);
  };

  const isStoredAddress = (address: string): boolean => address.trim() === (saved?.baseUrl ?? "").trim();

  /** The form at an address: the stored one keeps its marker, any other starts from its own default. */
  const withAddress = (current: NexusProviderConfig, baseUrl: string): NexusProviderConfig => {
    const trust =
      isStoredAddress(baseUrl)
        ? saved?.trust
        : defaultProviderTrust({ configs: { [selectedId]: { ...current, baseUrl, trust: undefined } } }, selectedId);
    return { ...current, baseUrl, trust };
  };

  const doReset = async () => {
    if (!selectedId) return;
    setResetOpen(false);
    resets.current++;
    // Clear the C++ keychain/verified state too (best-effort; build-gated).
    await providerAuthReset(transport, selectedId).catch(() => {
      /* route not in this binary yet — settings.json reset below still runs */
    });
    await providersRemove(bridge, selectedId);
    // The stored config is gone, so there is nothing left to enforce. Keeping
    // the pin would re-apply the PRE-RESET trust to the reconnected config —
    // which carries no marker and resolves to the derived default — so the box
    // would show the choice the reset was supposed to drop, the next save
    // would carry it back to disk, and the URL derivation would compare
    // against it and skip its write.
    if (enforcedTrust.current?.providerId === selectedId) enforcedTrust.current = null;
    waitingTrust.current.delete(selectedId);
    // The person may have opened another provider's form meanwhile.
    if (isShown()) {
      typedOver.current = null;
      setForm({});
      setVerifyError(null);
    }
    await reload();
    await loadRegistry();
  };

  return { save, saveTrust, saveSecret, onBaseUrlChange, onApiKeyChange, doReset };
}
