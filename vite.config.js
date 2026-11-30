import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // three.js alone is ~550 kB minified and is needed on the first frame,
    // so splitting it out wouldn't shrink initial load. Raise the limit to
    // stop the warning while still catching real bloat.
    chunkSizeWarningLimit: 800,
  },
});
