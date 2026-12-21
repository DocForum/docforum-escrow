import { defineConfig } from "@playwright/test";

// Accessibility check against the production build with no contract
// configured (issue #598). `npm run test:a11y` builds first, then serves
// `dist/` with `vite preview`.
export default defineConfig({
  testDir: "./a11y",
  timeout: 30_000,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: "http://127.0.0.1:4173" },
  webServer: {
    command: "npx vite preview --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
  },
});
