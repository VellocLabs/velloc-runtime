import type * as React from "react";

import type {
  PluginAvailableUiEntry,
  PluginMarketplaceUiEntry,
} from "../../../../bridge/protocol/plugins";
import type { TranslateFn } from "../../../i18n";
import type { NexusSettingsBridge } from "../../../nexusSettingsBridge";
import {
  pluginsInstall,
  pluginsListMarketplaces,
  pluginsListMarketplacePlugins,
  pluginsRefreshMarketplace,
} from "../../clients";
import { saveCachedListings, type FetchState } from "./marketplaceListing";
import { errMsg } from "./pluginLabels";

/** The state and setters of `PluginsSection` the marketplace actions use. */
export interface MarketplaceActionDeps {
  bridge: NexusSettingsBridge | null;
  pendingLoads: React.RefObject<Set<string>>;
  fetchState: Record<string, FetchState>;
  t: TranslateFn;
  showToast: (msg: string) => void;
  reloadInstalled: () => Promise<void>;
  askForSetup: (name: string, plugin: string, path?: string) => Promise<void>;
  setFetchState: React.Dispatch<React.SetStateAction<Record<string, FetchState>>>;
  setAvailableByMp: React.Dispatch<React.SetStateAction<Record<string, PluginAvailableUiEntry[]>>>;
  setFetchError: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setExpanded: React.Dispatch<React.SetStateAction<Set<string>>>;
  setMarketplaces: (marketplaces: PluginMarketplaceUiEntry[]) => void;
  setInstallingId: (identifier: string | null) => void;
}

/**
 * A marketplace's listing fetched or refreshed, its section opened or
 * closed, and an install from it (F-25). Built per render, so every action
 * sees that render's state.
 */
export function createMarketplaceActions({
  bridge,
  pendingLoads,
  fetchState,
  t,
  showToast,
  reloadInstalled,
  askForSetup,
  setFetchState,
  setAvailableByMp,
  setFetchError,
  setExpanded,
  setMarketplaces,
  setInstallingId,
}: MarketplaceActionDeps) {
  const fetchMarketplace = async (
    name: string,
    refresh: boolean,
    expand = true,
  ) => {
    if (!bridge) return;
    if (pendingLoads.current.has(name)) return; // dedupe concurrent loads
    pendingLoads.current.add(name);
    setFetchState((s) => ({ ...s, [name]: "fetching" }));
    try {
      const r = refresh
        ? await pluginsRefreshMarketplace(bridge, name)
        : await pluginsListMarketplacePlugins(bridge, name);
      const plugins = r.manifest?.plugins ?? [];
      setAvailableByMp((m) => {
        const next = { ...m, [name]: plugins };
        saveCachedListings(next);
        return next;
      });
      setFetchError((e) => {
        const c = { ...e };
        delete c[name];
        return c;
      });
      setFetchState((s) => ({ ...s, [name]: "fetched" }));
      if (expand) setExpanded((e) => new Set(e).add(name));
      if (refresh) {
        showToast(t("settings.plugins.marketplaceRefreshed"));
        // Reload the marketplace list so the "Last updated" status reflects the
        // refresh — `lastUpdated` lives on the marketplace entry, not on the
        // manifest the refresh returns, so without this it stays stale.
        void pluginsListMarketplaces(bridge)
          .then((r) => setMarketplaces(r.marketplaces))
          .catch(() => {
            /* keep the prior list on a transient reload failure */
          });
      }
    } catch (err) {
      setFetchError((e) => ({
        ...e,
        [name]: err instanceof Error ? err.message : String(err),
      }));
      setFetchState((s) => ({ ...s, [name]: "error" }));
    } finally {
      pendingLoads.current.delete(name);
    }
  };

  const toggleExpand = (name: string) =>
    setExpanded((e) => {
      const next = new Set(e);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const install = async (identifier: string) => {
    if (!bridge) return;
    setInstallingId(identifier);
    try {
      const result = await pluginsInstall(bridge, identifier);
      const mp = identifier.split("@")[1];
      // The install read the marketplace's current listing; show that listing.
      if (mp && fetchState[mp]) await fetchMarketplace(mp, false);
      if (!result.ok) {
        showToast(t("settings.plugins.notListed", { name: identifier.split("@")[0] ?? identifier }));
        return;
      }
      await reloadInstalled();
      showToast(t("settings.plugins.pluginInstalledToast"));
      await askForSetup(identifier.split("@")[0] ?? identifier, identifier);
    } catch (e) {
      // Surface the failure; without a catch the button appears to do nothing.
      showToast(t("settings.plugins.installFailed", { error: errMsg(e) }));
    } finally {
      setInstallingId(null);
    }
  };
  return { fetchMarketplace, toggleExpand, install };
}
