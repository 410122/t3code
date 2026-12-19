import type {
  ThreadListPartition,
  ThreadListProjectFolders,
  ThreadListSection,
} from "@t3tools/client-runtime/state/thread-list";
import {
  nestThreadListSection,
  resolveDisplayParentMoves,
} from "@t3tools/client-runtime/state/thread-nesting";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";

export type DisplayParentMove = "move-top-level" | "move-fork-origin";

export interface DisplayParentSource {
  /** Environments whose server saves display parents. */
  readonly environmentIds: ReadonlySet<EnvironmentId>;
  /** Reads every loaded thread. A cycle can pass through one the list leaves out. */
  readonly readThreads: () => readonly EnvironmentThreadShell[];
}

interface SectionView {
  readonly section: ThreadListSection;
  readonly rows: readonly EnvironmentThreadShell[];
}

const keyOf = (thread: EnvironmentThreadShell) => scopedThreadKey(thread.environmentId, thread.id);

/** The lists threads nest in. A project folder nests only its own threads. */
export function displayParentSections(
  partition: ThreadListPartition<EnvironmentThreadShell>,
  projectFolders: ThreadListProjectFolders | null,
): readonly SectionView[] {
  const folderRows = projectFolders?.groups.map(({ memberProjectRefs }) =>
    partition.activeThreads.filter((thread) =>
      memberProjectRefs.some(
        (ref) => ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
      ),
    ),
  );
  return [
    { section: "pinned", rows: partition.pinnedThreads },
    ...(folderRows ?? [partition.activeThreads]).map((rows) => ({
      section: "active" as const,
      rows,
    })),
    { section: "working", rows: partition.workingThreads },
    { section: "snoozed", rows: partition.snoozedThreads },
    { section: "settled", rows: partition.settledThreads },
  ];
}

/** The display parent items each listed thread's menu shows, as `displayParentMoveKey` keys. */
export function listDisplayParentMoves(input: {
  readonly partition: ThreadListPartition<EnvironmentThreadShell>;
  readonly projectFolders: ThreadListProjectFolders | null;
  readonly source: DisplayParentSource;
}): string[] {
  const { partition, source } = input;
  if (source.environmentIds.size === 0) return [];
  const keys: string[] = [];
  for (const { rows } of displayParentSections(partition, input.projectFolders)) {
    // One pass per section: asking the shared resolver per thread would nest the section each time.
    for (const { thread, depth } of nestThreadListSection(rows)) {
      if (!source.environmentIds.has(thread.environmentId)) continue;
      if (depth > 0) keys.push(displayParentMoveKey(thread, "move-top-level"));
      if (
        thread.displayParent != null &&
        thread.lineage.relationshipToParent === "fork" &&
        resolveDisplayParentMoves({
          thread,
          section: [],
          listed: partition.visibleThreads,
          threads: source.readThreads(),
        }).underForkOrigin
      ) {
        keys.push(displayParentMoveKey(thread, "move-fork-origin"));
      }
    }
  }
  return keys;
}

export function displayParentMoveKey(thread: EnvironmentThreadShell, move: DisplayParentMove) {
  return `${move}:${keyOf(thread)}`;
}
