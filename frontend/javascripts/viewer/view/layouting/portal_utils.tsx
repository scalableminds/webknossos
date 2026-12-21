import { document } from "libs/window";
import { type CSSProperties, type ReactNode, useCallback } from "react";
import { createPortal } from "react-dom";

// A toolbar can render before its target mounts or move between layouts.
// Keep its DOM node stable so its children stay mounted in either case.
const portalTargetNodes = new Map<string, HTMLDivElement>();

function getOrCreatePortalTargetNode(id: string) {
  let node = portalTargetNodes.get(id);
  if (!node) {
    node = document.createElement("div");
    node.id = `portal-${id}`;
    portalTargetNodes.set(id, node);
  }
  return node;
}

export function PortalTarget({ portalId, style }: { portalId: string; style?: CSSProperties }) {
  const attach = useCallback(
    (target: HTMLDivElement | null) => {
      if (!target) return;
      const node = getOrCreatePortalTargetNode(portalId);
      target.appendChild(node);
      return () => {
        if (node.parentNode === target) node.remove();
      };
    },
    [portalId],
  );
  return <div ref={attach} style={style} />;
}

export function RenderToPortal({ children, portalId }: { children: ReactNode; portalId: string }) {
  const portalEl = getOrCreatePortalTargetNode(portalId);
  return createPortal(children, portalEl);
}
