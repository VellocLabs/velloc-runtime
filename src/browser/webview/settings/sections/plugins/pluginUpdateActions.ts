import type * as React from "react";

import type { TranslateFn } from "../../../i18n";
import type { PluginUpdatesView } from "../../pluginUpdatesView";
import { errMsg } from "./pluginLabels";

/** The state and setters of `PluginsSection` the plugin-update actions use. */
export interface PluginUpdateActionDeps {
  pluginUpdates: PluginUpdatesView;
  t: TranslateFn;
  showToast: (msg: string) => void;
  setPluginUpdateBusy: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  setUpdatingAll: (updating: boolean) => void;
}

/**
 * Marketplace plugin updates asked of the runtime (F-14): one plugin, every
 * offered one, and a rollback. Built per render, so every action sees that
 * render's state.
 */
export function createPluginUpdateActions({
  pluginUpdates,
  t,
  showToast,
  setPluginUpdateBusy,
  setUpdatingAll,
}: PluginUpdateActionDeps) {
  const updatePluginTo = async (identifier: string, name: string): Promise<boolean> => {
    setPluginUpdateBusy((busy) => ({ ...busy, [identifier]: true }));
    try {
      const result = (await pluginUpdates.ask("update", { identifier })) as {
        status?: { applied?: { version: string } };
      };
      showToast(
        t("settings.plugins.updates.updatedToast", { name, version: result.status?.applied?.version ?? "" }),
      );
      return true;
    } catch {
      // The row shows the failure the runtime recorded.
      return false;
    } finally {
      setPluginUpdateBusy((busy) => ({ ...busy, [identifier]: false }));
    }
  };
  const updateAllPlugins = async () => {
    setUpdatingAll(true);
    try {
      for (const plugin of pluginUpdates.state?.plugins ?? []) {
        if (!plugin.offer) continue;
        await updatePluginTo(plugin.identifier, plugin.identifier.slice(0, plugin.identifier.lastIndexOf("@")));
      }
    } finally {
      setUpdatingAll(false);
    }
  };
  const rollbackPlugin = async (identifier: string, name: string, version: string) => {
    try {
      await pluginUpdates.ask("rollback", { identifier });
      showToast(t("settings.plugins.updates.rolledBackToast", { name, version }));
    } catch (e) {
      showToast(errMsg(e));
    }
  };
  return { updatePluginTo, updateAllPlugins, rollbackPlugin };
}
