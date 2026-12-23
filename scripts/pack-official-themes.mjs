#!/usr/bin/env node
/**
 * Builds the 9 official declarative theme packages (`kind: "theme"`):
 *   1. 极简中性 — com.uoffice.theme.warm-editorial      (暖石手稿 · Warm Editorial)
 *   2. 浅色护眼 — com.uoffice.theme.terracotta-cream    (陶韵羊皮纸 · Terracotta Cream)
 *   3. 深色极客 — com.uoffice.theme.linear-obsidian     (深空微光 · Linear Obsidian)
 *   4. 品牌配色 — com.uoffice.theme.fintech-indigo      (电光靛蓝 · FinTech Indigo)
 *   5. 高对比度 — com.uoffice.theme.monochrome-edge     (极锋黑白 · Monochrome Edge)
 *   6. 季节插画 — com.uoffice.theme.forest-reserve      (森邸冷萃 · Forest Reserve)
 *   7. 季节插画 — com.uoffice.theme.christmas-holly     (冬青雪夜 · Christmas Holly)
 *   8. 季节插画 — com.uoffice.theme.newyear-firstlight  (星辉初晓 · First Light)
 *   9. 季节插画 — com.uoffice.theme.spring-crimson-gold (朱韵鎏金 · Crimson & Gold)
 *
 * Zero external npm dependencies (uses Node.js built-in zlib + crypto).
 * Each .uop archive strictly contains only manifest.json, assets/*.svg,
 * theme/light.json, and theme/dark.json — zero scripts, zero permissions.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const RAW_BASE =
  "https://raw.githubusercontent.com/linyanyuan/universal-office-registry/main";
const REPO_URL = "https://github.com/linyanyuan/universal-office-registry";
const RELEASED_AT = "2026-12-23T08:00:00Z";

// Deterministic CRC-32 table (IEEE 802.3)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure Node.js deterministic ZIP archive writer (Deflate + UTF-8 filenames).
 */
function buildZipBuffer(fileEntries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  // Fixed DOS timestamp: 2026-12-23 08:00:00
  const dosTime = (8 << 11) | (0 << 5) | 0;
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 23;

  for (const [rawName, rawContent] of fileEntries) {
    const name = rawName.replace(/\\/g, "/");
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.isBuffer(rawContent)
      ? rawContent
      : Buffer.from(String(rawContent), "utf8");
    const crc = crc32(dataBuf);
    const deflated = zlib.deflateRawSync(dataBuf, { level: 9 });

    const useDeflate = deflated.length < dataBuf.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : dataBuf;
    const flags = 0x0800; // UTF-8 filename

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localChunks.push(lfh, nameBuf, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(fileEntries.length, 8);
  eocd.writeUInt16LE(fileEntries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

const OFFICIAL_THEMES = [
  {
    id: "com.uoffice.theme.warm-editorial",
    themeId: "warm-editorial",
    name: "暖石手稿",
    nameEn: "Warm Editorial",
    category: "极简中性",
    tagline:
      "温润石灰原纸与朱砂橘焦点的现代编辑部画布，克制利落、专注长文与代码写作",
    description:
      "以柔和暖石浅灰与洁白纸面构建低噪编辑工作台，辅以一抹克制而明快的朱砂橘焦点标识操作层级；夜间自动切入温润炭石暗调，长时间撰稿与代码整理皆通透从容。纯声明式主题包，零脚本、零权限。",
    tags: ["极简中性", "编辑部美学", "暖石灰", "专注写作", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：完整提供日间「暖石原纸」与夜间「哑光炭石」双模式色板\n- 全色阶针对长文阅读、侧栏微层级与朱砂橘高亮进行精细对比度校准，支持首帧零闪烁启动",
    previewSwatches: ["#F7F7F4", "#FFFFFF", "#E04B00", "#26251E"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <rect x="8" y="8" width="22" height="28" rx="4" stroke="#807D72" stroke-width="2.8"/>
  <rect x="18" y="12" width="22" height="28" rx="4" fill="#E04B00" fill-opacity="0.14" stroke="#E04B00" stroke-width="3"/>
  <rect x="24" y="19" width="10" height="3.2" rx="1.6" fill="#FF6B2B"/>
  <rect x="24" y="25.5" width="7" height="2.8" rx="1.4" fill="#807D72"/>
  <rect x="24" y="31" width="10" height="2.8" rx="1.4" fill="#807D72" fill-opacity="0.7"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#F7F7F4",
        bgSurface: "#FFFFFF",
        bgSubtle: "#F2F1EC",
        bgMuted: "#EAE8E1",
        bgHigh: "#E1DFD7",
        bgHighest: "#D6D3C9",
        border: "#E6E5E0",
        textPrimary: "#26251E",
        textSecondary: "#5A5852",
        textMuted: "#807D72",
        accent: "#E04B00",
        accentSoft: "#F54E00",
        accentContainer: "#FDECE4",
        onAccentContainer: "#9A3000",
        success: "#1F8A65",
        warning: "#C08532",
        error: "#CF2D56",
      },
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#141411",
        bgSurface: "#1C1B18",
        bgSubtle: "#22211D",
        bgMuted: "#2A2823",
        bgHigh: "#33312B",
        bgHighest: "#3D3A33",
        border: "#32302A",
        textPrimary: "#F2F0E9",
        textSecondary: "#B0ADA3",
        textMuted: "#7E7B71",
        accent: "#FF6B2B",
        accentSoft: "#FF8652",
        accentContainer: "#3A2116",
        onAccentContainer: "#FFD9C7",
        success: "#3BB285",
        warning: "#E5A84B",
        error: "#F06285",
      },
    },
  },
  {
    id: "com.uoffice.theme.terracotta-cream",
    themeId: "terracotta-cream",
    name: "陶韵羊皮纸",
    nameEn: "Terracotta Cream",
    category: "浅色护眼",
    tagline:
      "柔和奶油羊皮纸底搭配赤陶暖棕点缀，低蓝光温润护眼，专为深度阅读与对话思考设计",
    description:
      "萃取温暖手抄羊皮纸米色与温和赤陶釉彩，有效降低纯白屏幕眩光，在起草公文、精读文献与多轮笔记整理时提供如纸质书页般的松弛视觉体验；夜间切换为沉静暖褐暗色画布。纯声明式主题包，零脚本、零权限。",
    tags: ["浅色护眼", "羊皮纸", "赤陶暖色", "低眩光", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：完整提供日间「奶油羊皮纸」与夜间「暖褐陶窑」双模式色板\n- 优化编辑器纸面微层级与赤陶强调色对比度，久看不累眼，支持首帧零闪烁启动",
    previewSwatches: ["#F5F0E8", "#FAF9F5", "#C26D51", "#141413"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <circle cx="24" cy="24" r="15.5" stroke="#C26D51" stroke-width="3"/>
  <path d="M12.5 29.5A13 13 0 0 1 35.5 29.5" fill="#DA8A6E" fill-opacity="0.28" stroke="#DA8A6E" stroke-width="2.6" stroke-linecap="round"/>
  <circle cx="24" cy="18.5" r="4.5" fill="#C26D51"/>
  <line x1="14" y1="33.5" x2="34" y2="33.5" stroke="#C26D51" stroke-width="2.8" stroke-linecap="round"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#F5F0E8",
        bgSurface: "#FAF9F5",
        bgSubtle: "#EFE9DE",
        bgMuted: "#E8E0D2",
        bgHigh: "#DFD5C4",
        bgHighest: "#D5C9B6",
        border: "#E2D9CC",
        textPrimary: "#141413",
        textSecondary: "#3D3D3A",
        textMuted: "#6C6A64",
        accent: "#C26D51",
        accentSoft: "#CC785C",
        accentContainer: "#F6E5DE",
        onAccentContainer: "#7C3B26",
        success: "#47995B",
        warning: "#C69014",
        error: "#C64545",
      },
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#181715",
        bgSurface: "#1F1E1B",
        bgSubtle: "#252320",
        bgMuted: "#2D2A26",
        bgHigh: "#36322D",
        bgHighest: "#403C36",
        border: "#38342F",
        textPrimary: "#FAF9F5",
        textSecondary: "#B8B4AC",
        textMuted: "#87837B",
        accent: "#DA8A6E",
        accentSoft: "#E6A188",
        accentContainer: "#3D2922",
        onAccentContainer: "#FADFD5",
        success: "#68C47E",
        warning: "#E8B84B",
        error: "#E87676",
      },
    },
  },
  {
    id: "com.uoffice.theme.linear-obsidian",
    themeId: "linear-obsidian",
    name: "深空微光",
    nameEn: "Linear Obsidian",
    category: "深色极客",
    tagline:
      "超精密深空曜石表面与微光紫靛焦点，打造零干扰、高密度的夜间效率工作台",
    description:
      "专为深度夜间工程写作与多任务效率场景雕琢：极窄微差阶梯灰黑表面精准区分浮层与主画布，搭配低饱和微光紫靛高亮控件，锐利沉静而不刺眼；同时内置冷冽清爽的日间模式。纯声明式主题包，零脚本、零权限。",
    tags: ["深色极客", "曜石暗色", "微光紫靛", "效率工作台", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：精调夜间「深空微光」多阶暗色表面与日间冷白配套色板\n- 细化分割线、浮层容器与紫靛高亮清晰度，支持首帧零闪烁启动",
    previewSwatches: ["#08090A", "#0F1012", "#6E7BF2", "#F7F8F8"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <circle cx="24" cy="24" r="15.5" stroke="#5E6AD2" stroke-width="3"/>
  <path d="M12.5 30.5L30.5 12.5" stroke="#6E7BF2" stroke-width="3" stroke-linecap="round"/>
  <path d="M17.5 35.5L35.5 17.5" stroke="#8A95FA" stroke-width="3" stroke-linecap="round"/>
  <path d="M24 38L38 24" stroke="#6E7BF2" stroke-width="2.6" stroke-linecap="round" opacity="0.65"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#F5F6F8",
        bgSurface: "#FFFFFF",
        bgSubtle: "#EFF1F5",
        bgMuted: "#E5E8EF",
        bgHigh: "#D9DEE8",
        bgHighest: "#CBD2E0",
        border: "#E1E4EB",
        textPrimary: "#111214",
        textSecondary: "#4B4F58",
        textMuted: "#767B86",
        accent: "#5E6AD2",
        accentSoft: "#717CE0",
        accentContainer: "#ECEEFE",
        onAccentContainer: "#343E9E",
        success: "#27A644",
        warning: "#C68618",
        error: "#D93848",
      },
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#08090A",
        bgSurface: "#0F1012",
        bgSubtle: "#141619",
        bgMuted: "#1A1C20",
        bgHigh: "#22252B",
        bgHighest: "#2B2F37",
        border: "#23252A",
        textPrimary: "#F7F8F8",
        textSecondary: "#B4BAC5",
        textMuted: "#7A808B",
        accent: "#6E7BF2",
        accentSoft: "#8A95FA",
        accentContainer: "#1E2242",
        onAccentContainer: "#D8DCFF",
        success: "#3EC962",
        warning: "#E5AF46",
        error: "#F26D78",
      },
    },
  },
  {
    id: "com.uoffice.theme.fintech-indigo",
    themeId: "fintech-indigo",
    name: "电光靛蓝",
    nameEn: "FinTech Indigo",
    category: "品牌配色",
    tagline:
      "深海墨蓝正文与电光靛紫主色交织，赋予财务账本、周报与多插件协同以现代金融级秩序感",
    description:
      "以清冽微蓝云白画布承载深海靛青文字，用高辨识度电光靛蓝点亮核心动作与关键数据指标；夜间切换为深蓝丝绒暗色表面，在表格对账、商业方案与日常协同中展现利落专业的品牌质感。纯声明式主题包，零脚本、零权限。",
    tags: ["品牌配色", "电光靛蓝", "金融秩序", "商务专业", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：推出日间「云白深海靛」与夜间「深蓝丝绒」双模式品牌配色\n- 精准平衡数据状态色与主高亮容器可读性，全面适配内置与社区扩展",
    previewSwatches: ["#F6F9FC", "#FFFFFF", "#533AFD", "#0D253D"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <path d="M12 19L33 10.5L36 18.5L15 27L12 19Z" fill="#533AFD" fill-opacity="0.24" stroke="#533AFD" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M12 29.5L33 21L36 29L15 37.5L12 29.5Z" fill="#7C6BFF" fill-opacity="0.88" stroke="#533AFD" stroke-width="2.6" stroke-linejoin="round"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#F6F9FC",
        bgSurface: "#FFFFFF",
        bgSubtle: "#EEF3F8",
        bgMuted: "#E3EAF2",
        bgHigh: "#D6E0EC",
        bgHighest: "#C8D5E5",
        border: "#DFE6EE",
        textPrimary: "#0D253D",
        textSecondary: "#3B4F66",
        textMuted: "#64748D",
        accent: "#533AFD",
        accentSoft: "#665EFD",
        accentContainer: "#EEECFF",
        onAccentContainer: "#2E21A6",
        success: "#0F9D68",
        warning: "#B87514",
        error: "#DF2959",
      },
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#0A1424",
        bgSurface: "#101E33",
        bgSubtle: "#152742",
        bgMuted: "#1C3152",
        bgHigh: "#233C63",
        bgHighest: "#2B4875",
        border: "#243C61",
        textPrimary: "#F0F5FA",
        textSecondary: "#A3B8D4",
        textMuted: "#738BAE",
        accent: "#7C6BFF",
        accentSoft: "#9A8CFF",
        accentContainer: "#232259",
        onAccentContainer: "#E4E0FF",
        success: "#34D399",
        warning: "#FBBF24",
        error: "#FB7185",
      },
    },
  },
  {
    id: "com.uoffice.theme.monochrome-edge",
    themeId: "monochrome-edge",
    name: "极锋黑白",
    nameEn: "Monochrome Edge",
    category: "高对比度",
    tagline:
      "当代美术馆级纯粹黑白对比与锐利边界，日间纯黑焦点、夜间真黑电蓝，强光与演示皆清晰",
    description:
      "舍弃多余色相装饰，以极高对比度纯黑白灰阶与清晰边线雕刻界面结构：日间以纯黑控件呈现建筑级克制锋芒，夜间采用真黑 OLED 基底配高可读电光蓝焦点，兼顾强光投影、大屏展示与无障碍清晰度。纯声明式主题包，零脚本、零权限。",
    tags: ["高对比度", "纯粹黑白", "无障碍", "大屏清晰", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：推出日间「画廊纯白墨黑」与夜间「OLED 真黑电蓝」双模式高对比主题\n- 强化文字与边框边界清晰度，适应强光办公与视觉无障碍需求",
    previewSwatches: ["#FFFFFF", "#171717", "#0070F3", "#000000"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <polygon points="24,8 40,37 8,37" stroke="#737373" stroke-width="3" stroke-linejoin="round"/>
  <polygon points="24,8 24,37 8,37" fill="#171717"/>
  <polygon points="24,8 40,37 24,37" fill="#E5E5E5"/>
  <line x1="24" y1="10" x2="24" y2="36" stroke="#3291FF" stroke-width="3" stroke-linecap="round"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#FAFAFA",
        bgSurface: "#FFFFFF",
        bgSubtle: "#F4F4F4",
        bgMuted: "#EAEAEA",
        bgHigh: "#DCDCDC",
        bgHighest: "#CCCCCC",
        border: "#9E9E9E",
        textPrimary: "#111111",
        textSecondary: "#333333",
        textMuted: "#555555",
        accent: "#171717",
        accentSoft: "#333333",
        accentContainer: "#EDEDED",
        onAccentContainer: "#000000",
        success: "#0070F3",
        warning: "#AB570A",
        error: "#C50000",
      },
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#000000",
        bgSurface: "#0A0A0A",
        bgSubtle: "#141414",
        bgMuted: "#1F1F1F",
        bgHigh: "#2B2B2B",
        bgHighest: "#383838",
        border: "#5C5C5C",
        textPrimary: "#FFFFFF",
        textSecondary: "#D4D4D4",
        textMuted: "#A1A1A1",
        accent: "#3291FF",
        accentSoft: "#5EA8FF",
        accentContainer: "#0E2A4D",
        onAccentContainer: "#FFFFFF",
        success: "#50E3C2",
        warning: "#F5A623",
        error: "#FF5C5C",
      },
    },
  },
  {
    id: "com.uoffice.theme.forest-reserve",
    themeId: "forest-reserve",
    name: "森邸冷萃",
    nameEn: "Forest Reserve",
    category: "季节插画",
    tagline:
      "冷萃深林松绿与燕麦暖纸质感交融，夜间化作清透薄荷翡翠森林，四季皆宜的静谧书房氛围",
    description:
      "采集北欧深林冷松绿与手工燕麦暖白纸调，构建静谧舒展的自然系办公画布；夜间转为深邃冷萃松林底色并点亮清透薄荷翠绿焦点，在沉稳高可读的排版中注入松弛的植物呼吸感。纯声明式主题包，零脚本、零权限。",
    tags: ["季节插画", "森系松绿", "燕麦暖纸", "自然静谧", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：推出日间「燕麦深林绿」与夜间「冷萃薄荷夜」双模式自然主题\n- 校准自然色板下的正文可读性与语义提示色，支持首帧零闪烁启动",
    previewSwatches: ["#F2F0EB", "#006241", "#11211D", "#2DD4A8"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <path d="M24 8C14.5 12.5 11 21 13.5 30.5C18.5 32.5 24 31.5 24 31.5C24 31.5 29.5 32.5 34.5 30.5C37 21 33.5 12.5 24 8Z" fill="#006241" fill-opacity="0.22" stroke="#006241" stroke-width="3" stroke-linejoin="round"/>
  <path d="M24 14.5V39.5" stroke="#2DD4A8" stroke-width="3" stroke-linecap="round"/>
  <path d="M24 23L30.5 19" stroke="#2DD4A8" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M24 28L17.5 24" stroke="#006241" stroke-width="2.6" stroke-linecap="round"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#F2F0EB",
        bgSurface: "#FFFFFF",
        bgSubtle: "#ECE9E2",
        bgMuted: "#E3DFD6",
        bgHigh: "#D8D3C8",
        bgHighest: "#CCC6B9",
        border: "#DCD7CC",
        textPrimary: "#1B2420",
        textSecondary: "#44544D",
        textMuted: "#6C7A74",
        accent: "#006241",
        accentSoft: "#00754A",
        accentContainer: "#D4E9E2",
        onAccentContainer: "#00462E",
        success: "#00754A",
        warning: "#B08232",
        error: "#C82014",
      },
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#11211D",
        bgSurface: "#182E28",
        bgSubtle: "#1E3932",
        bgMuted: "#25453C",
        bgHigh: "#2E5349",
        bgHighest: "#376256",
        border: "#2F544A",
        textPrimary: "#F4F7F5",
        textSecondary: "#B3CCC4",
        textMuted: "#81A197",
        accent: "#2DD4A8",
        accentSoft: "#5CE3BE",
        accentContainer: "#154539",
        onAccentContainer: "#D4FAF0",
        success: "#34D399",
        warning: "#DFB86B",
        error: "#F87171",
      },
    },
  },
  {
    id: "com.uoffice.theme.christmas-holly",
    themeId: "christmas-holly",
    name: "冬青雪夜",
    nameEn: "Christmas Holly",
    category: "季节插画",
    tagline:
      "暖象牙雪纸与壁炉松夜双模式节日插画皮肤，覆雪松枝、鎏金铃铛与探头小驯鹿温柔环抱画布",
    description:
      "专为冬日与圣诞季打造的声明式水彩插画皮肤：日间以温润象牙雪纸留白配冬青红果、覆雪松枝、古金铃铛与顶边探头小驯鹿；夜间切换「壁炉夜雪」深松蓝底与暖琥珀烛光，配合通透毛玻璃面板兼顾节日氛围与长文可读性。纯本地矢量资源，零外链、零脚本、零权限。",
    tags: ["季节插画", "圣诞限定", "水彩底图", "冬青雪夜", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：推出日间「冬青雪夜」与夜间「壁炉夜雪」双模式水彩插画皮肤\n- 内置全屏低噪水彩底图与 4 处非遮挡边角挂饰（圣诞帽徽标、探头小驯鹿花环、覆雪松枝金铃、左下冬青松果）",
    previewSwatches: ["#FAF2E6", "#B82925", "#2C6345", "#D49E3B", "#161E24"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <path d="M24 22C16 14 9 14 7 20C10 23 11 26 9 30C15 31 20 28 24 22Z" fill="#2C6345" fill-opacity="0.26" stroke="#2C6345" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M24 22C32 14 39 14 41 20C38 23 37 26 39 30C33 31 28 28 24 22Z" fill="#2C6345" fill-opacity="0.26" stroke="#2C6345" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M24 24C19 24 16 31 14.5 36C14 37.5 15 38.5 17 38.5H31C33 38.5 34 37.5 33.5 36C32 31 29 24 24 24Z" fill="#D49E3B" fill-opacity="0.28" stroke="#D49E3B" stroke-width="2.6" stroke-linejoin="round"/>
  <circle cx="24" cy="40.5" r="2.2" fill="#D49E3B"/>
  <circle cx="24" cy="18.5" r="3.6" fill="#B82925"/>
  <circle cx="19.5" cy="21.5" r="3" fill="#D13B36"/>
  <circle cx="28.5" cy="21.5" r="3" fill="#9E1F1C"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#FAF2E6",
        bgSurface: "#FFFBF5",
        bgSubtle: "#F5EBDD",
        bgMuted: "#EDE0CE",
        bgHigh: "#E5D5C0",
        bgHighest: "#DCC8B0",
        border: "#DFCEBC",
        textPrimary: "#2B1F1B",
        textSecondary: "#6B5248",
        textMuted: "#967B6E",
        accent: "#B82925",
        accentSoft: "#D13B36",
        accentContainer: "#FCE8E6",
        onAccentContainer: "#8F1D1A",
        success: "#2C6345",
        warning: "#B87A1E",
        error: "#B82925",
      },
    },
    lightArtwork: {
      backgroundImage: "assets/bg-light.svg",
      backgroundFit: "cover",
      backgroundOpacity: 0.92,
      surfaceGlassOpacity: 0.8,
      surfaceBlurPx: 8,
      decorations: [
        { slot: "brand-badge", image: "assets/badge-santa-hat.svg", widthPx: 22, opacity: 0.96 },
        { slot: "top-center", image: "assets/deco-reindeer-garland.svg", widthPx: 168, opacity: 0.92 },
        { slot: "top-right", image: "assets/deco-pine-bell.svg", widthPx: 235, opacity: 0.86, offsetX: 0, offsetY: 0 },
        { slot: "bottom-left", image: "assets/deco-holly-corner.svg", widthPx: 145, opacity: 0.88 },
      ],
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#131A1F",
        bgSurface: "#1A2329",
        bgSubtle: "#202C33",
        bgMuted: "#28363E",
        bgHigh: "#304049",
        bgHighest: "#384B55",
        border: "#344650",
        textPrimary: "#F5EFE7",
        textSecondary: "#C5B9AC",
        textMuted: "#8F857B",
        accent: "#E0524D",
        accentSoft: "#EE6E69",
        accentContainer: "#3F1F21",
        onAccentContainer: "#FFDAD7",
        success: "#4CA373",
        warning: "#E5B454",
        error: "#F87171",
      },
    },
    darkArtwork: {
      backgroundImage: "assets/bg-dark.svg",
      backgroundFit: "cover",
      backgroundOpacity: 0.9,
      surfaceGlassOpacity: 0.82,
      surfaceBlurPx: 8,
      decorations: [
        { slot: "brand-badge", image: "assets/badge-santa-hat.svg", widthPx: 22, opacity: 0.95 },
        { slot: "top-center", image: "assets/deco-reindeer-garland.svg", widthPx: 168, opacity: 0.88 },
        { slot: "top-right", image: "assets/deco-pine-bell.svg", widthPx: 235, opacity: 0.82, offsetX: 0, offsetY: 0 },
        { slot: "bottom-left", image: "assets/deco-holly-corner.svg", widthPx: 145, opacity: 0.85 },
      ],
    },
    extraAssets: {
      "assets/bg-light.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" fill="none">
  <defs>
    <radialGradient id="xmBase" cx="14%" cy="10%" r="105%">
      <stop offset="0%" stop-color="#FFFDF9"/>
      <stop offset="50%" stop-color="#FAF2E6"/>
      <stop offset="100%" stop-color="#F2E3D2"/>
    </radialGradient>
    <radialGradient id="xmPineMist" cx="88%" cy="14%" r="44%">
      <stop offset="0%" stop-color="#D7E6D5" stop-opacity="0.56"/>
      <stop offset="55%" stop-color="#F6E6D4" stop-opacity="0.2"/>
      <stop offset="100%" stop-color="#FAF2E6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xmBerryBlush" cx="8%" cy="92%" r="40%">
      <stop offset="0%" stop-color="#E7C8BD" stop-opacity="0.48"/>
      <stop offset="60%" stop-color="#F5E5D5" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#FAF2E6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xmGoldWarmth" cx="76%" cy="84%" r="34%">
      <stop offset="0%" stop-color="#F6E0B8" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#FAF2E6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xmSnowOrb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#xmBase)"/>
  <rect width="1280" height="720" fill="url(#xmPineMist)"/>
  <rect width="1280" height="720" fill="url(#xmBerryBlush)"/>
  <rect width="1280" height="720" fill="url(#xmGoldWarmth)"/>
  <circle cx="188" cy="142" r="26" fill="url(#xmSnowOrb)" opacity="0.65"/>
  <circle cx="964" cy="212" r="34" fill="url(#xmSnowOrb)" opacity="0.62"/>
  <circle cx="1126" cy="432" r="24" fill="url(#xmSnowOrb)" opacity="0.55"/>
  <circle cx="282" cy="542" r="30" fill="url(#xmSnowOrb)" opacity="0.6"/>
  <circle cx="642" cy="96" r="20" fill="url(#xmSnowOrb)" opacity="0.7"/>
  <circle cx="826" cy="614" r="28" fill="url(#xmSnowOrb)" opacity="0.5"/>
  <circle cx="1064" cy="608" r="22" fill="url(#xmSnowOrb)" opacity="0.52"/>
  <g stroke="#C9A88E" stroke-opacity="0.28" stroke-width="1.3" stroke-linecap="round">
    <g transform="translate(1030,270)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
      <path d="M-3-9l3 3 3-3M-3 9l3-3 3 3M-9-3l3 3-3 3M9-3l-3 3 3 3" stroke-width="1"/>
    </g>
    <g transform="translate(145,380) scale(0.86)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
    </g>
    <g transform="translate(884,122) scale(0.72)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
    </g>
    <g transform="translate(1152,540) scale(0.76)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
    </g>
  </g>
  <g fill="#C9A88E" fill-opacity="0.2">
    <circle cx="96" cy="230" r="2.2"/><circle cx="242" cy="84" r="1.8"/><circle cx="1186" cy="296" r="2"/>
    <circle cx="920" cy="662" r="2.2"/><circle cx="420" cy="668" r="1.7"/><circle cx="1096" cy="140" r="1.8"/>
  </g>
</svg>
`,
      "assets/bg-dark.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" fill="none">
  <defs>
    <radialGradient id="xmDarkBase" cx="20%" cy="15%" r="105%">
      <stop offset="0%" stop-color="#1A262E"/>
      <stop offset="52%" stop-color="#131A1F"/>
      <stop offset="100%" stop-color="#0E1418"/>
    </radialGradient>
    <radialGradient id="xmHearthGlow" cx="10%" cy="92%" r="44%">
      <stop offset="0%" stop-color="#D97B38" stop-opacity="0.28"/>
      <stop offset="48%" stop-color="#A83A2F" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#131A1F" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xmPineNightGlow" cx="90%" cy="12%" r="46%">
      <stop offset="0%" stop-color="#2E6650" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#1F3B47" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#131A1F" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xmCandleOrb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#F7D59C" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#F7D59C" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xmFrostOrb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#E6F1F8" stop-opacity="0.3"/>
      <stop offset="100%" stop-color="#E6F1F8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#xmDarkBase)"/>
  <rect width="1280" height="720" fill="url(#xmHearthGlow)"/>
  <rect width="1280" height="720" fill="url(#xmPineNightGlow)"/>
  <circle cx="176" cy="586" r="42" fill="url(#xmCandleOrb)"/>
  <circle cx="1088" cy="596" r="36" fill="url(#xmCandleOrb)" opacity="0.72"/>
  <circle cx="962" cy="196" r="34" fill="url(#xmFrostOrb)"/>
  <circle cx="240" cy="136" r="24" fill="url(#xmFrostOrb)" opacity="0.75"/>
  <circle cx="1148" cy="396" r="26" fill="url(#xmFrostOrb)" opacity="0.65"/>
  <g stroke="#E6EEF2" stroke-opacity="0.22" stroke-width="1.25" stroke-linecap="round">
    <g transform="translate(1038,264)">
      <path d="M0-13v26M-13 0h26M-9-9l18 18M9-9l-18 18"/>
      <path d="M-3-9l3 3 3-3M-3 9l3-3 3 3M-9-3l3 3-3 3M9-3l-3 3 3 3" stroke-width="0.95"/>
    </g>
    <g transform="translate(148,348) scale(0.85)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
    </g>
    <g transform="translate(868,108) scale(0.72)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
    </g>
    <g transform="translate(1162,532) scale(0.75)">
      <path d="M0-12v24M-12 0h24M-8.5-8.5l17 17M8.5-8.5l-17 17"/>
    </g>
  </g>
  <g fill="#F4EFE6" fill-opacity="0.28">
    <circle cx="112" cy="186" r="1.8"/><circle cx="322" cy="92" r="1.4"/><circle cx="748" cy="76" r="1.6"/>
    <circle cx="1186" cy="242" r="2"/><circle cx="944" cy="642" r="1.7"/><circle cx="386" cy="654" r="1.5"/>
    <circle cx="88" cy="482" r="1.6"/><circle cx="1212" cy="466" r="1.8"/><circle cx="614" cy="672" r="1.4"/>
  </g>
</svg>
`,
      "assets/badge-santa-hat.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 24" fill="none">
  <defs>
    <linearGradient id="xmHatRed" x1="4" y1="4" x2="22" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D93B36"/>
      <stop offset="100%" stop-color="#A81F1C"/>
    </linearGradient>
  </defs>
  <path d="M5 17C7 8 15 3 23 6C19 9 19 14 20 17H5Z" fill="url(#xmHatRed)"/>
  <path d="M6 16.5C11 15 16 15.2 21 17" stroke="#8C1815" stroke-width="1.2" stroke-linecap="round"/>
  <path d="M10.5 11.5C12.5 8.5 15.5 7 18.8 7" stroke="#F49A95" stroke-width="1.2" stroke-linecap="round" opacity="0.55"/>
  <rect x="3.5" y="15.5" width="18" height="4.5" rx="2.2" fill="#FFFDF9" stroke="#E5D5C5" stroke-width="0.9"/>
  <circle cx="24" cy="7.5" r="2.7" fill="#FFFDF9" stroke="#E5D5C5" stroke-width="0.9"/>
</svg>
`,
      "assets/deco-reindeer-garland.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 68" fill="none">
  <defs>
    <linearGradient id="xmDeerHead" x1="12" y1="14" x2="38" y2="39" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D49B6E"/>
      <stop offset="100%" stop-color="#B77B50"/>
    </linearGradient>
    <radialGradient id="xmGarlandGold" cx="50%" cy="40%" r="55%">
      <stop offset="0%" stop-color="#F7DF9B"/>
      <stop offset="100%" stop-color="#C88E2B"/>
    </radialGradient>
  </defs>
  <path d="M10 3 Q90 22 170 3" stroke="#3F6E52" stroke-width="5.2" stroke-linecap="round" opacity="0.9"/>
  <path d="M22 6 Q90 23 158 6" stroke="#629474" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="6 5"/>
  <path d="M36 9 L30 16 M68 13 L64 20 M112 13 L116 20 M144 9 L150 16" stroke="#4D8061" stroke-width="2" stroke-linecap="round" opacity="0.85"/>
  <circle cx="52" cy="12" r="3.6" fill="#C62828"/><circle cx="51" cy="11" r="1" fill="#FFCDD2"/>
  <circle cx="60" cy="14" r="3" fill="#D93832"/>
  <circle cx="128" cy="12" r="3.6" fill="#C62828"/><circle cx="127" cy="11" r="1" fill="#FFCDD2"/>
  <circle cx="120" cy="14" r="3" fill="#D93832"/>
  <circle cx="90" cy="15" r="4.2" fill="url(#xmGarlandGold)"/>
  <g transform="translate(65, 22)">
    <ellipse cx="25" cy="39" rx="12" ry="3" fill="#5B3A29" opacity="0.14"/>
    <path d="M12 15 C8 8, 6 4, 3 2 M8 9 L13 6 M38 15 C42 8, 44 4, 47 2 M42 9 L37 6" stroke="#7A4F33" stroke-width="2.4" stroke-linecap="round"/>
    <ellipse cx="9" cy="20" rx="5.5" ry="3.2" transform="rotate(-22 9 20)" fill="#B57E56"/>
    <ellipse cx="9.5" cy="20.4" rx="3" ry="1.5" transform="rotate(-22 9.5 20.4)" fill="#E9C6A8"/>
    <ellipse cx="41" cy="20" rx="5.5" ry="3.2" transform="rotate(22 41 20)" fill="#B57E56"/>
    <ellipse cx="40.5" cy="20.4" rx="3" ry="1.5" transform="rotate(22 40.5 20.4)" fill="#E9C6A8"/>
    <path d="M12 24 C12 13, 38 13, 38 24 C38 33, 32 39, 25 39 C18 39, 12 33, 12 24Z" fill="url(#xmDeerHead)"/>
    <ellipse cx="25" cy="31" rx="8.5" ry="6" fill="#F2D7BC"/>
    <circle cx="19" cy="23.5" r="2.1" fill="#3B2314"/>
    <circle cx="19.6" cy="22.8" r="0.65" fill="#FFFFFF"/>
    <circle cx="31" cy="23.5" r="2.1" fill="#3B2314"/>
    <circle cx="31.6" cy="22.8" r="0.65" fill="#FFFFFF"/>
    <ellipse cx="16.5" cy="27.5" rx="2.4" ry="1.4" fill="#E38B7E" opacity="0.45"/>
    <ellipse cx="33.5" cy="27.5" rx="2.4" ry="1.4" fill="#E38B7E" opacity="0.45"/>
    <ellipse cx="25" cy="29.5" rx="3.4" ry="2.6" fill="#C62828"/>
    <circle cx="24" cy="28.6" r="0.95" fill="#FFCDD2"/>
  </g>
</svg>
`,
      "assets/deco-pine-bell.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 185" fill="none">
  <defs>
    <linearGradient id="xmPineGrad" x1="100" y1="0" x2="275" y2="160" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3E6E52"/>
      <stop offset="100%" stop-color="#6A9679"/>
    </linearGradient>
    <linearGradient id="xmGoldBell" x1="224" y1="66" x2="262" y2="98" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#F7DF9B"/>
      <stop offset="55%" stop-color="#D49E3B"/>
      <stop offset="100%" stop-color="#9A6B1C"/>
    </linearGradient>
  </defs>
  <g opacity="0.14" transform="translate(0, 4)">
    <path d="M280 0 C225 14, 165 20, 105 8" stroke="#4D3022" stroke-width="5" stroke-linecap="round"/>
    <path d="M276 12 C252 55, 245 102, 260 156" stroke="#4D3022" stroke-width="4.5" stroke-linecap="round"/>
    <ellipse cx="243" cy="96" rx="18" ry="6" fill="#4D3022"/>
  </g>
  <path d="M280 0 C225 14, 165 20, 105 8" stroke="#5A4638" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M276 12 C252 55, 245 102, 260 156" stroke="#5A4638" stroke-width="3" stroke-linecap="round"/>
  <path d="M268 16 C224 44, 184 68, 152 96" stroke="#6B5343" stroke-width="2.2" stroke-linecap="round"/>
  <g stroke="url(#xmPineGrad)" stroke-linecap="round">
    <path d="M122 10 L102 26 M136 12 L118 32 M152 14 L134 38 M168 15 L152 42 M186 16 L172 46 M206 16 L194 48 M224 14 L214 48 M242 12 L236 46" stroke-width="2.6"/>
    <path d="M132 10 L122 -2 M150 12 L144 -2 M170 13 L166 -2 M192 14 L190 -2 M214 13 L214 -2 M236 10 L240 -2" stroke-width="2.4" opacity="0.85"/>
    <path d="M164 85 L140 82 M176 74 L152 70 M190 64 L166 56 M206 52 L182 44 M222 42 L200 32 M238 30 L218 20" stroke-width="2.5"/>
    <path d="M166 86 L168 112 M182 72 L188 98 M198 60 L206 86 M214 48 L226 74 M230 36 L244 60" stroke-width="2.3" opacity="0.9"/>
    <path d="M254 58 L226 68 M252 78 L222 92 M252 98 L224 114 M254 118 L228 136 M258 138 L236 156" stroke-width="2.5"/>
    <path d="M262 62 L279 80 M260 84 L279 102 M260 106 L279 124 M262 128 L279 144" stroke-width="2.4" opacity="0.85"/>
  </g>
  <g stroke="#FFFDF9" stroke-opacity="0.72" stroke-width="1.6" stroke-linecap="round">
    <path d="M138 14 L126 27 M174 17 L162 34 M210 17 L200 36 M182 70 L166 70 M246 82 L228 91 M248 112 L232 122"/>
  </g>
  <path d="M242 28 C226 16, 212 34, 232 42 C218 48, 226 62, 240 46" fill="#C42824" opacity="0.94"/>
  <path d="M246 28 C262 16, 272 34, 252 42 C266 48, 258 62, 244 46" fill="#A61D1A" opacity="0.94"/>
  <circle cx="243" cy="38" r="5" fill="#D93832"/>
  <line x1="243" y1="42" x2="243" y2="66" stroke="#C89232" stroke-width="1.8"/>
  <path d="M243 66 C232 66, 228 80, 224 91 C223 94, 225 96, 229 96 H257 C261 96, 263 94, 262 91 C258 80, 254 66, 243 66Z" fill="url(#xmGoldBell)"/>
  <ellipse cx="243" cy="96" rx="14" ry="3.5" fill="#9A6B1C"/>
  <circle cx="243" cy="99" r="3.6" fill="#E8BF68"/>
  <path d="M236 73 C234 79, 233 85, 231 89" stroke="#FFF8DC" stroke-width="2" stroke-linecap="round" opacity="0.72"/>
  <circle cx="196" cy="30" r="5.2" fill="#C62828"/><circle cx="194" cy="28" r="1.4" fill="#FFCDD2"/>
  <circle cx="206" cy="35" r="4.6" fill="#B71C1C"/><circle cx="204.5" cy="33.5" r="1.2" fill="#FFCDD2"/>
  <circle cx="199" cy="40" r="4.4" fill="#D32F2F"/><circle cx="197.5" cy="38.5" r="1.1" fill="#FFCDD2"/>
  <circle cx="256" cy="116" r="4.8" fill="#C62828"/><circle cx="254.5" cy="114.5" r="1.3" fill="#FFCDD2"/>
  <circle cx="248" cy="122" r="4.2" fill="#B71C1C"/><circle cx="246.5" cy="120.5" r="1.1" fill="#FFCDD2"/>
</svg>
`,
      "assets/deco-holly-corner.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 115" fill="none">
  <defs>
    <linearGradient id="xmCornerPine" x1="0" y1="24" x2="118" y2="115" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3F6E52"/>
      <stop offset="100%" stop-color="#618F72"/>
    </linearGradient>
  </defs>
  <path d="M-4 116 C28 92, 68 82, 118 86" stroke="#5A4638" stroke-width="2.8" stroke-linecap="round"/>
  <path d="M8 114 C16 78, 28 48, 52 24" stroke="#5A4638" stroke-width="2.4" stroke-linecap="round"/>
  <g stroke="url(#xmCornerPine)" stroke-linecap="round">
    <path d="M22 96 L8 72 M38 92 L28 66 M56 88 L50 64 M76 86 L74 64 M94 86 L96 68" stroke-width="2.4"/>
    <path d="M36 96 L48 112 M58 92 L72 110 M80 90 L94 106" stroke-width="2.2" opacity="0.85"/>
    <path d="M22 76 L2 68 M30 60 L10 48 M38 44 L22 30 M26 76 L46 74 M34 58 L54 54 M42 40 L60 36" stroke-width="2.2"/>
  </g>
  <g stroke="#FFFDF9" stroke-opacity="0.6" stroke-width="1.3" stroke-linecap="round">
    <path d="M30 60 L18 53 M56 88 L52 74 M76 86 L75 74"/>
  </g>
  <circle cx="28" cy="86" r="5" fill="#C62828"/><circle cx="26.5" cy="84.5" r="1.3" fill="#FFCDD2"/>
  <circle cx="38" cy="92" r="4.5" fill="#B71C1C"/><circle cx="36.5" cy="90.5" r="1.2" fill="#FFCDD2"/>
  <circle cx="35" cy="80" r="4.2" fill="#D32F2F"/><circle cx="33.5" cy="78.5" r="1.1" fill="#FFCDD2"/>
  <ellipse cx="64" cy="97" rx="9" ry="6.5" transform="rotate(-18 64 97)" fill="#8B5E3C"/>
  <path d="M58 96 Q64 92 70 96 M59 100 Q65 96 71 100" stroke="#5D3A21" stroke-width="1.3" stroke-linecap="round"/>
</svg>
`,
    },
  },
  {
    id: "com.uoffice.theme.newyear-firstlight",
    themeId: "newyear-firstlight",
    name: "星辉初晓",
    nameEn: "First Light",
    category: "季节插画",
    tagline:
      "珍珠晨雾与午夜烟花双模式新年插画皮肤，细线香槟金烟花、悬垂微星与淡紫朝霞轻盈落边",
    description:
      "为元旦与新年启航打造的轻奢水彩插画皮肤：日间以珍珠晨雾和香槟金辉铺陈明亮工作台，配细线香槟金烟花丝带、悬垂小星与朝霞浮云；夜间切换「午夜烟花」深暮靛蓝底与柔金星光散景，兼顾克制秩序与节日仪式感。纯本地矢量资源，零外链、零脚本、零权限。",
    tags: ["季节插画", "元旦启新", "香槟金", "星辉初晓", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：推出日间「星辉初晓」与夜间「午夜烟花」双模式水彩插画皮肤\n- 内置全屏晨雾/夜空矢量底图与 4 处非遮挡星芒挂饰（星标徽章、悬垂鎏金微星、细线香槟烟花、左下朝霞浮云）",
    previewSwatches: ["#F5F6FC", "#3548B8", "#D49E35", "#ECEAF6", "#111424"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <path d="M24 7L27.5 19.5L40 23L27.5 26.5L24 39L20.5 26.5L8 23L20.5 19.5L24 7Z" fill="#D49E35" fill-opacity="0.24" stroke="#D49E35" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M13 12L17 16M35 12L31 16M13 34L17 30M35 34L31 30" stroke="#3548B8" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="37" cy="11" r="2.2" fill="#3548B8"/>
  <circle cx="11" cy="36" r="1.8" fill="#D49E35"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#F5F6FC",
        bgSurface: "#FCFDFE",
        bgSubtle: "#EEF0FA",
        bgMuted: "#E5E8F5",
        bgHigh: "#DCE0F0",
        bgHighest: "#D2D7EA",
        border: "#D4D9EC",
        textPrimary: "#191D30",
        textSecondary: "#525A78",
        textMuted: "#7E86A3",
        accent: "#3548B8",
        accentSoft: "#4B5FD1",
        accentContainer: "#E6E9FB",
        onAccentContainer: "#23328C",
        success: "#1F7A54",
        warning: "#C68E28",
        error: "#C4323A",
      },
    },
    lightArtwork: {
      backgroundImage: "assets/bg-light.svg",
      backgroundFit: "cover",
      backgroundOpacity: 0.92,
      surfaceGlassOpacity: 0.8,
      surfaceBlurPx: 8,
      decorations: [
        { slot: "brand-badge", image: "assets/badge-star.svg", widthPx: 20, opacity: 0.96 },
        { slot: "top-center", image: "assets/deco-hanging-stars.svg", widthPx: 185, opacity: 0.9 },
        { slot: "top-right", image: "assets/deco-gold-fireworks.svg", widthPx: 250, opacity: 0.86 },
        { slot: "bottom-left", image: "assets/deco-dawn-clouds.svg", widthPx: 175, opacity: 0.88 },
      ],
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#101322",
        bgSurface: "#171B2E",
        bgSubtle: "#1E233A",
        bgMuted: "#262C47",
        bgHigh: "#2E3654",
        bgHighest: "#374063",
        border: "#343C5E",
        textPrimary: "#F4F5FB",
        textSecondary: "#B7BED6",
        textMuted: "#828AA8",
        accent: "#7E90F5",
        accentSoft: "#9AA9FA",
        accentContainer: "#232B59",
        onAccentContainer: "#E4E8FF",
        success: "#4ADE80",
        warning: "#E6B84C",
        error: "#FB7185",
      },
    },
    darkArtwork: {
      backgroundImage: "assets/bg-dark.svg",
      backgroundFit: "cover",
      backgroundOpacity: 0.9,
      surfaceGlassOpacity: 0.82,
      surfaceBlurPx: 8,
      decorations: [
        { slot: "brand-badge", image: "assets/badge-star.svg", widthPx: 20, opacity: 0.96 },
        { slot: "top-center", image: "assets/deco-hanging-stars.svg", widthPx: 185, opacity: 0.88 },
        { slot: "top-right", image: "assets/deco-gold-fireworks.svg", widthPx: 250, opacity: 0.82 },
        { slot: "bottom-left", image: "assets/deco-dawn-clouds.svg", widthPx: 175, opacity: 0.84 },
      ],
    },
    extraAssets: {
      "assets/bg-light.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" fill="none">
  <defs>
    <radialGradient id="nyLightBase" cx="86%" cy="12%" r="102%">
      <stop offset="0%" stop-color="#FFF9EE"/>
      <stop offset="48%" stop-color="#F5F6FC"/>
      <stop offset="100%" stop-color="#ECEAF6"/>
    </radialGradient>
    <radialGradient id="nyGlow1" cx="90%" cy="10%" r="44%">
      <stop offset="0%" stop-color="#FDE8BC" stop-opacity="0.66"/>
      <stop offset="50%" stop-color="#E7E6FA" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#F5F6FC" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="nyGlow2" cx="10%" cy="90%" r="42%">
      <stop offset="0%" stop-color="#D7D5F7" stop-opacity="0.58"/>
      <stop offset="55%" stop-color="#FCECD0" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#F5F6FC" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="nyPearlOrb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#nyLightBase)"/>
  <rect width="1280" height="720" fill="url(#nyGlow1)"/>
  <rect width="1280" height="720" fill="url(#nyGlow2)"/>
  <circle cx="990" cy="180" r="32" fill="url(#nyPearlOrb)" opacity="0.65"/>
  <circle cx="195" cy="548" r="28" fill="url(#nyPearlOrb)" opacity="0.6"/>
  <circle cx="1142" cy="512" r="24" fill="url(#nyPearlOrb)" opacity="0.52"/>
  <g fill="#D4A13B" opacity="0.34">
    <circle cx="940" cy="175" r="2.2"/><circle cx="1020" cy="240" r="1.8"/><circle cx="860" cy="115" r="1.6"/>
    <circle cx="210" cy="560" r="2.4"/><circle cx="310" cy="610" r="1.7"/><circle cx="150" cy="460" r="1.5"/>
    <circle cx="670" cy="80" r="1.8"/><circle cx="540" cy="65" r="1.4"/><circle cx="1156" cy="368" r="1.9"/>
  </g>
  <g fill="#7384DC" opacity="0.24">
    <path d="M180 156 L181.6 161.4 L187 163 L181.6 164.6 L180 170 L178.4 164.6 L173 163 L178.4 161.4 Z"/>
    <path d="M1084 612 L1085.4 616.6 L1090 618 L1085.4 619.4 L1084 624 L1082.6 619.4 L1078 618 L1082.6 616.6 Z"/>
  </g>
</svg>
`,
      "assets/bg-dark.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" fill="none">
  <defs>
    <radialGradient id="nyDarkBase" cx="82%" cy="14%" r="105%">
      <stop offset="0%" stop-color="#1B2140"/>
      <stop offset="50%" stop-color="#101322"/>
      <stop offset="100%" stop-color="#0B0E1A"/>
    </radialGradient>
    <radialGradient id="nyNightGold" cx="88%" cy="14%" r="44%">
      <stop offset="0%" stop-color="#E6B84C" stop-opacity="0.24"/>
      <stop offset="48%" stop-color="#5161BD" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#101322" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="nyNightAurora" cx="12%" cy="90%" r="44%">
      <stop offset="0%" stop-color="#5B6CD6" stop-opacity="0.26"/>
      <stop offset="55%" stop-color="#C89836" stop-opacity="0.1"/>
      <stop offset="100%" stop-color="#101322" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="nyBokehGold" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#F6D888" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#F6D888" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="nyBokehBlue" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#9AA9FA" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#9AA9FA" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#nyDarkBase)"/>
  <rect width="1280" height="720" fill="url(#nyNightGold)"/>
  <rect width="1280" height="720" fill="url(#nyNightAurora)"/>
  <circle cx="964" cy="210" r="38" fill="url(#nyBokehGold)"/>
  <circle cx="1142" cy="442" r="28" fill="url(#nyBokehGold)" opacity="0.72"/>
  <circle cx="212" cy="564" r="36" fill="url(#nyBokehBlue)"/>
  <circle cx="176" cy="148" r="24" fill="url(#nyBokehBlue)" opacity="0.7"/>
  <circle cx="868" cy="618" r="30" fill="url(#nyBokehGold)" opacity="0.6"/>
  <g fill="#F6D888" opacity="0.45">
    <circle cx="932" cy="172" r="2"/><circle cx="1042" cy="252" r="1.6"/><circle cx="848" cy="112" r="1.5"/>
    <circle cx="218" cy="542" r="2"/><circle cx="326" cy="618" r="1.5"/><circle cx="136" cy="432" r="1.4"/>
    <circle cx="678" cy="78" r="1.7"/><circle cx="1184" cy="312" r="1.9"/><circle cx="518" cy="662" r="1.5"/>
  </g>
  <g fill="#E6B84C" opacity="0.42">
    <path d="M1082 590 L1083.8 596.2 L1090 598 L1083.8 599.8 L1082 606 L1080.2 599.8 L1074 598 L1080.2 596.2 Z"/>
    <path d="M164 252 L165.4 256.6 L170 258 L165.4 259.4 L164 264 L162.6 259.4 L158 258 L162.6 256.6 Z"/>
  </g>
</svg>
`,
      "assets/badge-star.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
  <defs>
    <linearGradient id="nyBadgeG" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#F7DC91"/>
      <stop offset="60%" stop-color="#DFAC42"/>
      <stop offset="100%" stop-color="#C48D26"/>
    </linearGradient>
  </defs>
  <path d="M12 2L14.4 9.2L21.5 11.5L14.4 13.8L12 21L9.6 13.8L2.5 11.5L9.6 9.2L12 2Z" fill="url(#nyBadgeG)" stroke="#FFFDF5" stroke-width="1"/>
  <circle cx="12" cy="11.5" r="1.8" fill="#FFFDF5" opacity="0.75"/>
</svg>
`,
      "assets/deco-hanging-stars.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 190 54" fill="none">
  <line x1="56" y1="0" x2="56" y2="24" stroke="#D7A746" stroke-width="1.1" opacity="0.78"/>
  <line x1="95" y1="0" x2="95" y2="34" stroke="#D7A746" stroke-width="1.25" opacity="0.88"/>
  <line x1="134" y1="0" x2="134" y2="20" stroke="#7A8AD9" stroke-width="1.1" opacity="0.78"/>
  <line x1="26" y1="0" x2="26" y2="12" stroke="#D7A746" stroke-width="0.9" opacity="0.55"/>
  <line x1="164" y1="0" x2="164" y2="14" stroke="#7A8AD9" stroke-width="0.9" opacity="0.55"/>
  <path d="M56 19 L57.8 24.2 L63 26 L57.8 27.8 L56 33 L54.2 27.8 L49 26 L54.2 24.2 Z" fill="#E0B04B"/>
  <path d="M95 28 L97.6 35.4 L105 38 L97.6 40.6 L95 48 L92.4 40.6 L85 38 L92.4 35.4 Z" fill="#D49E35"/>
  <path d="M134 17 L135.5 21.5 L140 23 L135.5 24.5 L134 29 L132.5 24.5 L128 23 L132.5 21.5 Z" fill="#6F80D9"/>
  <circle cx="26" cy="14" r="2" fill="#E3B34C" opacity="0.72"/>
  <circle cx="164" cy="16" r="2" fill="#7A8AD9" opacity="0.72"/>
  <circle cx="76" cy="10" r="1.8" fill="#E3B34C" opacity="0.75"/>
  <circle cx="115" cy="12" r="1.5" fill="#7A8AD9" opacity="0.7"/>
</svg>
`,
      "assets/deco-gold-fireworks.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 290 200" fill="none">
  <defs>
    <linearGradient id="nyRibbon1" x1="125" y1="0" x2="290" y2="156" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#E7BA58" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#7B8CE0" stop-opacity="0.38"/>
    </linearGradient>
    <linearGradient id="nyRibbon2" x1="290" y1="0" x2="168" y2="176" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#5D70D8" stop-opacity="0.46"/>
      <stop offset="100%" stop-color="#E7BA58" stop-opacity="0.16"/>
    </linearGradient>
  </defs>
  <path d="M125 0 C168 38, 212 18, 245 64 C265 92, 272 130, 290 156" stroke="url(#nyRibbon1)" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M168 0 C196 34, 232 42, 258 92 C272 118, 276 146, 290 176" stroke="url(#nyRibbon2)" stroke-width="2" stroke-linecap="round"/>
  <g transform="translate(222, 58)" stroke="#D49E35" stroke-linecap="round">
    <g opacity="0.88" stroke-width="1.6">
      <line x1="0" y1="-44" x2="0" y2="-16"/><line x1="0" y1="16" x2="0" y2="44"/>
      <line x1="-44" y1="0" x2="-16" y2="0"/><line x1="16" y1="0" x2="44" y2="0"/>
      <line x1="-31" y1="-31" x2="-12" y2="-12"/><line x1="12" y1="12" x2="31" y2="31"/>
      <line x1="31" y1="-31" x2="12" y2="-12"/><line x1="-12" y1="12" x2="-31" y2="31"/>
    </g>
    <g opacity="0.58" stroke-width="1.2" stroke-dasharray="3 4">
      <line x1="-17" y1="-40" x2="-7" y2="-17"/><line x1="17" y1="-40" x2="7" y2="-17"/>
      <line x1="40" y1="-17" x2="17" y2="-7"/><line x1="40" y1="17" x2="17" y2="7"/>
      <line x1="17" y1="40" x2="7" y2="17"/><line x1="-17" y1="40" x2="-7" y2="17"/>
      <line x1="-40" y1="17" x2="-17" y2="7"/><line x1="-40" y1="-17" x2="-17" y2="-7"/>
    </g>
    <circle cx="0" cy="-48" r="2.3" fill="#E3B34C" stroke="none"/>
    <circle cx="35" cy="-35" r="2" fill="#6F80D9" stroke="none"/>
    <circle cx="48" cy="0" r="2.3" fill="#E3B34C" stroke="none"/>
    <circle cx="35" cy="35" r="2" fill="#E3B34C" stroke="none"/>
    <circle cx="-35" cy="35" r="2" fill="#6F80D9" stroke="none"/>
    <circle cx="-48" cy="0" r="2.1" fill="#E3B34C" stroke="none"/>
    <circle cx="0" cy="0" r="4.2" fill="#F6D888" stroke="none"/>
  </g>
  <g transform="translate(152, 28) scale(0.58)" stroke="#7384DC" stroke-linecap="round" opacity="0.74">
    <line x1="0" y1="-34" x2="0" y2="-10"/><line x1="0" y1="10" x2="0" y2="34"/>
    <line x1="-34" y1="0" x2="-10" y2="0"/><line x1="10" y1="0" x2="34" y2="0"/>
    <line x1="-24" y1="-24" x2="-8" y2="-8"/><line x1="8" y1="8" x2="24" y2="24"/>
    <line x1="24" y1="-24" x2="8" y2="-8"/><line x1="-8" y1="8" x2="-24" y2="24"/>
    <circle cx="0" cy="0" r="3" fill="#D49E35" stroke="none"/>
  </g>
  <path d="M256 116 L258.5 125.5 L268 128 L258.5 130.5 L256 140 L253.5 130.5 L244 128 L253.5 125.5 Z" fill="#DDA940"/>
  <path d="M185 80 L186.8 86.2 L193 88 L186.8 89.8 L185 96 L183.2 89.8 L177 88 L183.2 86.2 Z" fill="#6D7FD8"/>
</svg>
`,
      "assets/deco-dawn-clouds.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 185 110" fill="none">
  <defs>
    <linearGradient id="nyCloudGrad" x1="0" y1="62" x2="158" y2="112" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#B9C1F5" stop-opacity="0.58"/>
      <stop offset="100%" stop-color="#F6DCAA" stop-opacity="0.4"/>
    </linearGradient>
    <linearGradient id="nyCloudInner" x1="0" y1="86" x2="132" y2="112" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.58"/>
      <stop offset="100%" stop-color="#F6F2FF" stop-opacity="0.32"/>
    </linearGradient>
  </defs>
  <path d="M-10 112 C4 82, 26 74, 48 80 C62 62, 92 64, 108 82 C126 78, 146 88, 158 112 Z" fill="url(#nyCloudGrad)"/>
  <path d="M-10 112 C14 94, 42 92, 66 98 C86 88, 114 92, 132 112 Z" fill="url(#nyCloudInner)"/>
  <rect x="28" y="48" width="7" height="3.2" rx="1.4" transform="rotate(-28 28 48)" fill="#E0AE46" opacity="0.84"/>
  <rect x="64" y="34" width="6" height="2.8" rx="1.2" transform="rotate(24 64 34)" fill="#7384DC" opacity="0.76"/>
  <rect x="92" y="56" width="5.5" height="2.6" rx="1.2" transform="rotate(-15 92 56)" fill="#E0AE46" opacity="0.8"/>
  <circle cx="46" cy="64" r="2.2" fill="#D49E35" opacity="0.82"/>
  <circle cx="116" cy="70" r="1.8" fill="#6F80D9" opacity="0.74"/>
  <path d="M40 30 L41.4 34.6 L46 36 L41.4 37.4 L40 42 L38.6 37.4 L34 36 L38.6 34.6 Z" fill="#E0AE46" opacity="0.78"/>
</svg>
`,
    },
  },
  {
    id: "com.uoffice.theme.spring-crimson-gold",
    themeId: "spring-crimson-gold",
    name: "朱韵鎏金",
    nameEn: "Crimson & Gold",
    category: "季节插画",
    tagline:
      "故宫宣纸与宫夜灯火双模式新春插画皮肤，水墨红梅探枝、鎏金宫灯与朱砂祥云雅致入画",
    description:
      "以宋韵与故宫美学打造的新中式新春皮肤：日间取温润手工宣纸留白，右上角水墨红梅探枝垂挂朱砂金穗宫灯，顶边淡金祥云与左下红梅流云遥相呼应；夜间切换「宫夜灯火」沉稳乌漆底配暖灯琥珀微光与洒金星点，喜庆端庄而久看不累。纯本地矢量资源，零外链、零脚本、零权限。",
    tags: ["季节插画", "春节雅韵", "故宫宣纸", "朱韵鎏金", "双模式"],
    version: "1.0.0",
    minHostVersion: "0.2.22",
    changelog:
      "- 首个官方正式版：推出日间「朱韵鎏金」与夜间「宫夜灯火」双模式国风插画皮肤\n- 内置全屏宣纸/乌漆洒金底图与 4 处非遮挡国风挂饰（迷你宫灯徽标、淡金祥云、水墨红梅宫灯、左下祥云梅枝）",
    previewSwatches: ["#FAF2E4", "#B82320", "#C8932E", "#F4E4CE", "#1E1212"],
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <line x1="24" y1="6" x2="24" y2="11" stroke="#C8932E" stroke-width="2.6" stroke-linecap="round"/>
  <rect x="17.5" y="11" width="13" height="3.2" rx="1.4" fill="#C8932E"/>
  <rect x="11" y="14.2" width="26" height="20.6" rx="10" fill="#B82320" fill-opacity="0.22" stroke="#B82320" stroke-width="2.8"/>
  <ellipse cx="24" cy="24.5" rx="6.2" ry="10.2" stroke="#C8932E" stroke-width="2"/>
  <rect x="17.5" y="34.8" width="13" height="3" rx="1.2" fill="#C8932E"/>
  <line x1="24" y1="38" x2="24" y2="43.5" stroke="#C8932E" stroke-width="2.6" stroke-linecap="round"/>
</svg>
`,
    light: {
      mode: "light",
      colors: {
        bgApp: "#FAF2E4",
        bgSurface: "#FFFBF4",
        bgSubtle: "#F4E9D7",
        bgMuted: "#ECE0CB",
        bgHigh: "#E4D4BA",
        bgHighest: "#DBC8AA",
        border: "#DFCDB5",
        textPrimary: "#2B1815",
        textSecondary: "#6F4E44",
        textMuted: "#9A7A6F",
        accent: "#B82320",
        accentSoft: "#D13430",
        accentContainer: "#FCE8E6",
        onAccentContainer: "#8F1816",
        success: "#2F6B4E",
        warning: "#C08824",
        error: "#B82320",
      },
    },
    lightArtwork: {
      backgroundImage: "assets/bg-light.svg",
      backgroundFit: "cover",
      backgroundOpacity: 0.92,
      surfaceGlassOpacity: 0.8,
      surfaceBlurPx: 8,
      decorations: [
        { slot: "brand-badge", image: "assets/badge-lantern.svg", widthPx: 18, opacity: 0.96 },
        { slot: "top-center", image: "assets/deco-gold-clouds.svg", widthPx: 220, opacity: 0.85 },
        { slot: "top-right", image: "assets/deco-plum-lantern.svg", widthPx: 255, opacity: 0.86 },
        { slot: "bottom-left", image: "assets/deco-cloud-plum.svg", widthPx: 180, opacity: 0.88 },
      ],
    },
    dark: {
      mode: "dark",
      colors: {
        bgApp: "#1A1213",
        bgSurface: "#24191A",
        bgSubtle: "#2D1F21",
        bgMuted: "#372628",
        bgHigh: "#422E31",
        bgHighest: "#4E373B",
        border: "#4A3437",
        textPrimary: "#FAF2EA",
        textSecondary: "#CBB8AE",
        textMuted: "#97827A",
        accent: "#E34A45",
        accentSoft: "#F0645F",
        accentContainer: "#4A1E1E",
        onAccentContainer: "#FFDAD7",
        success: "#4DA87A",
        warning: "#E6B24C",
        error: "#F87171",
      },
    },
    darkArtwork: {
      backgroundImage: "assets/bg-dark.svg",
      backgroundFit: "cover",
      backgroundOpacity: 0.9,
      surfaceGlassOpacity: 0.82,
      surfaceBlurPx: 8,
      decorations: [
        { slot: "brand-badge", image: "assets/badge-lantern.svg", widthPx: 18, opacity: 0.96 },
        { slot: "top-center", image: "assets/deco-gold-clouds.svg", widthPx: 220, opacity: 0.85 },
        { slot: "top-right", image: "assets/deco-plum-lantern.svg", widthPx: 255, opacity: 0.82 },
        { slot: "bottom-left", image: "assets/deco-cloud-plum.svg", widthPx: 180, opacity: 0.85 },
      ],
    },
    extraAssets: {
      "assets/bg-light.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" fill="none">
  <defs>
    <radialGradient id="spLightBase" cx="15%" cy="10%" r="105%">
      <stop offset="0%" stop-color="#FFFDF8"/>
      <stop offset="48%" stop-color="#FAF2E4"/>
      <stop offset="100%" stop-color="#F4E4CE"/>
    </radialGradient>
    <radialGradient id="spGlow1" cx="90%" cy="12%" r="44%">
      <stop offset="0%" stop-color="#F6D5C0" stop-opacity="0.58"/>
      <stop offset="55%" stop-color="#F9E8CA" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#FAF2E4" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spGlow2" cx="8%" cy="92%" r="42%">
      <stop offset="0%" stop-color="#F2CEB8" stop-opacity="0.52"/>
      <stop offset="55%" stop-color="#F8E7C8" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#FAF2E4" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spGoldMist" cx="76%" cy="86%" r="32%">
      <stop offset="0%" stop-color="#F2D9A2" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#FAF2E4" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#spLightBase)"/>
  <rect width="1280" height="720" fill="url(#spGlow1)"/>
  <rect width="1280" height="720" fill="url(#spGlow2)"/>
  <rect width="1280" height="720" fill="url(#spGoldMist)"/>
  <g fill="#C9922E" opacity="0.26">
    <rect x="210" y="130" width="4.2" height="4.2" transform="rotate(30 210 130)"/>
    <rect x="980" y="290" width="3.8" height="3.8" transform="rotate(15 980 290)"/>
    <rect x="1120" y="470" width="4.8" height="3.2" transform="rotate(-20 1120 470)"/>
    <rect x="340" y="590" width="4.2" height="3.6" transform="rotate(42 340 590)"/>
    <rect x="780" y="95" width="3.2" height="3.2" transform="rotate(20 780 95)"/>
    <rect x="118" y="348" width="3.6" height="3.6" transform="rotate(12 118 348)"/>
    <rect x="1042" y="618" width="4" height="3.2" transform="rotate(-32 1042 618)"/>
  </g>
</svg>
`,
      "assets/bg-dark.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" fill="none">
  <defs>
    <radialGradient id="spDarkBase" cx="22%" cy="18%" r="105%">
      <stop offset="0%" stop-color="#26191B"/>
      <stop offset="52%" stop-color="#1A1213"/>
      <stop offset="100%" stop-color="#130C0D"/>
    </radialGradient>
    <radialGradient id="spLanternGlow" cx="88%" cy="14%" r="44%">
      <stop offset="0%" stop-color="#E6A13C" stop-opacity="0.28"/>
      <stop offset="46%" stop-color="#B82C26" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#1A1213" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spLacquerGlow" cx="10%" cy="92%" r="42%">
      <stop offset="0%" stop-color="#B82824" stop-opacity="0.24"/>
      <stop offset="52%" stop-color="#C88B2E" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#1A1213" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spAmberOrb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#F5CA73" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#F5CA73" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#spDarkBase)"/>
  <rect width="1280" height="720" fill="url(#spLanternGlow)"/>
  <rect width="1280" height="720" fill="url(#spLacquerGlow)"/>
  <circle cx="1048" cy="184" r="46" fill="url(#spAmberOrb)"/>
  <circle cx="186" cy="576" r="36" fill="url(#spAmberOrb)" opacity="0.72"/>
  <circle cx="1132" cy="526" r="28" fill="url(#spAmberOrb)" opacity="0.55"/>
  <g fill="#E6B24C" opacity="0.36">
    <rect x="214" y="138" width="4" height="4" transform="rotate(28 214 138)"/>
    <rect x="976" y="294" width="3.8" height="3.8" transform="rotate(15 976 294)"/>
    <rect x="1128" y="464" width="4.6" height="3.2" transform="rotate(-22 1128 464)"/>
    <rect x="348" y="596" width="4" height="3.5" transform="rotate(40 348 596)"/>
    <rect x="786" y="92" width="3.2" height="3.2" transform="rotate(20 786 92)"/>
    <rect x="114" y="346" width="3.4" height="3.4" transform="rotate(14 114 346)"/>
    <rect x="1038" y="618" width="4.2" height="3.2" transform="rotate(-30 1038 618)"/>
  </g>
</svg>
`,
      "assets/badge-lantern.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 26" fill="none">
  <line x1="10" y1="0" x2="10" y2="4" stroke="#C58E28" stroke-width="1.5"/>
  <rect x="7" y="4" width="6" height="2.2" rx="1" fill="#D9A33A"/>
  <ellipse cx="10" cy="12" rx="7" ry="6.2" fill="#C62622"/>
  <ellipse cx="10" cy="12" rx="3.4" ry="6" stroke="#EAB854" stroke-width="0.95" opacity="0.8"/>
  <ellipse cx="10" cy="12" rx="2.4" ry="3.2" fill="#FFE6A3" opacity="0.26"/>
  <rect x="7" y="18" width="6" height="2" rx="0.8" fill="#D9A33A"/>
  <line x1="10" y1="20" x2="10" y2="25" stroke="#D9A33A" stroke-width="1.4" stroke-linecap="round"/>
</svg>
`,
      "assets/deco-gold-clouds.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 44" fill="none">
  <path d="M24 14 C36 14, 42 6, 54 6 C66 6, 70 16, 84 16 C96 16, 102 8, 120 8 C138 8, 144 16, 156 16 C170 16, 174 6, 186 6 C198 6, 204 14, 216 14" stroke="#C8932E" stroke-width="1.8" stroke-linecap="round" opacity="0.62"/>
  <path d="M52 20 C62 20, 68 15, 78 15 C86 15, 92 22, 102 22 M138 22 C148 22, 154 15, 162 15 C172 15, 178 20, 188 20" stroke="#C62622" stroke-width="1.4" stroke-linecap="round" opacity="0.44"/>
  <circle cx="120" cy="17" r="3" fill="#D8A138" opacity="0.78"/>
  <circle cx="84" cy="23" r="1.6" fill="#D8A138" opacity="0.58"/>
  <circle cx="156" cy="23" r="1.6" fill="#D8A138" opacity="0.58"/>
</svg>
`,
      "assets/deco-plum-lantern.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 290 215" fill="none">
  <defs>
    <linearGradient id="spLanternBody" x1="215" y1="60" x2="257" y2="106" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#DF382E"/>
      <stop offset="60%" stop-color="#B8201C"/>
      <stop offset="100%" stop-color="#8B1513"/>
    </linearGradient>
    <radialGradient id="spLanternCore" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FFE6A3" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#FFE6A3" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <g opacity="0.14" transform="translate(0, 4)">
    <path d="M290 8 C242 26, 198 22, 148 48 C126 59, 108 58, 92 68" stroke="#4D2418" stroke-width="4.5" stroke-linecap="round"/>
    <rect x="215" y="60" width="42" height="46" rx="18" fill="#4D2418"/>
  </g>
  <path d="M290 8 C242 26, 198 22, 148 48 C126 59, 108 58, 92 68" stroke="#4D362E" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M214 28 C196 46, 186 70, 168 88" stroke="#5A4037" stroke-width="2.1" stroke-linecap="round"/>
  <path d="M268 18 C258 58, 266 94, 286 130" stroke="#4D362E" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M164 42 C152 28, 138 18, 124 14" stroke="#5A4037" stroke-width="1.8" stroke-linecap="round"/>
  <g transform="translate(152, 46)">
    <circle cx="0" cy="-6" r="5" fill="#C92A27"/><circle cx="5.7" cy="-1.8" r="5" fill="#BD2220"/>
    <circle cx="3.5" cy="4.8" r="5" fill="#D23531"/><circle cx="-3.5" cy="4.8" r="5" fill="#C92A27"/>
    <circle cx="-5.7" cy="-1.8" r="5" fill="#B51F1D"/>
    <circle cx="0" cy="0" r="2.6" fill="#F2C864"/>
  </g>
  <g transform="translate(114, 60) scale(0.78)">
    <circle cx="0" cy="-6" r="5" fill="#D43A35"/><circle cx="5.7" cy="-1.8" r="5" fill="#C62825"/>
    <circle cx="3.5" cy="4.8" r="5" fill="#DE4540"/><circle cx="-3.5" cy="4.8" r="5" fill="#C62825"/>
    <circle cx="-5.7" cy="-1.8" r="5" fill="#BA221F"/>
    <circle cx="0" cy="0" r="2.6" fill="#F2C864"/>
  </g>
  <g transform="translate(184, 72) scale(0.85)">
    <circle cx="0" cy="-6" r="5" fill="#C92A27"/><circle cx="5.7" cy="-1.8" r="5" fill="#BD2220"/>
    <circle cx="3.5" cy="4.8" r="5" fill="#D83B36"/><circle cx="-3.5" cy="4.8" r="5" fill="#C92A27"/>
    <circle cx="-5.7" cy="-1.8" r="5" fill="#B51F1D"/>
    <circle cx="0" cy="0" r="2.6" fill="#F2C864"/>
  </g>
  <g transform="translate(264, 88) scale(0.82)">
    <circle cx="0" cy="-6" r="5" fill="#C92A27"/><circle cx="5.7" cy="-1.8" r="5" fill="#BD2220"/>
    <circle cx="3.5" cy="4.8" r="5" fill="#D83B36"/><circle cx="-3.5" cy="4.8" r="5" fill="#C92A27"/>
    <circle cx="-5.7" cy="-1.8" r="5" fill="#B51F1D"/>
    <circle cx="0" cy="0" r="2.6" fill="#F2C864"/>
  </g>
  <circle cx="132" cy="18" r="3.4" fill="#D8453E"/>
  <circle cx="96" cy="67" r="3" fill="#C92A27"/>
  <circle cx="168" cy="88" r="3.2" fill="#D8453E"/>
  <circle cx="274" cy="116" r="3.4" fill="#C92A27"/>
  <line x1="236" y1="26" x2="236" y2="54" stroke="#C6902A" stroke-width="1.8"/>
  <path d="M224 54 H248 L245 60 H227 Z" fill="#D8A138"/>
  <rect x="215" y="60" width="42" height="46" rx="18" fill="url(#spLanternBody)"/>
  <ellipse cx="236" cy="83" rx="13" ry="22.5" stroke="#F1C361" stroke-width="1.15" opacity="0.68"/>
  <line x1="236" y1="60.5" x2="236" y2="105.5" stroke="#F1C361" stroke-width="1" opacity="0.58"/>
  <ellipse cx="236" cy="83" rx="12" ry="16" fill="url(#spLanternCore)"/>
  <path d="M227 106 H245 L247 111 H225 Z" fill="#D8A138"/>
  <circle cx="236" cy="116" r="3.2" fill="#C62622" stroke="#E8B752" stroke-width="1"/>
  <path d="M236 120 L236 146 M234 121 L232 143 M238 121 L240 143" stroke="#D8A138" stroke-width="1.5" stroke-linecap="round"/>
</svg>
`,
      "assets/deco-cloud-plum.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 190 115" fill="none">
  <defs>
    <linearGradient id="spCloudGrad" x1="0" y1="68" x2="160" y2="116" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D9453B" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#DFAC4A" stop-opacity="0.3"/>
    </linearGradient>
  </defs>
  <path d="M-8 116 C6 88, 28 76, 50 84 C64 68, 92 70, 106 88 C126 84, 146 92, 160 116 Z" fill="url(#spCloudGrad)"/>
  <path d="M12 96 C24 84, 42 84, 52 92 C60 80, 82 80, 94 94 C108 90, 124 94, 134 106" stroke="#C8932E" stroke-width="1.8" stroke-linecap="round" opacity="0.72"/>
  <path d="M24 104 C36 96, 50 96, 62 104" stroke="#B82320" stroke-width="1.4" stroke-linecap="round" opacity="0.58"/>
  <path d="M4 108 C20 84, 34 62, 54 44" stroke="#4D362E" stroke-width="2.2" stroke-linecap="round"/>
  <g transform="translate(44, 54) scale(0.75)">
    <circle cx="0" cy="-6" r="5" fill="#C92A27"/><circle cx="5.7" cy="-1.8" r="5" fill="#BD2220"/>
    <circle cx="3.5" cy="4.8" r="5" fill="#D83B36"/><circle cx="-3.5" cy="4.8" r="5" fill="#C92A27"/>
    <circle cx="-5.7" cy="-1.8" r="5" fill="#B51F1D"/>
    <circle cx="0" cy="0" r="2.6" fill="#F2C864"/>
  </g>
  <g transform="translate(24, 76) scale(0.62)">
    <circle cx="0" cy="-6" r="5" fill="#D43A35"/><circle cx="5.7" cy="-1.8" r="5" fill="#C62825"/>
    <circle cx="3.5" cy="4.8" r="5" fill="#DE4540"/><circle cx="-3.5" cy="4.8" r="5" fill="#C62825"/>
    <circle cx="-5.7" cy="-1.8" r="5" fill="#BA221F"/>
    <circle cx="0" cy="0" r="2.6" fill="#F2C864"/>
  </g>
  <circle cx="55" cy="44" r="2.8" fill="#D8453E"/>
</svg>
`,
    },
  },
];

function main() {
  const releasesDir = path.join(root, "releases");
  const pluginsDir = path.join(root, "plugins");
  const assetsDir = path.join(root, "assets");
  fs.mkdirSync(releasesDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  for (const theme of OFFICIAL_THEMES) {
    // 1. Write standalone transparent SVG icon
    const iconDir = path.join(assetsDir, theme.id);
    fs.mkdirSync(iconDir, { recursive: true });
    fs.writeFileSync(path.join(iconDir, "icon.svg"), theme.iconSvg, "utf8");

    // 2. Build pure declarative theme manifest.json (zero scripts, zero permissions)
    const manifest = {
      schemaVersion: 1,
      kind: "theme",
      id: theme.id,
      name: theme.name,
      version: theme.version,
      minHostVersion: theme.minHostVersion,
      description: theme.description,
      icon: "assets/icon.svg",
      category: theme.category,
      author: {
        name: "Universal Office",
        url: REPO_URL,
      },
      platforms: ["windows", "macos", "android"],
      contributes: {
        themes: [
          {
            id: theme.themeId,
            label: theme.name,
            labelEn: theme.nameEn,
            modes: {
              light: "theme/light.json",
              dark: "theme/dark.json",
            },
            previewSwatches: theme.previewSwatches,
          },
        ],
      },
      permissions: [],
    };

    const lightPalette = theme.lightArtwork
      ? { ...theme.light, artwork: theme.lightArtwork }
      : theme.light;
    const darkPalette = theme.darkArtwork
      ? { ...theme.dark, artwork: theme.darkArtwork }
      : theme.dark;

    const extraAssetEntries = Object.entries(theme.extraAssets || {}).sort(([a], [b]) =>
      a.localeCompare(b)
    );

    const zipBuf = buildZipBuffer([
      ["manifest.json", JSON.stringify(manifest, null, 2) + "\n"],
      ["assets/icon.svg", theme.iconSvg],
      ...extraAssetEntries,
      ["theme/light.json", JSON.stringify(lightPalette, null, 2) + "\n"],
      ["theme/dark.json", JSON.stringify(darkPalette, null, 2) + "\n"],
    ]);

    const uopFileName = `${theme.id}-${theme.version}.uop`;
    fs.writeFileSync(path.join(releasesDir, uopFileName), zipBuf);

    const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");

    // 3. Write compliant registry entry JSON
    const registryEntry = {
      id: theme.id,
      kind: "theme",
      name: theme.name,
      nameEn: theme.nameEn,
      tagline: theme.tagline,
      description: theme.description,
      category: theme.category,
      tags: theme.tags,
      previewSwatches: theme.previewSwatches,
      author: {
        name: "Universal Office",
        github: "linyanyuan",
        url: REPO_URL,
        verified: true,
      },
      trustTier: "official",
      icon: "palette",
      iconUrl: `${RAW_BASE}/assets/${theme.id}/icon.svg`,
      screenshots: [],
      latestVersion: theme.version,
      minHostVersion: theme.minHostVersion,
      releasedAt: RELEASED_AT,
      changelog: theme.changelog,
      platforms: ["windows", "macos", "android"],
      permissions: [],
      hasAiTools: false,
      hasAiSkills: false,
      sizeBytes: zipBuf.length,
      downloadUrl: `${RAW_BASE}/releases/${uopFileName}`,
      sha256,
      repoUrl: REPO_URL,
      issuesUrl: `${REPO_URL}/issues`,
      license: "MIT",
    };

    fs.writeFileSync(
      path.join(pluginsDir, `${theme.id}.json`),
      JSON.stringify(registryEntry, null, 2) + "\n",
      "utf8"
    );

    console.log(
      `[OK] Packed theme ${theme.id} (${theme.category}) v${theme.version} (${zipBuf.length} bytes, sha256=${sha256.slice(0, 12)}...)`
    );
  }
}

main();
