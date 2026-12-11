import { useState, type FC, type ReactNode } from "react";
import { HistoryIcon } from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/browser/webview/i18n";

/**
 * The "Rewind to here" message action. Rewind discards everything after the
 * message, so it asks first through an in-app modal: `window.confirm` is
 * suppressed in the webview guest and returns false without showing anything.
 */
export const RewindButton: FC<{
  onRewind: () => void;
  /** Overrides for an action built on rewind (Edit). */
  icon?: ReactNode;
  label?: string;
  description?: string;
  confirmLabel?: string;
  testId?: string;
  /** Why the action is unavailable now: the button is dimmed and says so. */
  blockedReason?: string;
}> = ({ onRewind, icon, label, description, confirmLabel, testId, blockedReason }) => {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  // Becoming blocked closes an open question, so it never reopens on its own.
  if (blockedReason !== undefined && confirming) setConfirming(false);
  return (
    <>
      <TooltipIconButton
        side="top"
        tooltip={label ?? t("action.rewind")}
        reason={blockedReason}
        // `aria-disabled` rather than `disabled`, so hovering still shows the reason.
        aria-disabled={blockedReason !== undefined || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (blockedReason === undefined) setConfirming(true);
        }}
      >
        {icon ?? <HistoryIcon />}
      </TooltipIconButton>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{label ?? t("action.rewind")}</DialogTitle>
            <DialogDescription>{description ?? t("action.rewindConfirm")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirming(false)}
            >
              {t("thread.cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              data-testid={testId ?? "confirm-rewind"}
              onClick={() => {
                setConfirming(false);
                onRewind();
              }}
            >
              {confirmLabel ?? t("action.rewindConfirmAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
