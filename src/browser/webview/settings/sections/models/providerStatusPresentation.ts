import type { TranslateFn } from "../../../i18n/translate";
import { mapErrorCode } from "../../verifyErrorText";
import type { ProviderStatus } from "./modelsPageTypes";
import type { UnreadableKeyNotice } from "./unreadableKeyNotice";

/** How one provider status shows on the status card. */
export type ProviderStatusPresentation = {
  chip: string;
  chipVariant: "info" | "success" | "warning" | "muted" | "destructive";
  title: string;
  detail: string;
};

/** A connected provider's detail line: its model count, or the plain ready line when it lists none. */
export function modelCountText(t: TranslateFn, modelCount: number): string {
  return modelCount > 0
    ? t("settings.models.modelsFound", {
        count: modelCount,
        unit: t(modelCount === 1 ? "settings.models.unitModel" : "settings.models.unitModels"),
      })
    : t("settings.models.detailReady");
}

/** Status-card presentation for every provider status. */
export function providerStatusPresentation({
  t,
  modelCount,
  selectedId,
  verifyError,
  isSigningIn,
  localBaseUrl,
  unreadableKey,
}: {
  t: TranslateFn;
  modelCount: number;
  selectedId: string;
  verifyError: string | null;
  /** What is waited for is the person, in the sign-in window. */
  isSigningIn: boolean;
  /** The address asked, for a provider that runs on this computer. */
  localBaseUrl: string | undefined;
  unreadableKey: UnreadableKeyNotice | null;
}): Record<ProviderStatus, ProviderStatusPresentation> {
  return {
    verifying: {
      chip: t("settings.models.chipConnecting"),
      chipVariant: "info",
      title: t(isSigningIn ? "settings.models.waitingSignIn" : "settings.models.titleConnecting"),
      detail: t(isSigningIn ? "settings.models.finishSignIn" : "settings.models.detailConnecting"),
    },
    ready: {
      chip: t("settings.models.chipConnected"),
      chipVariant: "success",
      title: t("settings.models.titleConnected"),
      detail: modelCountText(t, modelCount),
    },
    draft: {
      chip: t("settings.models.chipPending"),
      chipVariant: "warning",
      title: t("settings.models.titleVerification"),
      detail: t("settings.models.detailVerify"),
    },
    idle: {
      chip: t("settings.models.chipNotConfigured"),
      chipVariant: "muted",
      title: t("settings.models.titleNoProvider"),
      detail: selectedId
        ? t("settings.models.detailAdditionalSetup")
        : t("settings.models.detailSelectProvider"),
    },
    unreadableKey: {
      chip: unreadableKey?.state ?? "",
      chipVariant: "warning",
      title: unreadableKey?.todo ?? "",
      detail: unreadableKey?.detail ?? "",
    },
    error: {
      chip: t("settings.models.chipFailed"),
      chipVariant: "destructive",
      title: t("settings.models.titleFailed"),
      // The host answers alike for a server that is off and one without a model.
      detail: localBaseUrl
        ? t("settings.models.errNoLocalModel", { url: localBaseUrl })
        : mapErrorCode(t, verifyError),
    },
  };
}
