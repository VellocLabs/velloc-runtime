import type { RefObject } from "react";

import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import type { BrowserLlmProvider } from "../../../../bridge/protocol/nexus_llm";
import { noteProven } from "../../../connectModel";
import type { Locale, TranslateFn } from "../../../i18n";
import { providerAuthBeginOAuth, providerAuthOAuthStatus } from "../../../nexusBridgeActions";
import { modProviderName } from "../ModProviderEditor";
import type { OAuthState } from "./modelsPageTypes";

/** How long the host keeps a sign-in open for the person to finish. */
const SIGN_IN_LASTS_MS = 10 * 60_000;

/** One started sign-in: `isShown` while its provider is the one open, `isStopped` once the person gave it up. */
export type SignInRun = { isShown: boolean; isStopped: boolean };

/** What the OAuth sign-in reads from `ModelsSection` and reports back to it. */
export interface ProviderOAuthSignInDeps {
  selectedId: string;
  selectedProvider: BrowserLlmProvider | undefined;
  transport: BrowserBridgeTransport;
  t: TranslateFn;
  locale: Locale;
  setVerifyError: (code: string | null) => void;
  setOAuth: (state: OAuthState) => void;
  /** The last sign-in started on the page. */
  run: RefObject<SignInRun | null>;
  setAddedNotice: (notice: string | null) => void;
  loadRegistry: () => Promise<void>;
  reload: () => Promise<void>;
  onProviderConnected?: () => void;
}

/** The selected provider's sign-in in a window or with a code (F-12), and the way to give it up. Built per render. */
export function createProviderOAuthSignIn({
  selectedId,
  selectedProvider,
  transport,
  t,
  locale,
  setVerifyError,
  setOAuth,
  run,
  setAddedNotice,
  loadRegistry,
  reload,
  onProviderConnected,
}: ProviderOAuthSignInDeps) {
  // Starts the sign-in, shows the code if it has one, then asks until it is
  // connected, given up, or closed by the host.
  const signIn = async () => {
    if (!selectedId) return;
    const mine: SignInRun = { isShown: true, isStopped: false };
    run.current = mine;
    const end = (error: string | null) => {
      if (!mine.isShown || mine.isStopped) return;
      setOAuth({ busy: false });
      setVerifyError(error);
    };
    setVerifyError(null);
    setOAuth({ busy: true });
    try {
      const res = await providerAuthBeginOAuth(transport, selectedId);
      if (!res.success) {
        end("sign_in_not_started");
        return;
      }
      if (mine.isShown && !mine.isStopped) {
        setOAuth({
          busy: true,
          userCode: res.userCode,
          verificationUri: res.verificationUri,
        });
      }
      const deadline = Date.now() + SIGN_IN_LASTS_MS;
      const poll = async (): Promise<void> => {
        if (mine.isStopped) return;
        if (Date.now() > deadline) {
          end("sign_in_timeout");
          return;
        }
        try {
          const st = await providerAuthOAuthStatus(transport, selectedId);
          if (mine.isStopped) return;
          if (st.connected) {
            end(null);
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
            // Last, and also when the page was left meanwhile.
            noteProven(selectedId, true);
            return;
          }
        } catch {
          /* transient — keep polling until the deadline */
        }
        window.setTimeout(() => void poll(), 2000);
      };
      window.setTimeout(() => void poll(), 2000);
    } catch (error) {
      console.warn("The sign-in could not be started:", error);
      end("sign_in_not_started");
    }
  };

  const cancelSignIn = () => {
    if (run.current) run.current.isStopped = true;
    setOAuth({ busy: false });
  };

  return { signIn, cancelSignIn };
}
