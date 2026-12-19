import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { inboxActiveOrder } from "@t3tools/client-runtime/state/thread-inbox";
import {
  partitionThreadList,
  type ThreadListSection,
} from "@t3tools/client-runtime/state/thread-list";
import {
  type DisplayParentMoves,
  resolveDisplayParentMoves,
} from "@t3tools/client-runtime/state/thread-nesting";
import { planMoveToTopLevel } from "@t3tools/client-runtime/state/thread-order";
import type { ActiveOrder } from "@t3tools/client-runtime/state/thread-sort";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import {
  AuthOrchestrationOperateScope,
  effectiveDisplayParentId,
  type ScopedThreadRef,
  type ThreadDisplayParent,
  type ThreadId,
} from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readDelegatedUnderParent,
  readEnvironmentSupportsThreadDisplayParent,
  readThreadShell,
  readThreadShells,
  readVisibleThreadShells,
} from "./entities";
import { environmentSummaries } from "./presentation";
import { readEnvironmentScope } from "./session";
import { threadEnvironment } from "./threads";
import { useOrchestrationCommand } from "./use-orchestration-command";

/** The choice that lists `thread` under `parentId`, or at the top level. Null where that is its default. */
export function displayParentChoice(
  thread: Pick<EnvironmentThreadShell, "lineage">,
  parentId: ThreadId | null,
): ThreadDisplayParent | null {
  if (parentId === effectiveDisplayParentId({ lineage: thread.lineage })) return null;
  return parentId === null ? { type: "top-level" } : { type: "thread", threadId: parentId };
}

/** The thread list section that shows a thread. */
export interface ThreadSectionView {
  readonly section: ThreadListSection;
  /** The section's threads in list order, with the ones a collapsed thread hides. */
  readonly rows: readonly EnvironmentThreadShell[];
  readonly listed: readonly EnvironmentThreadShell[];
  readonly activeOrder?: ActiveOrder<EnvironmentThreadShell> | undefined;
}

type ReadSectionView = (thread: EnvironmentThreadShell) => ThreadSectionView | null;

let sidebarSectionView: ReadSectionView | null = null;

/** The mounted sidebar knows its filters and folders, so every thread menu reads its sections. */
export function registerSidebarSectionView(read: ReadSectionView): () => void {
  sidebarSectionView = read;
  return () => {
    if (sidebarSectionView === read) sidebarSectionView = null;
  };
}

/** The section of the unfiltered list, for a menu with no sidebar, or a thread it filters out. */
function unfilteredSectionView(thread: EnvironmentThreadShell): ThreadSectionView | null {
  const settings = getClientSettings();
  const workingShelfEnabled = settings.sidebarWorkingShelfEnabled && !settings.boringSidebarEnabled;
  const partition = partitionThreadList({
    threads: readVisibleThreadShells(),
    now: new Date().toISOString(),
    delegatedUnderParent: readDelegatedUnderParent(),
    workingShelfEnabled,
  });
  const sections = {
    pinned: partition.pinnedThreads,
    active: partition.activeThreads,
    working: partition.workingThreads,
    snoozed: partition.snoozedThreads,
    settled: partition.settledThreads,
  } satisfies Record<ThreadListSection, readonly EnvironmentThreadShell[]>;
  for (const section of ["pinned", "active", "working", "snoozed", "settled"] as const) {
    const rows = sections[section];
    if (rows.some((row) => row.id === thread.id && row.environmentId === thread.environmentId)) {
      return {
        section,
        rows,
        listed: partition.visibleThreads,
        activeOrder: workingShelfEnabled ? inboxActiveOrder() : undefined,
      };
    }
  }
  return null;
}

const NO_MOVES: DisplayParentMoves<EnvironmentThreadShell> = {
  toTopLevel: null,
  underForkOrigin: false,
};

function readMoves(thread: EnvironmentThreadShell) {
  const { displayParent, lineage } = thread;
  if (
    (displayParent == null && lineage.relationshipToParent !== "fork") ||
    !readEnvironmentSupportsThreadDisplayParent(thread.environmentId)
  ) {
    return { view: null, moves: NO_MOVES };
  }
  const view = sidebarSectionView?.(thread) ?? unfilteredSectionView(thread);
  return {
    view,
    moves:
      view === null
        ? NO_MOVES
        : resolveDisplayParentMoves({
            thread,
            section: view.rows,
            listed: view.listed,
            threads: readThreadShells(),
          }),
  };
}

/** The display parent items a thread's menu shows. */
export function readDisplayParentMoves(thread: EnvironmentThreadShell) {
  const { toTopLevel, underForkOrigin } = readMoves(thread).moves;
  return { toTopLevel: toTopLevel !== null, underForkOrigin };
}

export function useMoveThreadDisplayParent() {
  const m = useMessages();
  const options = { reportFailure: false };
  const setDisplayParent = useOrchestrationCommand(threadEnvironment.setDisplayParent, options);
  const reorderPin = useOrchestrationCommand(threadEnvironment.reorderPin, options);
  const reorderActive = useOrchestrationCommand(threadEnvironment.reorderActive, options);

  return async (threadRef: ScopedThreadRef, action: "move-top-level" | "move-fork-origin") => {
    const reportFailure = (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to move thread")),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
        }),
      );
    };
    // Read again: the list can change while the menu is open.
    const thread = readThreadShell(threadRef);
    if (thread === null) return;
    const { view, moves } = readMoves(thread);
    const { environmentId, threadId } = threadRef;
    if (action === "move-fork-origin") {
      if (!moves.underForkOrigin) return;
      reportFailure(
        await setDisplayParent({ environmentId, input: { threadId, displayParent: null } }),
      );
      return;
    }
    if (view === null || moves.toTopLevel === null) return;
    const threads = readThreadShells();
    const section = view.section === "pinned" ? "pinned" : "active";
    const assignments = planMoveToTopLevel({
      thread,
      below: moves.toTopLevel.below,
      section: view.section,
      rows: view.rows,
      threads,
      reorderableEnvironmentIds: new Set(
        appAtomRegistry
          .get(environmentSummaries.connectedEnvironmentIdsAtom)
          .filter((id) => readEnvironmentScope(id, AuthOrchestrationOperateScope)),
      ),
      activeOrder: view.activeOrder,
    });
    const threadKey = scopedThreadKey(threadRef);
    const refByKey = new Map(
      threads.map((row) => {
        const ref = scopeThreadRef(row.environmentId, row.id);
        return [scopedThreadKey(ref), ref] as const;
      }),
    );
    if (section === "pinned") {
      for (const { id } of assignments) ThreadUndo.invalidate("pin", id);
    }
    // Rarely, neighbors need new keys to make room. They keep their order, so these go first.
    const neighbors = await Promise.all(
      assignments.flatMap(({ id, orderKey }) => {
        const ref = id === threadKey ? undefined : refByKey.get(id);
        if (ref === undefined) return [];
        const reorder = section === "pinned" ? reorderPin : reorderActive;
        return [
          reorder({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId, orderKey },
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
  };
}
