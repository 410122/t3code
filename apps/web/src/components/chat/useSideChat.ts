import { useMessages, msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  CommandId,
  type ModelSelection,
  type RuntimeMode,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  makeUnconfirmedSideChatForks,
  sideChatHasStarted,
} from "@t3tools/client-runtime/unconfirmed-side-chat-fork";
import { useRef } from "react";

import { newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell, waitForThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

const unconfirmedForks = makeUnconfirmedSideChatForks(() => window.sessionStorage);

export type SideChatMessage = Pick<
  StartThreadTurnInput["message"],
  "text" | "attachments" | "context"
> & { readonly titleSeed: string };

type SideChatStartMessage = Omit<SideChatMessage, "titleSeed"> & { readonly titleSeed?: string };

/** What a new side chat starts with: a message it sends, or a prompt left unsent in its composer. */
type SideChatStart = { readonly message?: SideChatStartMessage; readonly draft?: string };

/**
 * Per-start overrides. A `title` replaces the default one and suppresses the title seed,
 * so the server keeps it; `focus: false` adds the tab without switching to it;
 * `reuseUnconfirmed: false` always forks anew instead of resending an unconfirmed fork.
 */
type SideChatStartOptions = {
  readonly title?: string;
  readonly modelSelection?: ModelSelection;
  readonly focus?: boolean;
  readonly reuseUnconfirmed?: boolean;
};

/**
 * Starts side chats from `threadRef`, or offers none when it is null. `open` and `openDraft` resolve
 * false when no side chat starts, so the caller can keep its text. `openMany` continues past
 * failures and focuses the first that started.
 */
export function useSideChat(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly readSettings: () => {
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | undefined;
  };
  readonly onError: (message: string) => void;
}) {
  const m = useMessages();
  const pendingRef = useRef(false);
  const forkSideChat = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const reportFailure = (
    failure: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
    fallback: string,
  ) => {
    if (isAtomCommandInterrupted(failure)) return;
    const error = squashAtomCommandFailure(failure);
    input.onError(thrownErrorMessage(error, m) ?? fallback);
  };
  const start = async (
    threadRef: ScopedThreadRef,
    content: SideChatStart,
    options: SideChatStartOptions = {},
  ): Promise<ThreadId | null> => {
    const { message, draft } = content;
    const settings = input.readSettings();
    const runtimeMode = settings.runtimeMode;
    const modelSelection = options.modelSelection ?? settings.modelSelection;
    const reused =
      (options.reuseUnconfirmed ?? true)
        ? unconfirmedForks.readReusable(threadRef, (targetThreadId) =>
            readThreadShell(scopeThreadRef(threadRef.environmentId, targetThreadId)),
          )
        : null;
    const { targetThreadId, commandId } = reused ?? {
      targetThreadId: newThreadId(),
      commandId: CommandId.make(randomUUID()),
    };
    // Stored before sending so a reload while the fork is in flight still resends it.
    unconfirmedForks.write(threadRef, { targetThreadId, commandId });
    const fork = await forkSideChat({
      environmentId: threadRef.environmentId,
      input: {
        commandId,
        sourceThreadId: threadRef.threadId,
        targetThreadId,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- stored on the server as the thread title, shared by every viewer
        title: options.title ?? "Side chat",
      },
    });
    const outcomeUnknown =
      fork._tag === "Failure" &&
      (isAtomCommandOutcomeUnknown(fork) || isAtomCommandInterrupted(fork));
    if (!outcomeUnknown) unconfirmedForks.write(threadRef, null);
    if (fork._tag === "Failure") {
      reportFailure(fork, m(msg("Could not start a side chat.")));
      return null;
    }
    // Drops the empty side chat a failed start leaves behind; one that got its message stays.
    const discard = () =>
      void deleteThread({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, onlyIfUnused: true },
      });
    const targetRef = scopeThreadRef(threadRef.environmentId, targetThreadId);
    if (!(await waitForThreadShell(targetRef))) {
      discard();
      // The resent fork's side chat was deleted since; start a new one instead.
      if (reused !== null)
        return start(threadRef, content, { ...options, reuseUnconfirmed: false });
      input.onError(m(msg("The side chat was created, but it did not reach this client.")));
      return null;
    }
    const sideChat = readThreadShell(targetRef);
    if (sideChat === null) {
      input.onError(m(msg("The side chat is no longer available.")));
      discard();
      return null;
    }
    // A reused side chat not yet loaded at the retry may turn out to have its own run.
    if (reused !== null && sideChatHasStarted(sideChat))
      return start(threadRef, content, { ...options, reuseUnconfirmed: false });
    if (runtimeMode !== sideChat.runtimeMode) {
      const mode = await setThreadRuntimeMode({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, runtimeMode, createdAt: new Date().toISOString() },
      });
      if (mode._tag === "Failure") {
        reportFailure(mode, m(msg("Could not set the side chat's permission mode.")));
        discard();
        return null;
      }
    }
    // Send before showing the tab: closing a tab whose side chat has no run deletes it.
    if (message) {
      const { titleSeed, ...content } = message;
      const sendTitleSeed = options.title === undefined && titleSeed !== undefined;
      const turn = await startThreadTurn({
        environmentId: threadRef.environmentId,
        input: {
          threadId: targetThreadId,
          message: { messageId: newMessageId(), role: "user", ...content },
          ...(modelSelection === undefined ? {} : { modelSelection }),
          ...(sendTitleSeed ? { titleSeed } : {}),
          runtimeMode,
          interactionMode: "default",
          createdAt: new Date().toISOString(),
          // The server confirms a resent command id from its receipt, so a lost reply cannot
          // restore a question it already accepted.
          resendUntilAnswered: true,
        },
      });
      if (turn._tag === "Failure") {
        reportFailure(turn, m(msg("Could not send the side chat message.")));
        discard();
        return null;
      }
    } else {
      const drafts = useComposerDraftStore.getState();
      if (modelSelection !== undefined) drafts.setModelSelection(targetRef, modelSelection);
      if (draft !== undefined) drafts.setPrompt(targetRef, draft);
    }
    useRightPanelStore.getState().openThread(threadRef, targetThreadId, options.focus ?? true);
    return targetThreadId;
  };
  const begin = async (content: SideChatStart) => {
    const { threadRef } = input;
    if (!threadRef || pendingRef.current) return false;
    pendingRef.current = true;
    return start(threadRef, content)
      .then((threadId) => threadId !== null)
      .finally(() => {
        pendingRef.current = false;
      });
  };
  const openMany = async (
    sideChats: ReadonlyArray<{
      readonly title: string;
      readonly message: Omit<SideChatMessage, "titleSeed">;
    }>,
    modelSelection?: ModelSelection,
  ): Promise<ThreadId[]> => {
    const { threadRef } = input;
    if (!threadRef) return [];
    if (pendingRef.current) {
      input.onError(m(msg("A side chat is still starting. Try again in a moment.")));
      return [];
    }
    pendingRef.current = true;
    const started: ThreadId[] = [];
    try {
      for (const { title, message } of sideChats) {
        // Each is a new fork: the unconfirmed-fork slot only resumes a single `/side` start.
        const threadId = await start(
          threadRef,
          { message },
          {
            title,
            focus: started.length === 0,
            reuseUnconfirmed: false,
            ...(modelSelection === undefined ? {} : { modelSelection }),
          },
        );
        if (threadId !== null) started.push(threadId);
      }
    } finally {
      pendingRef.current = false;
    }
    return started;
  };
  return {
    available: input.threadRef !== null,
    open: useStableCallback((message?: SideChatMessage) => begin(message ? { message } : {})),
    openMany: useStableCallback(openMany),
    openDraft: useStableCallback((draft: string) => {
      if (!input.threadRef || pendingRef.current) return false;
      void begin({ draft });
      return true;
    }),
  };
}
