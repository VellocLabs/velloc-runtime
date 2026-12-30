import type { BrowserBridgeTransport } from "../../../../bridge/browserBridgeProtocol";
import type { BrowserLlmProvider } from "../../../../bridge/protocol/nexus_llm";
import { connectModelState, noteConnected, noteProven } from "../../../connectModel";
import type { Locale, TranslateFn } from "../../../i18n";
import { providerAuthBeginOAuth, providerAuthOAuthStatus } from "../../../nexusBridgeActions";
import { modProviderName } from "../ModProviderEditor";
import type { OAuthState } from "./modelsPageTypes";

/** How long the host keeps a sign-in open for the person to finish. */
const SIGN_IN_LASTS_MS = 10 * 60_000;

/**
 * One started sign-in. `isShown`: its provider is the one open. `isGivenUp`: the
 * person cancelled; the host has no way to, so it may still be finished in its
 * window. `isReplaced`: a later one for the same provider took over.
 */
type SignInRun = { isShown: boolean; isGivenUp: boolean; isReplaced: boolean };

/** The last sign-in of each provider, also of a page that was left. */
const runs = new Map<string, SignInRun>();

/** Another provider is open now: no sign-in reports in its form. */
export function hideSignIns(): void {
  for (const run of runs.values()) run.isShown = false;
}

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

/** The selected provider's sign-in in a window or with a code (F-12), and the way to give it up. Built per render. */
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
  // Starts the sign-in, shows the code if it has one, then asks until it is
  // connected, or closed by the host. One given up is still asked about, without a word.
  const signIn = async () => {
    if (!selectedId) return;
    const mine: SignInRun = { isShown: true, isGivenUp: false, isReplaced: false };
    const earlier = runs.get(selectedId);
    runs.set(selectedId, mine);
    // The earlier window is still open then, and may be finished.
    const giveBack = () => {
      if (earlier && runs.get(selectedId) === mine) runs.set(selectedId, earlier);
    };
    const isOnScreen = () => mine.isShown && !mine.isGivenUp && !mine.isReplaced;
    const end = (error: string | null) => {
      if (!isOnScreen()) return;
      setOAuth({ busy: false });
      setVerifyError(error);
    };
    setVerifyError(null);
    setOAuth({ busy: true });
    try {
      const res = await providerAuthBeginOAuth(transport, selectedId);
      if (!res.success) {
        giveBack();
        end("sign_in_not_started");
        return;
      }
      if (earlier) earlier.isReplaced = true;
      if (isOnScreen()) {
        setOAuth({
          busy: true,
          userCode: res.userCode,
          verificationUri: res.verificationUri,
        });
      }
      const deadline = Date.now() + SIGN_IN_LASTS_MS;
      const poll = async (): Promise<void> => {
        if (mine.isReplaced) return;
        if (Date.now() > deadline) {
          end("sign_in_timeout");
          return;
        }
        try {
          const st = await providerAuthOAuthStatus(transport, selectedId);
          if (mine.isReplaced) return;
          if (st.connected) {
            end(null);
            if (mine.isGivenUp) {
              // No reason to leave the page for the session.
              if (connectModelState().returning) noteProven(selectedId, false);
            } else {
              setAddedNotice(
                t("signIn.toast", {
                  name: selectedProvider?.mod
                    ? modProviderName(selectedProvider, locale)
                    : (selectedProvider?.label ?? selectedId),
                }),
              );
            }
            await loadRegistry();
            await reload();
            // OAuth connection state lives in the C++ broker, not settings.json,
            // so nothing broadcast `providers.changed` — tell the shell to
            // refresh its model catalog directly, otherwise the quick model
            // picker keeps serving its stale catalog (missing this provider)
            // until an unrelated focus/visibility event fires.
            onProviderConnected?.();
            // Last, and also when the page was left meanwhile.
            if (!mine.isGivenUp) noteConnected(selectedId);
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
      giveBack();
      end("sign_in_not_started");
    }
  };

  const cancelSignIn = () => {
    const run = runs.get(selectedId);
    if (run) run.isGivenUp = true;
    setOAuth({ busy: false });
  };

  return { signIn, cancelSignIn };
}
