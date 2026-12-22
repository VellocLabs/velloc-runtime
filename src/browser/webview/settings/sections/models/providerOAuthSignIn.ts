import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import type { BrowserLlmProvider } from "../../../../bridge/protocol/nexus_llm";
import type { Locale, TranslateFn } from "../../../i18n";
import { providerAuthBeginOAuth, providerAuthOAuthStatus } from "../../../nexusBridgeActions";
import { modProviderName } from "../ModProviderEditor";
import type { OAuthState } from "./modelsPageTypes";

/** What the OAuth sign-in reads from `ModelsSection` and reports back to it. */
export interface ProviderOAuthSignInDeps {
  selectedId: string;
  selectedProvider: BrowserLlmProvider | undefined;
  transport: BrowserBridgeTransport;
  t: TranslateFn;
  locale: Locale;
  setVerifyError: (code: string | null) => void;
  setOAuth: (state: OAuthState) => void;
  setAddedNotice: (notice: string | null) => void;
  loadRegistry: () => Promise<void>;
  reload: () => Promise<void>;
  onProviderConnected?: () => void;
}

/** The selected provider's device-code sign-in (F-12). Built per render. */
export function createProviderOAuthSignIn({
  selectedId,
  selectedProvider,
  transport,
  t,
  locale,
  setVerifyError,
  setOAuth,
  setAddedNotice,
  loadRegistry,
  reload,
  onProviderConnected,
}: ProviderOAuthSignInDeps) {
  // OAuth sign-in: begin the device-code flow, surface the user-code +
  // verification URI, then poll until connected (or give up after ~2 min).
  const signIn = async () => {
    if (!selectedId) return;
    setVerifyError(null);
    setOAuth({ busy: true });
    try {
      const res = await providerAuthBeginOAuth(transport, selectedId);
      if (!res.success) {
        setOAuth({ busy: false });
        setVerifyError(res.error ?? "system_unexpected");
        return;
      }
      setOAuth({
        busy: true,
        userCode: res.userCode,
        verificationUri: res.verificationUri,
      });
      const deadline = Date.now() + 120_000;
      const poll = async (): Promise<void> => {
        if (Date.now() > deadline) {
          setOAuth({ busy: false });
          return;
        }
        try {
          const st = await providerAuthOAuthStatus(transport, selectedId);
          if (st.connected) {
            setOAuth({ busy: false });
            setAddedNotice(
              t("signIn.toast", {
                name: selectedProvider?.mod
                  ? modProviderName(selectedProvider, locale)
                  : (selectedProvider?.label ?? selectedId),
              }),
            );
            await loadRegistry();
            await reload();
            // OAuth connection state lives in the C++ broker, not settings.json,
            // so nothing broadcast `providers.changed` — tell the shell to
            // refresh its model catalog directly, otherwise the quick model
            // picker keeps serving its stale catalog (missing this provider)
            // until an unrelated focus/visibility event fires.
            onProviderConnected?.();
            return;
          }
        } catch {
          /* transient — keep polling until the deadline */
        }
        window.setTimeout(() => void poll(), 2000);
      };
      window.setTimeout(() => void poll(), 2000);
    } catch {
      setOAuth({ busy: false });
    }
  };

  return signIn;
}
