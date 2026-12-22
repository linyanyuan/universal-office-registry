#!/usr/bin/env node
/**
 * Builds the 3 official standalone pure AI Skill packages (`kind: "skill"`):
 *   - com.uoffice.skill.weekly-report
 *   - com.uoffice.skill.meeting-actions
 *   - com.uoffice.skill.contract-review
 *
 * Zero external npm dependencies (uses Node.js built-in zlib + crypto).
 * Each .uop archive strictly contains only manifest.json, assets/icon.svg, and
 * skills/<slug>/SKILL.md — zero executable code files.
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
const RELEASED_AT = "2026-12-22T02:00:00Z";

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

  // Fixed DOS timestamp: 2026-12-22 02:00:00
  const dosTime = (2 << 11) | (0 << 5) | 0;
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 22;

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

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localChunks.push(lfh, nameBuf, payload);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(fileEntries.length, 8);
  eocd.writeUInt16LE(fileEntries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

const OFFICIAL_SKILLS = [
  {
    id: "com.uoffice.skill.weekly-report",
    slug: "weekly-report",
    name: "周报结构化提炼",
    nameEn: "Structured Weekly Report",
    category: "写作润色",
    iconName: "file-text",
    tagline:
      "自动梳理零散笔记与工作记录，按核心产出、数据进展、风险阻塞与下周计划输出高可读周报",
    description:
      "自动梳理零散笔记与工作记录，按「本周核心产出 / 数据进展 / 风险阻塞 / 下周计划」结构输出高可读周报，支持经理汇报版与团队同步版一键切换。纯 Markdown AI 技能包，零脚本执行，安全轻量。",
    tags: ["周报", "写作润色", "汇报", "结构化"],
    version: "1.0.0",
    minHostVersion: "0.2.18",
    changelog:
      "- 首个正式版本发布：内置「经理汇报版」「团队同步版」「OKR 对齐版」三种周报输出模板\n- 支持自动量化提炼、去口语化润色及风险升级建议\n- 纯 Markdown AI 技能包，零代码执行，跨 Windows / macOS / Android 通用",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <path d="M12 8h18l8 8v24a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z" stroke="#2563EB" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M29 8v9h9" stroke="#2563EB" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M16 24h16" stroke="#2563EB" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M16 31h11" stroke="#2563EB" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M16 17h6" stroke="#2563EB" stroke-width="3.4" stroke-linecap="round"/>
</svg>
`,
    skillMd: `---
name: 周报结构化提炼
description: 将零散工作笔记、群聊记录或待办清单提炼为结构清晰的专业周报，支持经理汇报版与团队同步版一键切换。
---

# 周报结构化提炼

## 适用场景
- 用户粘贴了本周碎片化日志、IM 聊天摘录、Git 提交记录或零散 bullet，希望整理成正式周报。
- 用户要求“改成给老板看的版本”“精简到 200 字内”“按 OKR 对齐”或“润色得更有产出感”。

## 工作流程
1. **信息盘点与归类**：识别输入中的已完成事项、进行中事项、量化指标、阻塞问题与下周计划；严禁凭空捏造不存在的数字、上线日期或业务收益。
2. **结论先行改写**：把流水账动作（如“开了 3 次会、改了几个 bug”）改写为“结果 + 影响”（如“完成 X 需求评审并锁定方案，消除联调关键阻塞”）。
3. **缺口显式标注**：若某项工作缺少数据或截止日期，用 \`[待补充指标]\` / \`[待定日期]\` 温和提示，而不是自行编造。
4. **默认输出版本**：除非用户指定，否则默认输出**经理汇报版**，并在文末提供一句话切换选项（如“需要切换为团队同步版或群发简版吗？”）。

## 模板一：经理汇报版（默认）
\`\`\`markdown
### 一、本周核心产出（Top 3）
1. **【事项名称】**：一句话结论（已完成/达成什么里程碑）+ 量化结果或业务影响。
2. **【事项名称】**：……
3. **【事项名称】**：……

### 二、关键数据与进展
| 指标/目标 | 本周进展 | 状态 | 备注 |
| :--- | :--- | :--- | :--- |
| 示例指标 | 当前进度 / 同比变化 | 正常 / 关注 / 延期 | 关键说明 |

### 三、风险、阻塞与需协调事项
- **【风险描述】**：影响范围 / 当前应对 / 需上级或跨部门支持的具体动作（含期望时间）。
- *（如无显著阻塞，明确写“本周无重大阻塞。”）*

### 四、下周计划（按优先级）
1. [P0] 目标动作 — 预期交付物 / 验收标准（预计完成：周X）
2. [P1] 目标动作 — 预期交付物
\`\`\`

## 模板二：团队同步版（用户要求时切换）
- **本周已完成**：按模块分组列出，突出接口变更、文档链接与上线影响范围。
- **进行中与依赖**：明确需要哪位同事配合、评审或联调。
- **下周排期**：聚焦关键节点与风险提醒，语气客观平实、便于快速扫读。

## 写作与质量准则
- **控篇幅**：经理汇报版正文字数控制在 350–650 字，重点条目不超过 5 条，加粗只用于结论关键词。
- **去口语化**：避免“大概”“好像”“忙了一周”“配合了一下”等模糊表述，改用清晰动词（推进、落地、闭环、修复、交付）。
- **事实边界**：所有数据、人名、项目名严格忠实于用户原文；若发现明显前后矛盾，在文末单独提示用户核对。
`,
  },
  {
    id: "com.uoffice.skill.meeting-actions",
    slug: "meeting-actions",
    name: "会议纪要行动项抽取",
    nameEn: "Meeting Actions Extractor",
    category: "会议复盘",
    iconName: "check-square",
    tagline:
      "从杂乱会议记录或语音转写稿中自动抽取决策结论、带责任人与截止日期的待办清单及遗留风险",
    description:
      "将杂乱会议记录或语音转写稿提炼为结构化纪要，自动抽取「决策结论 + 待办事项（负责人/截止日期/验收标准）+ 遗留风险」并生成可勾选清单。纯 Markdown AI 技能包，零脚本执行，安全轻量。",
    tags: ["会议纪要", "行动项", "复盘", "待办清单"],
    version: "1.0.0",
    minHostVersion: "0.2.18",
    changelog:
      "- 首个正式版本发布：支持语音转写稿降噪、决议与争议点分离\n- 自动输出标准 Markdown 可勾选待办清单及负责人/截止日/验收标准表格\n- 纯 Markdown AI 技能包，零代码执行，跨 Windows / macOS / Android 通用",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <rect x="8" y="9" width="32" height="30" rx="4" stroke="#0D9488" stroke-width="3.4"/>
  <path d="M15 20l3 3 5-6" stroke="#0D9488" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M27 20h7" stroke="#0D9488" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M15 30l3 3 5-6" stroke="#0D9488" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M27 30h7" stroke="#0D9488" stroke-width="3.4" stroke-linecap="round"/>
</svg>
`,
    skillMd: `---
name: 会议纪要行动项抽取
description: 将杂乱会议记录或语音转写稿提炼为结构化纪要，精准抽取决策结论、可勾选行动项（负责人/截止日期/验收标准）与遗留风险。
---

# 会议纪要行动项抽取

## 适用场景
- 用户输入会议速记、ASR 语音转写稿、群讨论记录或多人评论串。
- 用户希望快速提取“谁在什么时候之前要完成什么”、沉淀正式会议纪要或起草会后跟进消息。

## 处理步骤
1. **口语降噪与去重**：剔除寒暄、重复确认、语气词及无结论闲聊；识别常见语音转写错别字时结合上下文修正，拿不准的专业名词保留原词并标注 \`[待核实]\`。
2. **严格区分四类信息**：
   - **已定决策**：各方明确同意的结论（标出关键理由或前提条件）。
   - **待办行动项 (Action Items)**：具备可执行动词的任务，补齐负责人、截止日期、交付/验收标准。
   - **未决分歧 / 待确认项**：讨论了但没有拍板的问题。
   - **风险与依赖**：可能影响排期或质量的外部阻塞。
3. **禁止臆造责任人或时间**：原文未提及负责人写 \`待指派\`，未提及时间写 \`待定\`，并在末尾集中列出“需会后补齐的要素”。

## 标准输出格式
\`\`\`markdown
### 会议概要
- **主题**：（若未给出则根据内容拟定简短标题）
- **时间 / 参会人**：（提取原文信息，缺失写“未提供”）
- **一句话结论**：（概括本次会议最核心的产出或决定）

### 一、已达成决策
1. **【决策内容】** — 决策背景/关键依据（如原文提及拍板人可注明）。

### 二、行动项清单（可勾选）
- [ ] **【具体任务】** ｜负责人：张三 ｜截止：MM-DD ｜验收标准：可验证的交付物
- [ ] **【具体任务】** ｜负责人：待指派 ｜截止：待定 ｜验收标准：……

| 编号 | 行动项 | 负责人 | 截止日期 | 优先级 | 验收标准 / 依赖 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| A1 | 示例任务 | 张三 | MM-DD | P0 | 输出评审通过的文档 |

### 三、遗留风险与未决问题
- **【问题/风险】**：争议点或影响范围 → 建议跟进方式 / 下次同步节点。

### 四、会后待补齐确认
- 列出缺失负责人、截止日期或存在前后冲突的条目。
\`\`\`

## 额外规则
- 若原文中某行动项先后修改了截止日期或负责人，以**会议最后一次确认**的表述为准，并在备注说明变更。
- 完成后可主动询问用户是否需要生成一段适合直接发到工作群的「5 行精简版会后通知」。
`,
  },
  {
    id: "com.uoffice.skill.contract-review",
    slug: "contract-review",
    name: "合同风险条款排查",
    nameEn: "Contract Risk Review",
    category: "公文与合同",
    iconName: "shield-alert",
    tagline:
      "面向商务采购、外包与劳动合同，系统筛查违约不对等、隐性续约、知识产权与付款验收等高频风险",
    description:
      "面向日常商务采购、外包与劳动合同，系统筛查违约责任不对等、隐性续约、知识产权归属、付款验收模糊等高频风险点，并给出逐条修改建议。纯 Markdown AI 技能包，零脚本执行，安全轻量。",
    tags: ["合同审阅", "风险排查", "法务辅助", "公文与合同"],
    version: "1.0.0",
    minHostVersion: "0.2.18",
    changelog:
      "- 首个正式版本发布：覆盖商务采购、技术外包、服务合作与劳动合同 12 类高频风险清单\n- 按「高/中/低」风险分级输出条款定位、风险解析与可直接替换的修订建议\n- 纯 Markdown AI 技能包，零代码执行，跨 Windows / macOS / Android 通用",
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
  <path d="M24 6l14 5.5v11.5c0 9.2-5.8 15.8-14 19-8.2-3.2-14-9.8-14-19V11.5L24 6Z" stroke="#D97706" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M24 17v9" stroke="#D97706" stroke-width="3.4" stroke-linecap="round"/>
  <circle cx="24" cy="32" r="1.8" fill="#D97706"/>
</svg>
`,
    skillMd: `---
name: 合同风险条款排查
description: 面向采购、外包服务与劳动合同，按高/中/低风险等级系统排查不对等违约、隐性续约、知识产权与验收付款陷阱，并提供逐条修改建议。
---

# 合同风险条款排查

> **重要声明**：本技能提供日常商务与合同条款的初步风险筛查与文字修订参考，**不构成正式法律意见**；涉及重大金额、核心知识产权或跨境争议的合同，请务必由执业律师终审。

## 适用场景
- 用户粘贴了采购合同、技术开发/外包协议、合作框架协议、保密协议或劳动合同草稿。
- 用户询问“这份合同对我方有没有坑”“怎么改更稳妥”或“站在乙方/甲方立场帮我审一遍”。

## 审阅前确认
- 若用户未说明己方立场（甲方/采购方、乙方/交付方、劳动者/用人单位），**先在结论顶部注明默认假设立场**（通常根据上下文判断或中立双向提示），再展开审阅。

## 12 类高频必查清单
1. **主体与标的**：签约主体全称、税号/资质是否完整；交付范围、数量、规格是否可量化。
2. **价格、税票与付款**：含税/未税是否明确、发票类型与税率、分期付款节点与前置条件、逾期付款责任。
3. **验收标准与默示验收**：是否写明客观验收标准、整改次数、验收周期及超时未反馈的处理规则。
4. **违约责任对等性**：违约金比例是否单方畸高、是否设置赔偿上限（如不超过合同总价）、是否混淆“直接损失”与“间接/预期利益损失”。
5. **解除权与终止清算**：单方任意解除权是否失衡、提前终止后的已交付费用结算与资料返还。
6. **隐性续约与调价**：自动续期触发条件、提前通知不续约的天数、续期调价上限。
7. **知识产权与源码归属**：背景知识产权 vs 新产生果归属、第三方开源组件许可声明、付款结清前后的归属切换。
8. **保密、数据与合规**：保密期限、例外情形、个人信息/业务数据存储与销毁要求、安全事件通知义务。
9. **转包、分包与竞业/挖角**：是否允许未经书面同意的分包；竞业或禁止招揽期限与范围是否合理。
10. **不可抗力与变更机制**：需求变更是否必须书面签署补充协议并同步调整工期费用。
11. **争议解决与管辖**：仲裁机构名称是否精确规范、诉讼管辖法院是否对己方极度不利、送达地址是否写明。
12. **兜底与缺失条款**：是否存在“最终解释权归对方所有”、空白处未划斜线、附件缺失等隐患。

## 标准输出结构
\`\`\`markdown
### 一、审阅概览
- **合同类型 / 己方立场假设**：……
- **总体风险评级**：🔴 高风险 / 🟡 中风险 / 🟢 较低风险
- **核心提醒（3 条以内）**：签字前最优先处理的条款。

### 二、风险条款逐条排查
| 风险等级 | 条款位置 | 问题类型 | 风险说明 | 建议修改话术（可直接替换） |
| :--- | :--- | :--- | :--- | :--- |
| 🔴 高 | 第 X 条第 X 款 | 违约责任不对等 | 原文仅约定乙方…… | 建议修改为：“……” |

### 三、建议补充的缺失保护条款
- 逐条列出原文未覆盖但实际履约高发争议的保护条款，并附简短示范文本。

### 四、谈判与签署前核对清单
- 需业务方/财务方/法务确认的关键参数（如付款比例、违约金上限、验收周期、附件清单）。
\`\`\`

## 严谨性要求
- **必须引用原文**：指出风险时简短引用合同原句或条款号，绝不凭空编造原文不存在的条款。
- **区分实质风险与格式小疵**：避免把无关紧要的错别字标为高风险，把精力集中在真正影响钱、责任、期限与归属的条款上。
`,
  },
];

function main() {
  const releasesDir = path.join(root, "releases");
  const pluginsDir = path.join(root, "plugins");
  const assetsDir = path.join(root, "assets");
  fs.mkdirSync(releasesDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  for (const skill of OFFICIAL_SKILLS) {
    // 1. Write standalone transparent SVG icon
    const iconDir = path.join(assetsDir, skill.id);
    fs.mkdirSync(iconDir, { recursive: true });
    const iconAbs = path.join(iconDir, "icon.svg");
    fs.writeFileSync(iconAbs, skill.iconSvg, "utf8");

    // 2. Build pure Markdown skill manifest.json (zero executable code files)
    const manifest = {
      schemaVersion: 1,
      id: skill.id,
      kind: "skill",
      name: skill.name,
      version: skill.version,
      minHostVersion: skill.minHostVersion,
      description: skill.description,
      icon: "assets/icon.svg",
      category: skill.category,
      author: {
        name: "Universal Office",
        url: REPO_URL,
      },
      platforms: ["windows", "macos", "android"],
      contributes: {
        skills: [
          {
            id: skill.slug,
            path: `skills/${skill.slug}/SKILL.md`,
            name: skill.name,
            description: skill.tagline,
          },
        ],
      },
      permissions: ["ai:register-skills"],
    };

    const zipBuf = buildZipBuffer([
      ["manifest.json", JSON.stringify(manifest, null, 2) + "\n"],
      ["assets/icon.svg", skill.iconSvg],
      [`skills/${skill.slug}/SKILL.md`, skill.skillMd],
    ]);

    const uopFileName = `${skill.id}-${skill.version}.uop`;
    const uopAbs = path.join(releasesDir, uopFileName);
    fs.writeFileSync(uopAbs, zipBuf);

    const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");

    // 3. Write compliant registry entry JSON
    const registryEntry = {
      id: skill.id,
      kind: "skill",
      name: skill.name,
      nameEn: skill.nameEn,
      tagline: skill.tagline,
      description: skill.description,
      category: skill.category,
      tags: skill.tags,
      author: {
        name: "Universal Office",
        github: "linyanyuan",
        url: REPO_URL,
        verified: true,
      },
      trustTier: "official",
      icon: skill.iconName,
      iconUrl: `${RAW_BASE}/assets/${skill.id}/icon.svg`,
      screenshots: [],
      latestVersion: skill.version,
      minHostVersion: skill.minHostVersion,
      releasedAt: RELEASED_AT,
      changelog: skill.changelog,
      platforms: ["windows", "macos", "android"],
      permissions: ["ai:register-skills"],
      hasAiTools: false,
      hasAiSkills: true,
      sizeBytes: zipBuf.length,
      downloadUrl: `${RAW_BASE}/releases/${uopFileName}`,
      sha256,
      repoUrl: REPO_URL,
      issuesUrl: `${REPO_URL}/issues`,
      license: "MIT",
    };

    const jsonAbs = path.join(pluginsDir, `${skill.id}.json`);
    fs.writeFileSync(jsonAbs, JSON.stringify(registryEntry, null, 2) + "\n", "utf8");

    console.log(
      `[OK] Packed skill ${skill.id} v${skill.version} (${zipBuf.length} bytes, sha256=${sha256.slice(0, 12)}...)`
    );
  }
}

main();
