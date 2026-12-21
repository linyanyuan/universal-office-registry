#!/usr/bin/env node
/**
 * Validates all `plugins/*.json` entries in PRs (Schema, SHA-256 format, optional remote/local verification).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const pluginsDir = path.join(root, "plugins");

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9.-]{1,62}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const verifyRemote = process.argv.includes("--verify-remote");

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

  // If the .uop is stored locally in releases/, verify its exact SHA-256 & sizeBytes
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
    }
  }
}

if (errors.length > 0) {
  console.error(`[FAIL] Registry verification failed (${errors.length} error(s)):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`[PASS] Verified ${files.length} plugin manifest(s) successfully.`);
