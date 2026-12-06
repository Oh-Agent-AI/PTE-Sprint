# PTE Sprint

**Learn. Test. Review. Repeat.** — 面向 PTE Academic 的桌面优先备考工具：真机规则模拟考试、证据驱动的复盘，以及「未见题」独立复测。

> 独立练习工具，与 Pearson 无关联。练习指标是内部尺度，**不是** PTE 官方 10–90 分，也不是预测分；不保证提分或通过。

当前版本 `v0.2` 包含两部分：

- **M1 加固后的三题型机考**：Read Aloud（RA）、Repeat Sentence（RS）、Write From Dictation（WFD）。
- **M2 学习体验的 RS 垂直切片**：「基线 → 证据 → 课程 → 未见题严格复测 → 阶段复盘 → 确认下一轮」。

它**不是**完整的 PTE 模考（完整模考需要 22 类计分题型）。

## 功能

- **严格模式考试**：绝对截止时间（切后台/断网/崩溃不重置计时）、音频只播一次、不可重做、无提示；提交幂等；中断的考试标记为“不可比”。
- **练习模式**：跳过等待、重播/慢速播放、重试、逐题即时反馈，并记录使用了哪些辅助。
- **评分**（确定性规则，不调用 LLM）：
  - WFD：逐词计分，接受英式/美式拼写，区分拼写错误与词形错误，防止堆词刷分。
  - RA / RS：内容覆盖 + 流利度（语速、停顿位置、开口延迟）；数字、英美拼写写法差异不算错；发音相近的识别误差按半分计，不归咎于考生；识别置信度过低时不评分、请考生自查，绝不用 0 分冒充评估结果。
- **macOS 离线语音识别**（桌面版）：macOS 26+ 使用 SpeechAnalyzer，12–15 使用 SFSpeechRecognizer；仅在本机识别，不回退到联网识别。
- **复盘与错题生命周期**：原题重练只算记忆巩固；需要至少 2 次未见同题型新题表现良好才判定“已改善”。
- **Sprint 计划**：根据目标、考试日期、每日时间和已有证据生成草稿，**确认后才生效**。草稿有内容哈希和有效期，基于旧版本的草稿不能确认。
- **目标驱动概览**：在一屏内依次展示目标、观察到的证据、今日任务及其原因、路线、下一次验证和阶段结论。
- **个人学习包与课程**（M2，RS）：根据最新证据生成笔记、闪卡、音频练习、小测和课程。课程可中断后恢复，按听辨结果分支（意群 → 渐退 → 新句迁移）。课程中的表现只作训练证据，不计入验收。
- **独立复测**：测评题池与学习题池隔离；题目首次曝光按「先写入者为准」记录。只有严格、无辅助、首见、不同题族的新题才计入复测；结论按试验参数（`src/config/trial.ts`）计算，重评分后会生成新版本。
- **AI 教练受控工具**：只生成候选和预览；严格考试中拒绝调用；正式变更须用户确认，并留下可重放的回执。
- **本地优先**：全部数据（含录音）保存在本机 IndexedDB，可导出 / 导入（桌面 ↔ 网页迁移）/ 删除。

## 快速开始

需要 Node 20+。桌面版另需 Rust 与 Xcode Command Line Tools（会编译 Swift 语音识别桥接）。

```bash
npm install

# 网页版（调试最方便，默认开启调试面板）
npm run web                # http://localhost:5173
npm run web:https          # HTTPS + 局域网，其他设备也能用麦克风
npm run web:build          # 静态站点输出到 dist/

# 桌面版（macOS）
npm run desktop:dev        # 热更新开发窗口
npm run desktop:build      # 打包 .app / .dmg
```

在网址后加 `?debug=1`（或「我的 → 调试」）可开启调试面板：环境与识别状态、实时状态机、事件流、评分 JSON，以及缩短等待计时（加速的考试不计入能力档案）。

## 测试

```bash
npm test                   # 单元测试（vitest）
npm run content:check      # 题库门槛：版本/哈希、题池隔离、RS 难度带库存
npm run e2e                # M2 验收端到端：三题型回归 + RS 学习闭环 + 故障注入（Chromium + 虚拟设备）
npm run ci                 # CI 全套（同 .github/workflows/ci.yml）
npm run e2e:web            # 网页版：调试面板、加速计时、导出 → 清空 → 导入
npm run accept             # 可视化验收（需先 npm run web），截图到 /tmp/pte_accept/
npm run score -- rs-001 "please submit assignment"   # 在终端试评分
npm run bench              # 口语评分基准：300 条合成语音 → 真实离线识别 → 对比标注（macOS）
```

## 目录

```
src/
  exam-core/          确定性考试状态机、时钟、事件（不依赖 LLM）
  exams/pte-academic/ 题型规则（版本化）与原创题库
  assessment/         评分：内容匹配、归一化、发音近似、流利度
  evidence/           统一 Evidence Policy：按指标生成 SkillEvidence 与资格原因码
  learner/ review/ sprint/   能力档案、错题生命周期、计划引擎、阶段结论
  learning/           Lesson Runtime、RS 意群课程、学习包生成
  coach/              AI 教练受控工具（授权、范围、回执）
  config/             试验参数（RS 样本量、阈值、时长）
  testing/            CI 虚拟设备钩子（仅测试注入）
  audio/              录音、TTS、语音识别（Web Speech / macOS 原生）
  storage/            IndexedDB、导出导入
  debug/              调试面板与设置
  ui/                 页面与考试播放器
src-tauri/            Tauri 2 桌面壳；swift/Speech.swift 为离线语音识别桥接
scripts/              E2E、验收、评分基准
```

产品设计见 [`PTE_Sprint_PRD_v1.0.md`](PTE_Sprint_PRD_v1.0.md)；架构约束与开发约定见 [`CLAUDE.md`](CLAUDE.md)。

## 已知限制

- 仅 3 个题型；题库共 62 道原创题（测评池 44 道，学习池 18 道），均尚未经独立内容审核。M2 教学只覆盖 RS。
- AI 教练目前由本地确定性工具实现，尚未接入真实模型。
- 没有发音评分（仅内容 + 流利度）；识别器会丢弃 “um”、重复词，因此无法检测这些现象。
- 所有阈值和权重为内部设定，尚未用真实考生数据校准；评分基准使用合成语音。
- 听力素材使用系统 TTS，而非录制音频。
- 桌面版目前只打包 macOS（Apple Silicon）。
