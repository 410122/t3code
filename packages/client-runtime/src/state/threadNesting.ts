import { effectiveDisplayParentId } from "@t3tools/contracts";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "./threadStatus.ts";

/** Visual indentation stops here; deeper threads still list under their own display parent. */
export const THREAD_LIST_MAX_NESTING_DEPTH = 3;

export type NestableThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "lineage" | "group" | "displayParent"
>;

/**
 * `time`: a group sits at its highest-ranked member's position.
 * `manual`: order keys place a group at its top-level thread's position; a nested thread's key only orders siblings.
 */
export type ThreadListOrdering = "time" | "manual";

export interface ThreadListRow<T> {
  readonly thread: T;
  readonly depth: number;
  /** Whether threads nest under this one in the same section, so it gets a chevron. */
  readonly hasNested: boolean;
  readonly expanded: boolean;
  /**
   * An ancestor of the revealed thread. Collapsing it must also drop the reveal, or the
   * reveal re-expands the group and the chevron click shows no change.
   */
  readonly revealing: boolean;
  /** Every descendant a collapsed parent hides; empty while expanded. */
  readonly hiddenNested: readonly T[];
}

export interface ThreadListNestingOptions {
  readonly ordering?: ThreadListOrdering;
  /** Scoped thread keys of parents the user collapsed; groups are expanded by default. */
  readonly collapsedParentKeys?: readonly string[];
  /**
   * Scoped key of the open thread. Its collapsed ancestors render expanded so it stays visible;
   * the stored collapsed keys are left alone, so the group collapses again once it is left.
   */
  readonly revealThreadKey?: string | null;
}

const NO_NESTED: readonly never[] = [];

const threadKeyOf = (thread: NestableThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The scoped key of the thread that `thread` asks to list under, listed or not. */
export function displayParentKey(thread: NestableThread): string | null {
  const parentId = effectiveDisplayParentId(thread);
  return parentId === null ? null : scopedThreadKey(scopeThreadRef(thread.environmentId, parentId));
}

/** Adds or removes a parent's key in a stored collapsed list; the same list when unchanged. */
export function toggleCollapsedKey(
  keys: readonly string[],
  key: string,
  collapsed: boolean,
): readonly string[] {
  if (keys.includes(key) === collapsed) return keys;
  return collapsed ? [...keys, key] : keys.filter((entry) => entry !== key);
}

/**
 * Orders one section's threads, already sorted by the section's rule, into rows with each thread
 * under its display parent. A thread nests only when that parent (same environment, same thread group) is in
 * `threads`, so a thread group's rows stay together; any other thread is a root. Groups are placed per `ordering`; siblings keep their input order.
 */
export function nestThreadListSection<T extends NestableThread>(
  threads: readonly T[],
  options: ThreadListNestingOptions = {},
): ReadonlyArray<ThreadListRow<T>> {
  const manual = options.ordering === "manual";
  const collapsed = new Set(options.collapsedParentKeys);
  const revealing = new Set<string>();
  const indexByKey = new Map<string, number>();
  threads.forEach((thread, index) => indexByKey.set(threadKeyOf(thread), index));
  const parentOf = threads.map((thread, index) => {
    const key = displayParentKey(thread);
    const parent = key === null ? undefined : indexByKey.get(key);
    if (parent === undefined || parent === index) return -1;
    return threads[parent]!.group?.id === thread.group?.id ? parent : -1;
  });

  // Resolve each thread's root; a cycle is cut where the walk first revisits a thread.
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

  const revealIndex =
    options.revealThreadKey == null
      ? -1
      : threads.findIndex((thread) => threadKeyOf(thread) === options.revealThreadKey);
  if (revealIndex !== -1) {
    for (let ancestor = parentOf[revealIndex]!; ancestor !== -1; ancestor = parentOf[ancestor]!) {
      const ancestorKey = threadKeyOf(threads[ancestor]!);
      collapsed.delete(ancestorKey);
      revealing.add(ancestorKey);
    }
  }

  const rows: ThreadListRow<T>[] = [];
  const placedRoots = new Set<number>();
  const collectDescendants = (index: number, into: T[]) => {
    for (const child of children[index]!) {
      into.push(threads[child]!);
      collectDescendants(child, into);
    }
    return into;
  };
  const emit = (index: number, level: number) => {
    const thread = threads[index]!;
    const hasNested = children[index]!.length > 0;
    const key = threadKeyOf(thread);
    const expanded = !hasNested || !collapsed.has(key);
    rows.push({
      thread,
      depth: Math.min(level, THREAD_LIST_MAX_NESTING_DEPTH),
      hasNested,
      expanded,
      revealing: revealing.has(key),
      hiddenNested: expanded ? NO_NESTED : collectDescendants(index, []),
    });
    if (expanded) for (const child of children[index]!) emit(child, level + 1);
  };
  for (let index = 0; index < threads.length; index += 1) {
    const root = rootOf[index]!;
    if (placedRoots.has(root) || (manual && root !== index)) continue;
    placedRoots.add(root);
    emit(root, 0);
  }
  return rows;
}

export type HiddenNestedStatus = "approval" | "input" | "working" | "unread";

const HIDDEN_NESTED_STATUS_RANK: ReadonlyArray<HiddenNestedStatus> = [
  "approval",
  "input",
  "working",
  "unread",
];

/**
 * The most urgent status among the nested threads a collapsed one hides, so one waiting on the user is
 * never invisible: needs approval or input > working > unread completion.
 */
export function resolveHiddenNestedStatus(
  nested: ReadonlyArray<ThreadListRowStatusInput>,
): HiddenNestedStatus | null {
  let best: number = HIDDEN_NESTED_STATUS_RANK.length;
  for (const thread of nested) {
    const status = resolveThreadListRowStatus(thread);
    const summary: HiddenNestedStatus | null =
      status === "approval" || status === "input"
        ? status
        : status === "working" || status === "preparing"
          ? "working"
          : status === "ready" && hasUnseenCompletion(thread)
            ? "unread"
            : null;
    if (summary !== null) best = Math.min(best, HIDDEN_NESTED_STATUS_RANK.indexOf(summary));
  }
  return HIDDEN_NESTED_STATUS_RANK[best] ?? null;
}

/**
 * A manually ordered section's group roots only, so moves reorder whole groups by the top-level
 * thread's key and a nested thread never takes a slot of its own.
 */
export function threadListGroupRoots<T extends NestableThread>(threads: readonly T[]): T[] {
  return nestThreadListSection(threads, { ordering: "manual" }).flatMap((row) =>
    row.depth === 0 ? [row.thread] : [],
  );
}

export interface DisplayParentMoves<T> {
  /**
   * Set only on an indented thread: "Move to top level" saves `{ type: "top-level" }` and lists
   * the thread after `below`, the top-level thread whose family it leaves.
   */
  readonly toTopLevel: { readonly below: T } | null;
  /** "Move back under fork origin" clears the saved choice. */
  readonly underForkOrigin: boolean;
}

/**
 * The display parent moves a thread's menu offers. The caller first checks that the thread's
 * server advertises `threadDisplayParent`.
 */
export function resolveDisplayParentMoves<T extends NestableThread>(input: {
  readonly thread: T;
  /** The section that lists the thread, in list order, with the rows a collapsed parent hides. */
  readonly section: readonly T[];
  /** Every thread the list shows, in any section. */
  readonly listed: readonly T[];
  /** Every loaded thread. A cycle can pass through one this list leaves out. */
  readonly threads: readonly T[];
}): DisplayParentMoves<T> {
  const key = threadKeyOf(input.thread);
  let root: T | null = null;
  let toTopLevel: { readonly below: T } | null = null;
  for (const row of nestThreadListSection(input.section)) {
    if (row.depth === 0) root = row.thread;
    if (threadKeyOf(row.thread) !== key) continue;
    if (row.depth > 0 && root !== null) toTopLevel = { below: root };
    break;
  }
  return { toTopLevel, underForkOrigin: canReturnToForkOrigin(input) };
}

function canReturnToForkOrigin<T extends NestableThread>(input: {
  readonly thread: T;
  readonly listed: readonly T[];
  readonly threads: readonly T[];
}): boolean {
  const { thread } = input;
  if (thread.displayParent == null) return false;
  const originKey = displayParentKey({ ...thread, displayParent: null });
  if (originKey === null || originKey === displayParentKey(thread)) return false;
  if (!input.listed.some((candidate) => threadKeyOf(candidate) === originKey)) return false;
  const byKey = new Map(input.threads.map((candidate) => [threadKeyOf(candidate), candidate]));
  return !nestsBelow(byKey, originKey, threadKeyOf(thread));
}

/** The scoped keys of the threads in `section` that `thread` lists under, nearest first. */
export function displayParentAncestors(
  thread: NestableThread,
  section: readonly NestableThread[],
): readonly string[] {
  const byKey = new Map(section.map((candidate) => [threadKeyOf(candidate), candidate]));
  const ancestors: string[] = [];
  let key = displayParentKey(thread);
  while (key !== null && !ancestors.includes(key)) {
    const parent = byKey.get(key);
    if (parent === undefined || parent.group?.id !== thread.group?.id) break;
    ancestors.push(key);
    key = displayParentKey(parent);
  }
  return ancestors;
}

/**
 * Whether `key` is `ancestorKey` or has it above it, so saving the first as the display parent of
 * the second would form a cycle. Sections do not matter here.
 */
export function nestsBelow(
  threadsByKey: ReadonlyMap<string, NestableThread>,
  key: string,
  ancestorKey: string,
): boolean {
  const seen = new Set<string>();
  let current: string | null = key;
  while (current !== null && !seen.has(current)) {
    if (current === ancestorKey) return true;
    seen.add(current);
    const thread = threadsByKey.get(current);
    current = thread === undefined ? null : displayParentKey(thread);
  }
  return false;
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

/** Reuses the last rows while the section's threads and nesting options are unchanged. */
export function createMemoizedThreadListNester<T extends NestableThread>(): (
  threads: readonly T[],
  options?: ThreadListNestingOptions,
) => ReadonlyArray<ThreadListRow<T>> {
  let lastInput: readonly T[] | null = null;
  let lastOrdering: ThreadListOrdering | undefined;
  let lastCollapsed: readonly string[] | undefined;
  let lastReveal: string | null | undefined;
  let lastOutput: ReadonlyArray<ThreadListRow<T>> = [];
  return (threads, options = {}) => {
    if (
      lastInput !== null &&
      lastOrdering === options.ordering &&
      lastCollapsed === options.collapsedParentKeys &&
      lastReveal === options.revealThreadKey &&
      lastInput.length === threads.length &&
      lastInput.every((thread, index) => thread === threads[index])
    ) {
      return lastOutput;
    }
    lastInput = threads;
    lastOrdering = options.ordering;
    lastCollapsed = options.collapsedParentKeys;
    lastReveal = options.revealThreadKey;
    lastOutput = nestThreadListSection(threads, options);
    return lastOutput;
  };
}
