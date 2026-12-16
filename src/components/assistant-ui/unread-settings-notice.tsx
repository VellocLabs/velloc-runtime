import { useContext, type FC } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { useT } from "@/browser/webview/i18n";
import { UnreadSettingsContext, type UnreadSettingsNoticeFile } from "./thread-contexts";

const REASON_KEYS = {
  access: "composer.settingsUnread.access",
  io: "composer.settingsUnread.io",
  malformed: "composer.settingsUnread.malformed",
  version: "composer.settingsUnread.version",
  unavailable: "composer.settingsUnread.unavailable",
} as const satisfies Record<UnreadSettingsNoticeFile["reason"], string>;

/**
 * The lines above the composer of a session that started with a settings
 * file it could not read: which file, what is wrong with it, and that its
 * permission rules are not applied, and, when none of them is the user
 * settings file, that a shell command the write guard holds still runs
 * without asking (F-45 G20). Renders nothing otherwise.
 */
export const UnreadSettingsNotice: FC = () => {
  const t = useT();
  const files = useContext(UnreadSettingsContext);
  if (files.length === 0) return null;

  return (
    <div
      role="status"
      data-slot="unread-settings-notice"
      data-testid="unread-settings-notice"
      className="flex w-full flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-1 text-xs text-muted-foreground"
    >
      {files.map((file) => (
        <div key={file.path} className="flex items-start gap-2" data-reason={file.reason}>
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">
            {t(REASON_KEYS[file.reason] ?? REASON_KEYS.io, { path: file.path })}
          </span>
        </div>
      ))}
      {files.every((file) => file.user !== true) ? (
        <div className="flex items-start gap-2" data-slot="unread-settings-guard">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{t("composer.settingsUnread.guard")}</span>
        </div>
      ) : null}
    </div>
  );
};
