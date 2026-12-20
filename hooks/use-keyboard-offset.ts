"use client";

import { useEffect } from "react";

export function useKeyboardOffset() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let raf: number | null = null;
    const apply = () => {
      raf = null;
      const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty("--keyboard-offset", `${offset}px`);
    };
    const schedule = () => {
      if (raf !== null) return;
      raf = window.requestAnimationFrame(apply);
    };
    apply();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    return () => {
      if (raf !== null) window.cancelAnimationFrame(raf);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      document.documentElement.style.setProperty("--keyboard-offset", "0px");
    };
  }, []);
}
