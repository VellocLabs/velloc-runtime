import type { FC } from "react";
import { CheckIcon, LaptopIcon, PlusIcon, SettingsIcon } from "lucide-react";
import type { SavedEnvironmentRow } from "@/browser/bridge/protocol/memory";
import { useT } from "@/browser/webview/i18n";

/**
 * The saved environments in the composer's folder menu before the first
 * message (F-9): a press uses one for this session, its gear edits it, and
 * the last item makes a new one.
 */
export const EnvironmentMenuSection: FC<{
  environments: readonly SavedEnvironmentRow[];
  currentId: string | null;
  onSelect: (environment: SavedEnvironmentRow) => void;
  onEdit: (id: string) => void;
  onNew: () => void;
}> = ({ environments, currentId, onSelect, onEdit, onNew }) => {
  const t = useT();
  return (
    <>
      <div className="px-2.5 py-1 text-muted-foreground text-xs select-none">{t("projectFolder.environments")}</div>
      <div className="max-h-48 overflow-y-auto">
        {environments.map((environment) => {
          const editLabel = t("projectFolder.editNamedEnvironment", { name: environment.name });
          return (
            <div key={environment.id} className="flex items-center rounded-lg hover:bg-highlight">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={environment.id === currentId}
                data-testid="environment-menu-item"
                title={environment.cwd}
                onClick={() => onSelect(environment)}
                className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left text-sm"
              >
                <LaptopIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{environment.name}</span>
                {environment.id === currentId ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
              </button>
              <button
                type="button"
                data-testid="environment-menu-edit"
                aria-label={editLabel}
                title={editLabel}
                onClick={() => onEdit(environment.id)}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
              >
                <SettingsIcon className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        role="menuitem"
        data-testid="environment-menu-new"
        onClick={onNew}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
      >
        <PlusIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span>{t("projectFolder.newEnvironment")}</span>
      </button>
      <div className="mx-1 my-1 h-px bg-border" aria-hidden="true" />
    </>
  );
};
