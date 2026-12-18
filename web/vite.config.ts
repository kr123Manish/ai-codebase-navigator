import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Forward API calls to the Express server during development.
    proxy: { "/api": "http://127.0.0.1:3001" },
  },
  test: { environment: "jsdom", include: ["test/**/*.test.{ts,tsx}"] },
});
