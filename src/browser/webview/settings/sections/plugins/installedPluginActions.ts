import type * as React from "react";

import type {
  PluginBuiltinUiEntry,
  PluginInstalledUiEntry,
} from "../../../../bridge/protocol/plugins";
import type { Locale, TranslateFn } from "../../../i18n";
import type { NexusSettingsBridge } from "../../../nexusSettingsBridge";
import type { ModsOptionValue } from "../../../../runtimeProtocol";
import type { ProviderModUpdateStatus } from "../../../../../pluginHost/providerModUpdates";
import type { ProviderUpdatesView } from "../../providerUpdatesView";
import {
  pluginsRemoveLocal,
  pluginsRequiredSettings,
  pluginsSetEnabled,
  pluginsSetLocalEnabled,
  pluginsSetSettings,
  pluginsUninstall,
} from "../../clients";
import type { PluginSetupTarget } from "../PluginSetupDialog";
import { hasProviderGrant, type ProviderUpdateBusy } from "../ProviderModUpdates";
import type { UninstallTarget } from "./installedRows";
import { errMsg } from "./pluginLabels";

/** The state and setters of `PluginsSection` the installed-plugin actions use. */
export interface InstalledPluginActionDeps {
  bridge: NexusSettingsBridge | null;
  canSetUp: boolean;
  canConsent: boolean;
  locale: Locale;
  t: TranslateFn;
  uninstallTarget: UninstallTarget | null;
  consentTarget: { entry: PluginInstalledUiEntry; status: ProviderModUpdateStatus } | null;
  providerUpdates: ProviderUpdatesView;
  showToast: (msg: string) => void;
  reloadInstalled: () => Promise<void>;
  setSetupTarget: (target: PluginSetupTarget | null) => void;
  setUninstallTarget: (target: UninstallTarget | null) => void;
  setConsentTarget: (
    target: { entry: PluginInstalledUiEntry; status: ProviderModUpdateStatus } | null,
  ) => void;
  setConsentBusy: (busy: boolean) => void;
  setConsentError: (error: string | null) => void;
  setUpdateBusy: React.Dispatch<React.SetStateAction<Record<string, ProviderUpdateBusy>>>;
  setUpdateError: React.Dispatch<React.SetStateAction<Record<string, string | null>>>;
}

/**
 * What the installed list does to a plugin (F-25): its required settings
 * asked for and saved, uninstall, the on/off switches of marketplace,
 * folder and built-in plugins, the provider-grant consent (F-27), and a
 * provider update acted on. Built per render, so every action sees that
 * render's state.
 */
export function createInstalledPluginActions({
  bridge,
  canSetUp,
  canConsent,
  locale,
  t,
  uninstallTarget,
  consentTarget,
  providerUpdates,
  showToast,
  reloadInstalled,
  setSetupTarget,
  setUninstallTarget,
  setConsentTarget,
  setConsentBusy,
  setConsentError,
  setUpdateBusy,
  setUpdateError,
}: InstalledPluginActionDeps) {
  const askForSetup = async (name: string, plugin: string, path?: string) => {
    if (!bridge || !canSetUp) return;
    try {
      const res = await pluginsRequiredSettings(bridge, { plugin, ...(path ? { path } : {}) }, locale);
      if (Object.keys(res.missing).length > 0) {
        setSetupTarget({ name, plugin, ...(path ? { path } : {}), fields: res.missing });
      }
    } catch {
      // The settings page still marks the missing fields.
    }
  };
  const saveSetup = async (target: PluginSetupTarget, values: Record<string, ModsOptionValue>) => {
    if (!bridge) return;
    await pluginsSetSettings(
      bridge,
      { plugin: target.plugin, ...(target.path ? { path: target.path } : {}) },
      values as Record<string, string | number | boolean | string[]>,
    );
    setSetupTarget(null);
    showToast(t("settings.plugins.setup.saved", { name: target.name }));
    await reloadInstalled().catch(() => {});
  };

  // Uninstall confirmation runs through a real modal — `window.confirm` is
  // SUPPRESSED inside the Chromium <webview> guest (it returns false with no
  // dialog), which would make the Uninstall button silently do nothing.
  const confirmUninstall = async () => {
    if (!bridge || !uninstallTarget) return;
    const target = uninstallTarget;
    setUninstallTarget(null);
    try {
      if (target.kind === "folder") await pluginsRemoveLocal(bridge, target.path);
      else await pluginsUninstall(bridge, target.identifier);
      await reloadInstalled();
      showToast(t("settings.plugins.pluginUninstalled"));
    } catch (e) {
      // The modal has already closed; without this the failure was invisible.
      showToast(t("settings.plugins.uninstallFailed", { error: errMsg(e) }));
    }
  };

  /** A directory plugin on or off by its folder. */
  const toggleLocal = async (path: string, next: boolean) => {
    if (!bridge) return;
    try {
      const { name } = await pluginsSetLocalEnabled(bridge, path, next);
      await reloadInstalled();
      showToast(
        next
          ? t("settings.plugins.pluginEnabled")
          : t("settings.plugins.pluginDisabled"),
      );
      if (next) await askForSetup(name, `${name}@inline`, path);
    } catch (e) {
      showToast(
        next
          ? t("settings.plugins.enableFailed", { error: errMsg(e) })
          : t("settings.plugins.disableFailed", { error: errMsg(e) }),
      );
      await reloadInstalled().catch(() => {});
    }
  };

  // A built-in: its `<name>@builtin` entry in settings.json `enabledPlugins`
  // written explicitly, over its default, then every session reloads.
  const toggleBuiltin = async (entry: PluginBuiltinUiEntry, next: boolean) => {
    if (!bridge) return;
    try {
      await pluginsSetEnabled(bridge, entry.identifier, next);
      await reloadInstalled();
      showToast(next ? t("settings.plugins.pluginEnabled") : t("settings.plugins.pluginDisabled"));
      if (next) await askForSetup(entry.name, entry.identifier);
    } catch (e) {
      showToast(
        next
          ? t("settings.plugins.enableFailed", { error: errMsg(e) })
          : t("settings.plugins.disableFailed", { error: errMsg(e) }),
      );
      await reloadInstalled().catch(() => {});
    }
  };

  const confirmConsent = async () => {
    if (!consentTarget) return;
    const { entry } = consentTarget;
    const identifier = `${entry.name}@${entry.marketplace}`;
    setConsentBusy(true);
    setConsentError(null);
    try {
      await providerUpdates.ask("baseline", { pluginId: identifier });
      // Already on but never approved: the approval itself registers its
      // providers; nothing to switch.
      if (!entry.enabled) await enableNow(entry, true);
      setConsentTarget(null);
    } catch (e) {
      setConsentError(errMsg(e));
    } finally {
      setConsentBusy(false);
    }
  };

  const actOnUpdate = async (
    identifier: string,
    kind: Exclude<ProviderUpdateBusy, null>,
    run: () => Promise<string | null>,
  ) => {
    setUpdateBusy((b) => ({ ...b, [identifier]: kind }));
    setUpdateError((e) => ({ ...e, [identifier]: null }));
    try {
      const done = await run();
      if (done) showToast(done);
      // The version on the row may have changed.
      await reloadInstalled().catch(() => {});
    } catch (e) {
      setUpdateError((errors) => ({ ...errors, [identifier]: errMsg(e) }));
    } finally {
      setUpdateBusy((b) => ({ ...b, [identifier]: null }));
    }
  };

  const toggle = async (entry: PluginInstalledUiEntry, next: boolean) => {
    if (!bridge) return;
    const identifier = `${entry.name}@${entry.marketplace}`;
    const providerStatus = providerUpdates.byPlugin.get(identifier);
    if (next && hasProviderGrant(providerStatus)) {
      if (!canConsent) {
        showToast(t("settings.plugins.providers.consent.desktopOnly"));
        return;
      }
      setConsentError(null);
      setConsentTarget({ entry, status: providerStatus });
      return;
    }
    await enableNow(entry, next);
  };

  const enableNow = async (entry: PluginInstalledUiEntry, next: boolean) => {
    if (!bridge) return;
    const identifier = `${entry.name}@${entry.marketplace}`;
    try {
      await pluginsSetEnabled(bridge, identifier, next);
      await reloadInstalled();
      showToast(
        next
          ? t("settings.plugins.pluginEnabled")
          : t("settings.plugins.pluginDisabled"),
      );
      if (next) await askForSetup(entry.name, identifier);
    } catch (e) {
      showToast(
        next
          ? t("settings.plugins.enableFailed", { error: errMsg(e) })
          : t("settings.plugins.disableFailed", { error: errMsg(e) }),
      );
      // Resync the Switch with the actual (unchanged) backend state.
      await reloadInstalled().catch(() => {});
    }
  };
  return {
    askForSetup,
    saveSetup,
    confirmUninstall,
    toggleLocal,
    toggleBuiltin,
    confirmConsent,
    actOnUpdate,
    toggle,
  };
}
