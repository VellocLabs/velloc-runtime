import type { FC } from "react";
import { Button } from "@/components/ui/button";
import { useLocale, useT } from "@/browser/webview/i18n";
import { useMessageActionsContext } from "@/components/assistant-ui/message-actions-context";
import type { SharedProviderFailure } from "@/utils/sharedProviderFailure";
import { sharedFailureCard } from "@/utils/sharedProviderIssue";

/**
 * The card of a request to a shared model that failed (F-47): what is the
 * matter on the sharer's side, and the one thing that helps. Beside another
 * model it offers to go on with the refused turn, as the sharer may have
 * changed things meanwhile. Where the one thing is not available in this thread, the
 * card offers to try again.
 */
export const SharedFailureCard: FC<{
  failure: SharedProviderFailure;
  retry: { run: () => void; disabled: boolean; running: boolean };
}> = ({ failure, retry }) => {
  const t = useT();
  const locale = useLocale();
  const { onChooseModel, onOpenModelSettings } = useMessageActionsContext();
  const { title, summary, action } = sharedFailureCard(failure);
  const at = failure.at === undefined ? undefined : new Date(failure.at);
  const facts = {
    name: failure.sharer,
    model: failure.model ?? "",
    time: at?.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }) ?? "",
    date: at?.toLocaleDateString(locale, { dateStyle: "medium" }) ?? "",
  };
  const open =
    action === "choose_model" ? onChooseModel : action === "open_settings" ? onOpenModelSettings : undefined;
  return (
    <div className="mx-auto w-full max-w-(--thread-max-width) py-3">
      <div
        className="aui-provider-api-error-card rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground shadow-sm"
        data-testid="provider-api-error-card"
        data-shared-failure={failure.kind}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="font-medium text-destructive">{t(title, facts)}</div>
            <div className="text-muted-foreground" data-testid="shared-failure-summary">
              {t(summary, facts)}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {open ? (
              <Button type="button" size="sm" variant="outline" onClick={open} data-testid="shared-failure-action">
                {t(action === "choose_model" ? "providerIssue.shared.chooseModel" : "providerIssue.shared.openSettings")}
              </Button>
            ) : null}
            {!open || action === "choose_model" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={retry.run}
                disabled={retry.disabled}
                data-testid="provider-api-error-try-again"
              >
                {retry.running ? t("thread.retrying") : t(open ? "providerIssue.shared.resume" : "thread.tryAgain")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
