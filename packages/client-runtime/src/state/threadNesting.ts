import type { EnvironmentThreadShell } from "./models.ts";

/** Visual indentation stops here; deeper forks still list under their own parent. */
const THREAD_LIST_MAX_FORK_DEPTH = 3;

export type NestableThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage">;

/**
 * `time`: a group sits at its highest-ranked member's position.
 * `manual`: order keys place a group at its parent's position; a fork's key only orders siblings.
 */
export type ThreadListOrdering = "time" | "manual";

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
 * other thread is a root. Groups are placed per `ordering`; siblings keep their input order.
 */
export function nestThreadListSection<T extends NestableThread>(
  threads: readonly T[],
  options: { readonly ordering?: ThreadListOrdering } = {},
): ReadonlyArray<ThreadListRow<T>> {
  const manual = options.ordering === "manual";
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
    if (placedRoots.has(root) || (manual && root !== index)) continue;
    placedRoots.add(root);
    emit(root, 0);
  }
  return rows;
}

/** Reuses the last rows while the section's threads are reference-identical. */
export function createMemoizedThreadListNester<T extends NestableThread>(): (
  threads: readonly T[],
  ordering?: ThreadListOrdering,
) => ReadonlyArray<ThreadListRow<T>> {
  let lastInput: readonly T[] | null = null;
  let lastOrdering: ThreadListOrdering = "time";
  let lastOutput: ReadonlyArray<ThreadListRow<T>> = [];
  return (threads, ordering = "time") => {
    if (
      lastInput !== null &&
      lastOrdering === ordering &&
      lastInput.length === threads.length &&
      lastInput.every((thread, index) => thread === threads[index])
    ) {
      return lastOutput;
    }
    lastInput = threads;
    lastOrdering = ordering;
    lastOutput = nestThreadListSection(threads, { ordering });
    return lastOutput;
  };
}
