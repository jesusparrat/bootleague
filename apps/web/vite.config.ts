import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/v1": "http://127.0.0.1:8080",
      "/health": "http://127.0.0.1:8080",
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        chunkFileNames(chunkInfo) {
          if (!chunkInfo.isEntry) {
            return "assets/app/[name]-[hash].js";
          }
          return "assets/[name]-[hash].js";
        },
      },
    },
  },
});
