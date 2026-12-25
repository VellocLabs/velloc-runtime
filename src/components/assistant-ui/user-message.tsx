import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PartLineProvider } from "@/components/assistant-ui/part-line-context";
import { CollapsibleUserMessageText, getCollapsibleUserMessageText, userMessageTranscriptLine } from "@/components/assistant-ui/user-message-text";
import { LightboxTrigger } from "@/components/assistant-ui/image-lightbox";
import { UserMessageAttachments } from "@/components/assistant-ui/attachment";
import { cn } from "@/lib/utils";
import { SHOWN_WITHOUT_HOVER } from "./touch-reveal";
import { EditPromptAction, ForkFromPromptAction, MessageActionRow, RewindToPromptAction } from "./message-action-row";
import {
  MessagePartPrimitive,
  MessagePrimitive,
  useAssistantState,
  useThreadRuntime,
} from "@assistant-ui/react";
import { XIcon } from "lucide-react";
import {
  type FC,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useComposerPassages } from "./composer-passages";
import { ChapterMarkBadge } from "./chapter-marks";
import { quotedBody, quotedNote } from "@/browser/webview/capturedPassages";
import { readQuotedPassage } from "@/browser/webview/replyQuote";
import { ModUserMessageSite, type ModUserMessageProps } from "./mod-transcript-sites";
import { restoreNextMessageIntoComposer } from "./next-message-strip";
import { injectStateOfCustom, InjectMessagesContext, userMessageOffersCutActions } from "./inject-message-context";
import { useT } from "@/browser/webview/i18n";
import {
  MessageCopyButton,
  RowClock,
  recordFirstMessageMounted,
  userMessagePlainText,
} from './message-row-shared';

// A sent image draws as a framed tile in a right-aligned row above the bubble.
// One image: tile up to 480px wide, picture up to 320px tall. Several: each
// tile up to 240px (or half the row), picture up to 160px tall, so they wrap
// two or more to a row. Lazy/async decode keeps off-screen screenshots cheap.
const UserImageCountContext = createContext(1);
const USER_IMAGE_TILE =
  "aui-user-message-image-tile relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted shadow-sm shadow-black/5";
const LazyUserImagePart: FC = () => {
  const several = useContext(UserImageCountContext) > 1;
  return (
    <LightboxTrigger
      data-testid="user-message-image-tile"
      className={cn(
        USER_IMAGE_TILE,
        several ? "max-w-[min(100%,240px,calc(50%-0.25rem))]" : "max-w-[min(100%,480px)]",
      )}
    >
      <MessagePartPrimitive.Image
        loading="lazy"
        decoding="async"
        data-testid="user-message-image"
        className={cn("aui-user-message-image block max-w-full", several ? "max-h-40" : "max-h-80")}
      />
    </LightboxTrigger>
  );
};
// The bubble holds only text; images draw in their own row.
const USER_PART_COMPONENTS = { Image: () => null } as const;
// The image row draws the image parts and nothing else.
const USER_IMAGE_ROW_COMPONENTS = {
  Text: () => null,
  Reasoning: () => null,
  Source: () => null,
  File: () => null,
  Image: LazyUserImagePart,
} as const;

function userMessageImageCount(content: unknown): number {
  return Array.isArray(content)
    ? content.filter((part) => (part as { type?: unknown } | null)?.type === "image").length
    : 0;
}

/** The quotes a sent prompt carried, each with its reply under it, drawn above the person's words, in order. */
const UserMessageQuote: FC = () => {
  const quotes = useAssistantState((s) => {
    const list = (s.message.metadata as { custom?: { quotes?: unknown } } | undefined)?.custom?.quotes;
    return Array.isArray(list) ? (list as unknown[]) : null;
  });
  const passages = (quotes ?? []).flatMap((value) => {
    const passage = readQuotedPassage(value);
    return passage === null ? [] : [passage];
  });
  if (passages.length === 0) return null;
  return (
    <>
      {passages.map((passage, index) => {
        const note = quotedNote(passage);
        return (
          <div key={index} className="mb-1.5">
            <blockquote
              data-testid="user-message-quote"
              className="aui-user-message-quote border-l-2 border-primary/60 pl-2.5 text-sm text-muted-foreground whitespace-pre-wrap break-words"
            >
              {quotedBody(passage)}
            </blockquote>
            {note && (
              <p
                dir="auto"
                data-testid="user-message-quote-note"
                className="aui-user-message-quote-note mt-1 text-sm whitespace-pre-wrap break-words"
              >
                {note}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
};

export const UserMessage: FC = () => {
  const collapsibleText = useAssistantState((s) =>
    getCollapsibleUserMessageText(s.message.content),
  );
  // The transcript line this message was read from, so a search jump can land inside
  // the user bubble (`userMessageTranscriptLine`); null for a live, unpersisted turn.
  const line = useAssistantState((s) =>
    userMessageTranscriptLine(s.message.content, s.message.metadata),
  );

  // Plain-Enter input: `pending` bubbles (not yet handed to the model) and
  // `landed` ones (state-backed, or rendered from their queued_command).
  // (Primitive selectors: a fresh object per read would re-render forever.)
  const t = useT();
  const injectState = useAssistantState((s) =>
    injectStateOfCustom(
      (s.message.metadata as { custom?: unknown } | undefined)?.custom,
    ),
  );
  const offersCutActions = useAssistantState((s) =>
    userMessageOffersCutActions(
      (s.message.metadata as { custom?: unknown } | undefined)?.custom,
    ),
  );
  const messageId = useAssistantState((s) => s.message.id);
  const inject = injectState === null ? null : { state: injectState, uuid: messageId };
  const injectPending = injectState === "pending";
  const { removeInjectMessage } = useContext(InjectMessagesContext);
  // The THREAD composer: inside a message, `useComposerRuntime()` is that
  // message's edit composer, and the text would vanish into it.
  const threadRuntime = useThreadRuntime();
  const passages = useComposerPassages();
  const handleRemoveInject = () => {
    if (!inject || !removeInjectMessage) return;
    void removeInjectMessage(inject.uuid).then((result) => {
      if (result.ok) {
        restoreNextMessageIntoComposer(threadRuntime.composer, result.text ?? null, passages?.store);
      }
    });
  };

  useEffect(() => {
    recordFirstMessageMounted("user");
  }, []);
  // The props a mod's `UserMessage` site reads (F-25); asked for only
  // while some loaded hook selects the site.
  const [expanded, setExpanded] = useState(false);
  const plainText = useAssistantState((s) => userMessagePlainText(s.message.content));
  const imageCount = useAssistantState((s) => userMessageImageCount(s.message.content));
  const promptPlugin = useAssistantState((s) => {
    const stamp = (s.message.metadata as { custom?: { pluginPrompt?: { plugin?: unknown; asUser?: unknown } } } | undefined)
      ?.custom?.pluginPrompt;
    return typeof stamp?.plugin === "string" ? stamp.plugin : null;
  });
  const promptAsUser = useAssistantState(
    (s) =>
      (s.message.metadata as { custom?: { pluginPrompt?: { asUser?: unknown } } } | undefined)?.custom?.pluginPrompt
        ?.asUser === true,
  );
  const modProps = useMemo<ModUserMessageProps>(
    () => ({
      text: collapsibleText ?? plainText,
      origin:
        promptPlugin !== null
          ? { kind: "plugin", name: promptPlugin, ...(promptAsUser ? { asUser: true as const } : {}) }
          : { kind: "unclassified" },
      isExpanded: collapsibleText ? expanded : true,
    }),
    [collapsibleText, plainText, promptPlugin, promptAsUser, expanded],
  );
  const userBubbleBody = (rewrite?: { text: string }) => (
    <PartLineProvider line={line}>
      <UserMessageQuote />
      {rewrite ? (
        <CollapsibleUserMessageText text={rewrite.text} expanded={expanded} onExpandedChange={setExpanded} />
      ) : collapsibleText ? (
        <CollapsibleUserMessageText text={collapsibleText} expanded={expanded} onExpandedChange={setExpanded} />
      ) : (
        <MessagePrimitive.Parts components={USER_PART_COMPONENTS} />
      )}
    </PartLineProvider>
  );
  // The images draw in their own row above the bubble, inside the draw engine,
  // so a mod that draws the row itself replaces them too.
  const userImageRow =
    imageCount > 0 ? (
      <UserImageCountContext.Provider value={imageCount}>
        <div
          data-testid="user-message-images"
          className={cn(
            "aui-user-message-images mb-1 flex w-full max-w-full min-w-0 flex-wrap justify-end gap-2",
            injectPending && "opacity-70",
          )}
        >
          <MessagePrimitive.Parts components={USER_IMAGE_ROW_COMPONENTS} />
        </div>
      </UserImageCountContext.Provider>
    ) : null;
  const userTextBubble = (rewrite?: { text: string }) =>
    injectPending ? (
      // Pending (not yet handed to the model): the bubble itself says so —
      // dashed outline, dimmed — and the explanation is a hover tooltip,
      // never an extra line under the message.
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            className="aui-user-message-content wrap-break-word peer max-w-full min-w-0 overflow-x-hidden rounded-2xl border border-dashed border-muted-foreground/40 bg-muted/60 px-3.5 py-2 text-foreground/70 empty:hidden"
            data-line-ordinal={line === null ? undefined : String(line)}
            data-testid="inject-message-status"
          >
            {userBubbleBody(rewrite)}
          </div>
        </TooltipTrigger>
        <TooltipContent side="top">{t("composer.injectPending")}</TooltipContent>
      </Tooltip>
    ) : (
      <div
        className="aui-user-message-content wrap-break-word peer max-w-full min-w-0 overflow-x-hidden rounded-2xl bg-muted px-3.5 py-2 text-foreground empty:hidden"
        data-line-ordinal={line === null ? undefined : String(line)}
      >
        {userBubbleBody(rewrite)}
      </div>
    );
  const userBubble = (rewrite?: { text: string }) => (
    <>
      {userImageRow}
      {userTextBubble(rewrite)}
    </>
  );

  return (
    <MessagePrimitive.Root
      className="aui-user-message-root fade-in slide-in-from-bottom-1 mx-auto grid w-full max-w-(--thread-max-width) animate-in auto-rows-auto group/row grid-cols-[minmax(72px,1fr)_minmax(0,auto)] content-start gap-y-0.5 px-2 pt-2 text-prose duration-150 [&:where(>*)]:col-start-2"
      data-role="user"
      data-testid={inject ? "inject-message" : undefined}
      data-inject-state={inject?.state}
      data-inject-uuid={inject?.uuid}
    >
      <div
        className="aui-user-message-content-wrapper group relative col-start-2 flex min-w-0 flex-col items-end justify-self-end"
      >
        <ChapterMarkBadge messageId={messageId} className="absolute -left-5 top-2.5" />
        <UserMessageAttachments />
        {/* The bubble declares the line so the reveal lands ON it: a short
            message flashes as one box, with the arrow at its left edge. The
            long-message renderer stamps its visible text too, one level
            deeper (via PartLineProvider), so the walk stops on the text and
            never opens the "show full" toggle just to look inside.
            A mod's `UserMessage` hook may draw the row instead. */}
        <ModUserMessageSite requestId={messageId} props={modProps} drawEngine={userBubble} />
        {injectPending && removeInjectMessage && (
          // Overlaid on the bubble's corner (the column is as wide as the
          // bubble), shown on hover / keyboard focus — no line of its own.
          // Always shown on a screen that cannot hover (F-24).
          <button
            type="button"
            data-testid="inject-message-remove"
            className={cn(
              "absolute -top-2 -left-2 z-10 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground opacity-0 shadow-sm transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100",
              SHOWN_WITHOUT_HOVER,
            )}
            aria-label={t("composer.injectRemove")}
            title={t("composer.injectRemove")}
            onClick={handleRemoveInject}
          >
            <XIcon className="size-3" />
          </button>
        )}
      </div>
      <MessageActionRow align="end" className="aui-user-action-bar-wrapper aui-user-action-bar-root col-start-2">
        <RowClock />
        {offersCutActions && <ForkFromPromptAction />}
        {offersCutActions && <RewindToPromptAction />}
        {offersCutActions && <EditPromptAction />}
        <MessageCopyButton />
      </MessageActionRow>
    </MessagePrimitive.Root>
  );
};

