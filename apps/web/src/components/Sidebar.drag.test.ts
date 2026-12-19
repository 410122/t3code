import { describe, expect, it } from "vite-plus/test";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  createSidebarCollisionDetection,
  createSidebarGroupSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
  sidebarDropPlace,
} from "./Sidebar.drag";
import {
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(items: readonly SidebarListItem[], active: string, over: string) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const height =
      item.kind === "group" || (item.kind === "thread" && item.group !== undefined)
        ? 36
        : item.kind === "thread"
          ? item.section === "pinned" || item.section === "active"
            ? 82
            : 36
          : boundary
            ? 24
            : item.marker.endsWith("placeholder")
              ? 0
              : 32;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

describe("sidebar collision detection", () => {
  // regression: a group taller than the rows above it could not reach the first slot, because
  // the label clamp stops its heading before the middle of the block gets near the first row.
  it("moves a group by its leading edge and skips its own members", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      marker("active-placeholder"),
      thread("a", "active"),
      thread("b", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      ...["g1", "g2", "g3", "g4"].map((key): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group: "G",
      })),
      thread("c", "active"),
      settledHeader,
    ];
    const { rects, activeIndex } = layout(items, "heading", "heading");
    const home = rects[activeIndex]!;
    const rectOf = (id: string) =>
      rects[items.findIndex((item) => sidebarListItemId(item) === id)]!;
    const checked: string[] = [];
    const detect = createSidebarCollisionDetection(items, (id) => {
      checked.push(id);
      return true;
    });
    const over = (top: number) => {
      const collisionRect = { ...home, top, bottom: top + home.height };
      return detect({
        active: {
          id: "heading",
          data: { current: {} },
          rect: { current: { initial: home, translated: collisionRect } },
        },
        collisionRect,
        droppableRects: new Map(
          items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
        ),
        droppableContainers: [],
        pointerCoordinates: null,
      })[0]?.id;
    };
    expect(over(home.top + 20)).toBe("heading");
    expect(checked).toEqual([]);
    // The top edge passes the middle of the row above: one row up.
    expect(over(rectOf("b").top + 40)).toBe("b");
    // The heading rests on the first row while the middle of the block is still far below it.
    expect(over(rectOf("a").top)).toBe(sidebarMarkerId("active-placeholder"));
    // The bottom edge passes the middle of the row below the last member.
    expect(over(home.top + 42)).toBe("c");
    expect(checked).not.toContain("g1");
  });
});

describe("sidebar drop place", () => {
  const group = (key: string, hidden = false): SidebarListItem => ({
    kind: "thread",
    key,
    section: "pinned",
    group: key[0]!,
    ...(hidden ? { hidden: true } : {}),
  });
  const items: SidebarListItem[] = [
    pinnedHeader,
    { kind: "group", key: "G", section: "pinned", group: "g" },
    group("g1"),
    { kind: "group", key: "H", section: "pinned", group: "h", collapsed: true },
    group("h1", true),
    divider,
    marker("active-placeholder"),
    thread("a", "active"),
    thread("b", "active"),
    settledHeader,
    thread("s", "settled"),
    thread("t", "settled"),
  ];
  const [before, into, after] = ["before", "into", "after"];
  // From the top of the row: at its edge, a third, two thirds, and at its other edge.
  it.each([
    { drag: "a", over: "b", places: [before, into, into, after] },
    // Its own row takes no drop, only a change of level.
    { drag: "a", over: "a", places: [before, before, before, before] },
    // Settled has no order of its own, so a whole row nests one of its threads.
    { drag: "s", over: "t", places: [into, into, into, into] },
    { drag: "a", over: "t", places: [before, into, into, after] },
    { drag: "a", over: "G", places: [before, into, into, into] },
    { drag: "a", over: "H", places: [before, into, into, after] },
    { drag: "a", over: sidebarMarkerId("pinned-header"), places: [after, after, after, after] },
    { drag: "a", over: sidebarMarkerId("pinned-divider"), places: [before, before, after, after] },
    { drag: "a", over: sidebarMarkerId("settled-header"), places: [before, after, after, after] },
  ])("$drag over $over drops $places", ({ drag, over, places }) => {
    expect([0.2, 0.3, 0.7, 0.8].map((depth) => sidebarDropPlace(items, drag, over, depth))).toEqual(
      places,
    );
  });
});

describe("sidebar group projection", () => {
  const items: SidebarListItem[] = [
    pinnedHeader,
    divider,
    thread("a", "active"),
    { kind: "group", key: "heading", section: "active", group: "G" },
    { kind: "thread", key: "g1", section: "active", group: "G" },
    { kind: "thread", key: "g2", section: "active", group: "G" },
    settledHeader,
    marker("settled-placeholder"),
  ];
  const offset = (args: ReturnType<typeof layout>, id: string) =>
    createSidebarGroupSortingStrategy(items)({
      ...args,
      index: items.findIndex((item) => sidebarListItemId(item) === id),
    })?.y;

  it("moves a group heading with its members and keeps the rows outside its section", () => {
    const args = layout(items, "heading", "a");
    expect(["a", "g1", "g2"].map((id) => offset(args, id))).toEqual([111, -83, -83]);
    expect(offset(args, sidebarMarkerId("settled-header"))).toBe(0);
  });
});

describe("lifted card clearance", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  const apply = (cardTop: number, cardHeight: number, y: number, listTop = 136, offset = 32) =>
    restrictBelowSidebarLabel(
      {
        transform: { ...stationary, y },
        containerNodeRect: rect(listTop, 500),
        draggingNodeRect: rect(cardTop, cardHeight),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      },
      offset,
    );

  // regression: #10453 the label clamp must not swallow drags that are already below it
  it("preserves pointer movement below the label", () => {
    expect(apply(511, 36, -200).y).toBe(-200);
  });
});

describe("carried group rows", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  // A 416px viewport at y=100 over 520px of content; the heading starts at y=442.
  const apply = (y: number, scrollTop: number, carriedHeight = 74) =>
    restrictCarriedRowsToScrollContent(
      {
        transform: { ...stationary, y },
        containerNodeRect: null,
        draggingNodeRect: rect(442, 36),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [{ scrollTop } as Element],
        scrollableAncestorRects: [rect(100, 416)],
        windowRect: null,
      },
      { height: carriedHeight, contentHeight: 520 },
    );

  // regression: #52953 members carried past the content end grew the scroll range without limit
  it("stops the heading where its members reach the end of the scroll content", () => {
    expect(apply(200, 0).y).toBe(620 - 74 - 478);
    expect(apply(200, 104).y).toBe(516 - 74 - 478);
  });

  it("lets a group whose members already run past the fold follow the pointer", () => {
    expect(apply(40, 0).y).toBe(40);
    expect(apply(-40, 0).y).toBe(-40);
  });
});
