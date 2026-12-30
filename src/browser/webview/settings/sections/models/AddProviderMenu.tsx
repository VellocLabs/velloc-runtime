import { PlusIcon } from "lucide-react";

import {
  SelectContent,
  SelectItem,
  SelectRoot,
  SelectTrigger,
} from "@/components/ui/select";

import { AddProviderGroups } from "./AddProviderGroups";
import type { GroupedProviders } from "./providerGroups";
import { OPENCODE_ZEN_ENABLED } from "../../../../../config/opencodeZen";
import type { Dispatch, SetStateAction } from "react";
import type { ConnectWay } from "../../../connectModel";
import type { Locale, TranslateFn } from "../../../i18n/translate";

/**
 * "Add provider" dropdown value for the "+ Custom provider" row. It is an
 * ACTION, not a provider: picking it opens the editor in create mode and never
 * becomes a persisted selection.
 */
export const ADD_CUSTOM_PROVIDER_VALUE = "__add_custom_provider__";

/**
 * Dropdown value for "+ OpenCode Zen" — the same create flow as
 * `ADD_CUSTOM_PROVIDER_VALUE`, started from the Zen preset instead of an
 * empty draft (`../../opencodeZenPreset.ts`).
 */
export const ADD_OPENCODE_ZEN_VALUE = "__add_opencode_zen__";

/** Dropdown value for "+ Shared model": it opens the page an invite is pasted on (F-47). */
export const USE_SHARED_MODEL_VALUE = "__use_shared_model__";

export type AddProviderMenuContext = {
  addFromMenu: (value: string) => void;
  addMenuOpen: boolean;
  setAddMenuOpen: Dispatch<SetStateAction<boolean>>;
  setHighlightAddMenu: Dispatch<SetStateAction<boolean>>;
  t: TranslateFn;
  highlightAddMenu: boolean;
  /** The providers not yet added, by the way they connect. */
  groups: GroupedProviders;
  locale: Locale;
  /** Whether models other people share can be added here. */
  canAddShared: boolean;
  /** The way a session's button asked for, while the menu it opened is open. */
  askedWay: ConnectWay | null;
  setAskedWay: Dispatch<SetStateAction<ConnectWay | null>>;
};

/** An entry that adds something of the person's own: a plus, which says "add" to the eye, and the name. */
function AddEntryName({ name }: { name: string }) {
  return (
    <>
      <span aria-hidden="true">+ </span>
      {name}
    </>
  );
}

/**
 * "Add provider" — an add
 * menu: only the providers not yet added, then the entries that name none,
 * which are always offered. Controlled at `""` so it never holds a
 * selection; a pick opens that provider's editor.
 */
export function renderAddProviderMenu(
  {
    addFromMenu, addMenuOpen, setAddMenuOpen, setHighlightAddMenu, t,
    highlightAddMenu, groups, locale, canAddShared, askedWay, setAskedWay
  }: AddProviderMenuContext,
) {
  return (
    <SelectRoot
      value=""
      onValueChange={addFromMenu}
      open={addMenuOpen}
      onOpenChange={(open) => {
        setAddMenuOpen(open);
        if (open) return;
        setHighlightAddMenu(false);
        setAskedWay(null);
      }}
    >
      <SelectTrigger
        size="sm"
        className="shrink-0"
        data-testid="models-add-provider"
      >
        <span className="flex items-center gap-1.5">
          <PlusIcon className="size-4" />
          {t("settings.models.addProviderMenu")}
        </span>
      </SelectTrigger>
      <SelectContent
        align="end"
        data-testid="models-add-provider-menu"
        className={highlightAddMenu ? "nexus-provider-guidance" : undefined}
      >
        <AddProviderGroups groups={groups} asked={askedWay} locale={locale} t={t}>
          <SelectItem
            value={ADD_CUSTOM_PROVIDER_VALUE}
            data-testid="models-add-custom-provider"
          >
            <AddEntryName name={t("settings.models.addCustomProvider")} />
          </SelectItem>
          {canAddShared ? (
            <SelectItem
              value={USE_SHARED_MODEL_VALUE}
              data-testid="models-add-shared"
            >
              <AddEntryName name={t("settings.models.shared.addMenu")} />
            </SelectItem>
          ) : null}
          {OPENCODE_ZEN_ENABLED ? (
            <SelectItem
              value={ADD_OPENCODE_ZEN_VALUE}
              data-testid="models-add-opencode-zen"
            >
              <AddEntryName name={t("settings.models.addOpencodeZen")} />
            </SelectItem>
          ) : null}
        </AddProviderGroups>
      </SelectContent>
    </SelectRoot>
  );
}
