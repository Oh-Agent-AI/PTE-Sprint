# PTE Sprint｜产品需求文档 PRD v1.0

**Learn. Test. Review. Repeat.**

AI 原生 PTE 备考平台 · 桌面真机模拟 × 个性化学习 × 证据驱动复习

版本：v1.0（产品设计基线 / 待评审）　日期：2026-12-05

适用范围：PTE Academic；桌面 Web / macOS / Windows 优先，iPhone 与展开态大屏为后续适配。

## 01 产品战略与边界

**使命：** 让考生在有限的备考周期内明确目标、完成学习、参加接近真实考场交互的模拟测试、发现不足，再进行针对性训练并重新验证。

**核心价值：** 不以刷题数量或 AI 对话次数衡量学习价值，而以可验证的能力改善、考试熟练度和目标差距衡量价值。用户购买的是高效备考过程，而不是 Token 或单次内容生成。

| 项目 | 产品决策 |
|---|---|
| 首发市场 | 有明确留学、移民、职业申请目标的 PTE Academic 自学考生；优先中英文双语解释，考试内容保持英文 |
| 用户痛点 | 不熟悉机考节奏；不知道为何失分；刷题与复习脱节；无法判断下一步优先任务 |
| 差异化 | 全真规则模拟 + AI 证据诊断 + 专项训练 + 未见题复测；完整 Sprint 周期 |
| 非目标 | 正式考试报名平台、官方 Pearson 评分替代品、通用英语聊天、泄露真题库、保证提分或通过 |
| 竞争参照 | APEUni、Alfa PTE、Pearson 官方模考；ThetaWave 的目标导向工作流与考前付费机制；Duolingo 的日常任务体验 |

定位说明：这里的“真机模拟”指在用户实际使用的电脑、键盘、耳麦上执行仿真考试；不是进入真实考试系统，也不承诺与 Pearson 官方界面、题目或评分完全相同。采用原创视觉与合法内容。设备展开态布局以实际 SDK、屏幕与音频测试为准。

**成功判定：** 用户能够独立完成一轮完整的 Learn → Test → Review → Repeat，并通过独立复测观察能力变化。首发以闭环有效性优先于全平台覆盖。

## 02 用户画像、核心场景与旅程

| 用户 | 典型需求 | 产品应对 |
|---|---|---|
| 首次备考者 | 不认识题型、不了解设备与计时 | 新手引导、题型课程、设备演练、基线测试 |
| 二战考生 | 已有官方成绩，某项长期不达标 | 成绩录入、弱项定位、专项 Sprint、独立复测 |
| 在职备考者 | 每日仅 20–45 分钟 | 可调整日程、手机短练习、周末桌面模考 |
| 考前冲刺者 | 7–14 天内考试，优先解决高风险问题 | 精简任务、严格限时测试、风险提示、冲刺复习 |

**端到端旅程：** 注册 → 设置目标与考试日期 → 设备检测/基线测评 → 创建 Sprint → 每日学习 → 阶段测试 → AI 复盘 → 确认下一轮计划 → 复测 → 考前准备 → 可选录入正式成绩。

### 首次引导（ONB）
- ONB-01：选择 PTE Academic、目标总分与各单项目标、计划考试日、每日可用时长、时区；支持“不确定日期”，可修改，不替用户推断签证分数要求。
- ONB-02：选择既往成绩（可选、手动录入），显示成绩来源与时间；历史官方成绩不覆盖本产品练习记录。
- ONB-03：选择完整基线模考或 15–25 分钟入门诊断（设计假设）；后者仅反馈已覆盖能力，不输出完整 PTE 预测分。
- ONB-04：完成设备检测、隐私授权，生成首轮计划；用户可调整每日时长与休息日。

**关键体验：** 首次进入 3 分钟内能启动一项训练或设备演练（建议目标，不含完整测评）；跳过测评仍可练习，首页明确能力数据不足。

## 03 信息架构与跨端分工

| 一级导航 | 二级功能 | 用户目的 |
|---|---|---|
| Today / Sprint | 倒计时、目标、今日任务、下一场模考、进度 | 知道今天做什么 |
| Learn | 题型课程、专项能力训练、单词/短语、自由练习 | 提升能力 |
| Test | 全真模考、分区测试、限时题型、设备检测、历史 | 检验成果 |
| Review | 考试报告、错题、录音回放、待复习、专项复测 | 解决问题 |
| Profile | 目标设置、能力档案、订阅、数据与隐私 | 管理账户 |

AI Coach 为横向能力：Today 主动推荐、Learn 陪练、Review 解释与生成任务；Test 全真模式完全关闭提示。管理后台 Question Factory 不进入考生导航。

| 终端 | 交互布局与职责 |
|---|---|
| 桌面 Web / 客户端 | 首发主阵地；常态左导航、中间课程/试题/报告、右 AI Coach；进入模考全屏或专注模式，仅保留考试界面 |
| iPhone | 底部导航 Today/Learn/Test/Review/Profile；听写、朗读、闪卡、错题；完整模考明确建议使用电脑 |
| iPhone Duo / 展开态设备 | 响应式双栏：左题目/错题、右证据与教练；窄屏回退单栏；不预设硬件尺寸与未验证 API |
| 跨端 | 学习任务和报告同步；同一考试会话单设备锁定；正式模拟进行中禁止无提示跨设备切换 |

桌面首屏概念：左侧导航｜中间“目标、今日任务、下一场测试”｜右侧“教练建议、弱点、依据”。模考界面：顶栏分区与剩余时间｜正文题型内容及录音/播放状态｜底栏按规则提交/Next。复盘界面：左题目列表｜中间原题与作答证据｜右诊断与专项训练。

## 04 Sprint Engine：目标与迭代编排

Sprint 是有起止时间、目标技能、训练任务、评估计划与验收规则的学习周期。默认建议 7 天，可调整；不是固定课表。考试日期临近时缩短周期，但不承诺达到目标。

**状态：** draft → active → assessment_due → assessing → reviewing → completed → next_sprint。另有 paused / cancelled；未完成评估时标为 incomplete，不自动宣称改善。计划版本锁定历史，修改只影响未来任务。

| ID | 需求 | 验收 |
|---|---|---|
| SPR-01 | 根据日期、四项目标、测评证据和可用时间生成计划 | 每个任务包含目的、技能、时长、完成条件；总时长不超过预算 |
| SPR-02 | 今日任务按优先级排序；支持替换、延期、休息 | 调整后自动重排未完成任务，保留已完成历史 |
| SPR-03 | 阶段测试触发复盘 | 有效完成考试后自动生成 Review 任务；评分未完成时显示处理中 |
| SPR-04 | 复盘后生成下一轮计划候选 | 提供修改原因、证据、预计时长；用户确认后生效；可撤回未来变更 |
| SPR-05 | 复测使用未见过的同技能题目 | 记录难度、题型、评分版本；重复原题不作为独立提分证据 |

30 天示例：Day 1 基线 → Day 2–7 Sprint 1 → Day 8 阶段测试 → Day 9–14 Sprint 2 → Day 15 测试 → Day 16–23 Sprint 3 → Day 24 完整模拟 → Day 25–29 复习/考场演练 → Day 30 正式考试。示例不是推荐给所有考生的统一学习频率。

任务优先级初版使用规则：目标差距 × 证据可信度 × 可训练性 × 到期紧迫度；缺少证据优先诊断；保留其他能力的最低练习量，避免只押单一题型。权重可配置并需用数据验证。

## 05 Learn：学习中心与训练设计

Learning Engine 复用 Question Runtime，但允许重播、重试、答案提示与逐步教学；全真考试策略禁止这些辅助能力。课程不是视频堆叠，应尽量采用短讲解、示范、互动练习、反馈、迁移测试。

| ID | 功能 | 核心交互与验收 |
|---|---|---|
| LRN-01 | 题型课程 | 展示题型目标、规则、原创示例、分步练习、常见错误；练完可进行无提示测试 |
| LRN-02 | 专项训练 | 根据技能点生成题目，如意群朗读、短句记忆、弱读辨识；每个训练绑定目标技能 |
| LRN-03 | 自由刷题 | 按题型、难度、已练/未练筛选；练习模式可重试并查看解析 |
| LRN-04 | 语音陪练 | 录音回放、文本对齐、词级反馈（可靠时）、参考音频；噪声或低可信转录须提示 |
| LRN-05 | 词汇/短语 | 从本人错题提取候选；支持纠正与收藏；采用间隔重复策略 |
| LRN-06 | 学习完成 | 保存作答、评分、提示使用与耗时；不把“看完解析”误判为能力掌握 |

**示例：Repeat Sentence。** 用户漏掉冠词与助动词。系统先记录客观遗漏，再提供慢速辨听、短语组块复述、原速新句复述，区分“没听见”“听见但未复述”“发音或转录不确定”。每次训练保留原题关联及新题结果，直到有证据表明改善或需要重新诊断。

AI 讲解采用用户语言偏好，英语素材和正式测试说明使用英文。Coach 可以解释与生成练习，但应提示推断的局限；不能修改历史作答或强行宣称问题已解决。

## 06 Test：真机模拟考试（核心 P0）

依据 Pearson 公开信息，PTE Academic 为约两小时的计算机考试，考场使用电脑、键盘、耳麦，包含 Speaking & Writing、Reading、Listening 三部分。2025-08-07 起新增两种口语题型，合计 22 种计分题型。[1–5]

| 测试类型 | 核心规则 |
|---|---|
| 入门诊断 | 15–25 分钟建议范围；覆盖有限技能；明确非完整模考 |
| 题型限时测试 | 执行该题型真实时间与播放规则；仅输出局部指标 |
| 分区测试 | 严格执行该分区的题型及计时策略；不伪造总分 |
| 完整模拟 | 22 类题型、三分区、版本化试卷编排与时间规则；无提示、无重做，结束后统一报告 |

| ID | 需求 | 验收 |
|---|---|---|
| TST-01 | 耳机、麦克风、播放、录音、设备权限检测 | 用户能试听测试录音；失效时禁止启动严格模考并提供修复步骤 |
| TST-02 | 试卷锁定及素材预加载 | 固定题目顺序、规则版本与素材哈希；缺素材不得开考 |
| TST-03 | 题型/分区计时和流程 | 使用单调时钟与绝对截止时间，后台切换不重置；规则测试覆盖边界 |
| TST-04 | 作答交互 | 支持录音、播放、单选多选、填空、拖拽、文本编辑、词数提示；只按官方公开规则启用功能 |
| TST-05 | 记录与提交 | 每次提交持久化，幂等处理；Next、超时、录音结束均不可重复生成作答 |
| TST-06 | 故障处理 | 网络中断本地保留答案；录音失败、设备断开、系统休眠记录异常，按策略终止或标记不可比 |
| TST-07 | 考试完成 | 生成报告状态；评分排队、失败可重试但不允许重答或改历史 |

禁止全真测试中使用 AI 提示、翻译、答案预览、训练重播和复习功能；不提供虚假考试成绩单。可提供独立背景噪声训练，明确其为可选难度训练而非官方考场复刻。

## 07 PTE Academic 题型覆盖与发布门槛

以 Pearson 最新公开题型页为基线。[2–5] 以下覆盖矩阵用于开发排期；每类题型正式发布前须复核准备时间、答题窗口、音频策略、跳转规则、评分标准和技能映射。Personal Introduction 等非计分流程单独实现，不计入 22 类。

| 分区 / 题型 | 交互组件 | 内测优先级 |
|---|---|---|
| S&W · Read Aloud (RA) | 文本、准备计时、录音 | A |
| S&W · Repeat Sentence (RS) | 自动播放、录音 | A |
| S&W · Describe Image (DI) | 图片/图表、录音 | B |
| S&W · Retell Lecture (RL) | 音频/图片、录音 | B |
| S&W · Answer Short Question (ASQ) | 音频、短口答 | B |
| S&W · Summarize Group Discussion (SGD) | 多人音频、录音 | B |
| S&W · Respond to a Situation (RTS) | 情境文本/音频、录音 | B |
| S&W · Summarize Written Text (SWT) | 阅读、文本输入 | B |
| S&W · Write Essay (WE) | 写作编辑器 | B |
| Reading · Fill in the Blanks (Dropdown) | 下拉填空 | B |
| Reading · Multiple Choice, Multiple Answers | 多选 | B |
| Reading · Reorder Paragraph | 拖拽排序 | B |
| Reading · Fill in the Blanks (Drag and Drop) | 拖拽填空 | B |
| Reading · Multiple Choice, Single Answer | 单选 | B |
| Listening · Summarize Spoken Text (SST) | 音频、文本输入 | B |
| Listening · Multiple Choice, Multiple Answers | 音频、多选 | B |
| Listening · Fill in the Blanks (Type In) | 音频、键入填空 | B |
| Listening · Highlight Correct Summary | 音频、单选 | B |
| Listening · Multiple Choice, Single Answer | 音频、单选 | B |
| Listening · Select Missing Word | 音频、单选 | B |
| Listening · Highlight Incorrect Words | 音频、词级选择 | B |
| Listening · Write From Dictation (WFD) | 音频、文本输入 | A |

A = 垂直切片先实现；B = 完整模考公开上线前必须补齐。不能将 3 题型内测称为完整 PTE 模考。题型规则按 official_spec_version 版本管理，考试开始后冻结。

## 08 Review：考试复盘与复习中心

Review 是 PTE Sprint 的关键差异化模块。考试报告不只是分数，而是可执行的下一轮学习入口。

| ID | 功能 | 核心规则 |
|---|---|---|
| REV-01 | 报告总览 | 显示考试覆盖、用时、完成度、有效性；分项练习指标与官方分数明确区分 |
| REV-02 | 逐题复盘 | 原题、作答、参考答案、录音、转录、评分维度、规则、事件时间轴；失败项显示缺失证据 |
| REV-03 | 错题与弱点 | 错题按技能与错误模式聚类；可收藏、纠正 AI 诊断、标记已复习 |
| REV-04 | 错因诊断 | 分离可观察事实与推断原因；每项诊断显示依据与置信等级，低置信要求进一步测试 |
| REV-05 | 个性化复习 | 基于到期、错误频次、目标差距推荐闪卡、跟读、听写、同类变式题 |
| REV-06 | 独立复测 | 原题重复用于记忆巩固；未见同技能题用于验证迁移；分别记录指标 |
| REV-07 | 下一轮 Sprint | 将弱点与复测结果转成任务候选，显示优先级和预计用时；确认后应用 |

能力档案示例：speaking.pronunciation、speaking.fluency、listening.recall、listening.comprehension、reading.cohesion、writing.grammar、exam.time_management。每个技能保存证据数量、最近时间、估计水平、置信度、变化趋势；样本不足标为 unknown，不强行给出雷达分值。

错题生命周期：new → diagnosed → practicing → due → retested → improved / unresolved。再次错误可重新打开。一次做对不自动等于掌握；至少依据多次不同题的表现调整状态（阈值待验证）。

## 09 Assessment：评分、证据与校准

评分架构：音频质量检查 → ASR/转录 → 内容匹配与规则评分 → 声学评估 → 主观内容评价 → 聚合报告 → 可信结果。客观题优先确定性计算；开放式题按题型 rubric 评价，必要时人工复核。[6–8]

| 评分层 | 产品规则 |
|---|---|
| 原始指标 | 正确项、词序匹配、缺漏、语速、停顿、作答耗时；保存计算依据 |
| 专项练习分 | 内部尺度或原始 rubric，标明单位和版本；不是官方 10–90 分 |
| PTE 预测分 | 校准前不上线；校准后显示区间、适用范围与限制，不用简单均值推导总分 |
| 官方成绩 | 用户自愿录入，标明来源；官方报告与产品预测分永远分开 |

VerifiedLearningOutcome 借鉴 Oh Agent：attempt_id、evidence_refs、metrics、rubric_version、evaluator_version、confidence、verification_status、invalid_reason。评分记录不可被 Coach 覆盖；重新评分生成新版本。录音损坏、识别不可靠、网络/模型失败时标 partial/failed，不以零分冒充有效评价。

校准计划：经授权收集原创题作答、双评阅样本、同阶段官方成绩/官方计分模考成绩；按考生分组切分训练/验证/测试集，避免同人同题泄漏。评估 MAE、系统性偏差、等级判定一致性、各分数段/口音/设备表现和预测区间覆盖率；公开前由产品及评估负责人确定阈值。建议初期目标为 100 名独立考生探索性验证，而非宣称足以建立正式评分标准。

可选技术：Azure Pronunciation Assessment、ASR、TTS、LLM 结构化 rubric 评价。语音服务分数不是 Pearson 分数；官方计分模考才使用官方评分引擎。[6,8]

## 10 AI Coach、内容工厂与可信执行

AI Coach 使用结构化业务工具，不拥有计时器、考试规则或原始作答写权限。仅在学习及复盘阶段运行；全真模考中服务端也拒绝教练调用、提示与答案请求。

| 工具 | 权限及输出 |
|---|---|
| get_learner_profile / list_attempts | 只读当前用户允许访问的档案及证据 |
| diagnose_attempt | 生成诊断候选：事实、推断、置信度、证据引用 |
| generate_exercise | 生成训练候选；必须通过 schema 与质量校验 |
| propose_sprint | 生成计划差异、任务及理由；不直接覆盖生效计划 |
| apply_sprint | 用户确认后提交计划版本；幂等、记录审计 |
| get_verified_outcome | 读取版本化评价结果；不允许写原始指标 |

**Question Factory（内部）：** 题型规格 → AI 原创内容 → TTS/图表生成 → schema 检查 → 答案与素材一致性检查 → 试听/试玩 → 人工审核 → 版本发布。题目 metadata 包含题型、难度、技能、主题、来源与授权、素材哈希、审核状态、版本、可用模式。

正式模考试卷必须独立审核、难度验证、题型编排校验；不得直接把即时生成的未审核题作为完整模考。练习候选可以自动发布到私人练习区，但要标识生成内容，支持举报与纠错。AI 不得执行资料中的嵌入指令，禁止未经授权获取或传播泄露真题。

参考 Oh Agent 的 Engine/Runtime 分离、事件系统、Candidate/VerifiedOutcome 与端到端验收思想；不直接继承 3D 引擎、ACP 或复杂通信协议。先 typed tools，外部 MCP 适配后置。

## 11 系统架构与数据契约

架构：客户端 UI → Sprint Orchestrator → Learning / Exam / Review → Assessment → Learner State & Evidence Store；AI Coach 通过受控工具访问业务模块。采用模块化单体优先，不强制微服务。

| 模块 | 边界 |
|---|---|
| exam-core / question-runtime | 确定性状态机、时钟、模式策略、音频输入输出协议、提交；不依赖 LLM |
| exams/pte-academic | 题型、考试规则、分区、试卷蓝图、rubric；版本化配置 |
| assessment / learner-model | 证据评价、可信结果、能力估计；独立版本、异步任务 |
| learning / review / sprint | 教学、复习队列、计划编排、验收；不改写考试证据 |
| tutor-agent / question-factory | 工具调用、候选计划、内容生成与审核 |
| apps/web / desktop / ios | UI、设备适配、离线缓存、权限与可访问性 |

建议技术：React + TypeScript + Vite，Web 首发验证；桌面封装优先验证 Tauri 2，若 WebView 音频/兼容性不达标则比较 Electron；iOS 后续验证原生 SwiftUI 或复用 Web 业务层。PostgreSQL、对象存储、任务队列、模型网关；本地 IndexedDB/SQLite 依平台选择。

核心实体：LearnerProfile、Goal、Sprint、Task、SkillState、QuestionSpec、QuestionVersion、ExamBlueprint、ExamSession、Attempt、ExamEvent、EvidenceAsset、ScoreResult、ReviewItem、Subscription。每个实体采用稳定 ID、版本、时间、归属用户。试卷与题目版本被冻结；公开题目与答案服务端隔离。

事件协议：event_id、session_id、attempt_id、sequence、type、occurred_at、monotonic_ms、payload_version、payload。关键事件 exam.started、audio.completed、recording.started、timer.expired、answer.submitted、exam.completed、scoring.completed、review.completed、sprint.applied。事件按序去重，服务端校验状态合法性；敏感录音存引用而非事件正文。

## 12 Exam Runtime、异常与安全

典型流程：preflight → ready → section_intro → question_intro → prepare / stimulus → answering → submitting → submitted → next / section_end → completed。按题型定义允许跳转，不能假设所有题都经过所有状态。

| 异常 | 系统行为与验收 |
|---|---|
| 设备权限拒绝 | 显示修复指引；设备未通过不允许开始严格模拟 |
| 录音截断/无声 | 保留诊断信息，标记不可评估或按明确规则处理；不伪造录音 |
| 后台/切换窗口 | 时间继续；记录事件；回到页面按剩余时间恢复 |
| 网络掉线 | 已预加载内容继续；答题本地持久化、恢复后幂等同步；严格模考不暂停计时 |
| 崩溃/休眠/切换设备 | 检测中断；按会话策略恢复或标记 interrupted，不重置时钟，不隐瞒可比性限制 |
| 评分服务失败 | 考试照常结束，显示 pending/failed 并重试；不得生成虚构分数 |

数据安全：登录鉴权、用户级访问控制、传输及存储加密、短时签名素材 URL、API 限流、审计。录音前明确告知用途；用户可下载/删除个人数据，训练模型使用需单独自愿授权。建议录音默认保存 90 天（待法律、成本与用户研究确认），用户可提前删除；保留删除后的最小合规记录策略需评审。不得采集无关背景声音或使用隐蔽持续录音。

非功能目标（建议、待实测）：预载后题型切换 P95 < 300ms；计时显示与逻辑截止误差 ≤ 250ms（受系统调度限制，记录偏差）；提交本地确认 P95 < 500ms；正常录音不丢失；单题反馈 P95 < 15s；完整报告异步处理，明确状态；可访问键盘操作与可读对比度。支持真实 Windows/macOS 多浏览器及耳麦兼容矩阵。

## 13 商业模式、增长与衡量

借鉴 ThetaWave 的短周期付费与完整工作流，而非复制其定价或增长数字。PTE 用户考试后自然流失，应关注每个备考周期的价值与获客回收。

| 套餐（测试假设，美元） | 产品权益 |
|---|---|
| Free | 入门诊断、基础题型练习、有限反馈、一个基础计划 |
| Sprint 7 天 · $9.99 | 冲刺计划、专项练习、复盘、有限模拟测试 |
| Sprint 30 天 · $24.99 | 完整闭环、更多模考与复习额度、完整能力档案 |
| 单次完整模考 · $4.99 | 独立付费测试；上线须满足完整模考门槛 |

先用单次周期通行证或明确续费订阅做 A/B 测试，显示额度、到期与退款条件；不以付费阻碍用户访问自己已生成的历史数据。不承诺保分。价格与服务额度均待成本测试、访谈和渠道政策验证。

| 指标 | 定义与建议首轮验证目标 |
|---|---|
| 北极星指标 | 每周完成有效学习→测试→复盘→独立复测的用户数；不将重复原题计为验证 |
| 激活 | 注册 24h 内完成一次有效诊断或训练，建议 ≥ 50% |
| 闭环完成率 | 首次完成基线的用户中，14 天内完成一轮闭环比例，建议 ≥ 30% |
| 有效复测改善 | 未见同技能题、可比规则下的改善比例与分布；报告样本量与不确定性 |
| 商业 | 付费转化、周期退款率、ARPPU、CAC、贡献毛利；区分收入与 ARR |
| 质量护栏 | 模考提交失败、录音无效、评分缺失、诊断纠正率、投诉；按设备及题型拆分 |

增长：真实备考日记、题型讲解、匿名复盘案例、SEO 免费题型训练、UGC 创作者。传播素材必须得到用户授权，不使用虚构提分案例。单用户贡献 = 实收 − 渠道费 − AI/语音 − 存储与其他可变成本 − 获客成本；在推出不限量套餐前进行负载和成本验证。

## 14 MVP 交付路线、验收与风险

| 阶段 | 交付与门槛 |
|---|---|
| M0 · 规则核验 | 建立官方题型、时间、评分规则矩阵；人工体验合法官方模考；原创内容授权规范 |
| M1 · 垂直切片 | RA / RS / WFD、小型限时测试、录音与持久化、客观证据、复盘、专项新题及独立复测 |
| M2 · Sprint 内测 | 目标与周期、计划确认、能力档案、诊断、练习和复测；30–50 位种子用户验证闭环 |
| M3 · 完整模考 | 22 类题型、三分区、至少两套经审核原创模拟试卷、设备/异常/端到端测试；无官方预测分也可上线，但须明示报告范围 |
| M4 · 商业与跨端 | Web/桌面稳定、价格验证、支付与合规；再推出 iPhone 与展开态适配 |
| M5 · 校准与扩展 | 独立数据校准通过才推出预测分；扩展考试类型前验证复用价值 |

关键验收用例：E2E-01 真实电脑耳麦完整走通 RA→RS→WFD→报告→复习→未见题复测；E2E-02 严格模式中无提示、无违规重播/重做；E2E-03 断网、重复提交、崩溃恢复不丢历史且无重复答案；E2E-04 评分失败不会输出伪造结果；E2E-05 下一轮计划确认后才生效；E2E-06 全 22 题型、完整三分区多设备真机完成测试；E2E-07 删除录音及数据导出经验证。发布前关键用例全通过，未解决阻断级缺陷为零。

| 风险 | 处理 |
|---|---|
| 评分偏差与不公平 | 公开局限、专家复核、独立校准、细分评估；预测分单独发布门槛 |
| 试卷难度不可比 | 审核、版本化、未见题池、难度研究；不直接比较不等值总分 |
| 设备与音频差异 | 优先真实设备测试；不依赖自动测试通过替代真机验收 |
| 版权与隐私 | 原创/授权内容、商标审查、录音同意与删除、供应商合规 |
| 工程过度设计 | 独立仓库、模块化单体、先三题型闭环，后完整机考；不提前通用框架化 |

## 15 参考资料与待决策事项

以下资料用于外部规则和技术能力核验，访问日期 2026-12-05。产品设计、阈值、定价、里程碑均为本 PRD 的建议，不代表已验证商业或技术结果。

[1] Pearson PTE — What to expect on test day: https://www.pearsonpte.com/on-test-day/

[2] Pearson PTE — PTE Academic updates 2025: https://www.pearsonpte.com/pte-updates-2025/

[3] Pearson PTE — Speaking & Writing: https://www.pearsonpte.com/pte-academic/test-format/speaking-writing/

[4] Pearson PTE — Reading: https://www.pearsonpte.com/pte-academic/test-format/reading/

[5] Pearson PTE — Listening: https://www.pearsonpte.com/pte-academic/test-format/listening/

[6] Pearson PTE — Scored Practice Tests: https://www.pearsonpte.com/pte-academic/preparation/scored-practice-test/

[7] Pearson PTE — Scoring: https://www.pearsonpte.com/pte-academic/scoring/

[8] Microsoft Learn — Pronunciation assessment: https://learn.microsoft.com/azure/ai-services/speech-service/how-to-pronunciation-assessment

待决策：首发市场与语言、本地或云端账户、Web 与原生桌面封装、付费模式、评分供应商、题库审核人员、录音保留期、预测分验证阈值、完整试卷蓝图、实际 iPhone Duo/展开态设备适配。需在 M0–M2 分别确认，不阻碍先做小型闭环。

**下一步：** 创建独立 PTE Sprint 仓库，提交本 PRD 与 M0 规则核验清单；实现 M1 三题型垂直切片，优先真实桌面验收，而非先搭建全部 AI 功能或跨考试通用框架。
