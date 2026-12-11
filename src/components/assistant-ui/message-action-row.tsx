import { useAssistantState } from "@assistant-ui/react";
import { BookmarkIcon, GitBranchIcon, MessagesSquareIcon, PencilIcon } from "lucide-react";
import { useReducer, type FC, type ReactNode } from "react";

import { useT } from "@/browser/webview/i18n";
import { sideChatCutForRow } from "@/browser/webview/assistantUiAdapter";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { RewindButton } from "@/components/assistant-ui/rewind-button";
import { useMessageActionsContext } from "@/components/assistant-ui/message-actions-context";
import { cn } from "@/lib/utils";
import { markAt, useChapterMarks } from "./chapter-marks";
import { SHOWN_WITHOUT_HOVER } from "./touch-reveal";
import { userMessagePlainText } from "./message-row-shared";

/**
 * The action line under a transcript row (F-22). It sits in the row's own flow, so its height is
 * reserved and the next row never moves when it appears. It is invisible until the row (or the
 * line itself) is hovered or holds focus; a screen that cannot hover always shows it.
 * The row passed as `group` must carry Tailwind's `group/row` class.
 */
export const MessageActionRow: FC<{ align: "start" | "end"; className?: string; children: ReactNode }> = ({
  align,
  className,
  children,
}) => (
  <div
    data-testid="message-action-row"
    className={cn(
      "aui-message-action-row flex h-7 items-center gap-1 text-muted-foreground/70 opacity-0 transition-opacity",
      "group-hover/row:opacity-100 focus-within:opacity-100",
      "[&_button]:size-6 [&_button]:p-1 [&_svg]:size-3.5",
      align === "end" ? "justify-end" : "justify-start",
      SHOWN_WITHOUT_HOVER,
      className,
    )}
  >
    {children}
  </div>
);

/** Fork before this prompt: the copy ends just before it. */
export const ForkFromPromptAction: FC = () => {
  const t = useT();
  const { onForkFromMessage } = useMessageActionsContext();
  const messageId = useAssistantState((s) => s.message.id);
  if (!onForkFromMessage || !messageId) return null;
  return (
    <TooltipIconButton
      side="top"
      tooltip={t("action.fork")}
      description={t("action.forkDescription")}
      onClick={() => onForkFromMessage(messageId)}
    >
      <GitBranchIcon />
    </TooltipIconButton>
  );
};

/**
 * Fork after this reply: the copy keeps the whole turn. Until the turn is stored it is shown
 * disabled with the reason; the cut is read again each time the pointer or focus reaches it.
 */
export const ForkAfterReplyAction: FC = () => {
  const t = useT();
  const { resolveForkAfterResponse, onForkAfterResponse } = useMessageActionsContext();
  const messageId = useAssistantState((s) => s.message.id);
  const running = useAssistantState((s) => s.message.status?.type === "running");
  const [, recheck] = useReducer((n: number) => n + 1, 0);
  if (!resolveForkAfterResponse || !onForkAfterResponse || !messageId || running) return null;
  const cut = resolveForkAfterResponse(messageId);
  return (
    <TooltipIconButton
      side="top"
      tooltip={cut === null ? t("messageMenu.forkNotSaved") : t("action.fork")}
      description={cut === null ? undefined : t("action.forkDescription")}
      aria-disabled={cut === null || undefined}
      data-testid="message-fork-after"
      className="aria-disabled:opacity-50"
      onPointerEnter={recheck}
      onFocus={recheck}
      onClick={() => {
        const now = resolveForkAfterResponse(messageId);
        if (now !== null) onForkAfterResponse(now);
      }}
    >
      <GitBranchIcon />
    </TooltipIconButton>
  );
};

/** Rewind to this prompt, after a confirmation. */
export const RewindToPromptAction: FC = () => {
  const { onRewindToMessage } = useMessageActionsContext();
  const t = useT();
  const messageId = useAssistantState((s) => s.message.id);
  const running = useAssistantState((s) => s.thread.isRunning);
  if (!onRewindToMessage || !messageId) return null;
  return (
    <RewindButton
      blockedReason={running ? t("action.rewindBusy") : undefined}
      onRewind={() => onRewindToMessage(messageId)}
    />
  );
};

/**
 * Edit this prompt: rewind to just before it (confirmed, it discards what follows); the prompt
 * moves into the composer of the rewound copy to change and send again.
 */
export const EditPromptAction: FC = () => {
  const t = useT();
  const { onEditFromMessage } = useMessageActionsContext();
  const messageId = useAssistantState((s) => s.message.id);
  // Only text moves to the composer; a prompt without any would just be rewound.
  const hasText = useAssistantState((s) => userMessagePlainText(s.message.content).trim() !== "");
  const running = useAssistantState((s) => s.thread.isRunning);
  if (!onEditFromMessage || !messageId || !hasText) return null;
  return (
    <RewindButton
      icon={<PencilIcon />}
      label={t("action.edit")}
      description={t("action.editConfirm")}
      confirmLabel={t("action.edit")}
      testId="confirm-edit"
      blockedReason={running ? t("action.editBusy") : undefined}
      onRewind={() => onEditFromMessage(messageId)}
    />
  );
};

/** Pin (or unpin) this row as a chapter mark (F-37). Hidden where marks cannot change. */
export const PinAction: FC = () => {
  const t = useT();
  const chapters = useChapterMarks();
  const messageId = useAssistantState((s) => s.message.id);
  if (!chapters?.mark || !messageId) return null;
  const target = chapters.targetFor(messageId, null);
  if (!target) return null;
  const existing = markAt(chapters.marks, target);
  const label = existing ? t("chapters.unmark") : t("chapters.mark");
  return (
    <TooltipIconButton
      side="top"
      tooltip={label}
      aria-pressed={existing !== undefined}
      data-testid="message-pin"
      onClick={() => {
        if (existing) void chapters.unmark?.(existing.id).catch(() => undefined);
        else void chapters.mark?.(target).catch(() => undefined);
      }}
    >
      <BookmarkIcon className={existing ? "fill-current text-primary" : undefined} />
    </TooltipIconButton>
  );
};

/** Open a side chat cut at this reply, the reply quoted in its composer (F-36). Hidden while it streams. */
export const AskInSideChatAction: FC = () => {
  const t = useT();
  const { onStartSideChat } = useMessageActionsContext();
  const messageId = useAssistantState((s) => s.message.id);
  const running = useAssistantState((s) => s.message.status?.type === "running");
  const text = useAssistantState((s) => userMessagePlainText(s.message.content));
  if (!onStartSideChat || !messageId || !text.trim() || !sideChatCutForRow(messageId, running)) return null;
  return (
    <TooltipIconButton
      side="top"
      tooltip={t("action.askSideChat")}
      data-testid="message-side-chat"
      onClick={() => onStartSideChat(messageId, text)}
    >
      <MessagesSquareIcon />
    </TooltipIconButton>
  );
};
