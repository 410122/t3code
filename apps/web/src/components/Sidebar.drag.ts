import type { CollisionDetection, Modifier } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  isSidebarShelfHeader,
  isTimeSorted,
  resolveSidebarDropTarget,
  sidebarListItemId,
  type SidebarDropPlace,
  type SidebarDropPoint,
  type SidebarListItem,
} from "./Sidebar.logic";

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
// A row re-renders when its transform is a new object. Most rows keep their offset when the drop
// slot changes, so each offset has one object.
const offsets = new Map<number, typeof stationary>([[0, stationary]]);
function offsetBy(distance: number) {
  const y = Math.round(distance * 100) / 100;
  let offset = offsets.get(y);
  if (!offset) {
    if (offsets.size > 2000) offsets.clear();
    offsets.set(y, (offset = { ...stationary, y }));
  }
  return offset;
}
type Row = Exclude<SidebarListItem, { kind: "marker" }>;
type Layout = Parameters<SortingStrategy>[0];
const endsSection = (item: SidebarListItem) =>
  item.kind === "marker" && (item.marker === "pinned-divider" || isSidebarShelfHeader(item));

/**
 * The row a dragged group is over. A heading and its member rows move as one block, which can be
 * taller than the room it has to travel. So its leading edge picks the slot: the top edge on the
 * way up, the bottom edge on the way down. Crossing the middle of a row moves the block past it.
 * The block stays in its section, and its own members are not targets.
 */
function groupDragOver(
  items: readonly SidebarListItem[],
  heading: Extract<Row, { kind: "group" }>,
  { droppableRects: rects, collisionRect }: Parameters<CollisionDetection>[0],
  valid: (id: string) => boolean,
) {
  const home = rects.get(heading.key);
  if (!home) return heading.key;
  const start = items.indexOf(heading);
  let end = start + 1;
  let height = home.height;
  for (let item = items[end]; item?.kind === "thread" && item.group === heading.group;) {
    height = Math.max(height, (rects.get(item.key)?.bottom ?? home.bottom) - home.top);
    item = items[++end];
  }
  const up = collisionRect.top < home.top;
  const edge = collisionRect.top + (up ? 0 : height);
  // The rows whose middle the edge crossed, nearest first.
  const crossed: string[] = [];
  for (let index = up ? start - 1 : end; index >= 0 && index < items.length; index += up ? -1 : 1) {
    const item = items[index]!;
    if (endsSection(item)) break;
    const id = sidebarListItemId(item);
    const rect = rects.get(id);
    if (!rect) continue;
    const middle = rect.top + rect.height / 2;
    if (up ? middle < edge : middle > edge) break;
    crossed.push(id);
  }
  return crossed.findLast(valid) ?? heading.key;
}

export function restrictBelowSidebarLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number,
) {
  if (!containerNodeRect || !draggingNodeRect) return transform;
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

/**
 * Keeps the rows a lifted group heading carries above the end of the scroll content, measured at
 * pickup. Carried rows past it grow the scroll range, and autoscroll then chases them without end.
 */
export function restrictCarriedRowsToScrollContent(
  {
    transform,
    draggingNodeRect,
    scrollableAncestors,
    scrollableAncestorRects,
  }: Parameters<Modifier>[0],
  carried: { height: number; contentHeight: number } | null,
) {
  const scroller = scrollableAncestors[0];
  const bounds = scrollableAncestorRects[0];
  if (!carried || !scroller || !bounds || !draggingNodeRect) return transform;
  // Modifiers see the on-screen offset; dnd-kit adds the scroll delta afterwards.
  const contentBottom = bounds.top + carried.contentHeight - scroller.scrollTop;
  const maximumY = contentBottom - carried.height - draggingNodeRect.bottom;
  return transform.y > maximumY ? { ...transform, y: maximumY } : transform;
}

/** Moves a group by its heading. A dragged thread leaves every row in place and picks no row here. */
export function createSidebarCollisionDetection(
  items: readonly SidebarListItem[],
  isValidTarget: (id: string) => boolean,
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const valid = (id: string) => {
    const known = validity.get(id) ?? isValidTarget(id);
    validity.set(id, known);
    return known;
  };
  return (args) => {
    const source = items.find((item) => item.kind === "group" && item.key === args.active.id);
    return source?.kind === "group" ? [{ id: groupDragOver(items, source, args, valid) }] : [];
  };
}

/** Which side of the row under it a dragged heading lands on: past it, the way the drag goes. */
export function sidebarGroupDropPoint(
  items: readonly SidebarListItem[],
  heading: string,
  overId: string,
): SidebarDropPoint {
  const indexOf = (id: string) => items.findIndex((item) => sidebarListItemId(item) === id);
  return { id: overId, place: indexOf(overId) > indexOf(heading) ? "after" : "before" };
}

/** Opens the slot a dragged group lands in. Its section's rows shift, and nothing else does. */
export function createSidebarGroupSortingStrategy(
  items: readonly SidebarListItem[],
): SortingStrategy {
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];

  function project({ rects, activeIndex, overIndex }: Layout) {
    const active = items[activeIndex];
    const over = items[overIndex];
    const result: ReturnType<SortingStrategy>[] = [];
    if (active?.kind !== "group" || !over) return result;
    const point = sidebarGroupDropPoint(items, active.key, sidebarListItemId(over));
    const target = resolveSidebarDropTarget(items, active.key, point);
    // Rows a collapsed thread or group hides have no rect.
    const order = (target?.rows ?? []).flatMap((key) => {
      const index = indices.get(key);
      return index !== undefined && rects[index] ? [index] : [];
    });
    let top = rects[Math.min(...order)]?.top ?? 0;
    for (const index of order) {
      const rect = rects[index]!;
      result[index] = offsetBy(top - rect.top);
      top += rect.height + 1;
    }
    result[activeIndex] = stationary;
    return result;
  }

  return (args) => {
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = project(args);
    }
    return transforms[args.index] ?? stationary;
  };
}

/**
 * Which part of the row at `point` a dragged thread is over. The middle half of a thread takes it
 * in, and the quarter at each edge is the slot there. `depth` is how far down the row the pointer
 * is, from 0 to 1.
 */
export function sidebarDropPlace(
  items: readonly SidebarListItem[],
  activeKey: string,
  overId: string,
  depth: number,
): SidebarDropPlace | null {
  const index = items.findIndex((item) => sidebarListItemId(item) === overId);
  const over = items[index];
  if (!over) return null;
  const edge = depth < 0.25 ? "before" : depth >= 0.75 ? "after" : null;
  if (over.kind === "thread") {
    // Over its own row the drag only picks a level.
    if (over.key === activeKey) return "before";
    const active = items.find((item) => item.kind === "thread" && item.key === activeKey);
    const ownTime =
      active?.kind === "thread" && active.section === over.section && isTimeSorted(over.section);
    return ownTime ? "into" : (edge ?? "into");
  }
  if (over.kind === "group") {
    if (edge !== "after") return edge ?? "into";
    const next = items.slice(index + 1).find((item) => item.kind !== "thread" || !item.hidden);
    // The slot under an open group's heading is in the group, and so is the heading.
    return next?.kind === "thread" && next.group === over.group ? "into" : "after";
  }
  if (over.marker === "pinned-divider") return depth < 0.5 ? "before" : "after";
  if (!isSidebarShelfHeader(over)) return "after";
  // The first shelf's header ends Active, in a list with no room between the two.
  const first = items.findIndex(isSidebarShelfHeader) === index;
  return first && (over.marker !== "settled-header" || edge === "before") ? "before" : "after";
}

/** The list item drawn at `y`, and how far down it that is. */
export function sidebarItemAt(list: HTMLElement, y: number): { id: string; depth: number } | null {
  const viewport = list.closest('[data-slot="scroll-area-viewport"]')?.getBoundingClientRect();
  const visibleY = viewport ? Math.min(Math.max(y, viewport.top), viewport.bottom - 1) : y;
  const rows = list.children;
  const idAt = (index: number) => (rows[index] as HTMLElement | undefined)?.dataset.sidebarItem;
  // Rows are in order down the list, so a search reads a few of them, not every one.
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.getBoundingClientRect().top <= visibleY) low = middle + 1;
    else high = middle;
  }
  const next = (from: number) => {
    for (let index = from; index < rows.length; index += 1) {
      const id = idAt(index);
      if (id !== undefined) return { id, depth: 0 };
    }
    return null;
  };
  let index = low - 1;
  while (index >= 0 && idAt(index) === undefined && rows[index]!.clientHeight === 0) index -= 1;
  const id = idAt(index);
  if (id === undefined) {
    // A control under the rows of a project folder ends them. Anything else comes before a row.
    const above = idAt(index - 1);
    const isFolder = (rows[index] as HTMLElement | undefined)?.hasAttribute("data-sidebar-folder");
    return above === undefined || isFolder ? next(index + 1) : { id: above, depth: 1 };
  }
  const rect = rows[index]!.getBoundingClientRect();
  if (visibleY > rect.bottom + 1) {
    // A shelf at the bottom of a short list leaves free space above it, which ends the rows there.
    let below = index + 1;
    while (idAt(below) === undefined && rows[below]?.clientHeight === 0) below += 1;
    const shelf = idAt(below);
    return shelf === undefined ? { id, depth: 1 } : { id: shelf, depth: 0 };
  }
  return { id, depth: rect.height > 0 ? (visibleY - rect.top) / rect.height : 1 };
}
