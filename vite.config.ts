import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    entries: ["index.html"],
  },
  server: {
    watch: {
      ignored: [
        "**/Clips/**",
        "**/CL/**",
        "**/Pic/**",
        "**/Vid/**",
        "**/dist/**",
        "**/public/assets/landing/videos/**",
      ],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-maplibre",
              test: /node_modules[\\/]maplibre-gl[\\/]/,
            },
            {
              name: "vendor-recharts",
              test: /node_modules[\\/]recharts[\\/]/,
            },
            {
              name: "vendor-supabase",
              test: /node_modules[\\/]@supabase[\\/]/,
            },
            {
              name: "vendor-i18n",
              test: /node_modules[\\/](i18next|react-i18next)[\\/]/,
            },
            {
              name: "vendor-react",
              test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/,
            },
          ],
        },
      },
    },
  },
  test: {
    globals: false,
    environment: "jsdom",
    setupFiles: ["./src/tests/setup.ts"],
    include: ["src/tests/**/*.test.{ts,tsx}"],
    css: true,
    testTimeout: 15000,
    maxWorkers: 1,
    fileParallelism: false,
  },
});
