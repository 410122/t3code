import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ExplainPreset, SideChatExplainSettings } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import {
  getClientSettings,
  isClientSettingsHydrated,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Builds on the latest saved value, so edits made elsewhere in the section are kept. */
function updateExplainSettings(
  change: (current: SideChatExplainSettings) => SideChatExplainSettings,
) {
  // Before hydration the defaults would replace the saved presets.
  if (!isClientSettingsHydrated()) return;
  void updateClientSettings({ sideChatExplain: change(getClientSettings().sideChatExplain) });
}

function updatePresets(change: (presets: readonly ExplainPreset[]) => readonly ExplainPreset[]) {
  updateExplainSettings((current) => ({ ...current, presets: [...change(current.presets)] }));
}

function updatePreset(id: string, patch: Partial<ExplainPreset>) {
  updatePresets((presets) =>
    presets.map((preset) => (preset.id === id ? { ...preset, ...patch } : preset)),
  );
}

function movePreset(id: string, steps: number) {
  updatePresets((presets) => {
    const from = presets.findIndex((preset) => preset.id === id);
    const to = from + steps;
    if (from === -1 || to < 0 || to >= presets.length) return presets;
    return arrayMove([...presets], from, to);
  });
}

/** Device-local, so the Threads page shows it only in global scope. */
export function SideChatExplainSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const presets = useClientSettings((settings) => settings.sideChatExplain.presets);

  return (
    <SettingsSection
      id="side-chat-explain"
      title={gt`Explain in side chat`}
      description={gt`Select text in an assistant response, then choose Explain in side chat to open a side chat for each enabled preset. Each side chat starts from this thread's conversation.`}
    >
      <SettingsRow
        devicePreference
        {...setting("side-chat-explain-presets")}
        description={gt`Each preset sends its prompt followed by the selection, in a side chat named after it. With no preset enabled, one side chat asks to explain the selection.`}
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              updatePresets((current) => [
                ...current,
                {
                  id: randomUUID(),
                  enabled: true,
                  name: "",
                  kind: "prompt",
                  skill: "",
                  prompt: "",
                },
              ])
            }
          >
            <PlusIcon />
            <T>Add prompt preset</T>
          </Button>
        }
      >
        {presets.length > 0 ? (
          <div className="mt-3 pb-2">
            <ExplainPresetList presets={presets} />
          </div>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

/** Keyboard users reorder with the step buttons. */
function ExplainPresetList(props: { readonly presets: readonly ExplainPreset[] }) {
  const gt = useGT();
  const { presets } = props;
  const ids = presets.map((preset) => preset.id);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = ids.indexOf(String(event.active.id));
    const to = ids.indexOf(String(event.over.id));
    if (from !== -1 && to !== -1) movePreset(String(event.active.id), to - from);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol
          aria-label={gt`Explain presets, in side chat order`}
          className="divide-y divide-border/60 rounded-lg border border-border/60"
        >
          {presets.map((preset, index) => (
            <ExplainPresetRow
              key={preset.id}
              preset={preset}
              position={index + 1}
              count={presets.length}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function ExplainPresetRow(props: {
  readonly preset: ExplainPreset;
  readonly position: number;
  readonly count: number;
}) {
  const gt = useGT();
  const { preset, position } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: preset.id });
  const nameField = useDraftText(preset.name, (name) => updatePreset(preset.id, { name }));
  const promptField = useDraftText(preset.prompt, (prompt) => updatePreset(preset.id, { prompt }));

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      aria-label={gt`Explain preset ${{ number: position }}`}
      className={cn(
        "flex items-start gap-2 py-2 ps-1.5 pe-1.5",
        isDragging && "relative z-10 rounded-lg bg-background shadow-md",
      )}
    >
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden
        className="mt-1 flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-2", !preset.enabled && "opacity-64")}>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            {...nameField}
            size="sm"
            className="w-full sm:w-56"
            aria-label={gt`Preset name`}
            placeholder={gt`Name, shown as the side chat title`}
          />
        </div>
        {preset.kind === "prompt" ? (
          <Textarea
            {...promptField}
            size="sm"
            aria-label={gt`Preset prompt`}
            placeholder={gt`What to ask about the selection. Blank asks to explain it.`}
          />
        ) : null}
      </div>
      <span className="mt-0.5 flex shrink-0 items-center gap-0.5">
        <Switch
          size="sm"
          className="me-1"
          checked={preset.enabled}
          onCheckedChange={(checked) => updatePreset(preset.id, { enabled: Boolean(checked) })}
          aria-label={gt`Use preset ${{ number: position }}`}
        />
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={position === 1}
          aria-label={gt`Move preset ${{ number: position }} up`}
          onClick={() => movePreset(preset.id, -1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={position === props.count}
          aria-label={gt`Move preset ${{ number: position }} down`}
          onClick={() => movePreset(preset.id, 1)}
        >
          <ArrowDownIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Delete preset ${{ number: position }}`}
          onClick={() => updatePresets((current) => current.filter(({ id }) => id !== preset.id))}
        >
          <Trash2Icon />
        </Button>
      </span>
    </li>
  );
}

/**
 * Typing stays in a local draft and saves on blur, so each keystroke neither rewrites the
 * client settings nor loses characters to a save echoing back.
 */
function useDraftText(value: string, commit: (value: string) => void) {
  const [draft, setDraft] = useState(value);
  const [source, setSource] = useState(value);
  if (source !== value) {
    setSource(value);
    setDraft(value);
  }
  return {
    value: draft,
    onChange: (event: { readonly target: { readonly value: string } }) =>
      setDraft(event.target.value),
    onBlur: () => {
      if (draft !== value) commit(draft);
    },
  };
}
