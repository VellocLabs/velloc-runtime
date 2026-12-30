import { CheckIcon, FolderIcon, InfoIcon, PlusIcon } from "lucide-react";
import {
  type ComponentProps, type FC, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState,
} from "react";
import { useComposerRuntime } from "@assistant-ui/react";

import { offerModelStep, useConnectModel, type ConnectWay } from "@/browser/webview/connectModel";
import { useDesktopFolderNotice } from "@/browser/webview/desktopFolderNotice";
import { useT, type TranslateFn } from "@/browser/webview/i18n";
import type { MessageKey } from "@/browser/webview/i18n/messages/en";
import { useKnownProjectFolders } from "@/browser/webview/knownProjectFolders";
import {
  type FolderSetupStep, type ModelSetupStep, type SessionSetup, SessionSetupContext, type SessionSetupStep,
} from "@/browser/webview/sessionSetup";
import { askSharedProviders, isReached, useSharedProvider, useSharedProvidersConnection, useWaitingSharedProvider } from "@/browser/webview/sharedProviders/useSharedProviders";
import { useSessionAreaVisible } from "@/browser/webview/sessionAreaVisibility";
import { useCan } from "@/browser/webview/useCan";
import { withPassageDraft } from "@/browser/webview/useComposerDraftSync";
import { useIsOnline } from "@/browser/webview/useIsOnline";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useComposerPassages } from "./composer-passages";
import { NewFolderDialog } from "./new-folder-dialog";

/** The steps' button: the app's own, at the card's text size. */
const StepButton: FC<ComponentProps<typeof Button>> = ({ className, variant = "outline", ...props }) => (
  <Button
    size="sm"
    variant={variant}
    className={cn(
      "h-auto min-h-8 rounded-lg px-3 py-1.5 text-body shadow-none has-[>svg]:px-3",
      variant === "outline" && "dark:bg-background",
      variant === "link" && "px-0.5 font-normal text-muted-foreground underline has-[>svg]:px-0.5",
      className,
    )}
    {...props}
  />
);

/** One line, or a few, said to the person inside the setup. */
const Message: FC<ComponentProps<"div"> & { tone: "plain" | "warning" | "error" }> = ({ tone, className, ...props }) => (
  <div
    className={cn(
      "flex items-start gap-2 rounded-[10px] px-3 py-2 text-body [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
      tone === "plain" && "bg-setup-note text-foreground",
      tone === "warning" && "bg-setup-hot text-setup-hot-text",
      tone === "error" && "bg-destructive/10 text-destructive",
      className,
    )}
    {...props}
  />
);

/** One need of the session: its number or a check, what it is, and the ways to meet it. */
const SetupRow: FC<{
  step: SessionSetupStep;
  number: number;
  title: string;
  isDone: boolean;
  /** A send was refused for want of this step. */
  highlighted: boolean;
  t: TranslateFn;
  children: ReactNode;
}> = ({ step, number, title, isDone, highlighted, t, children }) => {
  const titleId = useId();
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-testid={`session-setup-${step}`}
      data-done={isDone ? "true" : undefined}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "flex gap-3 border-t py-2.5",
        highlighted && "nexus-setup-hot -mx-2.5 rounded-[10px] border-t-transparent bg-setup-hot px-2.5",
      )}
    >
      <span
        className={cn(
          "mt-px inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px] font-semibold text-[11px]",
          isDone ? "border-success bg-success text-background" : "border-input text-muted-foreground",
        )}
      >
        {isDone ? <CheckIcon className="size-3" strokeWidth={2.6} role="img" aria-label={t("sessionSetup.done")} /> : number}
      </span>
      <div className="min-w-0 flex-1">
        <div id={titleId} className="font-semibold text-foreground">{title}</div>
        {children}
      </div>
    </div>
  );
};

const Buttons: FC<{ children: ReactNode; className?: string }> = ({ children, className }) => (
  <div className={cn("mt-2 flex flex-wrap items-center gap-2", className)}>{children}</div>
);

const WAYS: readonly { way: ConnectWay; label: MessageKey; variant: "default" | "outline" | "link" }[] = [
  { way: "subscription", label: "sessionSetup.model.signIn", variant: "default" },
  { way: "keyOrLocal", label: "sessionSetup.model.keyOrLocal", variant: "outline" },
  { way: "more", label: "sessionSetup.model.more", variant: "link" },
];

/** Models someone shares that cannot be used yet, as the first step says it. */
const WaitingShare: FC<{ share: { id: string; name: string }; t: TranslateFn }> = ({ share, t }) => {
  const conn = useSharedProvidersConnection();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    if (!conn) return;
    setChecking(true);
    try {
      await askSharedProviders(conn, "check", { id: share.id });
    } catch (error) {
      console.warn("Could not reach the one who shares:", error);
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      <Message tone="plain" role="status" className="mt-2 items-center" data-testid="session-setup-waiting">
        <div className="flex-1">{t("sessionSetup.model.waiting", { name: share.name })}</div>
        <StepButton data-testid="session-setup-check" onClick={() => void check()} disabled={checking || !conn}>
          {t("sessionSetup.model.check")}
        </StepButton>
      </Message>
      <p className="mt-2.5 text-muted-foreground">{t("sessionSetup.model.orOther")}</p>
    </>
  );
};

const ModelSetupRow: FC<{ step: ModelSetupStep; number: number; highlighted: boolean }> = ({ step, number, highlighted }) => {
  const t = useT();
  const { rejected } = useConnectModel();
  const waiting = useWaitingSharedProvider();
  const { connected, connect } = step;
  return (
    <SetupRow
      step="model" number={number} title={t("sessionSetup.model.title")} isDone={connected !== null}
      highlighted={highlighted} t={t}
    >
      {connected !== null ? (
        <p className="text-muted-foreground">{t("sessionSetup.model.connected", { name: connected })}</p>
      ) : !connect ? (
        <p data-testid="session-setup-model-elsewhere" className="text-muted-foreground">{t("sessionSetup.model.elsewhere")}</p>
      ) : (
        <>
          {waiting
            ? <WaitingShare share={{ id: waiting.id, name: waiting.sharerName }} t={t} />
            : <p className="text-muted-foreground">{t("sessionSetup.model.body")}</p>}
          {rejected ? (
            <Message tone="error" role="alert" className="mt-2" data-testid="session-setup-rejected">
              <InfoIcon aria-hidden="true" />
              <div className="flex-1">
                {t("sessionSetup.model.rejected")}
                <Buttons>
                  <StepButton data-testid="session-setup-retry" onClick={() => connect("keyOrLocal", rejected)}>
                    {t("sessionSetup.model.retry")}
                  </StepButton>
                </Buttons>
              </div>
            </Message>
          ) : null}
          <Buttons>
            {WAYS.map(({ way, label, variant }) => (
              <StepButton key={way} variant={variant} data-testid={`session-setup-way-${way}`} onClick={() => connect(way)}>
                {t(label)}
              </StepButton>
            ))}
          </Buttons>
        </>
      )}
    </SetupRow>
  );
};

/** The ways to give the session a folder, or to go without one. `ways`: how many of them are offered. */
const FolderWays: FC<{ step: FolderSetupStep; ways: "all" | "few"; t: TranslateFn }> = ({ step, ways, t }) => {
  const composer = useComposerRuntime();
  const passages = useComposerPassages()?.store;
  const { access, explain, notice } = useDesktopFolderNotice();
  const knownFolders = useKnownProjectFolders();
  const rootRef = useRef<HTMLDivElement>(null);
  const [naming, setNaming] = useState(false);
  const { choice, pick, select, maker, chatInstead } = step;
  const busy = choice === "busy";

  const bind = async (choose: () => Promise<boolean>) => {
    const thread = rootRef.current?.closest(".aui-thread-root");
    if (!(await choose())) return;
    // The buttons leave with the one that had the focus.
    const focused = document.activeElement;
    if (!focused || focused === document.body || rootRef.current?.contains(focused)) {
      thread?.querySelector<HTMLElement>('[data-testid="composer-input"]')?.focus();
    }
  };
  const openFolder =
    access === "explain" && (pick || select) ? () => explain("open") : access === "pick" && pick ? () => void bind(pick) : undefined;
  // Where the host's dialog opens, the folder chip lists the known folders already.
  const folders = select && (ways === "all" || access !== "pick") ? knownFolders : [];
  const goToChat = () => {
    const draft = passages ? withPassageDraft(composer, passages) : composer;
    const { text, attachments } = draft.getState();
    chatInstead?.(text);
    // Attached files do not travel with a draft, so a box that has some keeps all it holds.
    if (!attachments?.length) draft.setText("");
  };

  return (
    <div ref={rootRef} className={cn(ways === "few" && "flex flex-col gap-2")}>
      <Buttons className={cn(ways === "few" && "mt-0")}>
        {openFolder && (
          <StepButton variant="default" data-testid="session-setup-folder-open" onClick={openFolder} disabled={busy}>
            <FolderIcon aria-hidden="true" />
            {t(busy ? "projectFolder.binding" : "sessionSetup.folder.open")}
          </StepButton>
        )}
        {ways === "all" && maker && select && (
          <StepButton data-testid="session-setup-folder-create" onClick={() => setNaming(true)} disabled={busy}>
            <PlusIcon aria-hidden="true" />
            {t("sessionSetup.folder.create")}
          </StepButton>
        )}
        {chatInstead && (
          <StepButton variant="link" data-testid="session-setup-folder-chat" onClick={goToChat} disabled={busy}>
            {t("sessionSetup.folder.chat")}
          </StepButton>
        )}
      </Buttons>
      {folders.length > 0 && (
        <div role="group" aria-label={t("projectFolder.knownFolders")}>
          <Buttons className={cn(ways === "few" && "mt-0")}>
            {folders.map((folder) => (
              <StepButton
                key={folder.path}
                title={folder.path}
                data-testid="session-setup-folder-known"
                data-path={folder.path}
                onClick={() => select && void bind(() => select(folder.path))}
                disabled={busy}
                className="max-w-56"
              >
                <FolderIcon className="opacity-70" aria-hidden="true" />
                <span className="truncate">{folder.name}</span>
              </StepButton>
            ))}
          </Buttons>
        </div>
      )}
      {select && access !== "pick" && folders.length === 0 && (
        <p data-testid="session-setup-folder-none" className="mt-2 text-muted-foreground">
          {t("projectFolder.noKnownFolders")}
        </p>
      )}
      {choice === "failed" && (
        <p role="alert" className="mt-2 text-destructive">{t("sessionSetup.folder.failed")}</p>
      )}
      {notice}
      {naming && maker && select && (
        <NewFolderDialog maker={maker} onClose={() => setNaming(false)} onMade={(path) => void bind(() => select(path))} />
      )}
    </div>
  );
};

const FolderSetupRow: FC<{ step: FolderSetupStep; number: number; highlighted: boolean }> = ({ step, number, highlighted }) => {
  const t = useT();
  const { bound, isCode } = step;
  return (
    <SetupRow
      step="folder" number={number} title={t(isCode ? "sessionSetup.folder.codeTitle" : "sessionSetup.folder.title")}
      isDone={bound !== null} highlighted={highlighted && bound === null} t={t}
    >
      {bound !== null ? (
        <p className="truncate text-muted-foreground">{t("sessionSetup.folder.bound", { name: bound })}</p>
      ) : (
        <>
          <p className="text-muted-foreground">{t(isCode ? "sessionSetup.folder.codeBody" : "sessionSetup.folder.body")}</p>
          <FolderWays step={step} ways="all" t={t} />
        </>
      )}
    </SetupRow>
  );
};

/** What a refused send offers a person who is not guided: the one thing that is missing. */
const MissingStep: FC<{ setup: SessionSetup; step: SessionSetupStep; t: TranslateFn }> = ({ setup, step, t }) => {
  if (step === "folder") return setup.folder ? <FolderWays step={setup.folder} ways="few" t={t} /> : null;
  const { connect } = setup.model;
  if (!connect) return <p className="basis-full">{t("sessionSetup.model.elsewhere")}</p>;
  return (
    <Buttons className="mt-0">
      <StepButton variant="default" data-testid="session-setup-connect" onClick={() => connect(null)}>
        {t("sessionSetup.model.title")}
      </StepButton>
    </Buttons>
  );
};

/** The steps put away: what is missing, in one line, and the way back. */
const CollapsedSetup: FC<{ setup: SessionSetup; t: TranslateFn }> = ({ setup, t }) => {
  const missing = [
    setup.model.connected === null ? t("sessionSetup.noModel") : null,
    setup.folder && setup.folder.bound === null ? t("sessionSetup.noFolder") : null,
  ].filter((text) => text !== null);
  return (
    <Message tone="plain" role="status" className="items-center" data-testid="session-setup-collapsed">
      <div className="flex-1">{t("sessionSetup.collapsed", { missing: missing.join(" · ") })}</div>
      <StepButton variant="link" data-testid="session-setup-show" onClick={setup.show}>{t("sessionSetup.show")}</StepButton>
    </Message>
  );
};

const SetupSteps: FC<{ setup: SessionSetup; t: TranslateFn }> = ({ setup, t }) => {
  const titleId = useId();
  const { model, folder, refused, started } = setup;
  return (
    <section
      aria-labelledby={titleId}
      data-testid="session-setup"
      className="relative rounded-[14px] border bg-setup px-4 py-3.5 text-body text-foreground"
    >
      <div className="mb-2">
        <h2 id={titleId} className="mb-0.5 pe-16 font-semibold text-sm">
          {t(started ? "sessionSetup.startedTitle" : "sessionSetup.title")}
        </h2>
        <p className="pe-16 text-muted-foreground">{t(folder ? "sessionSetup.intro.folder" : "sessionSetup.intro.model")}</p>
      </div>
      <ModelSetupRow step={model} number={1} highlighted={refused?.step === "model"} />
      {folder && <FolderSetupRow step={folder} number={2} highlighted={refused?.step === "folder"} />}
      {/* Last in the tab order, first in the eye: it is not a step. */}
      <StepButton className="absolute top-3.5 right-4" data-testid="session-setup-hide" onClick={setup.hide}>
        {t("sessionSetup.hide")}
      </StepButton>
    </section>
  );
};

const NOTICE_KEYS = {
  usable: "sharedInvite.usable",
  waiting: "sessionSetup.model.waiting",
  replaced: "settings.models.shared.replaced",
} as const;

/** What came of an invite, on the thread the person looks at. */
const InviteNoticeLine: FC<{ needsModel: boolean; t: TranslateFn }> = ({ needsModel, t }) => {
  const { notice } = useConnectModel();
  const added = useSharedProvider(notice && "id" in notice ? notice.id : undefined);
  // The model step says that one waits, with the way to check again.
  if (!notice || (notice.kind === "waiting" && needsModel)) return null;
  if (added && isReached(added.status) && notice.kind === "waiting") return null;
  return (
    <Message tone="plain" role="status" data-testid="invite-notice">
      <CheckIcon aria-hidden="true" />
      <div>
        {notice.kind === "notUsed" ? t("sharedInvite.notUsed") : t(NOTICE_KEYS[notice.kind], { name: notice.name, sharer: notice.name })}
      </div>
    </Message>
  );
};

const REFUSED_KEYS = { model: "sessionSetup.refused.model", folder: "sessionSetup.refused.folder" } as const;

/**
 * Under the composer: what the session still needs before it can send, a row
 * per step (F-17), or for a person who needs no guide a line once a send was
 * refused. Part of the page, never over it. The line says that the message is
 * kept, and the focus moves to what is missing.
 */
export const SessionSetupCard: FC<{ isForeground: boolean }> = ({ isForeground }) => {
  const t = useT();
  const setup = useContext(SessionSetupContext);
  const online = useIsOnline();
  // Another computer's session needs that computer's connection, not this one's.
  const isLocal = useCan("ui", "pickProjectFolder");
  const rootRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<{ step: SessionSetupStep; ask: number } | null>(null);
  const refusal = setup?.refused ?? null;
  const reveal = setup?.reveal;
  const view = setup?.view;
  const isGuided = view === "steps" || view === "collapsed";
  const needsModel = isGuided && setup?.model.connected === null;
  // Another page over the conversation: the step cannot be gone to.
  const isShown = useSessionAreaVisible();

  // The step's first button is its main one.
  const focusStep = useCallback((step: SessionSetupStep) => {
    const root = rootRef.current;
    const button = (part: string) => root?.querySelector<HTMLElement>(`[data-testid="session-setup-${part}"] button:not(:disabled)`);
    (button(step) ?? button("refused"))?.focus();
  }, []);
  const answered = useRef(refusal?.count ?? 0);
  useEffect(() => {
    if (!refusal || answered.current === refusal.count) return;
    answered.current = refusal.count;
    if (isForeground) focusStep(refusal.step);
  }, [refusal, isForeground, focusStep]);
  useEffect(() => {
    if (focus) focusStep(focus.step);
  }, [focus, focusStep]);
  useEffect(() => {
    if (!isForeground || !isShown || !needsModel || !reveal) return;
    return offerModelStep(() => {
      reveal();
      setFocus((last) => ({ step: "model", ask: (last?.ask ?? 0) + 1 }));
    });
  }, [isForeground, isShown, needsModel, reveal]);

  return (
    <div ref={rootRef} className="mt-[16.5px] flex flex-col gap-3.5 empty:hidden md:mt-[24.5px]">
      {(isGuided || view === "notice") && isLocal && !online && (
        <Message tone="warning" role="status" data-testid="session-setup-offline">
          <InfoIcon aria-hidden="true" />
          <div>{t("sessionSetup.offline")}</div>
        </Message>
      )}
      {isForeground && <InviteNoticeLine needsModel={needsModel && view === "steps"} t={t} />}
      {refusal && (
        // A new element each time, so a repeated refusal is read out again.
        <Message key={refusal.count} tone="warning" role="alert" className={cn(view === "notice" && "flex-wrap items-center [&>svg]:mt-0")} data-testid="session-setup-refused">
          <InfoIcon aria-hidden="true" />
          <div className="min-w-0 flex-1 basis-48">{t(refusal.step === "folder" && setup?.started ? "sessionSetup.refused.folderFixed" : REFUSED_KEYS[refusal.step])}</div>
          {setup && view === "notice" && <MissingStep setup={setup} step={refusal.step} t={t} />}
        </Message>
      )}
      {setup && view === "steps" && <SetupSteps setup={setup} t={t} />}
      {setup && view === "collapsed" && <CollapsedSetup setup={setup} t={t} />}
    </div>
  );
};
