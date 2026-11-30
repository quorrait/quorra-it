import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";

const sha = (() => { try { return execSync("git rev-parse --short HEAD").toString().trim(); } catch { return "dev"; } })();

export default defineConfig({
  base: process.env.VITE_BASE || "/",
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(sha), __BUILT_AT__: JSON.stringify(new Date().toISOString()) },
  server: { host: true },
});
