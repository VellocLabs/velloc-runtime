import type * as React from "react";

import type { NexusProviderConfig } from "../../../../../settings/settingsTypes";
import type { NexusSettingsBridge } from "../../../nexusSettingsBridge";
import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import { providerAuthReset, providerAuthVerify } from "../../../nexusBridgeActions";
import { providersRemove, providersSetActive, providersUpsert, providersVerify } from "../../clients";
import { verifiesInRuntime } from "../../../../../models/drivers/driverRegistry";
import { getProviderUsageStore } from "../../../providerUsageStore";
import { mergeProviderConfigForSave } from "../../providerConfigMerge";
import type { ProviderTrust } from "../../../../../settings/providerTrust";
import { noteKeyRejected, noteProven } from "../../../connectModel";
import { isKeyRejection } from "./connectLanding";
import { connectLocalServer } from "./localServerConnect";
import { defaultProviderTrust, resolveProviderTrust } from "../../../../../settings/providerTrust";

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
    trust: ProviderTrust | undefined;
  } | null>;
  setSaving: (saving: boolean) => void;
  setVerifyError: (code: string | null) => void;
  setKeyStoredFor: (providerId: string | null) => void;
  setForm: React.Dispatch<React.SetStateAction<NexusProviderConfig>>;
  setResetOpen: (open: boolean) => void;
  reload: () => Promise<void>;
  loadRegistry: () => Promise<void>;
  /** Providers whose stored config only failed checks of this page have made. */
  tried: React.RefObject<Set<string>>;
  /** For a provider on this computer: its usual address, whether its form is still open, and whether new sessions have another provider's model. */
  local: { usualAddress: string; isShown: () => boolean; hasOtherDefault: boolean } | undefined;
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
  tried,
  local,
}: BuiltInProviderActionDeps) {
  /**
   * Leaves the stored config without a key that never worked. One that only
   * this page's tries made goes too: its address would read as a provider that needs no key.
   */
  const dropKey = async () => {
    const isMore = saved?.modelEntries || saved?.enabledModels || saved?.storedSecrets?.length;
    if (!saved || (tried.current.has(selectedId) && !isMore)) {
      await providerAuthReset(transport, selectedId).catch(() => {});
      await providersRemove(bridge, selectedId);
      await loadRegistry();
      return;
    }
    const { hasApiKey: _flag, storedSecrets: _names, ...before } = saved;
    await providersUpsert(bridge, selectedId, { ...before, apiKey: "" });
  };

  /** Connects with the form on screen, or with `typed` while that still shows another provider. */
  const save = async (typed: NexusProviderConfig = form) => {
    if (!selectedId) return;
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
    let isProven = false;
    try {
      if (local) {
        isProven = await connectLocalServer({ providerId: selectedId, typed, saved, bridge, transport, setVerifyError, setForm, reload, ...local });
        return;
      }
      // A provider verified in the runtime has its key probed there, and the
      // probe sends the STORED key, host-substituted: the runtime never holds
      // the plaintext. So the key is stored first. On success the runtime
      // stamps the verification (and a gateway picks its first models); a
      // failed probe leaves the key stored but unverified. A key the provider
      // turns down is taken out again, unless it replaced one that had worked.
      if (verifiesInRuntime(selectedId)) {
        if (!saved) tried.current.add(selectedId);
        await providersUpsert(
          bridge,
          selectedId,
          mergeProviderConfigForSave({ form: typed, saved, providerId: selectedId, verifiedAtMs: undefined }),
        );
        const res = await providersVerify(bridge, selectedId);
        if (!res.ok) {
          setVerifyError(res.errorCode);
          if (keyTyped && !saved?.lastVerification && isKeyRejection(res.errorCode)) {
            noteKeyRejected(selectedId);
            await dropKey();
          }
          await reload();
          return;
        }
        tried.current.delete(selectedId);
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
          return;
        }
        verifiedAtMs = res.verifiedAtMs;
      } catch {
        /* verify route not in this binary yet — persist unverified */
      }
      // Persist with correct verification state — fresh stamp on a successful
      // verify, drop a stale one when the key changed but couldn't be verified
      // (see mergeProviderConfigForSave). Guards the "Connected" stale-state.
      const next = mergeProviderConfigForSave({
        form: typed,
        saved,
        providerId: selectedId,
        verifiedAtMs,
      });
      await providersUpsert(bridge, selectedId, next);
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
      if (isProven) noteProven(selectedId, true);
      savingRef.current = false;
      setSaving(false);
    }
  };

  /**
   * Persist the trust toggle IMMEDIATELY, on its own: the auto-connect gate needs a
   * typed key, which the WebUI never holds for a connected provider. No probe runs.
   * An empty `apiKey` is stripped (`""` would clear the stored key).
   */
  const saveTrust = async (
    trust: ProviderTrust | undefined,
    base?: NexusProviderConfig,
  ) => {
    if (!selectedId) return;
    // `base` is the caller's own view of the form, and the URL path MUST pass
    // it: `onBaseUrlChange` calls this in the same tick as its `setForm`, so
    // neither the captured `form` nor `formRef` has the just-typed URL yet,
    // and writing either one back would undo the edit that triggered the save.
    const current = base ?? formRef.current;
    setForm({ ...current, trust });
    // Security: persist the trust against the STORED endpoint, never a half-typed URL
    // from the form. Recorded BEFORE the await so a second edit compares against it.
    enforcedTrust.current = { providerId: selectedId, trust };
    const payload: NexusProviderConfig = { ...current, trust };
    if (saved?.baseUrl === undefined) delete payload.baseUrl;
    else payload.baseUrl = saved.baseUrl;
    // Nor the key being typed, nor its verification. A key in the form has not
    // been probed yet; carrying it here stored an unverified key under the
    // OLD `lastVerification`, so the provider read "Connected" for a key
    // nobody validated — the stale state `mergeProviderConfigForSave` guards
    // on the credential path. An absent `apiKey` tells the adapter to keep the
    // stored one (`""` would clear it); the typed key still saves through the
    // auto-connect debounce, behind a probe.
    delete payload.apiKey;
    if (saved?.lastVerification === undefined) delete payload.lastVerification;
    else payload.lastVerification = saved.lastVerification;
    await providersUpsert(bridge, selectedId, payload);
    await reload();
  };

  /**
   * Store (or, with `""`, remove) one of the provider's extra credentials
   * (`ProviderDefinition.secrets`). Written against the STORED config, like
   * `saveTrust`: a half-typed base URL or an unprobed key in the form must
   * not ride along. Then the usage is re-read at once — the secret's whole
   * point (OpenRouter's account balance) shows there.
   */
  const saveSecret = async (name: string, value: string) => {
    if (!selectedId) return;
    const { hasApiKey: _flag, storedSecrets: _names, ...stored } = saved ?? {};
    await providersUpsert(bridge, selectedId, { ...stored, secrets: { [name]: value } });
    await reload();
    getProviderUsageStore().refresh(selectedId, true);
  };

  /**
   * A base URL edit re-derives the checkbox and PERSISTS the flip (only when it
   * flips), writing the marker only — never the half-typed URL (`saveTrust`).
   */
  const onBaseUrlChange = (baseUrl: string) => {
    if (!selectedId) return;
    const next = withDerivedTrust(form, baseUrl);
    setForm(next);
    // Persist only for a provider that HAS a stored config: that is the case
    // where the two can diverge (the box moves, disk keeps the old answer, and
    // disk is what a teammate spawn reads). During first-time setup there is
    // nothing on disk to diverge from, and the eventual connect carries the
    // derived value with the rest of the form — writing a bare trust marker
    // there would create a keyless config mid-typing.
    if (!saved) return;
    // The baseline is what we last ENFORCED, falling back to the stored
    // config — never `form`, which an out-of-order snapshot can have put back
    // to a superseded value (see `enforcedTrust`). Comparing against a stale
    // baseline is how the flip was silently skipped: the box re-derived and
    // ticked while settings.json kept the old answer.
    const enforced = enforcedTrust.current;
    const before =
      enforced?.providerId === selectedId && enforced.trust
        ? enforced.trust
        : resolveProviderTrust({ configs: { [selectedId]: saved } }, selectedId);
    if (next.trust === before) return;
    // Security: the marker is written against the STORED base URL, so a 'trusted'
    // derived from a TYPED vendor URL over a stored relay waits for the URL's own
    // save (else a teammate on the relay runs unrestricted); the pin is dropped.
    if (
      next.trust === "trusted" &&
      defaultProviderTrust(
        { configs: { [selectedId]: { ...saved, trust: undefined } } },
        selectedId,
      ) !== "trusted"
    ) {
      if (enforced?.providerId === selectedId) enforcedTrust.current = null;
      return;
    }
    void saveTrust(next.trust, next);
  };

  /**
   * The form with a new base URL and the official-connection box re-derived from
   * THAT URL's domain; the user's override stands until the URL changes again.
   */
  const withDerivedTrust = (
    current: NexusProviderConfig,
    baseUrl: string,
  ): NexusProviderConfig => {
    if (!selectedId) return { ...current, baseUrl };
    const derived = defaultProviderTrust(
      { configs: { [selectedId]: { ...current, baseUrl, trust: undefined } } },
      selectedId,
    );
    return { ...current, baseUrl, trust: derived };
  };

  const doReset = async () => {
    if (!selectedId) return;
    setResetOpen(false);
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
    enforcedTrust.current = null;
    setForm({});
    setVerifyError(null);
    await reload();
    await loadRegistry();
  };

  return { save, saveTrust, saveSecret, onBaseUrlChange, withDerivedTrust, doReset };
}
