import { DndContext, type DragEndEvent } from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type PropsWithChildren, useEffect } from "react";

export function useSortableColorLayer(id: string, disabled = false) {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });
  // Follow the active row so cancellation and unmount also restore the cursor.
  useEffect(() => {
    if (!isDragging) return;
    document.body.classList.add("is-dragging");
    return () => document.body.classList.remove("is-dragging");
  }, [isDragging]);
  return {
    ref: setNodeRef,
    style: {
      transform: CSS.Transform.toString(transform),
      transition,
      zIndex: isDragging ? "100" : "auto",
      opacity: isDragging ? 0.3 : 1,
    },
    handleProps: {
      ...attributes,
      ...listeners,
      ref: setActivatorNodeRef,
      "aria-label": `Reorder layer ${id}`,
    },
  };
}

export function reorderColorLayers(names: string[], source: string, target: string) {
  const from = names.indexOf(source);
  const to = names.indexOf(target);
  return from < 0 || to < 0 || from === to ? names : arrayMove(names, from, to);
}

export function ColorLayerSorting({
  names,
  onChange,
  autoScroll = true,
  children,
}: PropsWithChildren<{
  names: string[];
  onChange?: (order: string[]) => void;
  autoScroll?: boolean;
}>) {
  function onDragEnd({ active, over }: DragEndEvent) {
    if (typeof active.id !== "string" || typeof over?.id !== "string") return;
    const order = reorderColorLayers(names, active.id, over.id);
    if (order !== names) onChange?.(order);
  }
  return (
    <DndContext autoScroll={autoScroll} onDragEnd={onDragEnd}>
      <SortableContext items={names} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}
