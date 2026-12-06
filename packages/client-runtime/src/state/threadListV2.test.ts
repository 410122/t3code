import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
// Through the entry apps import, which evaluates threadListV2.ts before threadList.ts.
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  type ThreadListV2Layout,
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

const rowsOf = (layout: ThreadListV2Layout) =>
  layout.items.map(({ thread, nesting }) =>
    [
      `${thread.id}@${nesting?.depth ?? 0}`,
      nesting?.hasForks === true
        ? nesting.expanded
          ? "v"
          : `>+${nesting.hiddenForks.length}`
        : "",
    ].join(""),
  );

const build = (
  threads: readonly EnvironmentThreadShell[],
  options: Partial<Parameters<typeof buildThreadListV2Items>[0]> = {},
) =>
  buildThreadListV2Items({
    threads,
    environmentId: null,
    searchQuery: "",
    now: NOW,
    settledShelfExpanded: true,
    forkNesting: { collapsedParentKeys: [] },
    ...options,
  });

describe("buildThreadListV2Items", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListV2Items({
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

    const rows = buildThreadListV2ListItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "v2-thread" ? row.item.thread.id : row.type))).toEqual([
      pinned!.id,
      active!.id,
      "v2-working-shelf",
      working!.id,
      "v2-settled-shelf",
      settledOpen!.id,
    ]);
  });
});

describe("buildThreadListV2Items fork nesting", () => {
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
    const forkNesting = { collapsedParentKeys: ["local:parent"] };
    expect(rowsOf(build(threads, { forkNesting }))).toEqual(["parent@0>+2"]);
    expect(
      rowsOf(build(threads, { forkNesting, selectedThreadKey: "local:fork-of-fork" })),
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
        buildThreadListV2Items({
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
