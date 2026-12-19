import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
} from "@t3tools/client-runtime/state/thread-status";
import {
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  resolveThreadStatusPill,
  resolveSidebarDropTarget,
  resolveSidebarFolderDropTarget,
  sidebarMarkerId,
  planSidebarGroupMove,
  planSidebarOrderRestore,
  planSidebarThreadDrop,
  applySidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  type SidebarDropPlace,
  type SidebarDropPoint,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarNesting,
  type SidebarSection,
  resolveSidebarDropVerb,
  sidebarIndentSteps,
  groupSidebarThreadsByProject,
  threadGroupDestinations,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  adjacentGroupMembers,
  placePinnedGroups,
} from "@t3tools/client-runtime/state/thread-groups";
import { nestThreadListSection } from "@t3tools/client-runtime/state/thread-nesting";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    /** Below a row under the dragged one, and above a row over it. */
    const sideOf = (
      list: readonly SidebarListItem[],
      drag: string,
      id: string,
    ): SidebarDropPoint => {
      const indexOf = (key: string) => list.findIndex((item) => sidebarListItemId(item) === key);
      return { id, place: indexOf(id) > indexOf(drag) ? "after" : "before" };
    };
    const beside = (
      list: readonly SidebarListItem[],
      drag: string,
      id: string,
      nesting?: SidebarNesting,
    ) => resolveSidebarDropTarget(list, drag, sideOf(list, drag, id), nesting);
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    /** Threads by the thread each asks to list under. An old server saves no other choice. */
    const savedNesting = (
      displayParents: Readonly<Record<string, string | null>>,
      canNest: SidebarNesting["canNest"] = () => false,
    ): SidebarNesting => ({
      parents: new Map(
        Object.entries(displayParents).flatMap(([key, parent]) => (parent ? [[key, parent]] : [])),
      ),
      displayParentOf: (key) => displayParents[key] ?? null,
      canNest,
    });

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(beside(items, "a1", "w1")).toBeNull();
      expect(beside(items, "p1", "a2")).toMatchObject({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    describe("fork groups in manually ordered sections", () => {
      // "f" and "g" are forks listed under "p" and "q".
      const nesting = savedNesting({ f: "p", g: "q" });
      const grouped: readonly SidebarListItem[] = [
        marker("pinned-header"),
        row("p", "pinned"),
        row("f", "pinned"),
        row("q", "pinned"),
        row("g", "pinned"),
        row("r", "pinned"),
        marker("pinned-divider"),
        row("a", "active"),
        marker("settled-header"),
      ];

      it("moves a parent together with its forks", () => {
        expect(beside(grouped, "p", "r", nesting)?.pinnedOrder).toEqual(["q", "g", "r", "p", "f"]);
      });

      it("never drops a parent inside another group", () => {
        expect(beside(grouped, "p", "q", nesting)?.pinnedOrder).toEqual(["q", "g", "p", "f", "r"]);
        expect(beside(grouped, "a", "g", nesting)?.pinnedOrder).toEqual([
          "p",
          "f",
          "q",
          "g",
          "a",
          "r",
        ]);
      });

      it("writes only the parent's order key", () => {
        // The fork's key sorts before every root; it only orders the fork among its siblings.
        const plan = planSidebarThreadDrop({
          activeKey: "p",
          activeSection: "pinned",
          target: {
            section: "pinned",
            pinnedOrder: ["q", "p", "f"],
            activeOrder: [],
            siblings: ["q", "p"],
          },
          pinnedOrder: ["p", "f", "q"],
          pinnedKeysById: new Map([
            ["p", "m"],
            ["f", "a"],
            ["q", "t"],
          ]),
          reorderableKeys: new Set(["p", "f", "q"]),
          activeOrder: [],
          activeKeysById: new Map(),
        });
        expect(plan.kind).toBe("reorder-pinned");
        const assignments = plan.kind === "reorder-pinned" ? plan.assignments : [];
        expect(assignments.map(({ id }) => id)).toEqual(["p"]);
        expect(assignments[0]!.orderKey > "t").toBe(true);
      });

      it("carries forks inside a thread group and out of it", () => {
        const member = (key: string): SidebarListItem => ({
          kind: "thread",
          key,
          section: "active",
          group: "G",
        });
        const items: readonly SidebarListItem[] = [
          marker("pinned-header"),
          marker("pinned-divider"),
          { kind: "group", key: "heading:G", section: "active", group: "G" },
          member("p"),
          member("f"),
          member("q"),
          row("a", "active"),
          row("b", "active"),
          marker("settled-header"),
        ];
        expect(beside(items, "p", "q", nesting)).toMatchObject({
          group: "G",
          activeOrder: ["q", "p", "f", "a", "b"],
        });
        expect(beside(items, "p", "b", nesting)).toMatchObject({
          group: null,
          carries: ["f"],
          activeOrder: ["q", "a", "b", "p", "f"],
        });
      });
    });

    describe("display parents", () => {
      const id = (key: string) => ThreadId.make(key);
      interface Row {
        readonly key: string;
        readonly section: SidebarSection;
        readonly under: string | null;
        readonly environmentId: EnvironmentId;
        readonly hidden: boolean;
      }
      /** "P" is a top-level thread and ">F" a thread one level in. "(F)" draws no row. */
      const listOf = (active: string, pinned = "", settled = ""): Row[] =>
        (["pinned", "active", "settled"] as const).flatMap((section, index) => {
          const path: string[] = [];
          return [pinned, active, settled][index]!.split(" ").flatMap((entry) => {
            if (!entry) return [];
            const key = entry.replace(/[>()@]/g, "");
            path.length = entry.split(">").length - 1;
            const under = path.at(-1) ?? null;
            path.push(key);
            return [
              {
                key,
                section,
                under,
                environmentId: entry.includes("@")
                  ? EnvironmentId.make("remote")
                  : localEnvironmentId,
                hidden: entry.includes("("),
              },
            ];
          });
        });

      /**
       * Drops `drag` on `over` and saves the plan. The section must then list what the drop
       * previewed, with each thread at the previewed level.
       */
      const drop = (
        rows: readonly Row[],
        drag: string,
        over: string,
        options: {
          readonly saved?: Readonly<Record<string, string | null>>;
          readonly keys?: Readonly<Record<string, string | null>>;
          readonly supported?: boolean;
          /** How far right of its start the pointer is. One level is 16 pixels wide. */
          readonly right?: number;
          /** Which part of `over` takes the drop. Left out, the side that the drag comes to last. */
          readonly place?: SidebarDropPlace;
        } = {},
      ) => {
        const byKey = new Map(rows.map((entry) => [entry.key, entry]));
        const under = {
          ...Object.fromEntries(rows.map((e) => [e.key, e.under])),
          ...options.saved,
        };
        const nesting: SidebarNesting = {
          parents: new Map(rows.flatMap((e) => (e.under === null ? [] : [[e.key, e.under]]))),
          displayParentOf: (key) => under[key] ?? null,
          steps: sidebarIndentSteps(options.right ?? 0, 16),
          canNest: (key, parent) => {
            if (options.supported === false) return false;
            for (let at: string | null = parent; at !== null; at = under[at] ?? null) {
              if (at === key) return false;
            }
            return byKey.get(key)!.environmentId === byKey.get(parent)!.environmentId;
          },
        };
        const itemsOf = (section: SidebarSection) =>
          rows
            .filter((entry) => entry.section === section)
            .map((entry): SidebarListItem => ({
              kind: "thread",
              key: entry.key,
              section,
              ...(entry.hidden ? { hidden: true } : {}),
            }));
        const items = [
          marker("pinned-header"),
          ...itemsOf("pinned"),
          marker("pinned-divider"),
          marker("active-placeholder"),
          ...itemsOf("active"),
          marker("settled-header"),
          ...itemsOf("settled"),
        ];
        const point = options.place
          ? { id: over, place: options.place }
          : sideOf(items, drag, over);
        const target = resolveSidebarDropTarget(items, drag, point, nesting);
        if (target === null) return null;
        // Threads nested under the dragged one follow it to another section.
        const follows = new Set(
          target.section === byKey.get(drag)!.section ? [] : (target.carries ?? []),
        );
        const keys = new Map(
          rows.map((entry, index) => [
            entry.key,
            options.keys?.[entry.key] !== undefined
              ? options.keys[entry.key]!
              : `${String.fromCharCode(98 + index)}n`,
          ]),
        );
        const orderOf = (section: SidebarSection) =>
          rows.filter((entry) => entry.section === section).map((entry) => entry.key);
        const plan = planSidebarThreadDrop({
          activeKey: drag,
          activeSection: byKey.get(drag)!.section,
          target,
          carried: [...follows],
          pinnedOrder: orderOf("pinned"),
          pinnedKeysById: keys,
          reorderableKeys: new Set(byKey.keys()),
          activeOrder: orderOf("active"),
          activeKeysById: keys,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [{ id: drag, orderKey: plan.orderKey! }, ...plan.extraAssignments]
              : [];
        for (const { id, orderKey } of assignments) keys.set(id, orderKey);
        if (target.savesParent) under[drag] = target.parent;
        const saved = nestThreadListSection(
          sortPinnedThreadsByOrderKey(
            [...byKey.values()]
              .filter(
                ({ key, section }) =>
                  key === drag || follows.has(key) || section === target.section,
              )
              .map(({ key, environmentId }) => ({
                id: id(key),
                environmentId,
                createdAt: "2026-03-09T00:00:00.000Z",
                pinOrderKey: keys.get(key) ?? null,
                group: null,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: id(key),
                },
                displayParent: under[key]
                  ? { type: "thread" as const, threadId: id(under[key]) }
                  : null,
              })),
          ),
          { ordering: "manual" },
        );
        if (target.section !== "settled") {
          expect(saved.map(({ thread }) => thread.id)).toEqual(target.rows);
          expect(saved.find(({ thread }) => thread.id === drag)?.depth).toBe(
            Math.min(target.level, 3),
          );
        }
        return {
          list: saved.map(({ thread, depth }) => ">".repeat(depth) + thread.id).join(" "),
          wrote: assignments.map(({ id }) => id),
          saves: target.savesParent ? target.parent : undefined,
        };
      };

      it.each([
        { name: "above its parent", list: "A P >F >G B", over: "P", to: "A F P >G B", saves: null },
        {
          name: "between unrelated threads",
          list: "P >F A B",
          over: "A",
          to: "P A F B",
          saves: null,
        },
        { name: "first among its siblings", list: "P >E >F B", over: "E", to: "P >F >E B" },
        { name: "last among its siblings", list: "P >F >E B", over: "E", to: "P >E >F B" },
        {
          name: "in the middle of another list",
          list: "P >F Y >X >Z",
          over: "X",
          to: "P Y >X >F >Z",
          saves: "Y",
        },
        {
          name: "in the middle of a deeper list",
          list: "P >F Y >X >>Z",
          over: "X",
          to: "P Y >X >>F >>Z",
          saves: "X",
        },
        {
          name: "after another list",
          list: "P >F Y >X B",
          over: "X",
          to: "P Y >X F B",
          saves: null,
        },
        {
          name: "below a thread that hides its list",
          list: "P >F Y >(X) B",
          over: "Y",
          to: "P Y >X F B",
          saves: null,
        },
      ])("a fork dropped $name", ({ list, over, to, saves }) => {
        expect(drop(listOf(list), "F", over)).toEqual({ list: to, wrote: ["F"], saves });
      });

      it.each([
        { name: "the first thread of the list, on the next one", drag: "A", over: "P" },
        { name: "a thread on the one above", list: "A B C", drag: "B", over: "A", to: "A >B C" },
        {
          name: "a nested thread on its sibling",
          list: "P >E >F B",
          drag: "F",
          over: "E",
          to: "P >E >>F B",
        },
        {
          name: "a nested thread on one in another list",
          list: "P >F Y >X >>Z B",
          drag: "F",
          over: "X",
          to: "P Y >X >>Z >>F B",
        },
        {
          name: "a family",
          list: "P >F >>G A >B",
          drag: "P",
          over: "A",
          to: "A >B >P >>F >>>G",
        },
        {
          name: "a thread on its display parent, to the end of the list",
          list: "P >F >G B",
          drag: "F",
          over: "P",
          to: "P >G >F B",
          saves: undefined,
        },
        {
          name: "a thread on one that hides its list",
          list: "A Y >(X) >>(Z) B",
          drag: "A",
          over: "Y",
          to: "Y >X >>Z >A B",
        },
        {
          name: "a pinned family on an active thread",
          list: "A >B C",
          pinned: "P >F >>G Q",
          drag: "P",
          over: "A",
          to: "A >B >P >>F >>>G C",
          wrote: ["P", "F", "G"],
        },
        {
          name: "an active family on a pinned thread",
          list: "A >B C",
          pinned: "P >F Q",
          drag: "A",
          over: "P",
          to: "P >F >A >>B Q",
          wrote: ["A", "B"],
        },
        {
          name: "a settled thread on an active one",
          list: "A C",
          settled: "S T",
          drag: "S",
          over: "A",
          to: "A >S C",
        },
      ])(
        "nests $name",
        ({
          list = "A P >F B",
          pinned,
          settled,
          drag,
          over,
          to = "P >F >A B",
          wrote = [drag],
          ...row
        }) => {
          const rows = listOf(list, pinned, settled);
          const saves = "saves" in row ? row.saves : over;
          // Sideways movement picks a level between rows, and changes nothing on a row.
          for (const right of [0, -64, 64]) {
            expect(drop(rows, drag, over, { place: "into", right })).toEqual({
              list: to,
              wrote,
              saves,
            });
          }
        },
      );

      it("nests a settled thread under another one in place", () => {
        const rows = listOf("A", "", "S T >U");
        expect(drop(rows, "S", "T", { place: "into" })).toMatchObject({ wrote: [], saves: "T" });
        expect(drop(rows, "U", "T", { place: "into" })).toMatchObject({ saves: undefined });
        expect(drop(rows, "S", "T")).toBeNull();
      });

      it("refuses to nest where the server or the thread cannot take it", () => {
        const into = { place: "into" } as const;
        const rows = listOf("P >F >>G B R@", "");
        expect(drop(rows, "P", "P", into)).toBeNull();
        expect(drop(rows, "P", "G", into)).toBeNull();
        expect(drop(rows, "P", "R", into)).toBeNull();
        expect(drop(rows, "P", "B", { ...into, supported: false })).toBeNull();
        // Its fork lists flat in another section, so the cycle does not show in the list.
        expect(drop(listOf("F B", "P"), "P", "F", { ...into, saved: { F: "P" } })).toBeNull();
      });

      it.each([
        // One step nests a thread that is not a fork, in its own place or in another.
        { list: "A B C", drag: "B", over: "B", right: 16, to: "A >B C", saves: "A" },
        { list: "A B C", drag: "A", over: "B", right: 16, to: "B >A C", saves: "B" },
        { list: "A P >E B", drag: "P", over: "P", right: 16, to: "A >P >>E B", saves: "A" },
        { list: "P >F A", drag: "F", over: "F", right: -16, to: "P F A", saves: null },
        // Less than a step changes nothing.
        { list: "A B C", drag: "B", over: "B", right: 15, to: "A B C" },
        { list: "P >F A", drag: "F", over: "F", right: -15, to: "P >F A" },
        // The end of a nested list is inside it or after it.
        { list: "P >E A B", drag: "B", over: "A", right: 16, to: "P >E >B A", saves: "P" },
        { list: "P >E A B", drag: "B", over: "A", right: 0, to: "P >E B A" },
        // No deeper than one level below the thread above, no shallower than the thread below.
        { list: "P >E A", drag: "A", over: "A", right: 160, to: "P >E >>A", saves: "E" },
        { list: "A B", drag: "A", over: "A", right: 16, to: "A B" },
        { list: "P >F >G", drag: "F", over: "F", right: -16, to: "P >F >G" },
        // Deeper levels still count past the three that the list indents.
        {
          list: "A >B >>C >>>D E",
          drag: "E",
          over: "E",
          right: 48,
          to: "A >B >>C >>>D >>>E",
          saves: "C",
        },
        {
          list: "A >B >>C >>>D E",
          drag: "E",
          over: "E",
          right: 64,
          to: "A >B >>C >>>D >>>E",
          saves: "D",
        },
        // A thread that hides its list takes the dropped thread at the end of it.
        { list: "Y >(X) >>(Z) A", drag: "A", over: "A", right: 32, to: "Y >X >>Z >A", saves: "Y" },
        { list: "A@ B", drag: "B", over: "B", right: 16, to: "A B" },
      ])(
        "$drag dropped on $over in $list, $right pixels to the right, lists $to",
        ({ list, drag, over, right, to, saves }) => {
          const result = drop(listOf(list), drag, over, { right });
          expect({ list: result?.list, saves: result?.saves }).toEqual({ list: to, saves });
        },
      );

      it("replaces the saved choice in another section when the drag moves sideways", () => {
        const rows = listOf("P >F", "A B", "S T");
        expect(drop(rows, "F", "B", { right: -16 })).toMatchObject({ list: "A F B", saves: null });
        expect(drop(rows, "F", "B", { right: 16 })).toMatchObject({ list: "A >F B", saves: "A" });
        // Settled has no order of its own to place a thread in.
        expect(drop(rows, "T", "T", { right: 16 })).toBeNull();
      });

      it("keeps a thread that is not a fork at the top level outside nested lists", () => {
        expect(drop(listOf("A B P >E"), "A", "B")).toMatchObject({ list: "B A P >E" });
        expect(drop(listOf("A P >E B"), "A", "E")).toEqual({
          list: "P >E A B",
          wrote: ["A"],
          saves: undefined,
        });
      });

      it("carries every descendant and changes only the dragged thread's display parent", () => {
        // The list indents three levels at most, so D4 shows at the level of D3.
        expect(drop(listOf("A P >F >>D2 >>>D3 >>>>D4 >G"), "F", "A")).toEqual({
          list: "F >D2 >>D3 >>>D4 A P >G",
          wrote: ["F"],
          saves: null,
        });
        expect(drop(listOf("P >F >>(H) >>>(I) A B"), "F", "A")?.list).toBe("P A F >H >>I B");
      });

      it("never nests a thread under itself, its descendants, or another machine's thread", () => {
        expect(drop(listOf("P >F >>C >>D"), "F", "C")).toBeNull();
        // P is pinned, so its fork F lists flat in Active with a list of its own.
        const rows = listOf("F >X >Z B", "P");
        expect(drop(rows, "P", "Z", { saved: { F: "P" } })).toEqual({
          list: "P >F >>X >>Z B",
          wrote: ["P"],
          saves: undefined,
        });
        expect(drop(listOf("F Y@ >X@ >Z@ B"), "F", "X")).toEqual({
          list: "Y >X >Z F B",
          wrote: ["F"],
          saves: undefined,
        });
      });

      it("keeps the saved choice in another section unless the drop is inside a nested list", () => {
        expect(drop(listOf("P >F", "A B"), "F", "B")).toMatchObject({
          list: "A F B",
          saves: undefined,
        });
        expect(drop(listOf("P >F", "A >B >C"), "F", "C")).toMatchObject({
          list: "A >B >F >C",
          saves: "A",
        });
        expect(
          drop(listOf("A >P >>G >>H B", "", "F"), "F", "H", { saved: { F: "P" } }),
        ).toMatchObject({ list: "A >P >>G >>F >>H B", saves: undefined });
        // Its display parent lists in Active, so the thread lists there again, not at the slot.
        const settled = (over: string) =>
          drop(listOf("A P >G B C", "", "F"), "F", over, { saved: { F: "P" } });
        expect(settled("C")).toMatchObject({ list: "A P >G >F B C", saves: undefined });
        expect(settled("A")).toMatchObject({ list: "A P >F >G B C", saves: undefined });
      });

      it("keeps a saved choice that the section does not list", () => {
        const rows = listOf("A F B", "P");
        expect(drop(rows, "F", "A", { saved: { F: "P" } })).toMatchObject({
          list: "F A B",
          saves: undefined,
        });
      });

      it("drops past other nested lists when the server cannot save a display parent", () => {
        expect(drop(listOf("A Y >X >Z B"), "A", "X", { supported: false })).toEqual({
          list: "Y >X >Z A B",
          wrote: ["A"],
          saves: undefined,
        });
      });

      /**
       * Drops `drag` in the project folder that lists the "x" threads of `order`, the whole Active
       * order. The folder must then list what the drop previewed.
       */
      const dropInFolder = (
        order: string,
        drag: string,
        over: string,
        options: {
          readonly saved?: Readonly<Record<string, string | null>>;
          readonly groups?: Readonly<Record<string, string>>;
          /** A row of the folder that "Show more" hides. */
          readonly unlisted?: string;
          readonly right?: number;
          readonly place?: SidebarDropPlace;
        } = {},
      ) => {
        const activeOrder = order.split(" ");
        const keys = new Map(
          activeOrder.map((key, index) => [key, `${String.fromCharCode(98 + index)}n`]),
        );
        const under: Record<string, string | null> = { ...options.saved };
        const groupOf = (key: string) => options.groups?.[key] ?? null;
        const folderRows = (listed: readonly string[]) =>
          nestThreadListSection(
            listed
              .filter((key) => key.startsWith("x"))
              .map((key) => ({
                id: id(key),
                environmentId: localEnvironmentId,
                group: groupOf(key) === null ? null : { id: groupOf(key)!, name: "Group" },
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: id(key),
                },
                displayParent: under[key]
                  ? { type: "thread" as const, threadId: id(under[key]) }
                  : null,
              })),
            { ordering: "manual" },
          );
        const shown = folderRows(activeOrder.filter((key) => key !== options.unlisted));
        const target = resolveSidebarFolderDropTarget({
          folder: shown.map(({ thread }) => row(thread.id, "active")),
          unlisted: new Set(options.unlisted ? [options.unlisted] : []),
          activeOrder,
          pinnedOrder: [],
          activeKey: drag,
          activeSection: "active",
          point: options.place
            ? { id: over, place: options.place }
            : sideOf(
                shown.map(({ thread }) => row(thread.id, "active")),
                drag,
                over,
              ),
          groupOf,
          nesting: {
            parents: new Map(
              shown.flatMap(({ thread, depth }) =>
                depth > 0 ? [[thread.id as string, under[thread.id]!]] : [],
              ),
            ),
            displayParentOf: (key) => under[key] ?? null,
            steps: sidebarIndentSteps(options.right ?? 0, 16),
            canNest: (key, parent) => key !== parent && under[parent] !== key,
          },
        });
        if (target === null) return null;
        const plan = planSidebarThreadDrop({
          activeKey: drag,
          activeSection: "active",
          target,
          pinnedOrder: [],
          pinnedKeysById: new Map(),
          reorderableKeys: new Set(activeOrder),
          activeOrder,
          activeKeysById: keys,
        });
        const assignments = plan.kind === "move-active" ? plan.assignments : [];
        for (const { id, orderKey } of assignments) keys.set(id, orderKey);
        if (target.savesParent) under[drag] = target.parent;
        const saved = folderRows(
          [...activeOrder].sort((x, y) => (keys.get(x)! < keys.get(y)! ? -1 : 1)),
        );
        if (options.unlisted === undefined)
          expect(saved.map(({ thread }) => thread.id)).toEqual(target.rows);
        return {
          list: saved.map(({ thread, depth }) => ">".repeat(depth) + thread.id).join(" "),
          wrote: assignments.map(({ id }) => id),
          saves: target.savesParent ? target.parent : undefined,
        };
      };

      it.each([
        { name: "nests sideways", drag: "x2", over: "x2", right: 16, to: "x1 >x2 x3", saves: "x1" },
        {
          name: "moves with its family",
          saved: { x2: "x1" },
          drag: "x1",
          over: "x3",
          to: "x3 x1 >x2",
        },
        {
          name: "leaves its nested list",
          saved: { x2: "x1" },
          drag: "x2",
          over: "x3",
          to: "x1 x3 x2",
          saves: null,
        },
        // Another project's thread is no display parent here, and the saved choice stays.
        {
          name: "moves while nested elsewhere",
          saved: { x2: "y1" },
          drag: "x2",
          over: "x1",
          to: "x2 x1 x3",
        },
        {
          name: "lands above a thread nested elsewhere",
          saved: { x2: "y1" },
          drag: "x3",
          over: "x2",
          to: "x1 x3 x2",
        },
      ])("a thread in a project folder $name", ({ saved, drag, over, right = 0, to, saves }) => {
        expect(
          dropInFolder("x1 y1 x2 y2 x3", drag, over, { ...(saved ? { saved } : {}), right }),
        ).toEqual({ list: to, wrote: [drag], saves });
      });

      it("keeps a project folder's drops inside the folder and the thread's group", () => {
        expect(dropInFolder("x1 y1 x2", "x1", "y1", { right: 16 })).toBeNull();
        // Folders draw no group headings, but threads of different groups never nest.
        const groups = { x1: "G", x2: "G" };
        expect(dropInFolder("x1 x2 x3 x4", "x3", "x3", { groups, right: 16 })).toEqual({
          list: "x1 x2 x3 x4",
          wrote: [],
          saves: undefined,
        });
        expect(dropInFolder("x1 x2 x3 x4", "x4", "x2", { groups })).toBeNull();
      });

      it("nests a thread in a project folder under any other one there", () => {
        const into = { place: "into" } as const;
        expect(dropInFolder("x1 y1 x2 y2 x3", "x1", "x3", into)).toEqual({
          list: "x2 x3 >x1",
          wrote: ["x1"],
          saves: "x3",
        });
        expect(dropInFolder("x1 y1 x2 x3", "x1", "y1", into)).toBeNull();
        // It takes the group of the thread it lands under, which the folder does not draw.
        const target = resolveSidebarFolderDropTarget({
          folder: ["x1", "x2", "x3"].map((key) => row(key, "active")),
          unlisted: new Set(),
          activeOrder: ["x1", "y1", "x2", "x3"],
          pinnedOrder: ["p"],
          activeKey: "p",
          activeSection: "pinned",
          point: { id: "x1", place: "into" },
          groupOf: (key) => (key === "x3" || key === "p" ? null : "G"),
          nesting: savedNesting({}, () => true),
        });
        expect(target).toMatchObject({
          section: "active",
          group: "G",
          parent: "x1",
          activeOrder: ["x1", "p", "y1", "x2", "x3"],
          siblings: ["x1", "p", "y1", "x2"],
        });
      });

      it("takes a thread out of a list that a project folder's preview hides", () => {
        expect(
          dropInFolder("x1 x2 x3 x4", "x4", "x1", { saved: { x4: "x3" }, unlisted: "x3" }),
        ).toEqual({ list: "x4 x1 x2 x3", wrote: ["x4"], saves: null });
      });

      it("puts the order back after some of its keys saved", () => {
        // Pinned threads with no key list last, newest first.
        const pins = ["a", "b", "c", "d"].map((key, index) => ({
          id: key,
          createdAt: `2026-03-09T0${9 - index}:00:00.000Z`,
          pinOrderKey: index === 0 ? "m" : null,
        }));
        const keysById = new Map(pins.map((pin) => [pin.id, pin.pinOrderKey]));
        const order = pins.map((pin) => pin.id);
        const plan = planSidebarThreadDrop({
          activeKey: "d",
          activeSection: "pinned",
          target: { section: "pinned", pinnedOrder: ["a", "b", "d", "c"], activeOrder: [] },
          pinnedOrder: order,
          pinnedKeysById: keysById,
          reorderableKeys: new Set(order),
          activeOrder: [],
          activeKeysById: new Map(),
        });
        const assignments = plan.kind === "reorder-pinned" ? plan.assignments : [];
        expect(assignments.length).toBeGreaterThan(1);
        for (let saved = 0; saved <= assignments.length; saved += 1) {
          const written = assignments.slice(0, saved);
          const keys = new Map(keysById);
          for (const { id, orderKey } of written) keys.set(id, orderKey);
          for (const { id, orderKey } of planSidebarOrderRestore({
            order,
            keysById,
            written: new Set(written.map(({ id }) => id)),
          }))
            keys.set(id, orderKey);
          const listed = sortPinnedThreadsByOrderKey(
            pins.map((pin) => ({ ...pin, pinOrderKey: keys.get(pin.id) ?? null })),
          );
          expect(listed.map((pin) => pin.id)).toEqual(order);
        }
      });
    });

    describe("thread groups", () => {
      const member = (key: string, group: string, hidden = false): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group,
        ...(hidden ? { hidden: true } : {}),
      });
      const heading = (group: string, collapsed = false): SidebarListItem => ({
        kind: "group",
        key: `heading:${group}`,
        section: "active",
        group,
        ...(collapsed ? { collapsed: true } : {}),
      });
      // G is open. H is collapsed, so its member draws no row.
      const grouped: readonly SidebarListItem[] = [
        marker("pinned-header"),
        marker("pinned-divider"),
        heading("G"),
        member("g1", "G"),
        member("g2", "G"),
        heading("H", true),
        member("h1", "H", true),
        row("a", "active"),
        row("b", "active"),
        row("c", "active"),
        marker("settled-header"),
        row("s1", "settled"),
      ];
      // Groups sit at their first member, so the row order does not follow the keys.
      const keysById = new Map([
        ["a", "b"],
        ["g1", "d"],
        ["g2", "p"],
        ["b", "h"],
        ["h1", "m"],
        ["c", "t"],
      ]);
      const writable = new Set(keysById.keys());

      it.each([
        { name: "under a heading", drag: "a", over: "g1", group: "G", order: "a g1 g2" },
        { name: "between members", drag: "a", over: "g2", group: "G", order: "g1 a g2" },
        { name: "out of its group", drag: "g2", over: "b", group: null, order: "b g2 c" },
        { name: "last in its own group", drag: "g1", over: "g2", group: "G", order: "g2 g1 h1" },
        {
          name: "on a collapsed heading",
          drag: "c",
          over: "heading:H",
          place: "into" as const,
          group: "H",
          order: "c h1",
        },
        {
          name: "below the last member",
          drag: "a",
          over: "g2",
          place: "after" as const,
          group: "G",
          order: "g1 g2 a",
        },
        {
          name: "above the row after its group",
          drag: "g2",
          over: "a",
          place: "before" as const,
          group: null,
          order: "g1 h1 g2 a",
        },
      ])("a thread dropped $name ends in group $group", ({ drag, over, place, group, order }) => {
        const point = { ...sideOf(grouped, drag, over), ...(place ? { place } : {}) };
        const target = resolveSidebarDropTarget(grouped, drag, point)!;
        expect(target.group).toBe(group);
        expect(target.activeOrder.join(" ")).toContain(order);
        const plan = planSidebarThreadDrop({
          activeKey: drag,
          activeSection: "active",
          target,
          pinnedOrder: [],
          activeOrder: ["a", "g1", "g2", "b", "h1", "c"],
          pinnedKeysById: new Map(),
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        // The neighbor rows can hold keys out of order. Only the thread is written, plus the
        // member that takes over as first in the group it led.
        const assignments = plan.kind === "move-active" ? plan.assignments : [];
        expect(assignments.map(({ id }) => id)).toEqual(drag === "g1" ? ["g1", "g2"] : [drag]);
        const keys = new Map([...keysById, ...assignments.map((a) => [a.id, a.orderKey] as const)]);
        const groups = new Map([
          ["g1", "G"],
          ["g2", "G"],
          ["h1", "H"],
        ]);
        if (group === null) groups.delete(drag);
        else groups.set(drag, group);
        const sorted = [...keys.keys()].sort((x, y) => (keys.get(x)! < keys.get(y)! ? -1 : 1));
        const listed = adjacentGroupMembers(
          sorted.map((key) => {
            const id = groups.get(key);
            return { key, group: id === undefined ? null : { id, name: id } };
          }),
          true,
        );
        expect(listed.map(({ key }) => key)).toEqual(target.activeOrder);
      });

      it("nests within a group without moving the group", () => {
        const list = [
          marker("pinned-divider"),
          heading("G"),
          ...["g1", "g2", "g3"].map((key) => member(key, "G")),
          row("a", "active"),
        ];
        const nesting = savedNesting({ g2: "g1" }, () => true);
        const activeKeysById = new Map([
          ["g1", "d"],
          ["g2", "f"],
          ["g3", "h"],
          ["a", "t"],
        ]);
        const target = beside(list, "g3", "g2", nesting)!;
        expect(target).toMatchObject({ group: "G", parent: "g1", level: 1, savesParent: true });
        const plan = planSidebarThreadDrop({
          activeKey: "g3",
          activeSection: "active",
          target,
          pinnedOrder: [],
          activeOrder: ["g1", "g2", "g3", "a"],
          pinnedKeysById: new Map(),
          activeKeysById,
          reorderableKeys: new Set(activeKeysById.keys()),
        });
        const [write, ...others] = plan.kind === "move-active" ? plan.assignments : [];
        expect(others).toEqual([]);
        // Before its sibling, and after the thread that holds the group's place.
        expect("d" < write!.orderKey && write!.orderKey < "f").toBe(true);
      });

      it.each([
        { drag: "a", over: "g1", joined: "G" },
        { drag: "g2", over: "g1", joined: "G" },
        { drag: "g1", over: "a", joined: null },
        { drag: "g1", over: "h1", joined: "H" },
        { drag: "h1", over: "g2", joined: "G" },
      ])("nests $drag under $over and takes its group", ({ drag, over, joined }) => {
        const list = [
          marker("pinned-divider"),
          heading("G"),
          member("g1", "G"),
          member("f", "G"),
          member("g2", "G"),
          heading("H"),
          member("h1", "H"),
          row("a", "active"),
          marker("settled-header"),
        ];
        // "f" is nested under "g1" and goes where it goes.
        const nesting = savedNesting({ f: "g1" }, () => true);
        const target = resolveSidebarDropTarget(list, drag, { id: over, place: "into" }, nesting)!;
        expect(target).toMatchObject({ group: joined, parent: over, level: 1, savesParent: true });
        expect(target.carries).toEqual(drag === "g1" ? ["f"] : undefined);
        const order = target.activeOrder;
        const last = drag === "g1" ? 1 : 0;
        const nested = over === "g1" ? ["f"] : [];
        expect(order.slice(order.indexOf(over), order.indexOf(drag) + last + 1)).toEqual([
          over,
          ...nested,
          drag,
          ...(drag === "g1" ? ["f"] : []),
        ]);
      });

      it.each([
        { drag: "c", id: "a", place: "before", line: { id: "heading:H", place: "after" } },
        { drag: "c", id: "a", place: "after", line: { id: "a", place: "after" } },
        { drag: "c", id: sidebarMarkerId("settled-header"), place: "before", line: undefined },
        { drag: "g2", id: "g1", place: "before", line: { id: "heading:G", place: "after" } },
        { drag: "a", id: "g1", place: "into", line: undefined },
      ] as const)("$drag $place $id draws its line at $line", ({ drag, id, place, line }) => {
        const target = resolveSidebarDropTarget(
          grouped,
          drag,
          { id, place },
          {
            ...savedNesting({}),
            canNest: () => true,
          },
        )!;
        expect(target.stays ? undefined : target.line).toEqual(line);
      });

      it("lists a group's flat fork under the thread that joins the group", () => {
        // "a" is ungrouped, so its fork "g1" lists flat in G.
        const nesting: SidebarNesting = {
          parents: new Map(),
          displayParentOf: (key) => (key === "g1" ? "a" : null),
          canNest: () => true,
        };
        const target = beside(grouped, "a", "g2", nesting);
        expect(target).toMatchObject({
          group: "G",
          activeOrder: ["a", "g1", "g2", "h1", "b", "c"],
          bounds: { after: "g2" },
        });
        // A thread that leaves its display parent's group lists flat and keeps its saved choice.
        const left = beside(grouped, "g2", "b", savedNesting({ g2: "g1" }));
        expect(left).toMatchObject({ group: null, parent: null, level: 0 });
        expect(left?.savesParent).toBeUndefined();
      });

      it("ignores sideways movement in a collapsed group that hides the display parent", () => {
        const list = [
          marker("pinned-divider"),
          heading("G", true),
          member("g1", "G", true),
          member("g2", "G"),
          marker("settled-header"),
        ];
        const nesting = savedNesting({ g2: "g1" }, () => true);
        for (const steps of [-1, 1]) {
          expect(beside(list, "g2", "g2", { ...nesting, steps })).toMatchObject({
            stays: true,
          });
        }
      });

      it("drops at the visible edges of a collapsed group that shows only the open thread", () => {
        const collapsed = (open: string): readonly SidebarListItem[] => [
          marker("pinned-divider"),
          row("above", "active"),
          heading("A", true),
          ...["one", "two", "three"].map((key) => member(key, "A", key !== open)),
          row("below", "active"),
        ];
        // Below the visible row, the drop lands past the hidden rows that follow it.
        expect(beside(collapsed("two"), "above", "two")).toMatchObject({
          group: "A",
          activeOrder: ["one", "two", "three", "above", "below"],
        });
        // On a collapsed heading, the drop joins the group even with the open thread visible.
        const onHeading = { id: "heading:A", place: "into" } as const;
        expect(resolveSidebarDropTarget(collapsed("three"), "below", onHeading)).toMatchObject({
          group: "A",
          activeOrder: ["above", "below", "one", "two", "three"],
        });
      });

      it("offers a new thread only where one can start, and names machines when they differ", () => {
        const local = EnvironmentId.make("local");
        const remote = EnvironmentId.make("remote");
        const offline = EnvironmentId.make("offline");
        const web = ProjectId.make("web");
        const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
          threadGroupDestinations({
            members: members.map(([environmentId, projectId]) => ({
              environmentId,
              projectId: ProjectId.make(projectId),
            })),
            // The offline machine and the archived project take no new thread.
            projectLabel: ({ environmentId, projectId }) =>
              environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
            environmentLabel: (environmentId) => `Machine ${environmentId}`,
          });

        // One place to start: the menu item opens its draft with no submenu.
        expect(
          destinations([
            [local, "web"],
            [local, "web"],
            [offline, "web"],
            [local, "archived"],
          ]),
        ).toEqual([
          {
            projectRef: { environmentId: local, projectId: web },
            projectLabel: "Project web",
            environmentLabel: null,
          },
        ]);
        expect(
          destinations([
            [local, "web"],
            [remote, "web"],
          ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
        ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
      });

      it("moves a group as one block, past another group and never into it", () => {
        expect(beside(grouped, "heading:G", "s1")).toBeNull();
        expect(beside(grouped, "heading:G", "b")).toBeNull();
        expect(beside(grouped, "g1", "heading:G")).toBeNull();
        const open = grouped.map((item, index) =>
          index === 5 ? heading("H") : index === 6 ? member("h1", "H") : item,
        );
        expect(beside(open, "h1", "heading:H")).toMatchObject({ group: null });
        const target = beside(grouped, "heading:G", "heading:H")!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        const assignments = planSidebarGroupMove({
          members: ["g1", "g2"],
          target,
          keysById,
          reorderableKeys: writable,
        })!;
        const [first, second] = assignments.map(({ orderKey }) => orderKey);
        expect("m" < first! && first! < second!).toBe(true);
        expect(
          planSidebarGroupMove({
            members: ["g1", "g2"],
            target,
            keysById,
            reorderableKeys: new Set(["g1"]),
          }),
        ).toBeNull();
      });

      // regression: a pinned group also lists its unpinned members, which hold no pin key. A drop
      // beside one did nothing, and a drop of one on its own row pinned it and the members above.
      it("moves threads in a pinned group that has unpinned members", () => {
        const thread = (id: string, hour: number, pinOrderKey: string | null, group?: string) => ({
          id,
          createdAt: `2026-03-09T0${hour}:00:00.000Z`,
          pinnedAt: pinOrderKey === null ? null : "2026-03-10T00:00:00.000Z",
          pinOrderKey,
          group: group === undefined ? null : { id: group, name: group },
        });
        const threads = [
          thread("p1", 1, "f"),
          thread("g1", 2, "h", "G"),
          thread("g2", 4, "p", "G"),
          thread("u1", 0, null, "G"),
          thread("u2", 6, null, "G"),
          // Another machine gave this pin the key of g1. Equal keys order by id: g1, g1b, g2.
          thread("g1b", 7, "h"),
        ];
        const listPinned = (rows: typeof threads) => {
          const pinned = rows.filter((entry) => entry.pinnedAt !== null);
          placePinnedGroups(
            pinned,
            rows.filter((entry) => entry.pinnedAt === null),
          );
          return adjacentGroupMembers(sortPinnedThreadsByOrderKey(pinned)).map((entry) => entry.id);
        };
        const listed = listPinned(threads);
        expect(listed).toEqual(["p1", "g1", "g2", "u1", "u2", "g1b"]);
        const member = (key: string) =>
          ({ kind: "thread", key, section: "pinned", group: "G" }) as const;
        const list = [
          marker("pinned-header"),
          row("p1", "pinned"),
          { kind: "group", key: "heading", section: "pinned", group: "G" } as const,
          ...listed.slice(1, -1).map(member),
          row("g1b", "pinned"),
          marker("pinned-divider"),
        ];
        /** Drops `drag` on `over`, and checks that the sort lists the order the drop shows. */
        const drop = (drag: string, over: string) => {
          const target = beside(list, drag, over)!;
          const plan = planSidebarThreadDrop({
            activeKey: drag,
            activeSection: drag.startsWith("u") ? "active" : "pinned",
            target,
            pinnedOrder: listed,
            activeOrder: [],
            pinnedKeysById: new Map(threads.map((entry) => [entry.id, entry.pinOrderKey])),
            activeKeysById: new Map(),
            reorderableKeys: new Set(listed),
          });
          const keys = new Map(
            (plan.kind === "reorder-pinned"
              ? plan.assignments
              : plan.kind === "pin" && plan.orderKey !== undefined
                ? [{ id: drag, orderKey: plan.orderKey }, ...plan.extraAssignments]
                : []
            ).map(({ id, orderKey }) => [id, orderKey]),
          );
          // The sidebar pins an unpinned thread that takes a key.
          const dropped = threads.map((entry) => {
            const pinOrderKey = keys.get(entry.id);
            return pinOrderKey === undefined
              ? entry
              : { ...entry, pinnedAt: "2026-03-11T00:00:00.000Z", pinOrderKey };
          });
          expect(listPinned(dropped)).toEqual(target.pinnedOrder);
          return { order: target.pinnedOrder.join(" "), wrote: [...keys.keys()].sort() };
        };
        expect(drop("u1", "u2")).toEqual({ order: "p1 g1 g2 u2 u1 g1b", wrote: ["u1", "u2"] });
        // The first member leaves its place: the next member takes a key that holds it, above g1b.
        expect(drop("g1", "u1")).toEqual({
          order: "p1 g2 u1 g1 u2 g1b",
          wrote: ["g1", "g2", "u1"],
        });
        // A drop on its own row moves nothing, so it pins nothing.
        expect(drop("u2", "u2")).toEqual({ order: "p1 g1 g2 u1 u2 g1b", wrote: [] });
      });

      // regression: the list holds a hidden placeholder before the first Active row. A drop on it
      // lost the row below as a bound, so the keys sorted the group below every other thread.
      it("keeps the first row as a bound when a drop lands on the marker above it", () => {
        const listed = [...grouped.slice(0, 2), marker("active-placeholder"), ...grouped.slice(2)];
        const top = sidebarMarkerId("active-placeholder");
        const target = beside(listed, "heading:H", top)!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        expect(target.bounds).toEqual({ before: null, after: "g1" });
        const [first] = planSidebarGroupMove({
          members: ["h1"],
          target,
          keysById,
          reorderableKeys: writable,
        })!.map(({ orderKey }) => orderKey);
        expect(first! < keysById.get("g1")!).toBe(true);
        // An ungrouped thread stays below every group.
        expect(beside(listed, "c", top)).toBeNull();
        const pinned = [listed[0]!, row("p", "pinned"), ...listed.slice(1)];
        expect(
          resolveSidebarDropTarget(pinned, "p", {
            id: sidebarMarkerId("pinned-divider"),
            place: "after",
          })?.activeOrder,
        ).toEqual(["g1", "g2", "h1", "p", "a", "b", "c"]);
      });
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });

    it("keys only the dragged row when a project folder drop lands at the folder's end", () => {
      // Folder X lists x1, x2, x3; folder Y's rows sit between them in the Active order.
      const activeKeysById = new Map([
        ["x1", "b"],
        ["y1", "d"],
        ["x2", "f"],
        ["x3", "h"],
        ["y2", "j"],
      ]);
      const activeOrder = [...activeKeysById.keys()];
      const target = resolveSidebarFolderDropTarget({
        folder: ["x1", "x2", "x3"].map((key) => row(key, "active")),
        unlisted: new Set(),
        activeOrder,
        pinnedOrder: [],
        activeKey: "x1",
        activeSection: "active",
        point: { id: "x3", place: "after" },
        groupOf: () => null,
        nesting: savedNesting({}),
      });
      expect(target?.activeOrder).toEqual(["y1", "x2", "x3", "x1", "y2"]);
      const plan = planSidebarThreadDrop({
        activeKey: "x1",
        activeSection: "active",
        target: target!,
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        reorderableKeys: new Set(activeOrder),
        activeOrder,
        activeKeysById,
      });
      expect(plan.kind === "move-active" && plan.assignments.map(({ id }) => id)).toEqual(["x1"]);
    });
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 0, 0)).toBe(false);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("applySidebarThreadDrop", () => {
  it("settling a group origin dragged below another group keeps the group below it", () => {
    const groupA = { id: "a", name: "A" };
    const groupB = { id: "b", name: "B" };
    const lifecycle = {
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledAt: null,
      settledOverride: null,
      unsettledAt: null,
    };
    const b1 = { ...lifecycle, id: "b1", createdAt: "2026-06-02T09:00:00.000Z", group: groupB };
    // Reopened after B formed, then its heading was dragged below B.
    const a1 = {
      ...lifecycle,
      id: "a1",
      createdAt: "2026-06-01T09:00:00.000Z",
      settledOverride: "active" as const,
      unsettledAt: "2026-06-03T09:00:00.000Z",
      activeOrderKey: pinOrderKeyBetween(activeThreadSortKey(b1), null)!,
      activeOrderAt: "2026-06-04T09:00:00.000Z",
      group: groupA,
    };
    const a2 = { ...lifecycle, id: "a2", createdAt: "2026-06-05T09:00:00.000Z", group: groupA };
    expect(sortActiveThreadsByOrderKey([a1, b1, a2]).map((thread) => thread.id)).toEqual([
      "b1",
      "a1",
      "a2",
    ]);

    const settled = applySidebarThreadDrop(a1, "settled", "2026-06-06T09:00:00.000Z");
    expect(
      sortActiveThreadsByOrderKey([b1, a2], undefined, [settled, b1, a2]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["b1", "a2"]);
  });
});
