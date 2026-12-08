import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: ["layout-stability.spec.mjs", "calendar-event-editor.spec.mjs", "desktop-widget.spec.mjs", "floating-card.spec.mjs", "date-picker.spec.mjs", "journal-management.spec.mjs", "activity-settings.spec.mjs", "micro-interactions.spec.mjs"],
  fullyParallel: true,
  timeout: 120_000,
  use: {
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm dev --host 127.0.0.1 --port 5174 --strictPort",
    url: "http://127.0.0.1:5174",
    reuseExistingServer: !process.env.CI,
  },
});
