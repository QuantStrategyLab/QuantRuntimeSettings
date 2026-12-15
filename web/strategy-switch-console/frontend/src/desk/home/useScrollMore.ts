import { useEffect, useRef, useState } from "react";

/** True while a horizontally scrolling row still has content beyond its right edge. */
export function hasMoreToScroll(scrollLeft: number, clientWidth: number, scrollWidth: number, slack = 2): boolean {
  return scrollWidth - clientWidth - scrollLeft > slack;
}

/** Ref + flag for a scroll row: the flag drives a fade at the right edge so cut-off chips are visibly scrollable. */
export function useScrollMore<T extends HTMLElement>(dep: unknown) {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setMore(hasMoreToScroll(node.scrollLeft, node.clientWidth, node.scrollWidth));
    update();
    node.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      node.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [dep]);
  return { ref, more };
}
