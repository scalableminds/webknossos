import { useCallback, useState } from "react";

// Hidden FlexLayout tabs stay mounted. Suspend their expensive content or keyboard shortcuts.
export function useTabVisibility() {
  const [isTabVisible, setVisible] = useState(true);
  const tabRef = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries[entries.length - 1].isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { tabRef, isTabVisible };
}
