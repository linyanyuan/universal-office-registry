#!/usr/bin/env node
/**
 * Tiered Static Security Audit, Runtime Smoke Test & Auto-Merge Decision Script
 *
 * Zero external npm dependencies (Node.js 22 built-ins only).
 * Outputs:
 *   - Markdown audit report (--report <path>)
 *   - GitHub Actions outputs ($GITHUB_OUTPUT):
 *       auto_merge=true|false
 *       risk_level=low|manual|blocked
 *       summary=...
 *
 * Exits non-zero ONLY on hard blockers (invalid manifest, SHA mismatch, XSS in SVG,
 * permission mismatch, forbidden code in pure AI skills, missing entry module,
 * forbidden bare Node imports, or failed ESM runtime smoke test).
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const getArg = (flag, fallback = "") => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};

const baseRef = getArg("--base", "origin/main");
const reportPath = getArg("--report", "");

const SAFE_PERMISSIONS = new Set([
  "storage:self",
  "ai:register-tools",
  "ai:register-skills",
  "ai:read-active-context",
  "ui:toast",
  "ui:command",
]);

const ALLOWED_PR_PATH_RE =
  /^(plugins\/[a-z0-9][a-z0-9.-]{1,62}\.json|releases\/[a-z0-9][a-z0-9.-]{1,62}-.+\.uop|assets\/[a-z0-9][a-z0-9.-]{1,62}\/icon\.(svg|png|webp|jpg))$/i;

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

function validateThemeArtwork(artwork, zipEntries, label, hardErrors) {
  if (!isPlainObject(artwork)) {
    hardErrors.push(`${label} artwork 必须为普通对象`);
    return;
  }
  for (const k of Object.keys(artwork)) {
    if (!ALLOWED_ARTWORK_KEYS.has(k)) {
      hardErrors.push(`${label} artwork 包含不支持的字段 "${k}"`);
    }
  }
  if (artwork.backgroundImage !== undefined) {
    if (!isSafeThemeAssetPath(artwork.backgroundImage)) {
      hardErrors.push(`${label} artwork.backgroundImage 资源路径不安全: "${String(artwork.backgroundImage)}"`);
    } else if (!zipEntries.has(artwork.backgroundImage)) {
      hardErrors.push(`${label} artwork.backgroundImage 指向的资源不存在: "${artwork.backgroundImage}"`);
    } else if (zipEntries.get(artwork.backgroundImage).length > MAX_THEME_ASSET_BYTES) {
      hardErrors.push(`${label} artwork.backgroundImage "${artwork.backgroundImage}" 超过 4 MB 上限`);
    }
  }
  if (artwork.backgroundFit !== undefined && !ALLOWED_BACKGROUND_FITS.has(artwork.backgroundFit)) {
    hardErrors.push(`${label} artwork.backgroundFit 仅允许 cover / contain / tile`);
  }
  if (artwork.backgroundOpacity !== undefined && !isFiniteNumberInRange(artwork.backgroundOpacity, 0, 1)) {
    hardErrors.push(`${label} artwork.backgroundOpacity 必须为 0..1 的有限数值`);
  }
  if (artwork.surfaceGlassOpacity !== undefined && !isFiniteNumberInRange(artwork.surfaceGlassOpacity, 0.5, 1)) {
    hardErrors.push(`${label} artwork.surfaceGlassOpacity 必须为 0.5..1 的有限数值`);
  }
  if (artwork.surfaceBlurPx !== undefined && !isFiniteNumberInRange(artwork.surfaceBlurPx, 0, 24)) {
    hardErrors.push(`${label} artwork.surfaceBlurPx 必须为 0..24 的有限数值`);
  }
  if (artwork.decorations !== undefined) {
    if (!Array.isArray(artwork.decorations)) {
      hardErrors.push(`${label} artwork.decorations 必须为数组`);
    } else if (artwork.decorations.length > 6) {
      hardErrors.push(`${label} artwork.decorations 数量超过上限 (6)`);
    } else {
      for (let i = 0; i < artwork.decorations.length; i += 1) {
        const deco = artwork.decorations[i];
        const decoLabel = `${label} artwork.decorations[${i}]`;
        if (!isPlainObject(deco)) {
          hardErrors.push(`${decoLabel} 必须为普通对象`);
          continue;
        }
        for (const dk of Object.keys(deco)) {
          if (!ALLOWED_DECORATION_KEYS.has(dk)) {
            hardErrors.push(`${decoLabel} 包含不支持的字段 "${dk}"`);
          }
        }
        if (typeof deco.slot !== "string" || !ALLOWED_DECORATION_SLOTS.has(deco.slot)) {
          hardErrors.push(`${decoLabel}.slot "${String(deco.slot)}" 不在允许的挂饰槽位内`);
        }
        if (!isSafeThemeAssetPath(deco.image)) {
          hardErrors.push(`${decoLabel}.image 资源路径不安全: "${String(deco.image)}"`);
        } else if (!zipEntries.has(deco.image)) {
          hardErrors.push(`${decoLabel}.image 指向的资源不存在: "${deco.image}"`);
        } else if (zipEntries.get(deco.image).length > MAX_THEME_ASSET_BYTES) {
          hardErrors.push(`${decoLabel}.image "${deco.image}" 超过 4 MB 上限`);
        }
        if (deco.widthPx !== undefined && !isFiniteNumberInRange(deco.widthPx, 16, 420)) {
          hardErrors.push(`${decoLabel}.widthPx 必须为 16..420 的有限数值`);
        }
        if (deco.opacity !== undefined && !isFiniteNumberInRange(deco.opacity, 0.05, 1)) {
          hardErrors.push(`${decoLabel}.opacity 必须为 0.05..1 的有限数值`);
        }
        if (deco.offsetX !== undefined && !isFiniteNumberInRange(deco.offsetX, -64, 64)) {
          hardErrors.push(`${decoLabel}.offsetX 必须为 -64..64 的有限数值`);
        }
        if (deco.offsetY !== undefined && !isFiniteNumberInRange(deco.offsetY, -64, 64)) {
          hardErrors.push(`${decoLabel}.offsetY 必须为 -64..64 的有限数值`);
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
const REQUIRED_THEME_KEYS = [
  "bgApp", "bgSurface", "bgSubtle", "bgMuted", "border",
  "textPrimary", "textSecondary", "textMuted", "accent",
];
const ALLOWED_THEME_KEYS = new Set([
  ...REQUIRED_THEME_KEYS,
  "bgHigh", "bgHighest", "accentSoft", "accentContainer",
  "onAccentContainer", "success", "warning", "error",
]);
const FORBIDDEN_NODE_IMPORT_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"](?:node:)?(?:fs|path|os|child_process|crypto|http|https|net|tls|worker_threads)(?:\/[^'"]*)?['"]/;

const JS_RISK_RULES = [
  {
    id: "tauri-internal-bypass",
    re: /__TAURI_INTERNALS__|__TAURI_IPC__|window\.__TAURI__\b/,
    label: "疑似绕过插件沙箱直接访问宿主 Tauri 内部对象",
    hardBlock: true,
  },
  {
    id: "forbidden-node-import",
    re: FORBIDDEN_NODE_IMPORT_RE,
    label: "包含禁止的 Node.js 内置模块导入（插件运行在受限 WebView 沙箱中）",
    hardBlock: true,
  },
  {
    id: "dynamic-eval",
    re: /\beval\s*\(|\bnew\s+Function\s*\(/,
    label: "包含动态代码执行 (eval / new Function)",
    hardBlock: false,
  },
  {
    id: "raw-network",
    re: /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|navigator\.sendBeacon/,
    label: "源码包含直接网络请求调用 (fetch/XHR/WebSocket)",
    hardBlock: false,
  },
  {
    id: "dom-cookie-storage",
    re: /\bdocument\.cookie\b|\blocalStorage\b|\bsessionStorage\b/,
    label: "直接访问 document.cookie 或浏览器存储（规范应使用 ctx.storage）",
    hardBlock: false,
  },
];

const SMOKE_RUNNER_SOURCE = `
import { pathToFileURL } from "node:url";

const [, entryFile, pluginId, pluginVersion] = process.argv;

const createDisposable = () => ({ dispose() {} });
const Fragment = Symbol("Fragment");
const reactStub = {
  version: "18.3.0",
  Fragment,
  StrictMode: Symbol("StrictMode"),
  Suspense: Symbol("Suspense"),
  Profiler: Symbol("Profiler"),
  Component: class Component {},
  PureComponent: class PureComponent {},
  Children: { map: (c, fn) => (Array.isArray(c) ? c.map(fn) : c), toArray: (c) => (Array.isArray(c) ? c : c ? [c] : []) },
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  cloneElement: (el, props, ...children) => ({ ...el, props: { ...(el?.props || {}), ...(props || {}) }, children }),
  isValidElement: () => true,
  createRef: () => ({ current: null }),
  memo: (c) => c,
  forwardRef: (c) => c,
  lazy: (fn) => fn,
  startTransition: (fn) => fn(),
  createContext: (defaultValue) => ({
    Provider: ({ children }) => children,
    Consumer: () => null,
    _defaultValue: defaultValue,
  }),
  useState: (init) => [typeof init === "function" ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useInsertionEffect: () => {},
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useRef: (init) => ({ current: init }),
  useReducer: (_reducer, init) => [init, () => {}],
  useContext: (ctx) => ctx?._defaultValue,
  useId: () => "smoke-id",
  useDebugValue: () => {},
  useDeferredValue: (v) => v,
  useImperativeHandle: () => {},
  useSyncExternalStore: (_sub, getSnap) => getSnap(),
  useTransition: () => [false, (fn) => fn()],
};
const reactDomStub = {
  createPortal: (c) => c,
  flushSync: (fn) => fn(),
};
const jsxRuntimeStub = {
  Fragment,
  jsx: reactStub.createElement,
  jsxs: reactStub.createElement,
  jsxDEV: reactStub.createElement,
};
const pluginSdkStub = {
  definePlugin: (def) => def,
  UOFFICE_SHARED_GLOBAL: "__UOFFICE_SHARED__",
  getHostSharedBridge: () => globalThis.__UOFFICE_SHARED__,
};

globalThis.__UOFFICE_SHARED__ = {
  version: "1.0.0",
  react: reactStub,
  reactDom: reactDomStub,
  jsxRuntime: jsxRuntimeStub,
  pluginSdk: pluginSdkStub,
  React: reactStub,
  ReactDOM: reactDomStub,
  definePlugin: pluginSdkStub.definePlugin,
};

const kvStub = {
  get: async () => null,
  set: async () => {},
  delete: async () => {},
  remove: async () => {},
  keys: async () => [],
  list: async () => [],
};

const mockCtx = {
  pluginId,
  version: pluginVersion,
  platform: "windows",
  subscriptions: [],
  storage: {
    ...kvStub,
    kv: kvStub,
  },
  ui: {
    registerView: createDisposable,
    registerCommand: createDisposable,
    toast: () => {},
    showToast: () => {},
    confirm: async () => false,
    openView: () => {},
  },
  ai: {
    registerTool: createDisposable,
    registerSkill: createDisposable,
    registerContextProvider: createDisposable,
    getActiveContext: async () => null,
    invoke: async () => ({ text: "" }),
  },
  commands: {
    register: createDisposable,
    execute: async () => null,
  },
  views: {
    register: createDisposable,
  },
  events: {
    on: createDisposable,
    once: createDisposable,
    off: () => {},
    emit: () => {},
  },
  files: {
    readText: async () => "",
    writeText: async () => {},
    exists: async () => false,
    list: async () => [],
  },
  net: {
    fetch: async () => ({ ok: false, status: 503, text: async () => "", json: async () => ({}) }),
  },
  crossPlugin: {
    call: async () => null,
    list: async () => [],
  },
  i18n: {
    t: (k) => k,
    locale: "zh-CN",
  },
  log: {
    debug() {},
    info() {},
    warn() {},
    error() {},
  },
};

process.on("unhandledRejection", (err) => {
  console.error("UnhandledRejection:", err?.stack || err?.message || String(err));
  process.exit(1);
});

try {
  const ns = await import(pathToFileURL(entryFile).href);
  const plugin = ns?.default ?? ns?.plugin ?? ns;
  if (!plugin || typeof plugin.activate !== "function") {
    throw new Error("入口模块未导出包含 activate(ctx) 方法的 default/plugin 对象");
  }
  await plugin.activate(mockCtx);
  if (typeof plugin.deactivate === "function") {
    await plugin.deactivate();
  }
} catch (err) {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
}
`;

const MAX_EXTRACTED_BYTES = 64 * 1024 * 1024;

/**
 * Pure Node.js ZIP reader supporting Stored (0) and Deflated (8) entries.
 */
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

function normalizeRelEntry(raw) {
  return String(raw || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .trim();
}

function runEsmSmokeTest(zipEntries, entryModuleRel, pluginId, version) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "uoffice-smoke-"));
  try {
    fs.writeFileSync(
      path.join(tempDir, "package.json"),
      JSON.stringify({ type: "module" }),
      "utf8"
    );

    const entryDir = path.posix.dirname(entryModuleRel);
    for (const [zipName, content] of zipEntries.entries()) {
      const normalized = normalizeRelEntry(zipName);
      if (normalized.startsWith("/") || normalized.split("/").includes("..")) continue;
      const shouldCopy =
        normalized === entryModuleRel ||
        (/\.(m|c)?js$/i.test(normalized) &&
          (normalized.startsWith("ui/") ||
            (entryDir !== "." && normalized.startsWith(`${entryDir}/`))));
      if (!shouldCopy) continue;

      const destPath = path.join(tempDir, ...normalized.split("/"));
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, content);
    }

    const entryAbs = path.join(tempDir, ...entryModuleRel.split("/"));
    execFileSync(
      process.execPath,
      ["--input-type=module", "-e", SMOKE_RUNNER_SOURCE, entryAbs, pluginId, version],
      {
        cwd: tempDir,
        timeout: 5000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    return { ok: true, error: null };
  } catch (err) {
    const stderr = String(err?.stderr || "").trim();
    const msg =
      stderr.split(/\r?\n/).slice(0, 6).join(" | ") ||
      err?.message ||
      "ESM 冒烟测试执行失败";
    return { ok: false, error: msg.slice(0, 400) };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function getChangedFiles() {
  try {
    const out = execFileSync("git", ["diff", "--name-only", `${baseRef}...HEAD`], {
      cwd: root,
      encoding: "utf8",
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function getFileFromBase(relPath) {
  try {
    return execFileSync("git", ["show", `${baseRef}:${relPath}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function checkSvgSafe(svgText, label, hardErrors) {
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
    hardErrors.push(`${label}: SVG 图标包含可执行脚本、外部引用或高危属性，已拦截`);
  }
}

function writeGhOutput(pairs) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile) return;
  const lines = Object.entries(pairs).map(([k, v]) => `${k}=${String(v).replace(/\r?\n/g, " ")}`);
  fs.appendFileSync(outFile, lines.join("\n") + "\n", "utf8");
}

function main() {
  const changedFiles = getChangedFiles();
  const hardErrors = [];
  const manualReasons = [];
  const auditedPlugins = [];

  if (changedFiles.length === 0) {
    manualReasons.push("未检测到变更文件（或无法对比基准分支），需人工确认");
  }

  // 1. Scope guard: ensure PR only touches plugin submission paths
  const protectedTouched = changedFiles.filter((f) => !ALLOWED_PR_PATH_RE.test(f));
  if (protectedTouched.length > 0) {
    manualReasons.push(
      `修改了受保护目录或非插件投稿文件：${protectedTouched.slice(0, 5).join(", ")}`
    );
  }

  // 2. Check changed SVG assets at repo level
  for (const f of changedFiles) {
    if (f.startsWith("assets/") && f.toLowerCase().endsWith(".svg")) {
      const abs = path.join(root, f);
      if (fs.existsSync(abs)) {
        checkSvgSafe(fs.readFileSync(abs, "utf8"), f, hardErrors);
      }
    }
  }

  // 3. Audit every added/updated plugins/<id>.json
  const pluginJsonFiles = changedFiles.filter((f) => /^plugins\/[^/]+\.json$/i.test(f));
  if (pluginJsonFiles.length === 0) {
    manualReasons.push("本次 PR 未包含 plugins/<id>.json 清单更新");
  }
  if (pluginJsonFiles.length > 1) {
    manualReasons.push(`单次 PR 包含多个插件（${pluginJsonFiles.length} 个），转人工复核`);
  }

  for (const relJson of pluginJsonFiles) {
    const absJson = path.join(root, relJson);
    if (!fs.existsSync(absJson)) {
      manualReasons.push(`删除了已有插件清单 ${relJson}，需人工确认`);
      continue;
    }

    let entry;
    try {
      entry = JSON.parse(fs.readFileSync(absJson, "utf8"));
    } catch (err) {
      hardErrors.push(`${relJson}: JSON 解析失败 (${err.message})`);
      continue;
    }

    const pluginId = String(entry.id || "");
    const version = String(entry.latestVersion || "");
    const entryKind = entry.kind || "plugin";
    const perms = Array.isArray(entry.permissions) ? entry.permissions : [];

    // 3a. Trust tier spoofing guard
    if (entry.trustTier && entry.trustTier !== "community") {
      manualReasons.push(`${pluginId}: 声明了非社区等级 trustTier="${entry.trustTier}"，需人工核验`);
    }

    // 3b. Ownership hijack guard when updating an existing plugin
    const prevRaw = getFileFromBase(relJson);
    if (prevRaw) {
      try {
        const prev = JSON.parse(prevRaw);
        if (prev.trustTier === "official") {
          manualReasons.push(`${pluginId}: 属于官方认证插件，更新需人工合并`);
        }
        const prevAuthor = (prev.author?.github || prev.author?.name || "").toLowerCase();
        const nextAuthor = (entry.author?.github || entry.author?.name || "").toLowerCase();
        if (prevAuthor && nextAuthor && prevAuthor !== nextAuthor) {
          manualReasons.push(
            `${pluginId}: 作者署名从 "${prevAuthor}" 变更为 "${nextAuthor}"，防止劫持需人工核验`
          );
        }
      } catch {
        manualReasons.push(`${pluginId}: 无法解析旧版清单，需人工核验`);
      }
    }

    // 3c. Permission risk tiering
    const highRiskPerms = perms.filter((p) => !SAFE_PERMISSIONS.has(p));
    if (highRiskPerms.length > 0) {
      manualReasons.push(
        `${pluginId}: 申请了高权限能力（${highRiskPerms.join(", ")}），按分级策略需人工复核`
      );
    }

    // 3d. Locate & deep-inspect the .uop archive
    const localMatch = String(entry.downloadUrl || "").match(/\/releases\/([^/?#]+\.uop)$/i);
    if (!localMatch) {
      manualReasons.push(`${pluginId}: 使用外部 .uop 下载链接（非仓库 releases/ 托管），需人工复核`);
      auditedPlugins.push({
        id: pluginId,
        version,
        kind: entryKind,
        perms,
        highRiskPerms,
        staticHits: [],
      });
      continue;
    }

    const uopRel = `releases/${localMatch[1]}`;
    const uopAbs = path.join(root, uopRel);
    if (!fs.existsSync(uopAbs)) {
      hardErrors.push(`${pluginId}: 未找到对应的本地包体 ${uopRel}`);
      continue;
    }

    const uopBuf = fs.readFileSync(uopAbs);
    if (uopBuf.length > 15 * 1024 * 1024) {
      hardErrors.push(`${pluginId}: 包体超过 15 MB 上限`);
      continue;
    }
    const actualSha = crypto.createHash("sha256").update(uopBuf).digest("hex");
    if (actualSha.toLowerCase() !== String(entry.sha256 || "").toLowerCase()) {
      hardErrors.push(`${pluginId}: .uop SHA-256 校验不匹配`);
      continue;
    }

    let zipEntries;
    try {
      zipEntries = readZipEntries(uopBuf);
    } catch (err) {
      hardErrors.push(`${pluginId}: 无法解压检查 .uop (${err.message})`);
      continue;
    }

    const packedManifestBuf = zipEntries.get("manifest.json");
    if (!packedManifestBuf) {
      hardErrors.push(`${pluginId}: .uop 内部缺少 manifest.json`);
      continue;
    }

    let packedManifest;
    try {
      packedManifest = JSON.parse(packedManifestBuf.toString("utf8"));
    } catch (err) {
      hardErrors.push(`${pluginId}: .uop 内 manifest.json 格式错误 (${err.message})`);
      continue;
    }

    if (packedManifest.id !== pluginId || packedManifest.version !== version) {
      hardErrors.push(
        `${pluginId}: .uop 内 manifest (${packedManifest.id}@${packedManifest.version}) 与清单 (${pluginId}@${version}) 不一致`
      );
    }

    // Prevent sneaking extra permissions inside .uop that are hidden from registry JSON
    const packedPerms = Array.isArray(packedManifest.permissions) ? packedManifest.permissions : [];
    const declaredSet = new Set(perms);
    const hiddenPerms = packedPerms.filter((p) => !declaredSet.has(p));
    if (hiddenPerms.length > 0) {
      hardErrors.push(
        `${pluginId}: .uop 内暗藏未在市场清单声明的权限：${hiddenPerms.join(", ")}`
      );
    }

    const isSkill = entry.kind === "skill" || packedManifest.kind === "skill";
    const isTheme = entry.kind === "theme" || packedManifest.kind === "theme";
    const staticHits = [];

    if (isTheme) {
      if (entry.kind !== "theme" || packedManifest.kind !== "theme") {
        hardErrors.push(
          `${pluginId}: 纯主题包的市场清单与内部 manifest.json 必须同时声明 kind: "theme"`
        );
      }
      if (perms.length > 0 || packedPerms.length > 0) {
        hardErrors.push(
          `${pluginId}: 纯主题包严禁申请任何运行时权限（permissions 必须为空）`
        );
      }
      const forbiddenFiles = [];
      for (const [entryName, content] of zipEntries.entries()) {
        const lower = entryName.toLowerCase();
        if (lower.endsWith(".svg")) {
          checkSvgSafe(content.toString("utf8"), `${uopRel}!${entryName}`, hardErrors);
        }
        if (
          FORBIDDEN_SKILL_CODE_RE.test(lower) ||
          lower.startsWith("ui/") ||
          !ALLOWED_THEME_EXT_RE.test(lower)
        ) {
          forbiddenFiles.push(entryName);
        }
      }
      if (forbiddenFiles.length > 0) {
        hardErrors.push(
          `${pluginId}: 纯主题包包含禁止的文件或 ui/ 目录：${forbiddenFiles.join(", ")}`
        );
      }
      const themes = packedManifest.contributes?.themes;
      if (!Array.isArray(themes) || themes.length === 0) {
        hardErrors.push(`${pluginId}: 纯主题包缺少 contributes.themes 声明`);
      } else {
        for (const th of themes) {
          if (th?.previewSwatches !== undefined) {
            if (
              !Array.isArray(th.previewSwatches) ||
              th.previewSwatches.length < 2 ||
              th.previewSwatches.length > 5 ||
              !th.previewSwatches.every((sw) => isSafeColorLiteral(sw))
            ) {
              hardErrors.push(`${pluginId}: 主题 previewSwatches 必须为 2~5 个安全色值字符串`);
            }
          }
          const modes = th?.modes;
          if (!modes || (!modes.light && !modes.dark)) {
            hardErrors.push(`${pluginId}: 主题条目缺少 modes.light 或 modes.dark`);
            continue;
          }
          for (const m of ["light", "dark"]) {
            const p = modes[m];
            if (p === undefined) continue;
            if (typeof p !== "string" || !THEME_JSON_PATH_RE.test(p) || !zipEntries.has(p)) {
              hardErrors.push(`${pluginId}: 缺少或非法的主题色板文件 ${p}`);
              continue;
            }
            const palBuf = zipEntries.get(p);
            if (palBuf.length > MAX_THEME_PALETTE_BYTES) {
              hardErrors.push(`${pluginId}: 主题色板 ${p} 超过 256 KB 上限`);
              continue;
            }
            try {
              const pal = JSON.parse(palBuf.toString("utf8"));
              if (pal.mode !== m || !pal.colors || typeof pal.colors !== "object" || Array.isArray(pal.colors)) {
                hardErrors.push(`${pluginId}: 主题色板 ${p} 结构或 mode 无效`);
                continue;
              }
              for (const rk of REQUIRED_THEME_KEYS) {
                if (typeof pal.colors[rk] !== "string" || !pal.colors[rk].trim()) {
                  hardErrors.push(`${pluginId}: 主题色板 ${p} 缺少必填字段 ${rk}`);
                }
              }
              for (const [k, v] of Object.entries(pal.colors)) {
                if (!ALLOWED_THEME_KEYS.has(k) || !isSafeColorLiteral(v)) {
                  hardErrors.push(`${pluginId}: 主题色板 ${p} 含非法颜色值 ${k}: ${String(v)}`);
                }
              }
              if (pal.artwork !== undefined) {
                validateThemeArtwork(pal.artwork, zipEntries, `${pluginId}: 主题色板 ${p}`, hardErrors);
              }
            } catch (err) {
              hardErrors.push(`${pluginId}: 主题色板 ${p} JSON 解析失败 (${err.message})`);
            }
          }
        }
      }
    } else if (isSkill) {
      if (entry.kind !== "skill" || packedManifest.kind !== "skill") {
        hardErrors.push(
          `${pluginId}: 纯 AI 技能包的市场清单与内部 manifest.json 必须同时声明 kind: "skill"`
        );
      }

      const forbiddenCodeFiles = [];
      let validSkillMdCount = 0;

      for (const [entryName, content] of zipEntries.entries()) {
        const lower = entryName.toLowerCase();
        if (lower.endsWith(".svg")) {
          checkSvgSafe(content.toString("utf8"), `${uopRel}!${entryName}`, hardErrors);
        }
        if (FORBIDDEN_SKILL_CODE_RE.test(lower)) {
          forbiddenCodeFiles.push(entryName);
        }
        if (SKILL_MD_PATH_RE.test(entryName)) {
          const fm = parseSkillFrontmatter(content.toString("utf8"));
          if (fm) {
            validSkillMdCount += 1;
          } else {
            hardErrors.push(
              `${pluginId}: ${entryName} 缺少有效的 YAML Frontmatter（必须包含 name 与 description）`
            );
          }
        }
      }

      if (forbiddenCodeFiles.length > 0) {
        hardErrors.push(
          `${pluginId}: 纯 AI 技能包严禁包含可执行代码或脚本文件：${forbiddenCodeFiles.join(", ")}`
        );
      }
      if (validSkillMdCount === 0) {
        hardErrors.push(
          `${pluginId}: 纯 AI 技能包至少需要一个合法的 skills/<id>/SKILL.md（含 name 与 description Frontmatter）`
        );
      }
    } else {
      // Standard plugin verification: entry module + static scan + Node import block + ESM smoke test
      const entryModuleRel = normalizeRelEntry(packedManifest.entry?.module);
      let entryModuleFound = false;
      let hasHardCodeError = false;

      if (!entryModuleRel || !zipEntries.has(entryModuleRel)) {
        hardErrors.push(
          `${pluginId}: .uop 中未找到 manifest.entry.module 指定的入口文件 "${packedManifest.entry?.module || ""}"`
        );
      } else {
        entryModuleFound = true;
      }

      for (const [entryName, content] of zipEntries.entries()) {
        const lower = entryName.toLowerCase();
        if (lower.endsWith(".svg")) {
          checkSvgSafe(content.toString("utf8"), `${uopRel}!${entryName}`, hardErrors);
        } else if (/\.(m|c)?js$/i.test(lower)) {
          const code = content.toString("utf8");
          for (const rule of JS_RISK_RULES) {
            if (rule.re.test(code)) {
              if (rule.hardBlock) {
                hardErrors.push(`${pluginId} (${entryName}): ${rule.label}`);
                hasHardCodeError = true;
              } else {
                staticHits.push(`${entryName}: ${rule.label}`);
              }
            }
          }
        }
      }

      if (entryModuleFound && !hasHardCodeError) {
        const smoke = runEsmSmokeTest(zipEntries, entryModuleRel, pluginId, version);
        if (!smoke.ok) {
          hardErrors.push(`${pluginId}: ESM 运行时冒烟测试失败 — ${smoke.error}`);
        }
      }

      if (staticHits.length > 0) {
        manualReasons.push(`${pluginId}: 静态代码扫描发现需确认项（${staticHits.join("；")}）`);
      }

      // First-time community code plugins always receive maintainer sign-off
      if (!prevRaw) {
        manualReasons.push(
          `${pluginId}: 首次提交的社区功能插件需维护者首版复核，后续同作者低风险升级可自动合并`
        );
      }
    }

    auditedPlugins.push({
      id: pluginId,
      version,
      kind: isTheme ? "theme" : isSkill ? "skill" : "plugin",
      perms,
      highRiskPerms,
      staticHits,
    });
  }

  const blocked = hardErrors.length > 0;
  const autoMerge = !blocked && manualReasons.length === 0;
  const riskLevel = blocked ? "blocked" : autoMerge ? "low" : "manual";

  const lines = [
    "<!-- uoffice-audit-bot -->",
    `### Universal Office 插件/技能自动安全体检报告`,
    "",
    blocked
      ? "**结论**：❌ **拦截（存在必须修复的安全或格式问题）**"
      : autoMerge
        ? "**结论**：✅ **低风险通过 — 满足自动合并条件，将自动 Squash Merge 并重建市场索引**"
        : "**结论**：🟡 **基础校验通过 — 需维护者人工复核后合并 (`needs-manual-review`)**",
    "",
  ];

  if (auditedPlugins.length > 0) {
    lines.push("| ID | 类型 | 版本 | 声明权限 | 风险等级 |");
    lines.push("| :--- | :--- | :--- | :--- | :--- |");
    for (const p of auditedPlugins) {
      const pStr = p.perms.length > 0 ? p.perms.map((x) => `\`${x}\``).join(", ") : "无";
      const kindLabel =
        p.kind === "skill" ? "纯 AI 技能" : p.kind === "theme" ? "外观主题" : "应用";
      const tier =
        p.highRiskPerms.length > 0 || p.staticHits.length > 0 ? "需人工复核" : "低风险";
      lines.push(`| \`${p.id}\` | ${kindLabel} | \`v${p.version}\` | ${pStr} | ${tier} |`);
    }
    lines.push("");
  }

  if (hardErrors.length > 0) {
    lines.push("#### ❌ 拦截项");
    for (const e of hardErrors) lines.push(`- ${e}`);
    lines.push("");
  }

  if (manualReasons.length > 0) {
    lines.push("#### 🟡 转人工复核原因");
    for (const r of manualReasons) lines.push(`- ${r}`);
    lines.push("");
  }

  const report = lines.join("\n");
  if (reportPath) {
    fs.writeFileSync(reportPath, report, "utf8");
  }
  console.log(report);

  writeGhOutput({
    auto_merge: autoMerge ? "true" : "false",
    risk_level: riskLevel,
    summary: blocked
      ? hardErrors[0]
      : autoMerge
        ? "Low-risk submission verified; auto-merge approved"
        : manualReasons[0] || "Manual review required",
  });

  if (blocked) {
    process.exit(1);
  }
}

main();
