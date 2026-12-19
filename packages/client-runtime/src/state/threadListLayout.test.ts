import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { editedThreadGroup, groupDraft, threadGroupEdits } from "../threadGroupEditor.ts";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { threadGroupEditTargets } from "./threadGroups.ts";
// Import through the same entry as the apps so threadList.ts initializes before threadListLayout.ts.
import {
  buildThreadListItems,
  buildThreadListRowItems,
  changeThreadSwipe,
  DEFAULT_THREAD_SWIPES,
  partitionThreadList,
  resolveThreadSwipeButtons,
  threadGroupHeadingsEqual,
  threadTitleActions,
  type ThreadListLayout,
} from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

const LOCAL = EnvironmentId.make("local");

function thread(
  id: string,
  options: {
    readonly forkOf?: string;
    readonly title?: string;
    readonly updatedAt?: string;
    readonly settled?: boolean;
    readonly pinnedOrder?: string;
  } = {},
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const instanceId = ProviderInstanceId.make("codex");
  const at = DateTime.makeUnsafe(options.updatedAt ?? "2026-06-01T00:00:00.000Z");
  const raw: OrchestrationV2ThreadShell = {
    id: threadId,
    projectId: ProjectId.make("project"),
    title: options.title ?? id,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make(options.forkOf ?? id),
      parentThreadId: options.forkOf === undefined ? null : ThreadId.make(options.forkOf),
      relationshipToParent: options.forkOf === undefined ? null : "fork",
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: options.settled === true ? "settled" : null,
    settledAt: options.settled === true ? at : null,
    deletedAt: null,
  };
  const shell = presentThreadShell(LOCAL, raw);
  return options.pinnedOrder === undefined
    ? shell
    : { ...shell, pinnedAt: NOW, pinOrderKey: options.pinnedOrder };
}

const rowsOf = (layout: ThreadListLayout) =>
  layout.items.map(({ thread, nesting }) =>
    [
      `${thread.id}@${nesting?.depth ?? 0}`,
      nesting?.hasNested === true
        ? nesting.expanded
          ? "v"
          : `>+${nesting.hiddenNested.length}`
        : "",
    ].join(""),
  );

const build = (
  threads: readonly EnvironmentThreadShell[],
  options: Partial<Parameters<typeof buildThreadListItems>[0]> = {},
) =>
  buildThreadListItems({
    threads,
    environmentId: null,
    searchQuery: "",
    now: NOW,
    settledShelfExpanded: true,
    threadNesting: { collapsedParentKeys: [] },
    ...options,
  });

it("offers the matching pin action in the title menu only for eligible threads", () => {
  const thread = active!;
  expect(threadTitleActions(thread, NOW)?.pin).toBe("pinThread");
  expect(threadTitleActions({ ...thread, pinnedAt: NOW }, NOW)?.pin).toBe("unpinThread");
  expect(threadTitleActions({ ...thread, archivedAt: NOW }, NOW)).toBeNull();
});

it("keeps flat project-folder rows in send order when threads share a hidden group", () => {
  const group = { id: "group-a", name: "Alpha" };
  const at = (minute: number) => `2026-06-01T00:0${minute}:00.000Z`;
  const thread = (id: string, sentAt: string, inGroup: boolean) => ({
    ...active!,
    id: ThreadId.make(id),
    createdAt: at(0),
    latestUserAuthoredMessageAt: sentAt,
    group: inGroup ? group : null,
  });
  const { activeThreads } = partitionThreadList({
    threads: [
      thread("older-grouped", at(1), true),
      thread("latest", at(3), false),
      thread("middle-grouped", at(2), true),
    ],
    now: NOW,
    sortActiveBySend: true,
    isWorking: () => false,
  });
  expect(activeThreads.map((row) => row.id)).toEqual(["latest", "middle-grouped", "older-grouped"]);
});

it("swaps Snooze into full swipe without promoting the second button when snooze is gated", () => {
  const swipes = changeThreadSwipe(DEFAULT_THREAD_SWIPES, "full", "snooze");
  expect(swipes).toEqual({ full: "snooze", secondary: "settle" });
  const defaults = { primary: "settle", secondary: "snooze" } as const;
  expect(resolveThreadSwipeButtons(defaults, swipes, active!, true, true)).toEqual({
    primary: "snooze",
    secondary: "settle",
  });
  const copy = changeThreadSwipe(swipes, "secondary", "copy-thread");
  const gated = { primary: "settle", secondary: null } as const;
  expect(resolveThreadSwipeButtons(gated, copy, active!, true, true)).toEqual({
    primary: null,
    secondary: "copy-thread",
  });
  expect(resolveThreadSwipeButtons(gated, copy, active!, false, true)).toEqual({
    primary: null,
    secondary: null,
  });
  const wake = { primary: "unsnooze", secondary: null } as const;
  expect(resolveThreadSwipeButtons(wake, swipes, active!, true, true)).toEqual(wake);
});

describe("buildThreadListItems", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "list-thread" ? row.item.thread.id : row.type))).toEqual(
      [
        pinned!.id,
        active!.id,
        "list-working-shelf",
        working!.id,
        "list-settled-shelf",
        settledOpen!.id,
      ],
    );
  });

  it("lays out collapsible group headings and shares snooze wake labels", () => {
    const groupA = { id: "group-a", name: "Alpha" };
    const icon = { kind: "lucide", name: "bug", color: "red" } as const;
    const groupB = { id: "group-b", name: "Beta" };
    const wakeAt = "2026-06-03T09:00:00.000Z";
    const threads = [
      {
        ...settledOther!,
        id: ThreadId.make("archived"),
        archivedAt: NOW,
        group: { ...groupA, icon: { ...icon, name: "star" } },
      },
      {
        ...settledOther!,
        id: ThreadId.make("hidden"),
        environmentId: EnvironmentId.make("hidden"),
        group: { ...groupA, icon },
      },
      { ...active!, group: groupA, pullRequests: working!.pullRequests },
      {
        ...working!,
        group: groupA,
        pullRequests: [...working!.pullRequests, ...pinned!.pullRequests],
      },
      { ...pinned!, pinnedAt: null, group: null },
      {
        ...settledOther!,
        id: settledOpen!.id,
        snoozedUntil: wakeAt,
        group: groupB,
      },
      {
        ...settledOther!,
        snoozedUntil: wakeAt,
        group: groupB,
      },
    ];
    const selectedKey = `${settledOpen!.environmentId}:${settledOpen!.id}`;
    const layout = buildThreadListItems({
      threads,
      environmentId: active!.environmentId,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
      selectedThreadKey: selectedKey,
      toggledGroupKeys: new Set([groupA.id]),
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      snoozedShelfExpanded: true,
      snoozeLabelNow: NOW,
    });

    const heading = layout.groupHeadings![0]!.heading;

    expect(heading.group.icon).toEqual(icon);
    expect(threadGroupEditTargets(threads, groupA.id).map((thread) => thread.id)).toEqual([
      "hidden",
      active!.id,
      working!.id,
    ]);
    const draft = groupDraft(groupA, threads);
    expect(editedThreadGroup({ ...draft, name: "Renamed" })?.icon).toEqual(icon);
    expect(editedThreadGroup({ ...draft, iconName: undefined })).toEqual(groupA);
    const live = { ...groupA, name: "Remote", icon: { ...icon, name: "star" } };
    const members = [{ ...active!, group: live }];
    expect(threadGroupEdits({ ...draft, name: "Local" }, members)[0]?.group).toEqual({
      ...live,
      name: "Local",
    });
    expect(threadGroupEdits({ ...draft, iconName: undefined }, members)[0]?.group).toEqual({
      id: groupA.id,
      name: live.name,
    });
    expect(threadGroupHeadingsEqual(heading, { ...heading, group: groupA })).toBe(false);
    expect(rows[0]).toMatchObject({ heading: { pullRequestCount: 2 } });
    // Active groupA is toggled collapsed (no selected thread -> 0 rows under its heading).
    // Snoozed groupB starts collapsed, keeping only the selected thread with groupEnd/groupActive.
    expect(
      rows.map((row) =>
        row.type === "list-group"
          ? `group:${row.heading.section}:${row.heading.group.id}:${row.heading.collapsed}:${row.sharedWakeLabelText !== undefined}`
          : row.type === "list-thread"
            ? `${row.item.thread.id}:end=${row.item.groupEnd === true}:active=${row.item.groupActive === true}:wake=${row.snoozeWakeLabelText !== undefined}:div=${row.showTrailingDivider}`
            : row.type,
      ),
    ).toEqual([
      "group:active:group-a:true:false",
      `${pinned!.id}:end=false:active=false:wake=false:div=false`,
      "list-snoozed-shelf",
      "group:snoozed:group-b:true:true",
      `${settledOpen!.id}:end=true:active=true:wake=false:div=false`,
    ]);
  });
});

describe("buildThreadListItems fork nesting", () => {
  it("lists a fork under its parent, one level deeper", () => {
    expect(
      rowsOf(
        build([
          thread("parent", { updatedAt: "2026-06-01T03:00:00.000Z" }),
          thread("other", { updatedAt: "2026-06-01T02:00:00.000Z" }),
          thread("fork", { forkOf: "parent", updatedAt: "2026-06-01T01:00:00.000Z" }),
        ]),
      ),
    ).toEqual(["parent@0v", "fork@1", "other@0"]);
  });

  it("hides a collapsed parent's forks and reveals the selected one", () => {
    const threads = [
      thread("parent", { updatedAt: "2026-06-01T03:00:00.000Z" }),
      thread("fork", { forkOf: "parent", updatedAt: "2026-06-01T02:00:00.000Z" }),
      thread("fork-of-fork", { forkOf: "fork", updatedAt: "2026-06-01T01:00:00.000Z" }),
    ];
    const threadNesting = { collapsedParentKeys: ["local:parent"] };
    expect(rowsOf(build(threads, { threadNesting }))).toEqual(["parent@0>+2"]);
    expect(
      rowsOf(build(threads, { threadNesting, selectedThreadKey: "local:fork-of-fork" })),
    ).toEqual(["parent@0v", "fork@1v", "fork-of-fork@2"]);
  });

  it("pages Settled by groups so a page never splits a parent from its forks", () => {
    const settled = (id: string, hour: number, forkOf?: string) =>
      thread(id, {
        settled: true,
        updatedAt: `2026-06-01T0${hour}:00:00.000Z`,
        ...(forkOf === undefined ? {} : { forkOf }),
      });
    const layout = build(
      [
        settled("parent", 9),
        settled("old-fork", 1, "parent"),
        settled("other", 8),
        settled("third", 7),
      ],
      { settledLimit: 1 },
    );
    expect(rowsOf(layout)).toEqual(["parent@0v", "old-fork@1"]);
    expect(layout.hiddenSettledCount).toBe(2);
  });

  it("keeps a group at its parent's position in the manually ordered Pinned section", () => {
    expect(
      rowsOf(
        build([
          thread("fork", { forkOf: "parent", pinnedOrder: "a0" }),
          thread("other", { pinnedOrder: "a1" }),
          thread("parent", { pinnedOrder: "a2" }),
        ]),
      ),
    ).toEqual(["other@0", "parent@0v", "fork@1"]);
  });

  it("nests a matching fork under its parent in search only when the parent matches", () => {
    const threads = [
      thread("parent", { title: "Refactor router" }),
      thread("fork", { forkOf: "parent", title: "Refactor router tests" }),
      thread("lonely-fork", { forkOf: "unmatched", title: "Refactor router docs" }),
      thread("unmatched", { title: "Something else" }),
    ];
    expect(rowsOf(build(threads, { searchQuery: "refactor router" }))).toEqual(
      expect.arrayContaining(["parent@0v", "fork@1", "lonely-fork@0"]),
    );
    expect(rowsOf(build(threads, { searchQuery: "refactor router" }))).toHaveLength(3);
  });

  it("lists flat without fork nesting", () => {
    expect(
      rowsOf(
        buildThreadListItems({
          threads: [
            thread("parent", { updatedAt: "2026-06-01T03:00:00.000Z" }),
            thread("other", { updatedAt: "2026-06-01T02:00:00.000Z" }),
            thread("fork", { forkOf: "parent", updatedAt: "2026-06-01T01:00:00.000Z" }),
          ],
          environmentId: null,
          searchQuery: "",
          now: NOW,
        }),
      ),
    ).toEqual(["parent@0", "other@0", "fork@0"]);
  });
});
