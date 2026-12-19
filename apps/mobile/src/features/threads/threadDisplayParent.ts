import {
  type DisplayParentMove,
  threadNestingSections,
} from "@t3tools/client-runtime/state/thread-display-parent";
import type {
  ThreadListPartition,
  ThreadListProjectFolders,
} from "@t3tools/client-runtime/state/thread-list";
import {
  nestThreadListSection,
  resolveDisplayParentMoves,
} from "@t3tools/client-runtime/state/thread-nesting";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";

export interface DisplayParentSource {
  /** Environments whose server saves display parents. */
  readonly environmentIds: ReadonlySet<EnvironmentId>;
  /** Reads every loaded thread. A cycle can pass through one the list leaves out. */
  readonly readThreads: () => readonly EnvironmentThreadShell[];
}

const keyOf = (thread: EnvironmentThreadShell) => scopedThreadKey(thread.environmentId, thread.id);

/** The display parent items each listed thread's menu shows, as `displayParentMoveKey` keys. */
export function listDisplayParentMoves(input: {
  readonly partition: ThreadListPartition<EnvironmentThreadShell>;
  readonly projectFolders: ThreadListProjectFolders | null;
  readonly source: DisplayParentSource;
}): string[] {
  const { partition, source } = input;
  if (source.environmentIds.size === 0) return [];
  const keys: string[] = [];
  for (const { rows } of threadNestingSections(partition, input.projectFolders)) {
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
