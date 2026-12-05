import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createMemoizedThreadListNester,
  nestThreadListSection,
  type NestableThread,
} from "./threadNesting.ts";

const LOCAL = EnvironmentId.make("local");

function thread(
  id: string,
  options: {
    readonly forkOf?: string;
    readonly subagentOf?: string;
    readonly environmentId?: EnvironmentId;
  } = {},
): NestableThread {
  const parent = options.forkOf ?? options.subagentOf ?? null;
  return {
    environmentId: options.environmentId ?? LOCAL,
    id: ThreadId.make(id),
    lineage: {
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent:
        options.forkOf !== undefined
          ? "fork"
          : options.subagentOf !== undefined
            ? "subagent"
            : null,
      rootThreadId: ThreadId.make(parent ?? id),
    },
  };
}

const rowsOf = (threads: readonly NestableThread[]) =>
  nestThreadListSection(threads).map((row) => `${row.thread.id}@${row.depth}`);

describe("nestThreadListSection", () => {
  it("places a fork directly under its parent, one level deeper", () => {
    expect(
      rowsOf([thread("parent"), thread("other"), thread("fork", { forkOf: "parent" })]),
    ).toEqual(["parent@0", "fork@1", "other@0"]);
  });

  it("caps indentation at three levels while keeping each fork under its own parent", () => {
    expect(
      rowsOf([
        thread("a"),
        thread("b", { forkOf: "a" }),
        thread("c", { forkOf: "b" }),
        thread("d", { forkOf: "c" }),
        thread("e", { forkOf: "d" }),
        thread("d-sibling", { forkOf: "c" }),
      ]),
    ).toEqual(["a@0", "b@1", "c@2", "d@3", "e@3", "d-sibling@3"]);
  });

  it("places a group where its highest-ranked member sits and keeps sibling order", () => {
    // Input is the section's sort order: the fork is the most recently active thread.
    expect(
      rowsOf([
        thread("hot-fork", { forkOf: "stale-parent" }),
        thread("unrelated"),
        thread("cold-fork", { forkOf: "stale-parent" }),
        thread("stale-parent"),
      ]),
    ).toEqual(["stale-parent@0", "hot-fork@1", "cold-fork@1", "unrelated@0"]);
  });

  it("places a group at its parent's own position in a manually ordered section", () => {
    // Input is the section's order-key order; a fork's key only orders it among its siblings.
    expect(
      nestThreadListSection(
        [
          thread("late-fork", { forkOf: "parent" }),
          thread("first"),
          thread("early-fork", { forkOf: "parent" }),
          thread("parent"),
          thread("last"),
        ],
        { ordering: "manual" },
      ).map((row) => `${row.thread.id}@${row.depth}`),
    ).toEqual(["first@0", "parent@0", "late-fork@1", "early-fork@1", "last@0"]);
  });

  it("keeps a fork at the top level when its parent is not in the section", () => {
    expect(rowsOf([thread("fork", { forkOf: "settled-or-archived" }), thread("other")])).toEqual([
      "fork@0",
      "other@0",
    ]);
  });

  it("never nests across environments", () => {
    const remote = EnvironmentId.make("remote");
    expect(
      rowsOf([
        thread("parent"),
        thread("other"),
        thread("fork", { forkOf: "parent", environmentId: remote }),
      ]),
    ).toEqual(["parent@0", "other@0", "fork@0"]);
  });

  it("nests only forks", () => {
    expect(
      rowsOf([thread("parent"), thread("other"), thread("sub", { subagentOf: "parent" })]),
    ).toEqual(["parent@0", "other@0", "sub@0"]);
  });

  it("lists every thread even when lineage loops", () => {
    const rows = nestThreadListSection([
      thread("a", { forkOf: "b" }),
      thread("b", { forkOf: "a" }),
    ]);
    expect(rows.map((row) => row.thread.id).toSorted()).toEqual(["a", "b"]);
  });
});

describe("createMemoizedThreadListNester", () => {
  it("returns the same rows while the section's threads are unchanged", () => {
    const nest = createMemoizedThreadListNester();
    const parent = thread("parent");
    const fork = thread("fork", { forkOf: "parent" });
    const first = nest([parent, fork]);
    expect(nest([parent, fork])).toBe(first);
    expect(nest([parent, { ...fork }])).not.toBe(first);
  });
});
