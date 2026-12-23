#!/usr/bin/env node
/**
 * Merges all `plugins/*.json` entries into `dist/registry.json`.
 * Preserves moderation/type/social metadata (status, yankedReason, deprecatedReason,
 * kind, githubStars, etc.) and sorts official items cleanly before community items.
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
    entries.push({
      ...parsed,
      ...(parsed.kind ? { kind: parsed.kind } : {}),
      ...(parsed.status ? { status: parsed.status } : {}),
      ...(parsed.yankedReason ? { yankedReason: parsed.yankedReason } : {}),
      ...(parsed.deprecatedReason ? { deprecatedReason: parsed.deprecatedReason } : {}),
      ...(typeof parsed.githubStars === "number" ? { githubStars: parsed.githubStars } : {}),
    });
  }
}

entries.sort((a, b) => {
  const tierA = a.trustTier === "official" ? 0 : 1;
  const tierB = b.trustTier === "official" ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;

  const kindRank = (k) => (k === "plugin" || !k ? 0 : k === "theme" ? 1 : 2);
  const kindA = kindRank(a.kind);
  const kindB = kindRank(b.kind);
  if (kindA !== kindB) return kindA - kindB;

  return String(a.id || "").localeCompare(String(b.id || ""));
});

const registry = {
  registryVersion: 1,
  registryName: "Universal Office 官方扩展市场",
  updatedAt: new Date().toISOString(),
  plugins: entries,
};

fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "registry.json");
fs.writeFileSync(outFile, JSON.stringify(registry, null, 2) + "\n", "utf8");
console.log(`[OK] Built ${outFile} with ${entries.length} item(s).`);
