import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { inboxActiveOrder } from "@t3tools/client-runtime/state/thread-inbox";
import {
  type DisplayParentMove,
  findThreadSection,
  moveThreadDisplayParent,
  offeredDisplayParentMoves,
  type ThreadSectionView,
} from "@t3tools/client-runtime/state/thread-display-parent";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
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
import { useUiStateStore } from "../uiStateStore";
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
  return findThreadSection({
    thread,
    partition,
    projectFolders: null,
    activeOrder: workingShelfEnabled ? inboxActiveOrder() : undefined,
  });
}

/** Null where no list shows the thread, or where it cannot have a display parent move. */
function readSection(thread: EnvironmentThreadShell): ThreadSectionView | null {
  const { displayParent, lineage } = thread;
  if (
    (displayParent == null && lineage.relationshipToParent !== "fork") ||
    !readEnvironmentSupportsThreadDisplayParent(thread.environmentId)
  ) {
    return null;
  }
  return sidebarSectionView?.(thread) ?? unfilteredSectionView(thread);
}

/** The display parent items a thread's menu shows. */
export const readDisplayParentMoves = (thread: EnvironmentThreadShell) =>
  offeredDisplayParentMoves(thread, readSection(thread), readThreadShells());

export function useMoveThreadDisplayParent() {
  const m = useMessages();
  const options = { reportFailure: false };
  const setDisplayParent = useOrchestrationCommand(threadEnvironment.setDisplayParent, options);
  const reorderPin = useOrchestrationCommand(threadEnvironment.reorderPin, options);
  const reorderActive = useOrchestrationCommand(threadEnvironment.reorderActive, options);
  const setNestedCollapsed = useUiStateStore((store) => store.setNestedCollapsed);

  return async (threadRef: ScopedThreadRef, move: DisplayParentMove) => {
    // Read again: the list can change while the menu is open.
    const thread = readThreadShell(threadRef);
    const view = thread === null ? null : readSection(thread);
    if (thread === null || view === null) return;
    const result = await moveThreadDisplayParent({
      thread,
      move,
      view,
      threads: readThreadShells(),
      reorderableEnvironmentIds: new Set(
        appAtomRegistry
          .get(environmentSummaries.connectedEnvironmentIdsAtom)
          .filter((id) => readEnvironmentScope(id, AuthOrchestrationOperateScope)),
      ),
      expand: (key) => setNestedCollapsed(key, false),
      setDisplayParent,
      reorderPin,
      reorderActive,
    });
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Failed to move thread")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  };
}
