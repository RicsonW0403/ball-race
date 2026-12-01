// Bundles the race simulation (with three.js and cannon-es inlined) into one ES module for the game server.
export default {
  build: {
    ssr: 'src/sim/server-entry.js',
    outDir: 'server/sim/dist',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'sim.mjs', format: 'es' } },
  },
  ssr: { noExternal: true, target: 'node' },
};
