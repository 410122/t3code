import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  type createInboxReturnTracker,
  inboxActiveOrder,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  partitionThreadList,
  type ThreadListProjectFolders,
} from "@t3tools/client-runtime/state/thread-list";
import { resolveDisplayParentMoves } from "@t3tools/client-runtime/state/thread-nesting";
import { planMoveToTopLevel } from "@t3tools/client-runtime/state/thread-order";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { AuthOrchestrationOperateScope, EnvironmentId, type ProjectId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useMemo } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useStableCallback } from "../../lib/useStableCallback";
import { appAtomRegistry } from "../../state/atom-registry";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { getPendingThreadOrder, threadDropBusyAtom } from "../../state/thread-order";
import {
  environmentThreadShells,
  showLatestThreadRows,
  steadyShellsHoldingAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { queuedThreadKeysAtom } from "../../state/use-thread-outbox";
import {
  type DisplayParentMove,
  displayParentSections,
  type DisplayParentSource,
} from "./threadDisplayParent";

// Not subscribed: threads a list leaves out change often and matter only to the cycle check, which
// a move repeats.
const readThreads = () => appAtomRegistry.get(environmentThreadShells.threadShellsAtom);

export function useDisplayParentSource(): DisplayParentSource {
  // A string, so other config changes do not rebuild the list.
  const ids = useAtomValue(environmentServerConfigsAtom, (configs) =>
    [...configs]
      .flatMap(([id, config]) =>
        config.environment.capabilities.threadDisplayParent === true ? [id] : [],
      )
      .sort()
      .join("\n"),
  );
  return useMemo(
    () => ({
      environmentIds: new Set(
        ids.length === 0 ? [] : ids.split("\n").map((id) => EnvironmentId.make(id)),
      ),
      readThreads,
    }),
    [ids],
  );
}

/** Runs a row's display parent item against the filters and folders of the list that shows it. */
export function useMoveThreadDisplayParent(list: {
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?:
    | ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly projectId: ProjectId }>
    | null
    | undefined;
  readonly workingShelfEnabled: boolean;
  readonly projectFolders: ThreadListProjectFolders | null;
  readonly inbox: ReturnType<ReturnType<typeof createInboxReturnTracker>["observe"]>;
}) {
  const m = useMessages();
  const options = { reportFailure: false };
  const setDisplayParent = useAtomCommand(threadEnvironment.setDisplayParent, options);
  const reorderPin = useAtomCommand(threadEnvironment.reorderPin, options);
  const reorderActive = useAtomCommand(threadEnvironment.reorderActive, options);

  return useStableCallback(async (row: EnvironmentThreadShell, move: DisplayParentMove) => {
    const reportFailure = (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = Cause.squash(result.cause);
      Dialog.alert(
        m(msg("Could not move thread")),
        (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
          m(msg("The thread could not be moved.")),
      );
    };
    const canOperate = (id: EnvironmentId) =>
      readEnvironmentScope(id, AuthOrchestrationOperateScope);
    const { environmentId, id: threadId } = row;
    if (!canOperate(environmentId)) {
      Dialog.alert(
        m(msg("Could not move thread")),
        m(msg("This connection cannot change threads.")),
      );
      return;
    }
    if (getPendingThreadOrder() !== null || appAtomRegistry.get(threadDropBusyAtom)) return;
    if (appAtomRegistry.get(steadyShellsHoldingAtom)) showLatestThreadRows();
    // Plan from the live rows: the list can change while the menu is open.
    const workingShelfEnabled = list.workingShelfEnabled && list.projectFolders === null;
    const partition = partitionThreadList({
      threads: appAtomRegistry.get(environmentThreadShells.liveNavigationThreadShellsAtom),
      now: new Date().toISOString(),
      environmentId: list.environmentId,
      scopedProjectKeys: list.projectRefs
        ? new Set(list.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
        : null,
      queuedThreadKeys: appAtomRegistry.get(queuedThreadKeysAtom),
      workingShelfEnabled,
      isWorking: list.inbox.isWorking,
      inboxReturnAt: list.inbox.returnedAt,
    });
    const isRow = (thread: EnvironmentThreadShell) =>
      thread.id === threadId && thread.environmentId === environmentId;
    const view = displayParentSections(partition, list.projectFolders).find(({ rows }) =>
      rows.some(isRow),
    );
    const thread = view?.rows.find(isRow);
    if (view === undefined || thread === undefined) return;
    const threads = readThreads();
    const moves = resolveDisplayParentMoves({
      thread,
      section: view.rows,
      listed: partition.visibleThreads,
      threads,
    });
    if (move === "move-fork-origin") {
      if (!moves.underForkOrigin) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      reportFailure(
        await setDisplayParent({ environmentId, input: { threadId, displayParent: null } }),
      );
      return;
    }
    if (moves.toTopLevel === null) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const section = view.section === "pinned" ? "pinned" : "active";
    const assignments = planMoveToTopLevel({
      thread,
      below: moves.toTopLevel.below,
      section: view.section,
      rows: view.rows,
      threads,
      reorderableEnvironmentIds: new Set(
        appAtomRegistry.get(connectedEnvironmentIdsAtom).filter(canOperate),
      ),
      activeOrder: workingShelfEnabled ? inboxActiveOrder(list.inbox.returnedAt) : undefined,
    });
    const threadKey = scopedThreadKey(environmentId, threadId);
    const threadByKey = new Map(
      threads.map((shell) => [scopedThreadKey(shell.environmentId, shell.id), shell]),
    );
    if (section === "pinned") {
      for (const { id } of assignments) ThreadUndo.invalidate("pin", id);
    }
    // Rarely, neighbors need new keys to make room. They keep their order, so these go first.
    const reorder = section === "pinned" ? reorderPin : reorderActive;
    const neighbors = await Promise.all(
      assignments.flatMap(({ id, orderKey }) => {
        const neighbor = id === threadKey ? undefined : threadByKey.get(id);
        if (neighbor === undefined) return [];
        return [
          reorder({
            environmentId: neighbor.environmentId,
            input: { threadId: neighbor.id, orderKey },
          }),
        ];
      }),
    );
    const refused = neighbors.find((result) => result._tag === "Failure");
    if (refused !== undefined) {
      reportFailure(refused);
      return;
    }
    const orderKey = assignments.find(({ id }) => id === threadKey)?.orderKey;
    reportFailure(
      await setDisplayParent({
        environmentId,
        input: {
          threadId,
          displayParent: { type: "top-level" },
          ...(orderKey === undefined
            ? {}
            : { place: { section, orderKey, previous: thread.displayParent ?? null } }),
        },
      }),
    );
  });
}
