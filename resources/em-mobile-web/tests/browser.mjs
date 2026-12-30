// Explicit entry point. A missing driver or build must be visible to the caller.
process.env.EM_BROWSER_TEST = '1';
await import('./message-actions.test.mjs');
await import('./message-markdown.test.mjs');
await import('./generated-images.test.mjs');
await import('./worker-runtime.test.mjs');
await import('./project-cards.test.mjs');
