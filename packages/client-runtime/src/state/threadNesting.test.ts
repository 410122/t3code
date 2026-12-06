import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createMemoizedThreadListNester,
  nestThreadListSection,
  resolveHiddenForksStatus,
  threadListGroupsRowCount,
  toggleCollapsedKey,
  type NestableThread,
} from "./threadNesting.ts";
import type { ThreadListRowStatusInput } from "./threadStatus.ts";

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

describe("collapsing forks", () => {
  const key = (id: string) => `${LOCAL}:${id}`;
  const visibleRows = (threads: readonly NestableThread[], collapsed: readonly string[]) =>
    nestThreadListSection(threads, { collapsedParentKeys: collapsed }).map(
      (row) =>
        `${row.thread.id}@${row.depth}` +
        (row.hasForks ? (row.expanded ? " v" : ` > +${row.hiddenForks.length}`) : ""),
    );

  it("shows a chevron only on threads with forks in the section", () => {
    expect(
      visibleRows(
        [
          thread("parent"),
          thread("fork", { forkOf: "parent" }),
          thread("other"),
          thread("orphan", { forkOf: "elsewhere" }),
        ],
        [],
      ),
    ).toEqual(["parent@0 v", "fork@1", "other@0", "orphan@0"]);
  });

  it("hides every descendant of a collapsed parent and counts them", () => {
    expect(
      visibleRows(
        [
          thread("parent"),
          thread("fork", { forkOf: "parent" }),
          thread("fork-of-fork", { forkOf: "fork" }),
          thread("sibling", { forkOf: "parent" }),
          thread("other"),
        ],
        [key("parent")],
      ),
    ).toEqual(["parent@0 > +3", "other@0"]);
  });

  it("collapses a nested parent without hiding its own parent's other forks", () => {
    expect(
      visibleRows(
        [
          thread("parent"),
          thread("fork", { forkOf: "parent" }),
          thread("fork-of-fork", { forkOf: "fork" }),
          thread("sibling", { forkOf: "parent" }),
        ],
        [key("fork")],
      ),
    ).toEqual(["parent@0 v", "fork@1 > +1", "sibling@1"]);
  });

  it("collapses a group placed at its parent's position in a manually ordered section", () => {
    expect(
      nestThreadListSection(
        [thread("fork", { forkOf: "parent" }), thread("first"), thread("parent")],
        { ordering: "manual", collapsedParentKeys: [key("parent")] },
      ).map((row) => `${row.thread.id}@${row.depth}${row.expanded ? "" : " >"}`),
    ).toEqual(["first@0", "parent@0 >"]);
  });

  it("expands every collapsed ancestor of the revealed thread, and only those", () => {
    const threads = [
      thread("parent"),
      thread("fork", { forkOf: "parent" }),
      thread("fork-of-fork", { forkOf: "fork" }),
      thread("sibling", { forkOf: "parent" }),
      thread("sibling-fork", { forkOf: "sibling" }),
    ];
    const collapsed = [key("parent"), key("fork"), key("sibling")];
    const reveal = (revealThreadKey: string | null) =>
      nestThreadListSection(threads, { collapsedParentKeys: collapsed, revealThreadKey }).map(
        (row) => `${row.thread.id}@${row.depth}${row.expanded ? "" : " >"}`,
      );
    expect(reveal(key("fork-of-fork"))).toEqual([
      "parent@0",
      "fork@1",
      "fork-of-fork@2",
      "sibling@1 >",
    ]);
    expect(reveal(null)).toEqual(["parent@0 >"]);
  });

  it("marks every ancestor of the revealed thread, collapsed or not", () => {
    const rows = nestThreadListSection(
      [
        thread("parent"),
        thread("fork", { forkOf: "parent" }),
        thread("fork-of-fork", { forkOf: "fork" }),
        thread("other"),
        thread("other-fork", { forkOf: "other" }),
      ],
      { collapsedParentKeys: [key("parent")], revealThreadKey: key("fork-of-fork") },
    );
    expect(rows.map((row) => `${row.thread.id}:${row.expanded}/${row.revealing}`)).toEqual([
      "parent:true/true",
      "fork:true/true",
      "fork-of-fork:true/false",
      "other:true/false",
      "other-fork:true/false",
    ]);
  });

  it("ignores a collapsed key on a thread with no forks in the section", () => {
    expect(visibleRows([thread("parent"), thread("other")], [key("parent")])).toEqual([
      "parent@0",
      "other@0",
    ]);
  });
});

describe("toggleCollapsedKey", () => {
  it("adds a key once and removes it, returning the same list when nothing changes", () => {
    const keys = ["local:a"];
    expect(toggleCollapsedKey(keys, "local:b", true)).toEqual(["local:a", "local:b"]);
    expect(toggleCollapsedKey(keys, "local:a", true)).toBe(keys);
    expect(toggleCollapsedKey(keys, "local:a", false)).toEqual([]);
    expect(toggleCollapsedKey(keys, "local:b", false)).toBe(keys);
  });
});

describe("resolveHiddenForksStatus", () => {
  const idle: ThreadListRowStatusInput = {
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    latestRun: null,
  };
  const running: ThreadListRowStatusInput = {
    ...idle,
    runtime: {
      status: "running",
      activeRunId: RunId.make("run"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: null,
      lastError: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const unreadCompletion: ThreadListRowStatusInput = {
    ...idle,
    latestRun: {
      runId: RunId.make("run"),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: "2026-01-02T00:00:00.000Z",
      assistantMessageId: null,
    },
    lastVisitedAt: "2026-01-01T00:00:00.000Z",
  };
  const readCompletion = { ...unreadCompletion, lastVisitedAt: "2026-01-03T00:00:00.000Z" };
  const needsApproval = { ...running, hasPendingApprovals: true };
  const needsInput = { ...idle, hasPendingUserInput: true };

  it("is quiet when no hidden fork needs anything", () => {
    expect(resolveHiddenForksStatus([idle, readCompletion])).toBeNull();
  });

  it("ranks needs input or approval over working over an unread completion", () => {
    expect(resolveHiddenForksStatus([unreadCompletion, running, needsInput])).toBe("input");
    expect(resolveHiddenForksStatus([needsApproval, unreadCompletion])).toBe("approval");
    expect(resolveHiddenForksStatus([unreadCompletion, running, idle])).toBe("working");
    expect(resolveHiddenForksStatus([readCompletion, unreadCompletion])).toBe("unread");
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

  it("rebuilds the rows when the collapsed parents change", () => {
    const nest = createMemoizedThreadListNester();
    const threads = [thread("parent"), thread("fork", { forkOf: "parent" })];
    expect(nest(threads, { collapsedParentKeys: [`${LOCAL}:parent`] })).toHaveLength(1);
    expect(nest(threads, { collapsedParentKeys: [] })).toHaveLength(2);
  });

  it("rebuilds the rows when the revealed thread changes", () => {
    const nest = createMemoizedThreadListNester();
    const threads = [thread("parent"), thread("fork", { forkOf: "parent" })];
    const collapsedParentKeys = [`${LOCAL}:parent`];
    expect(nest(threads, { collapsedParentKeys, revealThreadKey: `${LOCAL}:fork` })).toHaveLength(
      2,
    );
    expect(nest(threads, { collapsedParentKeys, revealThreadKey: null })).toHaveLength(1);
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
