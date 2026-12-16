import { useSessionAreaVisible } from "@/browser/webview/sessionAreaVisibility";
import { CheckIcon, ChevronDownIcon, ClipboardListIcon } from "lucide-react";
import {
  type FC,
  useContext,
  useId,
  useEffect,
  useRef,
  useState,
} from "react";
import { useT, type TranslateFn } from "@/browser/webview/i18n";
import {
  coerceSessionMode,
  modeLabel,
  modePillLabel,
  modeTone,
  nextModeInCycle,
  pickerModes,
  type ModeTone,
  type SessionMode,
} from "@/permissions/sessionModes";
import { PermissionModeContext } from './thread-contexts';
import { useMenuRoomAbove } from "./use-menu-room-above";

// Concrete text class for each abstract mode tone on the composer pill.
const MODE_TONE_CLASS: Record<ModeTone, string> = {
  muted: "text-muted-foreground",
  success: "text-success",
  info: "text-info",
  danger: "text-warning",
  caution: "text-warning",
};

// Localized mode labels; modes without a key fall back to the module's English label.
function localizedModeTitle(t: TranslateFn, m: SessionMode): string {
  switch (m) {
    case "default":
      return t("permissionMode.title.default");
    case "acceptEdits":
      return t("permissionMode.title.acceptEdits");
    case "plan":
      return t("permissionMode.title.plan");
    case "bypassPermissions":
      return t("permissionMode.title.bypassPermissions");
    default:
      return modeLabel(m);
  }
}

// One-line explanation under each menu entry; null for modes without one.
function localizedModeDescription(t: TranslateFn, m: SessionMode): string | null {
  switch (m) {
    case "default":
      return t("permissionMode.desc.default");
    case "acceptEdits":
      return t("permissionMode.desc.acceptEdits");
    case "plan":
      return t("permissionMode.desc.plan");
    case "bypassPermissions":
      return t("permissionMode.desc.bypassPermissions");
    default:
      return null;
  }
}

function localizedModeShortTitle(t: TranslateFn, m: SessionMode): string {
  switch (m) {
    case "default":
      return t("permissionMode.short.default");
    case "acceptEdits":
      return t("permissionMode.short.acceptEdits");
    case "plan":
      return t("permissionMode.short.plan");
    case "bypassPermissions":
      return t("permissionMode.short.bypassPermissions");
    default:
      return modePillLabel(m);
  }
}

// Plan-mode banner. Display only: the enforcement is `isToolAllowedInPlanMode` and the
// plan prompt (`renderPlanModeAttachment`).
export const PlanModeBanner: FC = () => {
  const t = useT();
  const ctx = useContext(PermissionModeContext);
  const mode = coerceSessionMode(ctx?.mode ?? "default");
  if (mode !== "plan") return null;
  return (
    <div
      className="aui-plan-mode-banner mb-2 flex items-center gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-1.5 text-info text-xs"
      role="status"
    >
      <ClipboardListIcon className="size-3.5 shrink-0" />
      <span>
        <span className="font-medium">{t("permissionMode.planBannerName")}</span>{" "}
        {t("permissionMode.planBannerBody")}
      </span>
    </div>
  );
};

// Composer permission-mode pill + popover menu. Offers the four modes
// (Ask permissions / Accept edits / Plan mode / Bypass permissions) and
// cycles with Shift+Ctrl+M via the shared nextModeInCycle. Renders
// nothing unless a PermissionModeProvider supplies the host setter.
export const ComposerModePicker: FC = () => {
  const t = useT();
  const ctx = useContext(PermissionModeContext);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  // Coerce the raw snapshot string to a typed SessionMode (also guards
  // against an unexpected persisted value — unknown ⇒ default).
  const mode = coerceSessionMode(ctx?.mode ?? "default");
  const setMode = ctx?.setMode;
  const isActive = ctx?.isActive ?? false;
  const bypassDisabled = ctx?.bypassDisabled === true;
  const known = ctx?.known !== false;
  useMenuRoomAbove(menuRef, open && known);
  // Foreground is not enough: the shell keeps the session area MOUNTED but
  // hidden while Settings is open, and the foreground thread's picker stayed
  // bound under it — Ctrl+Shift+M on the settings page cycled the hidden
  // session's permission mode. One shell-provided flag, read here.
  const sessionAreaVisible = useSessionAreaVisible();

  // Shift+Ctrl+M cycles the mode. Only the foreground session's picker binds
  // the global shortcut so background threads in the LRU don't also fire —
  // and only while the session area is on screen.
  useEffect(() => {
    if (!isActive || !sessionAreaVisible || !setMode || !known) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.shiftKey && e.ctrlKey && (e.key === "M" || e.key === "m")) {
        e.preventDefault();
        // The browser host has no sandbox gating, so bypass is on the ring
        // by default; the settings kill switch
        // (`permissions.disableBypassPermissionsMode`) is honored and skips it.
        setMode(
          nextModeInCycle(mode, {
            bypassOffered: true,
            bypassDisabled,
          }),
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, sessionAreaVisible, setMode, mode, bypassDisabled, known]);

  useEffect(() => {
    if (!known) setOpen(false);
  }, [known]);

  // Dismiss the popover on outside-click / Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!setMode) return null;

  const colorClass = MODE_TONE_CLASS[modeTone(mode)] ?? "text-muted-foreground";

  return (
    <div ref={rootRef} className="aui-composer-mode-picker relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={!known}
        aria-busy={!known || undefined}
        aria-haspopup="menu"
        aria-expanded={open && known}
        title={t("thread.permissionMode")}
        className={`aui-composer-mode-pill flex items-center gap-0.5 rounded-full px-2 py-0.5 font-medium text-caption transition-colors hover:bg-highlight ${colorClass}`}
      >
        {localizedModeShortTitle(t, mode)}
        <ChevronDownIcon className="size-3 opacity-60" />
      </button>
      {open && known && (
        <div
          role="menu"
          ref={menuRef}
          aria-labelledby={headingId}
          className="aui-composer-mode-menu absolute bottom-full left-0 z-50 mb-1 w-80 overflow-x-hidden rounded-xl border bg-background p-1 shadow-md"
        >
          <div
            id={headingId}
            role="presentation"
            className="aui-composer-mode-heading px-2.5 pt-1.5 pb-1 text-caption text-muted-foreground"
          >
            {t("permissionMode.menuHeading")}
          </div>
          {pickerModes(bypassDisabled).map((m) => {
            const description = localizedModeDescription(t, m);
            return (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={m === mode}
              onClick={() => {
                setMode(m);
                setOpen(false);
              }}
              className={`aui-composer-mode-item flex w-full items-start justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-highlight ${m === mode ? "bg-highlight" : ""}`}
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="aui-composer-mode-title text-sm">{localizedModeTitle(t, m)}</span>
                {description && (
                  <span className="aui-composer-mode-desc text-caption text-muted-foreground">
                    {description}
                  </span>
                )}
              </span>
              {m === mode && <CheckIcon className="mt-0.5 size-3.5 shrink-0" />}
            </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
