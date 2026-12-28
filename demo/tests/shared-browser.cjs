// Loaded only by the suite runner through the existing EM_PLAYWRIGHT_MODULE hook.
const { chromium } = require(process.env.EM_DEMO_DRIVER);

exports.chromium = {
  launch(options = {}) {
    const { executablePath, headless = true, ...custom } = options;
    // Keep checks with browser-level options (e.g. WebGL flags) independent.
    if (!headless || (executablePath || undefined) !== (process.env.EM_CHROME || undefined) || Object.keys(custom).length) {
      return chromium.launch(options);
    }
    // browser.close() disconnects just this client and cleans up its contexts.
    return chromium.connect(process.env.EM_DEMO_BROWSER);
  },
};
