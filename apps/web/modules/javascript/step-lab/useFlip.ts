import { gsap } from "gsap";
import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Animates every element with a data-flip="unique-id" inside `ref` when `key` changes:
 * elements that stayed slide from their old place to the new one, new elements pop in.
 * `seconds` 0 turns it off (first render, scrubbing, reduced motion).
 */
export function useFlip(ref: RefObject<HTMLElement | null>, key: unknown, seconds: number) {
  const rects = useRef(new Map<string, DOMRect>());

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const els = [...root.querySelectorAll<HTMLElement>("[data-flip]")];
    if (els.length) {
      gsap.killTweensOf(els);
      gsap.set(els, { clearProps: "transform,opacity" });
    }
    const now = new Map(els.map((el) => [el.dataset.flip!, el.getBoundingClientRect()]));
    if (seconds > 0)
      for (const el of els) {
        const from = rects.current.get(el.dataset.flip!),
          to = now.get(el.dataset.flip!)!;
        if (!from) gsap.from(el, { opacity: 0, scale: 0.9, duration: seconds * 0.8, ease: "power2.out", clearProps: "transform,opacity" });
        else if (Math.abs(from.left - to.left) > 1 || Math.abs(from.top - to.top) > 1)
          gsap.fromTo(el, { x: from.left - to.left, y: from.top - to.top }, { x: 0, y: 0, duration: seconds, ease: "power3.inOut", clearProps: "transform" });
      }
    rects.current = now;
    return () => {
      if (els.length) gsap.killTweensOf(els);
    };
    // positions are compared once per step, not on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
