import type { NexusProviderConfig } from "../../../../../settings/settingsTypes";
import type { TranslateFn } from "../../../i18n/translate";

/** What is said where a provider's stored key or sign-in cannot be read: the state, what to do in a few words, and in full. */
export type UnreadableKeyNotice = { state: string; todo: string; detail: string };

export function unreadableKeyNotice(
  t: TranslateFn,
  saved: NexusProviderConfig | undefined,
  name: string,
): UnreadableKeyNotice | null {
  // A sign-in has no key to enter.
  const isSignIn = !saved?.hasApiKey;
  const state = t(isSignIn ? "settings.models.notConnected" : "settings.models.unreadableKey.state");
  switch (saved?.unreadableKey) {
    case "keyring":
      return {
        state,
        todo: t("settings.models.unreadableKey.unlock"),
        detail: t(isSignIn ? "settings.models.unreadableKey.unlock" : "settings.models.unreadableKey.unlockDetail"),
      };
    case "unreadable":
      return !isSignIn
        ? {
            state,
            todo: t("settings.models.unreadableKey.enter"),
            detail: t("settings.models.unreadableKey.enterDetail"),
          }
        : {
            state,
            todo: t("settings.models.mod.signInAgain"),
            detail: t("settings.models.mod.signedOutNote", { name }),
          };
    default:
      return null;
  }
}
