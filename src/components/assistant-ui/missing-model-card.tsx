import { type FC, useState } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/browser/webview/i18n";
import { useMessageActionsContext } from "@/components/assistant-ui/message-actions-context";

/**
 * The card of a turn whose model is gone (F-12): nothing was sent, and sending
 * again changes nothing until the session has another model. Offers the default
 * model in one press, or a choice; once the session has a usable model, to resume.
 * `retryPrompt` is empty where the prompt has no plain text; the turn is then resumed without it.
 */
export const MissingModelCard: FC<{ retryPrompt: string }> = ({ retryPrompt }) => {
  const t = useT();
  const { modelRecovery, onRetryProviderApiError, onChooseModel, onOpenModelSettings } = useMessageActionsContext();
  const { currentModel, defaultModel, takeDefault, isSwitching = false } = modelRecovery ?? {};
  const [resuming, setResuming] = useState(false);
  const resume = () => {
    setResuming(true);
    void Promise.resolve(onRetryProviderApiError?.(retryPrompt)).then((sent) => {
      if (sent === false) setResuming(false);
    });
  };
  const isReady = currentModel !== undefined && !isSwitching;
  const summary = isReady
    ? t("thread.missingModel.ready", { model: currentModel })
    : defaultModel !== undefined
      ? t("thread.missingModel.withDefault", { model: defaultModel })
      : t("thread.missingModel.withoutDefault");
  // With no usable model at all the picker is empty: the settings are the way on.
  const openSettings = !isReady && !takeDefault ? onOpenModelSettings : undefined;
  return (
    <div className="mx-auto w-full max-w-(--thread-max-width) py-3">
      <div
        className="aui-provider-api-error-card rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground shadow-sm"
        data-testid="provider-api-error-card"
        data-missing-model=""
      >
        <div className="space-y-3">
          <div className="min-w-0 space-y-1.5">
            <div className="font-medium text-destructive">
              {t(isReady ? "thread.missingModel.readyTitle" : "thread.missingModel.title")}
            </div>
            <div className="text-muted-foreground" data-testid="missing-model-summary">
              {summary}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {isReady && onRetryProviderApiError ? (
              <Button
                type="button"
                size="sm"
                onClick={resume}
                disabled={resuming}
                data-testid="provider-api-error-try-again"
              >
                {t(resuming ? "thread.retrying" : "providerIssue.shared.resume")}
              </Button>
            ) : null}
            {!isReady && takeDefault ? (
              <Button
                type="button"
                size="sm"
                onClick={() => takeDefault(retryPrompt)}
                disabled={isSwitching}
                data-testid="missing-model-use-default"
              >
                {t(isSwitching ? "thread.missingModel.switching" : "thread.missingModel.useDefault")}
              </Button>
            ) : null}
            {openSettings ? (
              <Button
                type="button"
                size="sm"
                onClick={openSettings}
                data-testid="provider-api-error-open-settings"
              >
                {t("thread.openModelSettings")}
              </Button>
            ) : null}
            {onChooseModel && !openSettings ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onChooseModel}
                disabled={isSwitching}
                data-testid="missing-model-choose"
              >
                {t("providerIssue.shared.chooseModel")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
