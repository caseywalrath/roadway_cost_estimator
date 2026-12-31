import { defineConfig } from "vite";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "./",
  plugins: [{
    name: "contract-bidder-price-partitions",
    apply: (_config, environment) => environment.mode !== "test",
    buildStart() {
      if (process.env.VITEST) return;
      execFileSync(process.env.PYTHON || "python", [
        fileURLToPath(new URL("./scripts/build_bidder_price_partitions.py", import.meta.url)),
        "--data-root", fileURLToPath(new URL("./public/data", import.meta.url))
      ], { stdio: "inherit" });
    }
  }],
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
});

