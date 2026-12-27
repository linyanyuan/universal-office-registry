#!/usr/bin/env node
/**
 * Prunes obsolete `.uop` archives in `releases/` for each plugin manifest in `plugins/*.json`,
 * retaining the currently active release plus up to `--keep` (default: 2) newest SemVer versions.
 *
 * Usage:
 *   node scripts/prune-old-releases.mjs [--keep 2] [--plugin <id>] [--dry-run]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(__dirname, "..");
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9.-]{1,62}$/;

export function buildReleaseFileRe(pluginId) {
  const escapedId = String(pluginId || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escapedId}-(\\d+\\.\\d+\\.\\d+(?:[-.][0-9a-zA-Z.]+)?)\\.uop$`);
}

export function parseReleaseVersion(rawVer) {
  const clean = String(rawVer || "").trim();
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:([-.])([0-9a-zA-Z.]+))?$/);
  if (!m) return null;
  const sep = m[4] || "";
  const extra = m[5] || "";
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    isPrerelease: sep === "-",
    extraParts: extra ? extra.split(".") : [],
  };
}

export function compareReleaseVersionsDesc(verA, verB) {
  const a = parseReleaseVersion(verA);
  const b = parseReleaseVersion(verB);
  if (a && b) {
    if (a.major !== b.major) return b.major - a.major;
    if (a.minor !== b.minor) return b.minor - a.minor;
    if (a.patch !== b.patch) return b.patch - a.patch;
    if (a.isPrerelease !== b.isPrerelease) {
      return a.isPrerelease ? 1 : -1;
    }
    const maxLen = Math.max(a.extraParts.length, b.extraParts.length);
    for (let i = 0; i < maxLen; i += 1) {
      const pa = a.extraParts[i];
      const pb = b.extraParts[i];
      if (pa === undefined) return 1;
      if (pb === undefined) return -1;
      const numA = /^\d+$/.test(pa);
      const numB = /^\d+$/.test(pb);
      if (numA && numB) {
        const diff = Number(pb) - Number(pa);
        if (diff !== 0) return diff;
      } else if (numA !== numB) {
        return numA ? 1 : -1;
      } else if (pa !== pb) {
        return pa < pb ? 1 : -1;
      }
    }
    return 0;
  }
  return String(verB || "").localeCompare(String(verA || ""));
}

export function resolveActiveReleaseFileName(pluginId, manifestData) {
  const releaseRe = buildReleaseFileRe(pluginId);
  const urlMatch = String(manifestData?.downloadUrl || "").match(/\/releases\/([^/?#]+\.uop)$/i);
  if (urlMatch && releaseRe.test(urlMatch[1])) {
    return urlMatch[1];
  }
  const latestVersion = String(manifestData?.latestVersion || "").trim();
  if (latestVersion) {
    const candidate = `${pluginId}-${latestVersion}.uop`;
    if (releaseRe.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function selectStaleReleaseFiles(pluginId, fileNames, manifestData, keepCount = 2) {
  const keep = Math.max(1, Number(keepCount) || 2);
  const releaseRe = buildReleaseFileRe(pluginId);
  const activeFileName = resolveActiveReleaseFileName(pluginId, manifestData);
  const matched = [];
  for (const name of fileNames) {
    const m = String(name || "").match(releaseRe);
    if (!m) continue;
    matched.push({
      name,
      version: m[1],
      isActive: Boolean(activeFileName && name === activeFileName),
    });
  }
  if (matched.length <= keep) return [];
  matched.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    const verDiff = compareReleaseVersionsDesc(a.version, b.version);
    if (verDiff !== 0) return verDiff;
    return b.name.localeCompare(a.name);
  });
  return matched
    .slice(keep)
    .filter((item) => !item.isActive)
    .map((item) => item.name);
}

export function pruneReleasesInDir(rootDir = defaultRoot, options = {}) {
  const keep = Math.max(1, Number(options.keep ?? 2) || 2);
  const dryRun = Boolean(options.dryRun);
  const onlyPlugin = options.pluginId ? String(options.pluginId).trim() : null;

  const pluginsDir = path.join(rootDir, "plugins");
  const releasesDir = path.join(rootDir, "releases");
  if (!fs.existsSync(pluginsDir) || !fs.existsSync(releasesDir)) {
    return { deleted: [], keptPlugins: 0 };
  }

  const releaseFiles = fs
    .readdirSync(releasesDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".uop"))
    .map((d) => d.name);

  const manifestFiles = fs
    .readdirSync(pluginsDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const deleted = [];
  let keptPlugins = 0;

  for (const file of manifestFiles) {
    const manifestPath = path.join(pluginsDir, file);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch {
      continue;
    }
    const pluginId = String(data?.id || "").trim();
    if (!PLUGIN_ID_RE.test(pluginId)) continue;
    if (onlyPlugin && pluginId !== onlyPlugin) continue;
    keptPlugins += 1;

    const stale = selectStaleReleaseFiles(pluginId, releaseFiles, data, keep);
    for (const fileName of stale) {
      if (fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")) {
        continue;
      }
      const targetPath = path.join(releasesDir, fileName);
      if (!dryRun && fs.existsSync(targetPath)) {
        fs.rmSync(targetPath, { force: true });
      }
      deleted.push(`releases/${fileName}`);
    }
  }

  return { deleted, keptPlugins };
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const args = process.argv.slice(2);
  let keep = 2;
  let dryRun = false;
  let pluginId = null;
  let rootDir = defaultRoot;

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--dry-run") {
      dryRun = true;
    } else if (a === "--keep" && i + 1 < args.length) {
      keep = Math.max(1, Number.parseInt(args[++i], 10) || 2);
    } else if (a === "--plugin" && i + 1 < args.length) {
      pluginId = args[++i];
    } else if (a === "--root" && i + 1 < args.length) {
      rootDir = path.resolve(args[++i]);
    }
  }

  const res = pruneReleasesInDir(rootDir, { keep, dryRun, pluginId });
  if (res.deleted.length === 0) {
    console.log(
      `[OK] No obsolete releases to prune across ${res.keptPlugins} plugin(s) (keep=${keep}).`
    );
  } else {
    const prefix = dryRun ? "[DRY-RUN]" : "[PRUNED]";
    for (const rel of res.deleted) {
      console.log(`${prefix} ${rel}`);
    }
    console.log(
      `[OK] ${dryRun ? "Would prune" : "Pruned"} ${res.deleted.length} obsolete release(s) (keep=${keep}).`
    );
  }
}
