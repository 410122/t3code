import { useAtomValue } from "@effect/atom-react";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListGroupHeading } from "@t3tools/client-runtime/state/thread-list";
import { useMemo, useState } from "react";
import { AsyncResult } from "effect/reactivity";
import { toggleCollapsedKey } from "@t3tools/client-runtime/state/thread-nesting";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

const NO_COLLAPSED_FORK_PARENTS: readonly string[] = [];

/** Collapsing a group that holds the open thread hides it until the selection changes. */
export function useNestedRevealDismissal(selectedThreadKey: string | null) {
  const [reveal, setReveal] = useState({ selectedKey: selectedThreadKey, dismissed: false });
  if (reveal.selectedKey !== selectedThreadKey) {
    setReveal({ selectedKey: selectedThreadKey, dismissed: false });
  }
  return {
    revealThreadKey:
      reveal.dismissed && reveal.selectedKey === selectedThreadKey ? null : selectedThreadKey,
    // Independent of the selection, so rows keep the same toggle handler across navigation.
    dismissReveal: () => setReveal((current) => ({ ...current, dismissed: true })),
  };
}

export function useThreadListShelfPreferences() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled !== false;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const collapsedForkParentKeys =
    (loaded ? preferencesResult.value.threadListCollapsedForkParents : undefined) ??
    NO_COLLAPSED_FORK_PARENTS;
  const boringSidebarEnabled = loaded && preferencesResult.value.boringSidebarEnabled === true;
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const toggledGroups = loaded ? preferencesResult.value.threadListToggledGroups : null;
  const toggledGroupKeys = useMemo(() => new Set(toggledGroups ?? []), [toggledGroups]);

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };
  const toggleProjectFolder = (folderKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedProjectFolders ?? []);
        if (!next.delete(folderKey)) next.add(folderKey);
        return { threadListCollapsedProjectFolders: [...next] };
      },
    });
  };

  const setNestedCollapsed = (parentThreadKey: string, collapsed: boolean) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const keys = current.threadListCollapsedForkParents ?? NO_COLLAPSED_FORK_PARENTS;
        return {
          threadListCollapsedForkParents: toggleCollapsedKey(keys, parentThreadKey, collapsed),
        };
      },
    });
  };

  const expandNested = (threadKey: string) => {
    if (collapsedForkParentKeys.includes(threadKey)) setNestedCollapsed(threadKey, false);
  };

  const toggleThreadGroup = ({ section, group }: ThreadListGroupHeading) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListToggledGroups: toggleThreadGroupCollapse(
          current.threadListToggledGroups ?? [],
          section,
          group.id,
        ),
      }),
    });
  };

  return {
    loaded,
    collapsedForkParentKeys,
    setNestedCollapsed,
    expandNested,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
