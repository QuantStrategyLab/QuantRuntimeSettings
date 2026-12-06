import { defineConfig } from "vite";

export default defineConfig({
  base: "/v2/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // One stylesheet keeps the gzip CSS budget under 23 KB: per-chunk gzip headers and
    // dictionaries duplicate shared token/property text across ten small files.
    cssCodeSplit: false,
    sourcemap: false,
    manifest: false,
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
        manualChunks(id) {
          if (id.includes("/src/desk/i18n/")) return "desk-i18n";
          return undefined;
        },
      },
    },
  },
});
