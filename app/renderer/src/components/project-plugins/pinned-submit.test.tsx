// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useCardTarget, usePinnedSubmit } from "./use-project-plugins";

it("sends only from the original project and session, including after an asynchronous card save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const send = vi.fn(async (_text: string) => true);
  let submit: ReturnType<typeof usePinnedSubmit>;
  function Pair({ project, session }: { project: string; session: string }) {
    useCardTarget(project, session, true, send);
    submit = usePinnedSubmit("project", "chat");
    return null;
  }
  const show = async (project: string, session: string) => {
    await act(() => root.render(<StrictMode><Pair project={project} session={session}/></StrictMode>));
    return submit;
  };
  try {
    const original = await show("project", "chat");
    expect(original).toBeDefined();
    expect(await show("project", "another")).toBeUndefined();
    expect(await original!("late")).toBe(false);
    expect(await show("another", "chat")).toBeUndefined();
    const again = await show("project", "chat");
    expect(await original!("expired")).toBe(false);
    expect(await again!("confirmed")).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith("confirmed");
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
