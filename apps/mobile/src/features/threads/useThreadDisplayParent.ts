import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  type DisplayParentMove,
  findThreadSection,
  moveThreadDisplayParent,
} from "@t3tools/client-runtime/state/thread-display-parent";
import {
  type createInboxReturnTracker,
  inboxActiveOrder,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  partitionThreadList,
  type ThreadListProjectFolders,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope, EnvironmentId, type ProjectId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useMemo } from "react";

import * as Dialog from "../../components/ui/Dialog";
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
import type { DisplayParentSource } from "./threadDisplayParent";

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
  /** Expands a collapsed thread, so one moved under it stays visible. */
  readonly expand: (threadKey: string) => void;
}) {
  const m = useMessages();
  const options = { reportFailure: false };
  const setDisplayParent = useAtomCommand(threadEnvironment.setDisplayParent, options);
  const reorderPin = useAtomCommand(threadEnvironment.reorderPin, options);
  const reorderActive = useAtomCommand(threadEnvironment.reorderActive, options);

  return useStableCallback(async (row: EnvironmentThreadShell, move: DisplayParentMove) => {
    const canOperate = (id: EnvironmentId) =>
      readEnvironmentScope(id, AuthOrchestrationOperateScope);
    const { environmentId } = row;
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
    const view = findThreadSection({
      thread: row,
      partition,
      projectFolders: list.projectFolders,
      activeOrder: workingShelfEnabled ? inboxActiveOrder(list.inbox.returnedAt) : undefined,
    });
    const thread = view?.rows.find(
      (candidate) => candidate.id === row.id && candidate.environmentId === environmentId,
    );
    if (view === null || thread === undefined) return;
    const result = await moveThreadDisplayParent({
      thread,
      move,
      view,
      threads: readThreads(),
      reorderableEnvironmentIds: new Set(
        appAtomRegistry.get(connectedEnvironmentIdsAtom).filter(canOperate),
      ),
      onStart: () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
      expand: list.expand,
      setDisplayParent,
      reorderPin,
      reorderActive,
    });
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = Cause.squash(result.cause);
    Dialog.alert(
      m(msg("Could not move thread")),
      (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
        m(msg("The thread could not be moved.")),
    );
  });
}
