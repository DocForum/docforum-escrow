import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig } from "vite";

const esmEntry = fileURLToPath(new URL("../../dist/esm/index.js", import.meta.url));
const externalizeStellar = process.env.SDK_BUNDLE_EXTERNAL === "1";
const outDir = externalizeStellar
  ? "/tmp/docforum-escrow-sdk-browser-smoke-sdk-only"
  : "/tmp/docforum-escrow-sdk-browser-smoke";

function bundleSizeReportPlugin() {
  return {
    name: "bundle-size-report",
    writeBundle(options, bundle) {
      let rawBytes = 0;
      let gzipBytes = 0;
      const assets = [];

      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type !== "chunk" || !fileName.endsWith(".js")) {
          continue;
        }
        const buf = Buffer.from(chunk.code, "utf8");
        const gz = gzipSync(buf);
        rawBytes += buf.length;
        gzipBytes += gz.length;
        assets.push({
          fileName,
          rawBytes: buf.length,
          gzipBytes: gz.length,
        });
      }

      const targetDir = options.dir ?? outDir;
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        path.join(targetDir, "bundle-size.json"),
        `${JSON.stringify({ rawBytes, gzipBytes, assets }, null, 2)}\n`,
      );
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: {
    alias: [{ find: "@docforum/escrow-sdk", replacement: esmEntry }],
  },
  plugins: [bundleSizeReportPlugin()],
  build: {
    outDir,
    emptyOutDir: true,
    reportCompressedSize: true,
    rollupOptions: externalizeStellar
      ? {
          external: [/^@stellar\/stellar-sdk(\/.*)?$/],
        }
      : undefined,
  },
});
