// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AttachmentCacheRow, BrowserCacheRow } from "./CacheMaintenanceRows";
import { uiText } from "../../lib/i18n";

const mib = 1024 * 1024;

it("shows only reclaimable attachment bytes and measured web cache, then rechecks each category", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  const readUpload = vi.fn()
    .mockResolvedValueOnce({ totalSize: 10*mib, reclaimableSize: 2*mib, retainedSize: 8*mib, complete: true })
    .mockResolvedValueOnce({ totalSize: 8*mib, reclaimableSize: 0, retainedSize: 8*mib, complete: true });
  const clearUpload = vi.fn().mockResolvedValue(2);
  const readHttp = vi.fn().mockResolvedValue({ bytes: 1050*mib, budgetBytes: 128*mib });
  const clearHttp = vi.fn().mockResolvedValue({ bytes: 0, budgetBytes: 128*mib });
  Object.assign(window, { electronAPI: {
    app: { browserCacheSummary: readHttp, clearBrowserCache: clearHttp },
    upload: { stats: readUpload, cleanAll: clearUpload },
  }});
  const node = document.body.appendChild(document.createElement("div")), root = createRoot(node);
  try {
    await act(async () => root.render(<><AttachmentCacheRow/><BrowserCacheRow/></>));
    expect(node.textContent).toContain("2.0 MiB");
    expect(node.textContent).not.toContain("8.0 MiB");
    expect(node.textContent).toContain("1050.0 MiB");
    expect(node.textContent).not.toContain("128.0 MiB");
    const clear = (row: number) => [...node.children[row]!.querySelectorAll("button")].find(b => b.textContent === uiText("settings.clearCache"));
    await act(async () => clear(0)?.click());
    expect(clearUpload).toHaveBeenCalledOnce();
    expect(clearHttp).not.toHaveBeenCalled();
    expect(readUpload).toHaveBeenCalledTimes(2);
    expect(node.textContent).not.toContain(uiText("settings.attachmentStorage"));
    expect(node.children).toHaveLength(1);
    await act(async () => clear(0)?.click());
    expect(clearHttp).toHaveBeenCalledOnce();
    expect(node.children).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    Object.assign(window, { electronAPI: old });
    vi.unstubAllGlobals();
  }
});

it("reports an HTTP query failure instead of claiming that there is no cache", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  Object.assign(window, { electronAPI: { app: { browserCacheSummary: async () => { throw new Error("unavailable"); } } } });
  const node = document.body.appendChild(document.createElement("div")), root = createRoot(node);
  try {
    await act(async () => root.render(<BrowserCacheRow/>));
    expect(node.textContent).toContain(uiText("settings.cacheReadFailed"));
    expect(node.textContent).not.toContain("0 B");
    expect(node.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    node.remove();
    Object.assign(window, { electronAPI: old });
    vi.unstubAllGlobals();
  }
});

it("hides attachments when a scan cannot verify any safely reclaimable bytes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  const clear = vi.fn();
  Object.assign(window, {electronAPI:{upload:{
    stats:async()=>({totalSize:50*mib,retainedSize:49*mib,reclaimableSize:1*mib,complete:false}),cleanAll:clear,
  }}});
  const node=document.body.appendChild(document.createElement("div")),root=createRoot(node);
  try {
    await act(async()=>root.render(<AttachmentCacheRow/>));
    expect(node.children).toHaveLength(0);
    expect(clear).not.toHaveBeenCalled();
  } finally {
    await act(async()=>root.unmount());
    node.remove();
    Object.assign(window,{electronAPI:old});
    vi.unstubAllGlobals();
  }
});
