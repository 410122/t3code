import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createMemoizedThreadListNester,
  nestThreadListSection,
  threadListGroupsRowCount,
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

describe("nestThreadListSection on search results", () => {
  it("keeps a matching fork nested when its parent also matches", () => {
    expect(
      rowsOf([
        thread("fork-match", { forkOf: "parent-match" }),
        thread("other-match"),
        thread("parent-match"),
      ]),
    ).toEqual(["parent-match@0", "fork-match@1", "other-match@0"]);
  });

  it("lists a matching fork flat when its parent does not match", () => {
    expect(
      rowsOf([thread("other-match"), thread("fork-match", { forkOf: "parent-not-matched" })]),
    ).toEqual(["other-match@0", "fork-match@0"]);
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

describe("threadListGroupsRowCount", () => {
  const page = (threads: readonly NestableThread[], groupLimit: number) => {
    const rows = nestThreadListSection(threads);
    return rows
      .slice(0, threadListGroupsRowCount(rows, groupLimit))
      .map((row) => String(row.thread.id));
  };

  it("ends a page after whole groups, so a parent keeps its forks", () => {
    const threads = [
      thread("a"),
      thread("parent"),
      thread("fork", { forkOf: "parent" }),
      thread("fork-of-fork", { forkOf: "fork" }),
      thread("b"),
    ];
    expect(page(threads, 2)).toEqual(["a", "parent", "fork", "fork-of-fork"]);
    expect(page(threads, 3)).toEqual(["a", "parent", "fork", "fork-of-fork", "b"]);
    expect(page(threads, 10)).toHaveLength(5);
  });
});
