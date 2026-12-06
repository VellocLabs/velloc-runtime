import { useContext, type FC } from "react";
import { ShieldAlertIcon } from "lucide-react";
import { useT } from "@/browser/webview/i18n";
import { AwaitingOwnerApprovalContext } from "./thread-contexts";

/**
 * One line above a teammate's composer while its permission ask waits in its lead's session
 * (F-13); the ask is answered there. Renders nothing otherwise.
 */
export const AwaitingOwnerApprovalNotice: FC = () => {
  const t = useT();
  if (!useContext(AwaitingOwnerApprovalContext)) return null;
  return (
    <div
      role="status"
      data-slot="awaiting-owner-approval"
      className="flex w-full items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1 text-xs text-warning-emphasis"
    >
      <ShieldAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{t("permission.awaitingLead")}</span>
    </div>
  );
};
