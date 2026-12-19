import { AlarmClockOffIcon, CircleCheckIcon, PinIcon, PinOffIcon, Undo2Icon } from "lucide-react";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import type { SidebarDropVerb as DropVerb } from "../Sidebar.logic";

const dropVerbBadge: Record<DropVerb, ReactNode> = {
  pin: (
    <>
      <PinIcon aria-hidden className="size-3" />
      <T>Pin</T>
    </>
  ),
  unpin: (
    <>
      <PinOffIcon aria-hidden className="size-3" />
      <T>Unpin</T>
    </>
  ),
  settle: (
    <>
      <CircleCheckIcon aria-hidden className="size-3" />
      <T>Settle</T>
    </>
  ),
  unsettle: (
    <>
      <Undo2Icon aria-hidden className="size-3" />
      <T>Un-settle</T>
    </>
  ),
  wake: (
    <>
      <AlarmClockOffIcon aria-hidden className="size-3" />
      <T>Wake</T>
    </>
  ),
};

/** What releasing the pointer now does to the thread. */
export function SidebarDropVerb(props: { verb: DropVerb; className?: string }) {
  return (
    <span
      className={cn(
        "pointer-events-none inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border border-primary/40 bg-primary/10 px-1.5 text-2xs font-medium text-primary",
        props.className,
      )}
    >
      {dropVerbBadge[props.verb]}
    </span>
  );
}
