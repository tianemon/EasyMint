import { useEffect, useState } from "react";

export const defaultSidebarPercent = 15;

export function useDisplayWidth() {
  const [displayWidth, setDisplayWidth] = useState(() => window.screen.width);
  useEffect(() => {
    // Moving between displays can change the screen width without resizing the window.
    const display = window.matchMedia(`(device-width: ${displayWidth}px)`);
    const measure = () => {
      if (window.screen.width > 0) setDisplayWidth(window.screen.width);
    };
    display.addEventListener("change", measure);
    window.addEventListener("resize", measure);
    return () => {
      display.removeEventListener("change", measure);
      window.removeEventListener("resize", measure);
    };
  }, [displayWidth]);
  return displayWidth;
}
