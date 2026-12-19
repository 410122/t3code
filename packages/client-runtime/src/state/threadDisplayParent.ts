import type { EnvironmentId, ThreadDisplayParent } from "@t3tools/contracts";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type {
  ReorderActiveThreadInput,
  ReorderPinnedThreadInput,
  SetThreadDisplayParentInput,
} from "../operations/commands.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { AtomCommandResult } from "./runtime.ts";
import type {
  ThreadListPartition,
  ThreadListProjectFolders,
  ThreadListSection,
} from "./threadList.ts";
import { displayParentAncestors, resolveDisplayParentMoves } from "./threadNesting.ts";
import { planMoveToTopLevel } from "./threadOrder.ts";
import type { ActiveOrder } from "./threadSort.ts";
import * as ThreadUndo from "./threadUndo.ts";

/** The display parent items of a thread's menu. The values are also the menu item ids. */
export type DisplayParentMove = "move-top-level" | "move-fork-origin";

/** One list that threads nest in. */
export interface ThreadNestingSection {
  readonly section: ThreadListSection;
  /** The section's threads in list order, with the ones a collapsed thread hides. */
  readonly rows: readonly EnvironmentThreadShell[];
}

/** The section that lists a thread, as its client shows it. */
export interface ThreadSectionView extends ThreadNestingSection {
  /** Every thread the list shows, in any section. */
  readonly listed: readonly EnvironmentThreadShell[];
  readonly activeOrder?: ActiveOrder<EnvironmentThreadShell> | undefined;
}

/** The lists threads nest in. A project folder nests only its own threads. */
export function threadNestingSections(
  partition: ThreadListPartition<EnvironmentThreadShell>,
  projectFolders: ThreadListProjectFolders | null,
): readonly ThreadNestingSection[] {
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

export function findThreadSection(input: {
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "id">;
  readonly partition: ThreadListPartition<EnvironmentThreadShell>;
  readonly projectFolders: ThreadListProjectFolders | null;
  readonly activeOrder: ActiveOrder<EnvironmentThreadShell> | undefined;
}): ThreadSectionView | null {
  const { thread, partition } = input;
  const found = threadNestingSections(partition, input.projectFolders).find(({ rows }) =>
    rows.some((row) => row.id === thread.id && row.environmentId === thread.environmentId),
  );
  return found === undefined
    ? null
    : { ...found, listed: partition.visibleThreads, activeOrder: input.activeOrder };
}

/** The display parent items a thread's menu shows. Null `view` means no section lists it. */
export function offeredDisplayParentMoves(
  thread: EnvironmentThreadShell,
  view: ThreadSectionView | null,
  threads: readonly EnvironmentThreadShell[],
) {
  if (view === null) return { toTopLevel: false, underForkOrigin: false };
  const moves = resolveDisplayParentMoves({
    thread,
    section: view.rows,
    listed: view.listed,
    threads,
  });
  return { toTopLevel: moves.toTopLevel !== null, underForkOrigin: moves.underForkOrigin };
}

type Send<Input> = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<unknown, unknown>>;

/**
 * Runs a display parent item. Returns the first failure or the last result, or null when the move
 * no longer applies: the list can change while the menu is open.
 */
export async function moveThreadDisplayParent(input: {
  readonly thread: EnvironmentThreadShell;
  readonly move: DisplayParentMove;
  readonly view: ThreadSectionView;
  /** Every loaded thread. */
  readonly threads: readonly EnvironmentThreadShell[];
  readonly reorderableEnvironmentIds: ReadonlySet<EnvironmentId>;
  /** Runs once the move is known to apply, before anything is saved. */
  readonly onStart?: () => void;
  /** Expands a thread that the moved one will list under, so the moved one stays visible. */
  readonly expand: (threadKey: string) => void;
  readonly setDisplayParent: Send<SetThreadDisplayParentInput>;
  readonly reorderPin: Send<ReorderPinnedThreadInput>;
  readonly reorderActive: Send<ReorderActiveThreadInput>;
}): Promise<AtomCommandResult<unknown, unknown> | null> {
  const { thread, view, threads } = input;
  const { toTopLevel, underForkOrigin } = resolveDisplayParentMoves({
    thread,
    section: view.rows,
    listed: view.listed,
    threads,
  });
  const save = (
    displayParent: ThreadDisplayParent | null,
    place?: SetThreadDisplayParentInput["place"],
  ) =>
    input.setDisplayParent({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, displayParent, ...(place === undefined ? {} : { place }) },
    });

  if (input.move === "move-fork-origin") {
    if (!underForkOrigin) return null;
    input.onStart?.();
    displayParentAncestors({ ...thread, displayParent: null }, view.rows).forEach(input.expand);
    return save(null);
  }

  if (toTopLevel === null) return null;
  input.onStart?.();
  const assignments = planMoveToTopLevel({
    thread,
    below: toTopLevel.below,
    section: view.section,
    rows: view.rows,
    threads,
    reorderableEnvironmentIds: input.reorderableEnvironmentIds,
    activeOrder: view.activeOrder,
  });
  const section = view.section === "pinned" ? "pinned" : "active";
  if (section === "pinned") for (const { id } of assignments) ThreadUndo.invalidate("pin", id);
  const keyOf = (row: EnvironmentThreadShell) =>
    scopedThreadKey(scopeThreadRef(row.environmentId, row.id));
  const rowByKey = new Map(threads.map((row) => [keyOf(row), row]));
  const ownKey = keyOf(thread);
  const reorder = section === "pinned" ? input.reorderPin : input.reorderActive;
  // Rarely, neighbors need new keys to make room. They keep their order, so these go first.
  const neighbors = await Promise.all(
    assignments.flatMap(({ id, orderKey }) => {
      const row = id === ownKey ? undefined : rowByKey.get(id);
      return row === undefined
        ? []
        : [reorder({ environmentId: row.environmentId, input: { threadId: row.id, orderKey } })];
    }),
  );
  const refused = neighbors.find((result) => result._tag === "Failure");
  if (refused !== undefined) return refused;
  const orderKey = assignments.find(({ id }) => id === ownKey)?.orderKey;
  return save(
    { type: "top-level" },
    orderKey === undefined
      ? undefined
      : { section, orderKey, previous: thread.displayParent ?? null },
  );
}
