import type { EnvironmentThreadShell } from "./models.ts";

/** Visual indentation stops here; deeper forks still list under their own parent. */
const THREAD_LIST_MAX_FORK_DEPTH = 3;

export type NestableThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage">;

export interface ThreadListRow<T> {
  readonly thread: T;
  readonly depth: number;
}

function forkParentKey(thread: NestableThread): string | null {
  const { lineage } = thread;
  if (lineage.relationshipToParent !== "fork" || lineage.parentThreadId === null) return null;
  return `${thread.environmentId}\u0000${lineage.parentThreadId}`;
}

/**
 * Orders one section's threads, already sorted by the section's rule, into rows with each fork
 * under its parent. A fork nests only when its parent (same environment) is in `threads`; any
 * other thread is a root. A group sits at its highest-ranked member's position, and siblings keep
 * their input order.
 */
export function nestThreadListSection<T extends NestableThread>(
  threads: readonly T[],
): ReadonlyArray<ThreadListRow<T>> {
  const indexByKey = new Map<string, number>();
  threads.forEach((thread, index) =>
    indexByKey.set(`${thread.environmentId}\u0000${thread.id}`, index),
  );
  const parentOf = threads.map((thread, index) => {
    const key = forkParentKey(thread);
    const parent = key === null ? undefined : indexByKey.get(key);
    return parent === undefined || parent === index ? -1 : parent;
  });

  // Resolve each thread's root; a lineage cycle is cut where the walk first revisits a thread.
  const rootOf = new Array<number>(threads.length).fill(-1);
  for (let start = 0; start < threads.length; start += 1) {
    const path: number[] = [];
    const onPath = new Set<number>();
    let current = start;
    while (rootOf[current] === -1 && parentOf[current] !== -1) {
      path.push(current);
      onPath.add(current);
      const parent = parentOf[current]!;
      if (onPath.has(parent)) {
        parentOf[current] = -1;
        break;
      }
      current = parent;
    }
    const root = rootOf[current] !== -1 ? rootOf[current]! : current;
    rootOf[current] = root;
    for (const index of path) rootOf[index] = root;
  }

  const children: number[][] = threads.map(() => []);
  for (let index = 0; index < threads.length; index += 1) {
    const parent = parentOf[index]!;
    if (parent !== -1) children[parent]!.push(index);
  }

  const rows: ThreadListRow<T>[] = [];
  const placedRoots = new Set<number>();
  const emit = (index: number, level: number) => {
    rows.push({ thread: threads[index]!, depth: Math.min(level, THREAD_LIST_MAX_FORK_DEPTH) });
    for (const child of children[index]!) emit(child, level + 1);
  };
  for (let index = 0; index < threads.length; index += 1) {
    const root = rootOf[index]!;
    if (placedRoots.has(root)) continue;
    placedRoots.add(root);
    emit(root, 0);
  }
  return rows;
}

/** How many of `rows` the first `groupLimit` groups span, so a page never splits a group. */
export function threadListGroupsRowCount(
  rows: ReadonlyArray<ThreadListRow<unknown>>,
  groupLimit: number,
): number {
  let groups = 0;
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index]!.depth === 0 && ++groups > groupLimit) return index;
  }
  return rows.length;
}

/** Reuses the last rows while the section's threads are reference-identical. */
export function createMemoizedThreadListNester<T extends NestableThread>(): (
  threads: readonly T[],
) => ReadonlyArray<ThreadListRow<T>> {
  let lastInput: readonly T[] | null = null;
  let lastOutput: ReadonlyArray<ThreadListRow<T>> = [];
  return (threads) => {
    if (
      lastInput !== null &&
      lastInput.length === threads.length &&
      lastInput.every((thread, index) => thread === threads[index])
    ) {
      return lastOutput;
    }
    lastInput = threads;
    lastOutput = nestThreadListSection(threads);
    return lastOutput;
  };
}
