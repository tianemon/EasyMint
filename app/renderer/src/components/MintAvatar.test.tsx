// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useThemeStore } from "../stores/theme-store";
import { MintAvatar } from "./MintAvatar";

it("renders the canonical light and dark artwork, keeping blink timing under app control", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = useThemeStore.getState().effective;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const fills = (svg: SVGSVGElement) => [...svg.querySelectorAll("[fill]")].map((el) => el.getAttribute("fill"));

  try {
    await act(async () => {
      useThemeStore.setState({ effective: "light" });
      root.render(<><MintAvatar /><MintAvatar /></>);
    });
    const [first, second] = host.querySelectorAll("svg");
    if (!first || !second) throw new Error("Expected two mounted Mint avatars");
    expect(fills(first)).toEqual(["#A7E3C5", "#FFFFFF", "#438C70", "#438C70", "#192722", "#192722", "#79BDA0"]);
    const clip = first.querySelector("clipPath")!.id;
    expect(clip).not.toBe(second.querySelector("clipPath")!.id);
    expect(first.querySelector("g")!.getAttribute("clip-path")).toBe(`url(#${clip})`);
    expect(first.querySelectorAll("animate")).toHaveLength(0);

    await act(async () => useThemeStore.setState({ effective: "dark" }));
    const dark = host.querySelector("svg")!;
    expect(fills(dark)).toEqual(["#1C202A", "#F2F2F2", "#94F0C7", "#94F0C7", "#0E1118", "#0E1118", "#2A303F"]);
    expect([...dark.querySelectorAll("ellipse")].map((el) => el.getAttribute("rx"))).toEqual(["25.92", "25.74"]);
  } finally {
    await act(async () => root.unmount());
    useThemeStore.setState({ effective: previous });
    host.remove();
    vi.unstubAllGlobals();
  }
});
