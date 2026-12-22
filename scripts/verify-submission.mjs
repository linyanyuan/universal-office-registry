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
const ALLOWED_KINDS = new Set(["plugin", "skill"]);
const FORBIDDEN_SKILL_CODE_RE = /\.(js|mjs|cjs|wasm|ts|tsx)$/i;
const SKILL_MD_PATH_RE = /^skills\/[^/]+\/SKILL\.md$/;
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

    if (name.startsWith("/") || name.includes("\0") || name.split("/").includes("..")) {
      throw new Error(`Illegal ZIP entry path: ${name}`);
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
    errors.push(`${file}: Invalid kind "${data.kind}" (expected "plugin" or "skill")`);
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

console.log(`[PASS] Verified ${files.length} plugin/skill manifest(s) successfully.`);
