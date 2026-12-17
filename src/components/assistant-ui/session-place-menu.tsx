import {
  BoxIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderOpenIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { type FC, type ReactNode, useEffect, useRef, useState } from "react";
import { useT } from "@/browser/webview/i18n";
import {
  environmentPlaces,
  folderPlaces,
  menuPlaces,
  placeMatches,
  type EnvironmentPlace,
  type FolderPlace,
  type Place,
  type PlaceSources,
} from "./sessionPlaceModel";
import { useMenuBeside, useMenuRoomAbove } from "./use-menu-room-above";

const PANEL_CLASS =
  "absolute bottom-full z-50 mb-1 w-64 max-w-[calc(100vw-1rem)] overflow-x-hidden rounded-xl border bg-background p-1 shadow-md";
const ROW_CLASS = "group flex w-full items-center rounded-lg hover:bg-highlight focus-within:bg-highlight";
const PRESS_CLASS = "flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left text-sm outline-none";
const ITEM_CLASS =
  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none hover:bg-highlight focus-visible:bg-highlight";
const ACTION_CLASS =
  "hidden size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring group-hover:flex group-focus-within:flex";
const SEPARATOR = <div className="mx-1 my-1 h-px bg-border" aria-hidden="true" />;

export type PlaceMenuActions = {
  /** Work in this folder alone. */
  onPickFolder: (path: string) => void;
  /** Absent: the session cannot hold more than its main folder. */
  onAddFolder?: (path: string) => void;
  onDropFolder?: (path: string) => void;
  onPickEnvironment: (id: string) => void;
  /** Take it off the recent list. */
  onForget?: (place: Place) => void;
  /** The host's folder picker. Absent without its grant. */
  onOpenFolder?: () => void;
  /** The same, the picked folder joining the chosen ones. */
  onOpenAndAdd?: () => void;
  onEditEnvironment: (id: string) => void;
  onNewEnvironment: () => void;
  /** Absent while there is no unsaved set of folders. */
  onSaveAsEnvironment?: () => void;
};

const RowAction: FC<{ label: string; testId: string; onPress: () => void; children: ReactNode }> = ({
  label,
  testId,
  onPress,
  children,
}) => (
  <button type="button" data-testid={testId} aria-label={label} title={label} onClick={onPress} className={ACTION_CLASS}>
    {children}
  </button>
);

const SearchField: FC<{ label: string; value: string; onChange: (value: string) => void; autoFocus?: boolean }> = ({
  label,
  value,
  onChange,
  autoFocus = true,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);
  return (
    <>
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <SearchIcon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={label}
          aria-label={label}
          className="aui-project-folder-search min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      {SEPARATOR}
    </>
  );
};

type RowProps<P extends Place> = {
  place: P;
  actions: PlaceMenuActions;
  /** In the full list, not among the latest few. */
  inList: boolean;
};

const ForgetAction: FC<{ place: Place; onForget: ((place: Place) => void) | undefined }> = ({ place, onForget }) => {
  const t = useT();
  if (!onForget) return null;
  return (
    <RowAction label={t("projectFolder.forget", { name: place.name })} testId="place-forget" onPress={() => onForget(place)}>
      <XIcon className="size-3.5" aria-hidden="true" />
    </RowAction>
  );
};

const FolderRow: FC<RowProps<FolderPlace> & { only: boolean }> = ({ place, only, actions, inList }) => {
  const t = useT();
  const { path, name, chosen, main } = place;
  const drop = chosen && !only && inList ? actions.onDropFolder : undefined;
  const add = !chosen && inList ? actions.onAddFolder : undefined;
  return (
    <div className={ROW_CLASS}>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={chosen}
        data-testid="folder-menu-item"
        title={path}
        onClick={() => actions.onPickFolder(path)}
        className={PRESS_CLASS}
      >
        <FolderIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="truncate">{name}</span>
        {main ? (
          <span
            role="img"
            data-testid="main-folder-dot"
            aria-label={t("projectFolder.mainFolder")}
            title={t("projectFolder.mainFolder")}
            className="size-1.5 shrink-0 rounded-full bg-current"
          />
        ) : null}
      </button>
      <ForgetAction place={place} onForget={!chosen && place.recent ? actions.onForget : undefined} />
      {add ? (
        <RowAction label={t("projectFolder.addNamed", { name })} testId="folder-menu-add" onPress={() => add(path)}>
          <PlusIcon className="size-3.5" aria-hidden="true" />
        </RowAction>
      ) : null}
      {drop ? (
        <RowAction label={t("projectFolder.dropNamed", { name })} testId="folder-menu-drop" onPress={() => drop(path)}>
          <MinusIcon className="size-3.5" aria-hidden="true" />
        </RowAction>
      ) : null}
      {chosen ? (
        <CheckIcon
          className={`mx-1.5 size-3.5 shrink-0 ${drop ? "group-focus-within:hidden group-hover:hidden" : ""}`}
          aria-hidden="true"
        />
      ) : null}
    </div>
  );
};

const EnvironmentRow: FC<RowProps<EnvironmentPlace>> = ({ place, actions, inList }) => {
  const t = useT();
  const { id, name, chosen } = place;
  return (
    <div className={ROW_CLASS}>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={chosen}
        data-testid="environment-menu-item"
        title={place.cwd}
        onClick={() => actions.onPickEnvironment(id)}
        className={PRESS_CLASS}
      >
        <BoxIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="truncate">{name}</span>
      </button>
      <ForgetAction place={place} onForget={!chosen && !inList ? actions.onForget : undefined} />
      {inList ? (
        <RowAction
          label={t("projectFolder.editNamedEnvironment", { name })}
          testId="environment-menu-edit"
          onPress={() => actions.onEditEnvironment(id)}
        >
          <SettingsIcon className="size-3.5" aria-hidden="true" />
        </RowAction>
      ) : null}
      {chosen ? <CheckIcon className="mx-1.5 size-3.5 shrink-0" aria-hidden="true" /> : null}
    </div>
  );
};

const OpenFolderRow: FC<{ actions: PlaceMenuActions }> = ({ actions }) => {
  const t = useT();
  const { onOpenFolder: open, onOpenAndAdd: openAndAdd } = actions;
  if (!open) return null;
  return (
    <div className={ROW_CLASS}>
      <button
        type="button"
        role="menuitem"
        onClick={open}
        className={`aui-project-folder-menu-open ${PRESS_CLASS}`}
      >
        <FolderOpenIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="truncate">{t("projectFolder.openFolder")}</span>
      </button>
      {openAndAdd ? (
        <RowAction label={t("projectFolder.openAndAdd")} testId="folder-menu-open-add" onPress={openAndAdd}>
          <PlusIcon className="size-3.5" aria-hidden="true" />
        </RowAction>
      ) : null}
    </div>
  );
};

type ListName = "folders" | "environments";

/**
 * The composer's folder menu before the first message (F-9): search, open a
 * folder, what is chosen with the latest others, and the Folders and
 * Environments lists in a second menu beside it.
 */
export const SessionPlaceMenu: FC<{
  sources: PlaceSources;
  /** Environments can be used here: they are listed and searched. */
  withEnvironments: boolean;
  actions: PlaceMenuActions;
}> = ({ sources, withEnvironments, actions }) => {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [folderQuery, setFolderQuery] = useState("");
  const [list, setList] = useState<ListName | null>(null);
  const [listFocus, setListFocus] = useState(false);
  useMenuRoomAbove(menuRef, true);
  useMenuRoomAbove(panelRef, list !== null);
  useMenuBeside(menuRef, panelRef, list);

  const only = sources.chosen.folders.length <= 1;
  const row = (place: Place, inList: boolean) =>
    place.kind === "folder" ? (
      <FolderRow key={`folder:${place.path}`} place={place} only={only} actions={actions} inList={inList} />
    ) : (
      <EnvironmentRow key={`environment:${place.id}`} place={place} actions={actions} inList={inList} />
    );
  const folders = folderPlaces(sources);
  const environments = environmentPlaces(sources);
  const { places, hidden } = menuPlaces(sources);
  const rowsOrNone = (found: Place[]) =>
    found.length > 0 ? (
      found.map((place) => row(place, true))
    ) : (
      <div className="px-2.5 py-1.5 text-muted-foreground text-sm">{t("projectFolder.noMatches")}</div>
    );
  const listItem = (name: ListName, icon: ReactNode, label: string) => (
    <button
      type="button"
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={list === name}
      data-testid={`folder-menu-${name}`}
      onClick={() => {
        setList(name);
        setListFocus(true);
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") {
          setList(name);
          setListFocus(false);
        }
      }}
      className={`${ITEM_CLASS} ${list === name ? "bg-highlight" : ""}`}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronRightIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
    </button>
  );
  const latest = (
    <>
      {/* Moving onto another row closes the second menu that hovering opened. */}
      <div
        role="none"
        data-testid="folder-menu-latest"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") {
            setList(null);
            setListFocus(false);
          }
        }}
      >
        <OpenFolderRow actions={actions} />
        {places.map((place) => row(place, false))}
      </div>
      {hidden > 0 ? (
        <button
          type="button"
          role="menuitem"
          data-testid="folder-menu-more"
          onClick={() => {
            setList("folders");
            setListFocus(true);
          }}
          className={`${ITEM_CLASS} text-muted-foreground`}
        >
          {t("projectFolder.moreFolders", { count: hidden })}
        </button>
      ) : null}
      {SEPARATOR}
      {listItem(
        "folders",
        <FolderIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />,
        t("projectFolder.folders"),
      )}
      {withEnvironments
        ? listItem(
            "environments",
            <BoxIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />,
            t("projectFolder.environments"),
          )
        : null}
    </>
  );

  return (
    <>
      <div ref={menuRef} className={`aui-project-folder-menu left-0 ${PANEL_CLASS}`}>
        <SearchField
          label={t(withEnvironments ? "projectFolder.searchWithEnvironments" : "projectFolder.search")}
          value={query}
          onChange={(value) => {
            setQuery(value);
            setList(null);
            setListFocus(false);
          }}
        />
        <div role="menu" aria-label={t("projectFolder.placeMenu")}>
          {query.trim()
            ? rowsOrNone([...environments, ...folders].filter((place) => placeMatches(place, query)))
            : latest}
        </div>
      </div>
      {list === "folders" ? (
        <div ref={panelRef} key="folders" data-testid="folder-menu-list" className={PANEL_CLASS}>
          <SearchField
            label={t("projectFolder.search")}
            value={folderQuery}
            onChange={setFolderQuery}
            autoFocus={listFocus}
          />
          <div role="menu" aria-label={t("projectFolder.folders")}>
            {rowsOrNone(folders.filter((place) => placeMatches(place, folderQuery)))}
            {actions.onOpenFolder ? SEPARATOR : null}
            <OpenFolderRow actions={actions} />
          </div>
        </div>
      ) : null}
      {list === "environments" ? (
        <div ref={panelRef} key="environments" data-testid="environment-menu-list" className={PANEL_CLASS}>
          <div role="menu" aria-label={t("projectFolder.environments")}>
            {environments.map((place) => row(place, true))}
            {environments.length > 0 ? SEPARATOR : null}
            {actions.onSaveAsEnvironment ? (
              <button
                type="button"
                role="menuitem"
                data-testid="environment-menu-save-as"
                onClick={actions.onSaveAsEnvironment}
                className={ITEM_CLASS}
              >
                <BoxIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                <span>{t("projectFolder.saveAsEnvironment")}</span>
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              data-testid="environment-menu-new"
              onClick={actions.onNewEnvironment}
              className={ITEM_CLASS}
            >
              <PlusIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
              <span>{t("projectFolder.newEnvironment")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
};
