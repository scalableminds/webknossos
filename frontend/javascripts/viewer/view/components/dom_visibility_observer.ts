import { type ReactNode, useEffect, useState } from "react";

type Props = {
  targetId: string;
  children: (isVisibleInDom: boolean) => ReactNode;
};

// Hidden layout tabs can skip expensive rendering and disable their shortcuts.
export default function DomVisibilityObserver({ targetId, children }: Props) {
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;

    // Entries are in chronological order, so the last one is the current state.
    const observer = new IntersectionObserver((entries) => {
      const latestEntry = entries.at(-1);
      if (latestEntry != null) setIsVisible(latestEntry.isIntersecting);
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    function observeTarget() {
      const target = document.getElementById(targetId);
      if (target != null) {
        observer.observe(target);
      } else {
        // The layout may mount the tab after its contents.
        timeout = setTimeout(observeTarget, 1000);
      }
    }

    observeTarget();
    return () => {
      clearTimeout(timeout);
      observer.disconnect();
    };
  }, [targetId]);

  return children(isVisible);
}
