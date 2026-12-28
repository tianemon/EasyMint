// Only for fixtures that test IPC or rendered content, never window/focus behaviour.
// Seed the isolated profile so the first macOS window won't auto-maximize.
const windowState = { x: 80, y: 80, width: 1320, height: 820, maximized: false };

// Keep this self-contained: Playwright also serializes it into an Electron main process.
function hideTestWindows({ app, BrowserWindow }) {
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  function protect(win) {
    if (win.isDestroyed()) return;
    win.setIgnoreMouseEvents(true);
    if (process.platform !== "linux") win.setFocusable(false);
    if (process.platform !== "darwin") win.setSkipTaskbar(true);
    win.webContents.setBackgroundThrottling(false);
    // Native restore and maximize can show a window without calling JS show().
    const hide = () => { if (!win.isDestroyed() && win.isVisible()) win.hide(); };
    win.on("show", hide);
    hide();
  }
  app.on("browser-window-created", (_event, win) => protect(win));
  if (app.isReady()) BrowserWindow.getAllWindows().forEach(protect);
}

module.exports = { hideTestWindows, windowState };
