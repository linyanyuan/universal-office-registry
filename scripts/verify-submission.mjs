#!/usr/bin/env node
/**
 * Validates all `plugins/*.json` entries (Schema, SHA-256, kind: "skill" rules,
 * optional local/remote .uop inspection).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const pluginsDir = path.join(root, "plugins");

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9.-]{1,62}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const ALLOWED_KINDS = new Set(["plugin", "skill", "theme"]);
const FORBIDDEN_SKILL_CODE_RE = /\.(js|mjs|cjs|wasm|ts|tsx)$/i;
const SKILL_MD_PATH_RE = /^skills\/[^/]+\/SKILL\.md$/;
const THEME_JSON_PATH_RE = /^theme\/[^/]+\.json$/;
const ALLOWED_THEME_EXT_RE = /\.(json|svg|png|webp|jpe?g|md)$/i;
const MAX_THEME_PALETTE_BYTES = 256 * 1024;
const MAX_THEME_ASSET_BYTES = 4 * 1024 * 1024;
const THEME_ASSET_EXT_RE = /\.(svg|png|webp|jpe?g)$/i;
const THEME_ASSET_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const ALLOWED_ARTWORK_KEYS = new Set([
  "backgroundImage",
  "backgroundFit",
  "backgroundOpacity",
  "surfaceGlassOpacity",
  "surfaceBlurPx",
  "decorations",
]);
const ALLOWED_BACKGROUND_FITS = new Set(["cover", "contain", "tile"]);
const ALLOWED_DECORATION_KEYS = new Set([
  "slot",
  "image",
  "widthPx",
  "opacity",
  "offsetX",
  "offsetY",
]);
const ALLOWED_DECORATION_SLOTS = new Set([
  "top-left",
  "top-center",
  "top-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
  "brand-badge",
]);

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumberInRange(v, min, max) {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

function isSafeThemeAssetPath(p) {
  if (typeof p !== "string" || p.length < 1 || p.length > 160) return false;
  if (!p.startsWith("assets/")) return false;
  if (
    p.includes("..") ||
    p.includes("\\") ||
    p.includes(":") ||
    p.includes("?") ||
    p.includes("#") ||
    p.includes("//")
  ) {
    return false;
  }
  const segments = p.split("/");
  if (segments.length < 2) return false;
  for (const seg of segments) {
    if (!THEME_ASSET_SEGMENT_RE.test(seg)) return false;
  }
  const fileName = segments[segments.length - 1];
  if (fileName.startsWith(".")) return false;
  return THEME_ASSET_EXT_RE.test(fileName);
}

function validateThemeArtwork(artwork, zipEntries, label, errors) {
  if (!isPlainObject(artwork)) {
    errors.push(`${label}: artwork must be a plain object`);
    return;
  }
  for (const k of Object.keys(artwork)) {
    if (!ALLOWED_ARTWORK_KEYS.has(k)) {
      errors.push(`${label}: artwork contains unsupported key "${k}"`);
    }
  }
  if (artwork.backgroundImage !== undefined) {
    if (!isSafeThemeAssetPath(artwork.backgroundImage)) {
      errors.push(`${label}: artwork.backgroundImage has invalid asset path "${String(artwork.backgroundImage)}"`);
    } else if (!zipEntries.has(artwork.backgroundImage)) {
      errors.push(`${label}: artwork.backgroundImage "${artwork.backgroundImage}" not found in archive`);
    } else if (zipEntries.get(artwork.backgroundImage).length > MAX_THEME_ASSET_BYTES) {
      errors.push(`${label}: artwork.backgroundImage "${artwork.backgroundImage}" exceeds 4 MB limit`);
    }
  }
  if (artwork.backgroundFit !== undefined && !ALLOWED_BACKGROUND_FITS.has(artwork.backgroundFit)) {
    errors.push(`${label}: artwork.backgroundFit must be "cover", "contain", or "tile"`);
  }
  if (artwork.backgroundOpacity !== undefined && !isFiniteNumberInRange(artwork.backgroundOpacity, 0, 1)) {
    errors.push(`${label}: artwork.backgroundOpacity must be a finite number in 0..1`);
  }
  if (artwork.surfaceGlassOpacity !== undefined && !isFiniteNumberInRange(artwork.surfaceGlassOpacity, 0.5, 1)) {
    errors.push(`${label}: artwork.surfaceGlassOpacity must be a finite number in 0.5..1`);
  }
  if (artwork.surfaceBlurPx !== undefined && !isFiniteNumberInRange(artwork.surfaceBlurPx, 0, 24)) {
    errors.push(`${label}: artwork.surfaceBlurPx must be a finite number in 0..24`);
  }
  if (artwork.decorations !== undefined) {
    if (!Array.isArray(artwork.decorations)) {
      errors.push(`${label}: artwork.decorations must be an array`);
    } else if (artwork.decorations.length > 6) {
      errors.push(`${label}: artwork.decorations exceeds max length of 6`);
    } else {
      for (let i = 0; i < artwork.decorations.length; i += 1) {
        const deco = artwork.decorations[i];
        const decoLabel = `${label}: artwork.decorations[${i}]`;
        if (!isPlainObject(deco)) {
          errors.push(`${decoLabel} must be a plain object`);
          continue;
        }
        for (const dk of Object.keys(deco)) {
          if (!ALLOWED_DECORATION_KEYS.has(dk)) {
            errors.push(`${decoLabel} contains unsupported key "${dk}"`);
          }
        }
        if (typeof deco.slot !== "string" || !ALLOWED_DECORATION_SLOTS.has(deco.slot)) {
          errors.push(`${decoLabel}.slot "${String(deco.slot)}" is invalid`);
        }
        if (!isSafeThemeAssetPath(deco.image)) {
          errors.push(`${decoLabel}.image has invalid asset path "${String(deco.image)}"`);
        } else if (!zipEntries.has(deco.image)) {
          errors.push(`${decoLabel}.image "${deco.image}" not found in archive`);
        } else if (zipEntries.get(deco.image).length > MAX_THEME_ASSET_BYTES) {
          errors.push(`${decoLabel}.image "${deco.image}" exceeds 4 MB limit`);
        }
        if (deco.widthPx !== undefined && !isFiniteNumberInRange(deco.widthPx, 16, 420)) {
          errors.push(`${decoLabel}.widthPx must be a finite number in 16..420`);
        }
        if (deco.opacity !== undefined && !isFiniteNumberInRange(deco.opacity, 0.05, 1)) {
          errors.push(`${decoLabel}.opacity must be a finite number in 0.05..1`);
        }
        if (deco.offsetX !== undefined && !isFiniteNumberInRange(deco.offsetX, -64, 64)) {
          errors.push(`${decoLabel}.offsetX must be a finite number in -64..64`);
        }
        if (deco.offsetY !== undefined && !isFiniteNumberInRange(deco.offsetY, -64, 64)) {
          errors.push(`${decoLabel}.offsetY must be a finite number in -64..64`);
        }
      }
    }
  }
}
function isSafeColorLiteral(raw) {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    return (hex.length === 3 || hex.length === 4 || hex.length === 6 || hex.length === 8) && /^[0-9a-fA-F]+$/.test(hex);
  }
  const lower = s.toLowerCase();
  for (const [prefix, allowAngle] of [["rgb(", false], ["rgba(", false], ["hsl(", true], ["hsla(", true], ["oklch(", true]]) {
    if (lower.startsWith(prefix) && lower.endsWith(")")) {
      const inner = lower.slice(prefix.length, -1).trim();
      if (!inner || inner.includes("//") || inner.includes(",,") || inner.includes("..") || !/[0-9]/.test(inner)) return false;
      const cleaned = allowAngle
        ? inner.replaceAll("grad", "").replaceAll("turn", "").replaceAll("deg", "").replaceAll("rad", "").replaceAll("none", "0")
        : inner.replaceAll("none", "0");
      if (!/[0-9]/.test(cleaned)) return false;
      return /^[0-9.%,/\s]+$/.test(cleaned);
    }
  }
  return false;
}
function checkSvgSafe(svgText, label, errors) {
  const s = String(svgText || "");
  if (
    /<script\b/i.test(s) ||
    /<foreignObject\b/i.test(s) ||
    /<(?:animate|set)\b/i.test(s) ||
    /\bon[a-z]+\s*=/i.test(s) ||
    /\bxlink:href\s*=/i.test(s) ||
    /javascript:/i.test(s) ||
    /vbscript:/i.test(s) ||
    /data\s*:\s*text\/html/i.test(s) ||
    /<!DOCTYPE\b/i.test(s) ||
    /<!ENTITY\b/i.test(s) ||
    /@import\b/i.test(s) ||
    /url\s*\(\s*['"]?(?!#)/i.test(s)
  ) {
    errors.push(`${label}: SVG contains unsafe script, external reference, or event handler`);
  }
}
const REQUIRED_THEME_KEYS = [
  "bgApp", "bgSurface", "bgSubtle", "bgMuted", "border",
  "textPrimary", "textSecondary", "textMuted", "accent",
];
const ALLOWED_THEME_KEYS = new Set([
  ...REQUIRED_THEME_KEYS,
  "bgHigh", "bgHighest", "accentSoft", "accentContainer",
  "onAccentContainer", "success", "warning", "error",
]);
const MAX_EXTRACTED_BYTES = 64 * 1024 * 1024;
const verifyRemote = process.argv.includes("--verify-remote");

function readZipEntries(buf) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive (missing EOCD)");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let totalBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error("Corrupted ZIP central directory");
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf
      .subarray(cdOffset + 46, cdOffset + 46 + nameLen)
      .toString("utf8")
      .replace(/\\/g, "/");

    cdOffset += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;

    if (name.startsWith("/") || name.includes("\0") || name.includes(":") || name.split("/").includes("..")) {
      throw new Error(`Illegal ZIP entry path: ${name}`);
    }
    if (entries.has(name)) {
      throw new Error(`Duplicate ZIP entry path: ${name}`);
    }
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for ${name}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    let content;
    if (method === 0) {
      content = Buffer.from(rawSlice);
    } else if (method === 8) {
      content = zlib.inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    totalBytes += content.length;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw new Error("ZIP archive exceeds 64 MB uncompressed safety limit");
    }
    entries.set(name, content);
  }

  return entries;
}

function parseSkillFrontmatter(markdown) {
  const match = String(markdown || "").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  const meta = {};
  for (const rawLine of match[1].split(/\r?\n/)) {
    const idx = rawLine.indexOf(":");
    if (idx <= 0) continue;
    const key = rawLine.slice(0, idx).trim();
    const val = rawLine
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key) meta[key] = val;
  }
  if (!meta.name || !meta.description) return null;
  return meta;
}

function inspectArchive(file, data, buf, errors) {
  let zipEntries;
  try {
    zipEntries = readZipEntries(buf);
  } catch (err) {
    errors.push(`${file}: Invalid .uop archive (${err.message})`);
    return;
  }

  const packedManifestBuf = zipEntries.get("manifest.json");
  if (!packedManifestBuf) {
    errors.push(`${file}: .uop archive is missing root manifest.json`);
    return;
  }

  let packedManifest;
  try {
    packedManifest = JSON.parse(packedManifestBuf.toString("utf8"));
  } catch (err) {
    errors.push(`${file}: Invalid JSON in packed manifest.json (${err.message})`);
    return;
  }

  if (packedManifest.id !== data.id || packedManifest.version !== data.latestVersion) {
    errors.push(
      `${file}: Packed manifest (${packedManifest.id}@${packedManifest.version}) does not match registry entry (${data.id}@${data.latestVersion})`
    );
  }

  const isSkill = data.kind === "skill" || packedManifest.kind === "skill";
  if (isSkill) {
    if (data.kind !== "skill" || packedManifest.kind !== "skill") {
      errors.push(`${file}: Pure AI skill must declare kind: "skill" in both registry JSON and packed manifest.json`);
    }

    const forbiddenCode = [];
    let validSkillCount = 0;

    for (const [entryName, content] of zipEntries.entries()) {
      if (entryName.toLowerCase().endsWith(".svg")) {
        checkSvgSafe(content.toString("utf8"), `${file}!${entryName}`, errors);
      }
      if (FORBIDDEN_SKILL_CODE_RE.test(entryName)) {
        forbiddenCode.push(entryName);
      }
      if (SKILL_MD_PATH_RE.test(entryName)) {
        if (parseSkillFrontmatter(content.toString("utf8"))) {
          validSkillCount += 1;
        } else {
          errors.push(`${file}: ${entryName} is missing valid YAML Frontmatter (name + description)`);
        }
      }
    }

    if (forbiddenCode.length > 0) {
      errors.push(`${file}: Pure AI skill package MUST NOT contain code/script files (${forbiddenCode.join(", ")})`);
    }
    if (validSkillCount === 0) {
      errors.push(`${file}: Pure AI skill package must include at least one skills/<id>/SKILL.md with valid Frontmatter`);
    }
  }

  const isTheme = data.kind === "theme" || packedManifest.kind === "theme";
  if (isTheme) {
    if (data.kind !== "theme" || packedManifest.kind !== "theme") {
      errors.push(`${file}: Theme package must declare kind: "theme" in both registry JSON and packed manifest.json`);
    }
    const declPerms = Array.isArray(data.permissions) ? data.permissions : [];
    const packedPerms = Array.isArray(packedManifest.permissions) ? packedManifest.permissions : [];
    if (declPerms.length > 0 || packedPerms.length > 0) {
      errors.push(`${file}: Theme package MUST have empty permissions`);
    }
    const forbidden = [];
    for (const [entryName, content] of zipEntries.entries()) {
      const lower = entryName.toLowerCase();
      if (lower.endsWith(".svg")) {
        checkSvgSafe(content.toString("utf8"), `${file}!${entryName}`, errors);
      }
      if (
        FORBIDDEN_SKILL_CODE_RE.test(lower) ||
        lower.startsWith("ui/") ||
        !ALLOWED_THEME_EXT_RE.test(lower)
      ) {
        forbidden.push(entryName);
      }
    }
    if (forbidden.length > 0) {
      errors.push(`${file}: Theme package contains forbidden or disallowed files (${forbidden.join(", ")})`);
    }
    const themes = packedManifest.contributes?.themes;
    if (!Array.isArray(themes) || themes.length === 0) {
      errors.push(`${file}: Theme package must declare contributes.themes`);
    } else {
      for (const th of themes) {
        if (th?.previewSwatches !== undefined) {
          if (
            !Array.isArray(th.previewSwatches) ||
            th.previewSwatches.length < 2 ||
            th.previewSwatches.length > 5 ||
            !th.previewSwatches.every((sw) => isSafeColorLiteral(sw))
          ) {
            errors.push(`${file}: Theme "${th?.id || "?"}" previewSwatches must be 2..5 safe color strings`);
          }
        }
        const modes = th?.modes;
        if (!modes || (!modes.light && !modes.dark)) {
          errors.push(`${file}: Theme "${th?.id || "?"}" must declare modes.light or modes.dark`);
          continue;
        }
        for (const m of ["light", "dark"]) {
          const p = modes[m];
          if (p === undefined) continue;
          if (typeof p !== "string" || !THEME_JSON_PATH_RE.test(p) || !zipEntries.has(p)) {
            errors.push(`${file}: Missing or invalid theme palette "${p}"`);
            continue;
          }
          const palBuf = zipEntries.get(p);
          if (palBuf.length > MAX_THEME_PALETTE_BYTES) {
            errors.push(`${file}: Theme palette "${p}" exceeds 256 KB limit`);
            continue;
          }
          try {
            const pal = JSON.parse(palBuf.toString("utf8"));
            if (pal.mode !== m || !pal.colors || typeof pal.colors !== "object" || Array.isArray(pal.colors)) {
              errors.push(`${file}: Invalid palette structure/mode in "${p}"`);
              continue;
            }
            for (const rk of REQUIRED_THEME_KEYS) {
              if (typeof pal.colors[rk] !== "string" || !pal.colors[rk].trim()) {
                errors.push(`${file}: Palette "${p}" missing required color "${rk}"`);
              }
            }
            for (const [k, v] of Object.entries(pal.colors)) {
              if (!ALLOWED_THEME_KEYS.has(k) || !isSafeColorLiteral(v)) {
                errors.push(`${file}: Palette "${p}" has invalid color "${k}: ${String(v)}"`);
              }
            }
            if (pal.artwork !== undefined) {
              validateThemeArtwork(pal.artwork, zipEntries, `${file}: Palette "${p}"`, errors);
            }
          } catch (err) {
            errors.push(`${file}: Failed parsing palette "${p}" (${err.message})`);
          }
        }
      }
    }
  }
}

const errors = [];
const files = fs.existsSync(pluginsDir)
  ? fs.readdirSync(pluginsDir).filter((f) => f.endsWith(".json")).sort()
  : [];

const seenIds = new Set();

for (const file of files) {
  const full = path.join(pluginsDir, file);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(full, "utf8"));
  } catch (err) {
    errors.push(`${file}: Invalid JSON (${err.message})`);
    continue;
  }

  if (!data.id || !PLUGIN_ID_RE.test(data.id)) {
    errors.push(`${file}: Invalid plugin id "${data.id}"`);
  } else {
    if (`${data.id}.json` !== file) {
      errors.push(`${file}: File name must match plugin id "${data.id}.json"`);
    }
    if (seenIds.has(data.id)) {
      errors.push(`${file}: Duplicate plugin id "${data.id}"`);
    }
    seenIds.add(data.id);
  }

  if (data.kind !== undefined && !ALLOWED_KINDS.has(data.kind)) {
    errors.push(`${file}: Invalid kind "${data.kind}" (expected "plugin", "skill", or "theme")`);
  }

  for (const reqField of ["name", "description", "latestVersion", "downloadUrl", "sha256"]) {
    if (typeof data[reqField] !== "string" || !data[reqField].trim()) {
      errors.push(`${file}: Missing required string field "${reqField}"`);
    }
  }

  if (data.sha256 && !SHA256_RE.test(data.sha256)) {
    errors.push(`${file}: sha256 must be a 64-character hex string`);
  }

  if (data.downloadUrl && !/^https?:\/\//i.test(data.downloadUrl)) {
    errors.push(`${file}: downloadUrl must start with http:// or https://`);
  }

  // If the .uop is stored locally in releases/, verify its exact SHA-256, sizeBytes, and archive contents
  const localReleaseMatch = String(data.downloadUrl || "").match(/\/releases\/([^/?#]+\.uop)$/i);
  if (localReleaseMatch) {
    const localUop = path.join(root, "releases", localReleaseMatch[1]);
    if (fs.existsSync(localUop)) {
      const buf = fs.readFileSync(localUop);
      const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
      if (actualSha.toLowerCase() !== String(data.sha256).toLowerCase()) {
        errors.push(`${file}: Local .uop SHA-256 mismatch (expected ${data.sha256}, actual ${actualSha})`);
      }
      if (typeof data.sizeBytes === "number" && data.sizeBytes !== buf.length) {
        errors.push(`${file}: sizeBytes mismatch (declared ${data.sizeBytes}, actual ${buf.length})`);
      }
      inspectArchive(file, data, buf, errors);
    } else if (data.trustTier === "official") {
      errors.push(`${file}: Official release archive missing locally at releases/${localReleaseMatch[1]}`);
    }
  } else if (verifyRemote && data.downloadUrl) {
    const res = await fetch(data.downloadUrl);
    if (!res.ok) {
      errors.push(`${file}: Failed downloading ${data.downloadUrl} (HTTP ${res.status})`);
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
      if (actualSha.toLowerCase() !== String(data.sha256).toLowerCase()) {
        errors.push(`${file}: Remote .uop SHA-256 mismatch (expected ${data.sha256}, actual ${actualSha})`);
      }
      inspectArchive(file, data, buf, errors);
    }
  }
}

if (errors.length > 0) {
  console.error(`[FAIL] Registry verification failed (${errors.length} error(s)):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`[PASS] Verified ${files.length} plugin/skill/theme manifest(s) successfully.`);
