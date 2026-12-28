import { accessSync } from 'node:fs';

// Source-only runs may have no build. Explicit artifact validation requires one.
accessSync(new URL('../dist/index.html', import.meta.url));
accessSync(new URL('../dist/assets/', import.meta.url));
await import('./dist.test.mjs');
await import('./glass-build.test.mjs');
