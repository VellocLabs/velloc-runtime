import { AssistantMessageBody } from "@/components/assistant-ui/assistant-message-body";
import { ToolLineRangeProvider } from "@/components/assistant-ui/tool-line-range-context";
import { TOOL_LINE_RANGES_KEY } from "@/browser/webview/assistantUiAdapter";
import { StaticMarkdown } from "@/components/assistant-ui/static-markdown";
import { cn } from "@/lib/utils";
import { AskInSideChatAction, ForkAfterReplyAction, MessageActionRow, PinAction } from "./message-action-row";
import {
  ErrorPrimitive,
  MessagePrimitive,
  useAssistantState,
} from "@assistant-ui/react";
import {
  type FC,
  useEffect,
  useMemo,
} from "react";
import { ChapterMarkBadge } from "./chapter-marks";
import { REASONING_ONLY_ROW_KEY } from "@/browser/webview/showReasoning";
import { ModCommandOutputSite, type ModCommandOutputProps } from "./mod-transcript-sites";
import { ModNamedRowSite } from "./mod-named-row";
import { NAMED_ROW_KEY } from "@/browser/webview/assistantUiAdapterMessage";
import {
  MessageCopyButton,
  RowClock,
  commandOutputField,
  recordFirstMessageMounted,
  useMessageCustomString,
  userMessagePlainText,
} from './message-row-shared';
import { RouteMemberLabel, RouteSwitchNotice } from './route-lines';

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root mt-2 rounded-md border border-destructive bg-destructive/10 p-3 text-destructive text-sm dark:bg-destructive/5">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

export const ReplyRow: FC = () => {
  useEffect(() => {
    recordFirstMessageMounted("assistant");
  }, []);
  const toolLineRanges = useMessageCustomString(TOOL_LINE_RANGES_KEY);
  const replyRunning = useAssistantState((s) => s.message.status?.type === "running");
  // A row that held only reasoning, with Show reasoning off: nothing is left
  // to show, so collapse it rather than draw an empty bubble. Kept mounted
  // (the list indexes rows one-for-one, and the body's first-hydration signal
  // must still fire); the composer's running indicator covers a live one.
  const reasoningOnlyHidden = useAssistantState(
    (s) =>
      (s.message.metadata.custom as Record<string, unknown> | undefined)?.[
        REASONING_ONLY_ROW_KEY
      ] === true,
  );
  // A slash command's output row is a mod's `CommandOutput` site (F-25); asked for only while some loaded hook selects it.
  const messageId = useAssistantState((s) => s.message.id);
  const commandName = useAssistantState((s) => commandOutputField(s.message.metadata, "command"));
  const commandArgs = useAssistantState((s) => commandOutputField(s.message.metadata, "args"));
  const commandText = useAssistantState((s) =>
    commandName === null ? "" : userMessagePlainText(s.message.content),
  );
  // A row a plugin named in its own `$.session.append`: drawn at its address (F-25).
  const namedRow = useAssistantState((s) => {
    const value = (s.message.metadata.custom as Record<string, unknown> | undefined)?.[NAMED_ROW_KEY];
    return value && typeof value === "object" ? (value as { name?: unknown; data?: unknown }) : null;
  });
  const namedText = useAssistantState((s) => (namedRow === null ? "" : userMessagePlainText(s.message.content)));
  const commandProps = useMemo<ModCommandOutputProps | null>(
    () =>
      commandName === null
        ? null
        : { command: commandName, args: commandArgs ?? "", text: commandText, isErrored: false },
    [commandName, commandArgs, commandText],
  );
  const messageBody = (rewrite?: { text: string }) =>
    rewrite ? (
      // A mod's rewrite draws in the row alone, markdown as the row is.
      <StaticMarkdown content={rewrite.text} />
    ) : (
      <ToolLineRangeProvider ranges={toolLineRanges}>
        <AssistantMessageBody />
      </ToolLineRangeProvider>
    );
  return (
    <MessagePrimitive.Root
      className={cn(
        "aui-assistant-message-root group/row fade-in slide-in-from-bottom-1 relative mx-auto w-full max-w-(--thread-max-width) animate-in pt-2 duration-150",
        reasoningOnlyHidden && "hidden",
      )}
      data-role="assistant"
    >
      <ChapterMarkBadge messageId={messageId} className="absolute -left-5 top-3.5" />
      <RouteSwitchNotice />
      <div className="aui-assistant-message-content-group group relative">
        <div className="aui-assistant-message-content wrap-break-word space-y-2.5 px-2 text-foreground text-prose">
          {/* Publishes the per-tool line ranges for this message so a
              collapsed card can declare which transcript lines it holds.
              Read here because this component is inside the assistant-ui
              provider; the card is not, wherever it is used standalone.
              A command's output row may be drawn by a mod's hook. */}
          {namedRow && typeof namedRow.name === "string" ? (
            <ModNamedRowSite uuid={messageId} name={namedRow.name} text={namedText} data={namedRow.data} />
          ) : commandProps ? (
            <ModCommandOutputSite requestId={messageId} props={commandProps} drawEngine={messageBody} />
          ) : (
            messageBody()
          )}
          <MessageError />
        </div>
      </div>
      {/* The line keeps its height while the reply streams, empty until it ends. */}
      <MessageActionRow align="start" className="aui-assistant-message-footer px-1">
        {replyRunning ? null : (
          <>
            <MessageCopyButton />
            <ForkAfterReplyAction />
            <PinAction />
            <AskInSideChatAction />
            <RowClock />
            <RouteMemberLabel />
          </>
        )}
      </MessageActionRow>
    </MessagePrimitive.Root>
  );
};

