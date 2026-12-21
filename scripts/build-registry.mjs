#!/usr/bin/env node
/**
 * Merges all `plugins/*.json` entries into `dist/registry.json`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const pluginsDir = path.join(root, "plugins");
const outDir = path.join(root, "dist");

const entries = [];
if (fs.existsSync(pluginsDir)) {
  const files = fs
    .readdirSync(pluginsDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  for (const file of files) {
    const raw = fs.readFileSync(path.join(pluginsDir, file), "utf8");
    const parsed = JSON.parse(raw);
    entries.push(parsed);
  }
}

const registry = {
  registryVersion: 1,
  registryName: "Universal Office 官方插件市场",
  updatedAt: new Date().toISOString(),
  plugins: entries,
};

fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "registry.json");
fs.writeFileSync(outFile, JSON.stringify(registry, null, 2) + "\n", "utf8");
console.log(`[OK] Built ${outFile} with ${entries.length} plugin(s).`);
