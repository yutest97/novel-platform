# 07 总路线（个人可用版优先）

- 版本：v2.0
- 日期：2026-11-07
- 最后已验收基线：`07cb346`（A2-F-C-REV-01，CI #25 绿色）
- 状态：执行中

> 当前事实、冻结决策和即时下一步以 [`09-project-memory.md`](09-project-memory.md)
> 为准；本文只维护向前路线。详细契约按需读取 `03` / `04` / `08`。

---

## 1. 方向调整

项目优先交付**个人可用版**：单作者、单实例、可在一台机器上跑完
"设定 → 大纲 → 正文 → 检查 → 定稿"的最小闭环。

- 多用户账号体系、管理员后台、10 人协作**保留但后置**，不删除、不回退既有实现；
- 账号/会话/审计等既有能力继续维护，但不再作为下一阶段的验收门槛；
- 资源流水（M2-B4）**暂停**，不标记删除；何时恢复由本路线后续阶段决定。

> 这一调整保留“确定性代码控制落库与权限、作者是最终签发者”的产品原则；C1 额外允许
> 唯一的 Coordinator Agent 选择语义上的下一个受控动作，其他 Agent 仍是语义节点。
> 先让单个作者稳定跑通，再谈协作与运营。

---

## 2. 执行原则

1. **确定性控制 + 单一语义调度**：任务状态、权限、工具白名单、预算、租约、重试、
   取消与落库都由代码决定；C1 Coordinator 是唯一能选择“下一个创作动作”的模型，
   其他 Agent 只负责受控语义节点的输入→输出。
2. **作者签发**：任何正文/设定变更都必须经过作者确认；Agent 不直接写库。
3. **可恢复**：任务崩溃后必须能继续或明确失败，绝不留下永久 `processing`。
4. **可计量**：每次模型调用只记录 token / 延迟 / 成功标志与稳定错误码，
   不记录 prompt、正文或 API Key。
5. **不删除既有能力**：暂停的功能保留代码、数据与文档，恢复时不需要重写。
6. **每阶段可验收**：每个阶段都有独立的 migration、测试与门槛，不做"大爆炸"式合入。

---

## 3. 阶段路线

| 阶段 | 目标 | 交付物 | 状态 |
| --- | --- | --- | --- |
| **A1-1** | 工作流内核 + Provider + Agent 基础 + PostgreSQL Worker | `packages/workflow`、四张表、Mock/OpenAI 兼容 Provider、租约队列、测试与文档 | 已完成（本地提交） |
| **A1-2** | 单章候选流水线（Planner → Writer） | `planner.chapter` / `writer.chapter` 两个 Agent、`chapter.draft` 任务类型、`chapter_contracts` / `chapter_candidates`、确定性上下文、检查点与 LLM 日志；**无 HTTP API / UI** | 已完成（本地提交） + REV-01 |
| **A1-3A** | 候选采纳 + 正式版本（数据库与服务层） | `chapter_versions`、候选 `candidate → adopted` 受控迁移、`adoptChapterCandidate`（作品锁 + 行锁 + 同事务审计）、幂等与并发；**无 HTTP API / UI** | 已完成（本地提交） |
| **A1-3B** | 章节 / 生成任务 / 候选 / 采纳 HTTP API（单作者） | 7 个路由、严格白名单、会话与 Origin 校验、requestId 幂等、任务取消、候选读取与采纳；前端只加客户端函数，**无 UI** | 已完成（本地提交）+ REV-01/02 |
| **A1-3C** | Worker 常驻运行与后端端到端闭环 | `apps/worker` 常驻轮询、`chapter.draft` 注册、Provider 单次构造、provider/model 预检（`TASK_MODEL_CONFIG_MISMATCH`）、循环状态机与健康检查、优雅关闭、后端 e2e；**无章节 UI** | 已完成（本地提交）+ REV-01 |
| **A1-4A** | 章节工作台（生成 / 轮询 / 候选采纳 / 正式阅读） | 章节列表与创建、章节工作台、Mock/真实 Worker 生成、1s→5s 轮询、取消、候选预览、采纳、正式版本阅读、3 个只读 API、E2E；**无人工编辑**；REV-01 修取消后重新生成、目标字数默认值与终态步骤文案；REV-02 修生成提示与任务状态一致性 | 已完成 + REV-01/02（本地提交） |
| **A1-4B-A** | 人工章节版本保存（服务 + API） | `POST /chapters/:chapterId/versions`、`saveHumanChapterVersion`（`baseVersionId` 乐观并发 + 章节行锁）、`source='human'` 追加版本、`finalized → in_review`、`CHAPTER_CONTENT_INVALID` / `CHAPTER_STATE_INVALID_FOR_SAVE`、审计 `chapter.version_created`；**无 UI** | **本轮完成** |
| **A1-4B-B** | Markdown 人工编辑器与 human 版本保存 UI | 正式版本区编辑入口（首版 / 最新版本）、textarea 纯文本编辑、实时字数下限提示、dirty 状态、`Ctrl/Cmd+S` 保存、取消二次确认与 `beforeunload`、冲突后「载入最新版本」、旧版本只读、移动端可用；**无 diff / 恢复** | 已完成 + REV-01/02（本地提交） |
| **A1-4B-C-A** | 章节版本 diff（服务 + 只读 API） | `GET /chapters/:chapterId/versions/diff?fromVersionId=&toVersionId=`、`diffChapterVersions`（归属校验 + 行级 LCS diff）、`equal/added/removed` + 双侧行号 + `stats`、换行归一化、`CHAPTER_DIFF_TOO_LARGE`（20 万字符 / 行数 / 编辑距离上限，超编辑距离退化为整段替换）、只读不写审计；**无 UI、无恢复、无迁移** | 已完成（本地提交） |
| **A1-4B-C-B** | 版本对比 UI 与历史版本恢复 | 正式版本区按需展开的对比面板（双选择器、双列行号、added/removed 中文标签、空 diff / 超大 / 冲突提示、移动端不撑破）、`GET /versions/diff` 前端严格解析、`POST /versions/:versionId/restore`、新错误码 `CHAPTER_VERSION_ALREADY_LATEST`、审计 `chapter.version_restored`；**不含定稿流程** | **本轮完成** |
| **A1-4B-C-C** | 章节定稿流程 | `POST /chapters/:chapterId/finalize`、`finalizeChapter`（作品锁 + 章节行锁、只锁当前最新版本、同版本幂等）、`in_review → finalized`、`CHAPTER_STATE_INVALID_FOR_FINALIZE`、审计 `chapter.finalized`；定稿后生成 / 采纳 / 恢复关闭，人工保存 revision 回到 `in_review`；**无撤销定稿、无 migration** | **本轮完成** |
| **A2-A** | 连续性事实提取契约与候选存储 | `continuity.extractor@1.0.0`（六类事实、严格 Schema + 语义校验）、`extractChapterFacts`（定稿 + 最新版本前置、同版本幂等、失败可重试、审计 `continuity.facts_extracted`）、`chapter_fact_runs` / `chapter_fact_candidates`（复合外键 + 受控更新 + append-only）；**提交阶段二次校验**（模型调用期间的新 revision 一律拒绝）、候选 run 外键为**复合外键**、running **租约**（10 分钟，CAS 接管）+ **attempt_token fencing**（旧 attempt 晚返回也不能提交）、重试记录本次实际 provider / model、上下文**按类型**截断；**无 API / UI / Worker 注册 / RAG** | **本轮完成** |
| **A2-B** | 连续性事实 API 与候选读取模型 | `POST /chapters/:chapterId/facts/extract`（严格白名单 `sourceVersionId`、201/200 幂等、409 四态）、`GET /facts`（factType 过滤、排序、200 条上限 + `truncated`）、`GET /facts/:candidateId`、`GET /fact-runs/:runId`；`listChapterFacts` / `getChapterFactCandidate` / `getChapterFactRun` 显式 DTO、只读不写审计；**无 UI / 采纳 / 写回** | **本轮完成** |
| **A2-C** | Reviewer Agent | Writer 后对正文、合同和前文进行结构化检查；默认以问题提示为主，不直接重写或替代作者；严格 JSON 输出 | 已验收（CI #25）：契约、执行、持久化、结果 API 与 UI |
| **A2-D** | Summarizer Agent | 只对正式定稿版本生成幂等章节摘要，为后续连续性检查提供记忆 | 已验收（CI #25）：契约、定稿任务、落库、前章摘要接线、API 与 UI |
| **A2-E** | 事实候选只读审阅 UI | 复用 A2-B API 展示六类事实、过滤和空/截断/error 状态；不做接受/拒绝和实体写回 | 已验收（CI #25） |
| **A2-F** | 事实决策与受控写回 | 作者明确接受/拒绝事实后，按白名单更新人物、物品、关系和境界；独立审计与冲突提示 | A2-F-A/B/C 已验收（CI #25）；实体写回待产品语义确认 |
| **C1-A** | Coordinator Runtime + 工作流 + 动态问答壳 | `novel.coordinator@1.0.0` 严格动作 Schema、ToolWorkflow guard/execute/validate/commit、run 状态机、`novel_runs` / `novel_run_steps` / `novel_agent_calls`、单 run 租约与 fence、预算/循环保护、ask_user/finish、4 个 API、可操作的“写新小说”问答页；不做专业创作 Agent | REV-02 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-A1** | 故事候选域与 Concept Agent | `novel_artifacts` / revisions / decisions、`novel.concept`、Mock、候选 / 决策服务；不接 API/UI | REV-01 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-A2** | Coordinator 创意工具与确认 API | Coordinator 1.1、`concept.generate` / approval tool、事务化 Runtime、GET / decision API；不含 UI | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-A3** | Concept 候选 UI | 候选展示、批准 / 拒绝、冲突重读与浏览器 E2E | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B1-A** | Worldbuilding artifact 与 Agent | world artifact / schema、`novel.world`、approved concept 依赖、Mock、服务层；不接 API/UI | REV-01 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B1-B1** | Worldbuilding Coordinator 与确认 API | Coordinator 1.2、`world.generate`、通用 artifact approval、World GET / decision API；不含 UI | REV-01 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B1-B2** | Worldbuilding 候选 UI 与 E2E | World 候选展示、批准 / 拒绝、轮询与请求隔离、浏览器 E2E | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B2-A** | Characters artifact 与 Agent | characters artifact / schema、`novel.characters`、approved World 依赖、Mock、服务层；不接 API/UI | REV-01 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B2-B** | Characters Coordinator 与 API | `characters.generate`、运行时门禁、通用审批、GET / decision API | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B2-C** | Characters 候选 UI 与 E2E | 角色候选展示、批准 / 退回、请求隔离与浏览器 E2E | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B3-A** | Plot artifact 与 Agent | plot 候选域、`novel.plot`、approved Characters 依赖、Mock、服务层；不接 API/UI | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B3-B** | Plot Coordinator 与 API | Coordinator 1.4、`plot.generate`、四链动态 allowedTools、通用审批与 Plot GET API | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-B3-C** | Plot 候选 UI 与 E2E | 主线 / 转折 / 支线 / 伏笔展示、批准退回与浏览器闭环 | 本地复审通过（未推送 / 未过远端 CI） |
| **C1-B-C** | 三级大纲 | 全书 / 分卷 / 章节大纲候选；未确认大纲不得驱动写作 | C1-B-C-E 本地复审通过 |
| **C1-B-C-A** | Master Outline artifact 与 Agent | 全书结构候选、approved Plot 依赖、严格 Schema / Mock / 服务层；不接 Runtime/API/UI | REV-01 本地复审通过 |
| **C1-B-C-B** | Volume Outline artifact 与 Agent | 分卷结构候选、approved Master Outline 依赖、严格 Schema / Mock / 服务层；不接 Runtime/API/UI | 本地复审通过 |
| **C1-B-C-C** | Chapter Outline artifact 与 Agent | 章节结构候选、approved Volume Outline 依赖；严格 Schema / Mock / 服务层；不接 Runtime/API/UI | 本地复审通过 |
| **C1-B-C-D** | 三级大纲 Runtime 与 API | Coordinator 1.5、三个 outline 工具、七层动态 allowedTools、事务提交、七类通用审批与只读 API；不含 UI | 本地复审通过 |
| **C1-B-C-E** | 三级大纲候选 UI 与 E2E | Master / Volume / Chapter 候选展示、批准退回、八路请求隔离与浏览器闭环 | 本地复审通过 |
| **C1-B-D** | 故事圣经编辑与 Work 绑定 | 作者编辑、revision 历史、确认投影、受控一次性 Work 绑定与完整 UI | 本地复审通过；D-D-D-D 八段 E2E 251 |
| **C1-B-D-A** | 一次性 Work 绑定核心 | approved Chapter Outline → append-only run/work 绑定；不投影 Story Bible / Entity | 本地复审通过 |
| **C1-B-D-B** | Story Bible 初始投影核心 | 从绑定快照生成规范化 Story Bible v1 / 节点；不接编辑、Entity 写回或 UI | 本地复审通过 |
| **C1-B-D-C** | Story Bible 编辑版本历史 | 已拆分为 revision 服务、只读 API、写入 API、client、只读 UI、文本编辑 UI、结构编辑草稿模型、结构 UI、E2E | A–H-C-A REV-01 本地复审通过；结构编辑链完成 |
| **C1-B-D-C-A** | Story Bible revision 服务 | 完整节点集 → append-only v2+；版本列表与历史读取；不接 HTTP API/UI/Entity | REV-01 本地复审通过 |
| **C1-B-D-C-B** | Story Bible 只读 HTTP API | 当前 / 历史 manifest 与 nodes 的白名单 GET；不接 revision POST/UI | 本地复审通过 |
| **C1-B-D-C-C** | Story Bible 写入 HTTP API | Work 级 revision POST、严格请求体、201/200/409 与并发；不接 UI | REV-01 本地复审通过 |
| **C1-B-D-C-C-REV-01** | 请求体字符 / 字节上限修复 | 分离 32MiB 字符上限与 96MiB wire-byte 上限、严格 Content-Length；CJK 正反例 | 本地复审通过 |
| **C1-B-D-C-D** | Story Bible web client | 严格 manifest / version / nodes / revision DTO、fetch 与请求构造；不含 UI/E2E | REV-01 本地复审通过 |
| **C1-B-D-C-D-REV-01** | client 契约边界与 canonical text | nodes / nodeCount 1..1000、request key/text 与 service 一致；不含 UI | 本地复审通过 |
| **C1-B-D-C-E** | Story Bible 只读 UI | Work 级当前 / 历史 manifest 与节点查看、版本切换、纯文本展示；不含编辑/E2E | REV-02 本地复审通过 |
| **C1-B-D-C-E-REV-01** | 只读 UI 刷新状态修复 | 下游 abort 后 loading 归零、版本列表 loading 状态；不含编辑/E2E | 复审不通过 |
| **C1-B-D-C-E-REV-02** | 下游不可用态渲染修复 | 取消/失败不得渲染成正在读取或合法空数据；不含编辑/E2E | 本地复审通过 |
| **C1-B-D-C-F** | Story Bible 文本编辑 UI | 当前版本 title/body 编辑、dirty、保存 201/200、409 冲突保留草稿；不含结构编辑/E2E | REV-01 本地复审通过 |
| **C1-B-D-C-F-REV-01** | 保存中编辑锁 | 保存请求期间禁止 draft / 版本 / 刷新 / 返回 / 退出变更，避免成功后静默丢弃新输入；不含结构编辑/E2E | 本地复审通过：18 条纯单测，web 731 / 全量 1917 |
| **C1-B-D-C-G** | Story Bible 结构编辑草稿模型 | 新增 / 删除 / 同级移动 / 改父 / nodeType / metadata 的纯草稿操作、树校验、dirty 与 request 接线；不含页面/E2E | 本地复审通过：28 条纯单测，web 759 / 全量 1945 |
| **C1-B-D-C-H-A** | nodeType 与 metadata 编辑 UI | 当前版本每节点类型选择与 metadata JSON 编辑，复用 G 校验和 F 保存锁；不含增删 / 移动 / 改父 / E2E | REV-02 本地复审通过 |
| **C1-B-D-C-H-A-REV-01** | metadata dirty 与 Map 安全 | 非法 metadata 文本参与取消 / 离页 dirty；metadata 文本 map 原型安全并对缺项报错 | 复审不通过，已由 REV-02 补齐保存门禁 |
| **C1-B-D-C-H-A-REV-02** | metadata 错误保存门禁 | 提交准入独立判断 dirty、保存锁与 metadata 错误；非法文本保持禁用保存 | 本地复审通过：4 条准入测试，web 786 / 全量 1972 |
| **C1-B-D-C-H-B-A** | 新增 / 删除节点 UI | 当前版本新增节点表单、叶节点删除与 G helper 接线；草稿与 metadata Map 原子同步；不含移动 / 改父 / E2E | REV-01 本地复审通过 |
| **C1-B-D-C-H-B-A-REV-01** | 新增表单离页保护 | 新增表单未提交输入参与取消和 beforeunload，但不启用保存按钮 | 本地复审通过：7 条表单测试，web 807 / 全量 1993 |
| **C1-B-D-C-H-B-B-A** | 同级前移 / 后移 UI | 编辑态上移 / 下移按钮、边界禁用与 G move 接线；不改父 / 不拖拽 | 本地复审通过：9 条新增测试（57 条），web 816 / 全量 2002 |
| **C1-B-D-C-H-B-B-B** | 改父 UI | 编辑态父节点选择、G reparent 环 / 后代 / ordinal 校验；不含拖拽 / E2E | 本地复审通过：11 条新增测试（68 条），web 827 / 全量 2013 |
| **C1-B-D-C-H-B-B-C-A** | 同级拖拽重排 | 编辑态拖拽把手、同 parent 组 drop 与 G move 接线；不含跨父拖拽 / E2E | 本地复审通过：11 条新增测试（79 条），web 838 / 全量 2024 |
| **C1-B-D-C-H-C-A** | Story Bible 结构编辑 E2E | 新增、删除、移动、改父、拖拽、metadata、取消保护与保存闭环；不含跨父拖拽 | REV-01 本地复审通过；14 条结构 E2E |
| **C1-B-D-C-H-C-A-REV-01** | 结构持久化 E2E | 新增 v3 结构变更保存到 v4 并重读；严格断言 leave-dirty dialog | 本地复审通过：14 条 / 七段总 E2E 241 |
| **C1-B-D-D-A** | Work 绑定与 Story Bible 投影编排 | 串联现有 bind + project 服务、幂等 DTO 与失败重试；不含 HTTP/UI | 本地复审通过：14 条真实 PostgreSQL |
| **C1-B-D-D-B** | 绑定与初始化 HTTP API | 作者会话下 POST bind-work，调用 D-D-A 编排并映射 201/200/400/401/403/404/409 | 本地复审通过：14 条 route handler；web 852 / 全量 2052 |
| **C1-B-D-D-C** | 绑定初始化客户端 | 严格请求 / 6 字段响应 parser、稳定错误码与信号取消；不含 UI / E2E | 本地复审通过：16 条 client 测试，web 868 / 全量 2068 |
| **C1-B-D-D-D-A** | 绑定状态只读 API | 按 run 读取当前作者绑定，6 字段白名单、统一 404；不含 client / UI / E2E | 本地复审通过：10 条 route handler 测试，web 878 / 全量 2078 |
| **C1-B-D-D-D-B** | 绑定状态客户端 | 严格 6 字段 parser、稳定 404 与可选 signal；不含 UI / E2E | 本地复审通过：14 条 client 测试，web 892 / 全量 2092 |
| **C1-B-D-D-D-C** | Work 绑定初始化 UI | run 页绑定状态、Work 选择与一次初始化入口，连接 Story Bible；不含新 E2E | REV-01 本地复审通过；15 条 UI / 静态测试 |
| **C1-B-D-D-D-C-REV-01** | 绑定摘要 artifact 身份 | 已绑定摘要同时展示 chapter outline artifact 短 id 与 revision；补 helper / 页面断言 | 本地复审通过：web 907 / 全量 2107 |
| **C1-B-D-D-D-D** | Work 绑定初始化 E2E | 未绑定初始化、已绑定摘要、404 / 错误态、双击与移动端；不改业务 | 本地复审通过：10 条 `@binding`，八段 E2E 251 |
| **C1-C** | 正文生产闭环 | Composer、Writer、Reviser；复用 Reviewer / Summarizer / FactExtractor；确认章节大纲驱动正文，支持采纳/退回修改/定稿 | C1-C 本地复审通过：完整 C1 写作链已接入现有章节工作台 |
| **C1-C-A** | Composer Agent 契约与确定性 Mock | 严格输入白名单与 chapterNo 唯一命中、Story Bible 角色 / 地点约束、foreshadowing 覆盖、targetWords 不变与确定性 Mock；不含 DB/Runtime/API/UI | REV-01 本地复审通过；30 条测试 |
| **C1-C-A-REV-01** | Composer 主动内容绕过 | 复用 Story Bible 主动内容 helper，覆盖 slash 属性、HTML 注释与 javascript 伪协议；补回归测试 | 本地复审通过：workflow 912 / 全量 2137 |
| **C1-C-B** | Story Bible 可读地点标题 | 新投影 location title/body 使用真实地点文本，解除 Composer 地点退化为「地点 N」；不改既有节点 | 本地复审通过：workflow 916 / 全量 2141 |
| **C1-C-C** | Composer DB 输入装配与纯调用 | 从 completed bound run / 当前 approved 链 / Story Bible / 前章摘要装配并调用 Composer；不持久化合同 | 本地复审通过：17 条真实 PostgreSQL；workflow 933 / 全量 2158 |
| **C1-C-D** | Composer 合同持久化 | 复用现有 `freezeChapterContract`，Provider 返回后重新校验 fence / approved 引用，只写合同、章节状态与审计；不生成正文 | REV-01 本地复审通过：workflow 952 / 全量 2177 |
| **C1-C-D-REV-01** | 精确复核七类 source refs | 内部保存 Composer 初次装配的七组 artifact / revision，Provider 后逐组比较；保持公开 DTO 与落库语义不变 | 本地复审通过：19 条真实 PostgreSQL |
| **C1-C-E** | Writer DB 输入装配与纯调用 | 读取 frozen contract / Story Bible / 前章摘要，复用 Writer Agent 生成并校验正文；不持久化候选、不接 Runtime/API/UI | REV-01 本地复审通过：workflow 974 / 全量 2199 |
| **C1-C-E-REV-01** | Writer fence 与人物白名单 | 只读校验 task processing / locked_by / 取消标记；合同点名人物必须全部命中，空合同才可回落 | 本地复审通过：22 条真实 PostgreSQL |
| **C1-C-F** | Writer 候选持久化与 Reviewer 入队 | Provider 返回后写锁重验 fence / refs / 人物；复用 candidate 持久化，章节 in_review、审计与 review task 同事务 | 本地复审通过：16 条真实 PostgreSQL；workflow 990 / 全量 2215 |
| **C1-C-G** | C1 chapter.draft 路由 | 已绑定 Work 走 C1 contract + writer candidate；未绑定保留 A1 legacy；C1 失败不得悄悄回退 | 首次复审不通过：C1 调用未记 `llm_call_logs`；task_contexts 仍是 legacy 来源 |
| **C1-C-G-REV-01** | C1 Worker 计量与上下文追溯 | 每次 Composer / Writer 实际调用安全计量；C1 task_contexts 反映 StoryBible / outline / refs / 摘要，legacy 保持不变 | 首次复审不通过；task_contexts 已通过，计量由 REV-02 修复 |
| **C1-C-G-REV-02** | Agent 校验边界计量 | 以完整 AgentRunner + 业务 accepted 校验为计量边界；Schema / 语义 / 正文校验失败写 failure，保留 callMetadata | 本地复审通过：30 条 C1 tests |
| **C1-C-H** | 绑定作品章节写作 E2E | 现有章节工作台触发绑定 Work 的 C1 合同 / Writer / candidate / Reviewer 链路，并回归未绑定 legacy | 本地复审通过：10 条 `@c1-writing`；九段 E2E 261 |
| **C1-D** | 连续性与故事记忆 | Continuity、设定审查、文风审查、伏笔、Librarian 受控写回、故事一致性投影；作者确认事实后的资料更新 | 已拆分；C1-D-A / B / C / D-A 均经 REV 本地复审通过，下一步 C1-D-D-B |
| **C1-D-A** | Story Memory 只读快照 | 统一读取 Story Bible 当前版本、current summaries、accepted current-version facts 与 source revisions；稳定排序、显式截断、零写入 | 首次复审不通过：accepted fact 被摘要存在性错误过滤 |
| **C1-D-A-REV-01** | facts / summaries 解耦 | eligible finalized chapters、当前摘要投影、accepted current-version facts 使用独立集合；截断同时反映章节与 facts 上限 | 本地复审通过：19 条真实 PostgreSQL；workflow 1042 / 全量 2268 / 九段 E2E 261 |
| **C1-D-B** | Continuity Agent 契约 | `novel.continuity@1.0.0` 只消费章节候选与安全 Story Memory 投影，输出七类连续性结构问题；严格 Schema / 语义校验 + 确定性 Mock | 首次复审不通过：输入 Schema 校验前先解引用 Story Memory，缺失 / `null` 输入抛 TypeError 而非稳定 `AGENT_INPUT_INVALID` |
| **C1-D-B-REV-01** | 输入校验顺序 | 先让 AgentRunner 完成输入 Schema 校验，再构造语义校验上下文；缺失 / `null` / 畸形嵌套字段统一 `AGENT_INPUT_INVALID` 且 Provider 0 次 | 本地复审通过：25 条纯内存；workflow 1067 / 全量 2293 / 九段 E2E 261 |
| **C1-D-C** | Continuity 候选输入装配 | 从同一 Work / Chapter 的 `candidate` 候选正文与同一 RepeatableRead Story Memory 快照装配 Agent 输入，调用 `runNovelContinuity` 并返回安全结果 | 首次复审不通过：显式 `maxChapters: null` 被当作缺省 50，未返回 `VALIDATION_FAILED` |
| **C1-D-C-REV-01** | `maxChapters` 运行时校验 | 只有 `undefined` 使用默认 50；`null` / 字符串 / `NaN` / `Infinity` / 0 / 负数 / 小数统一 `VALIDATION_FAILED` 且 Provider 0 次 | 本地复审通过：23 条真实 PostgreSQL；workflow 1090 / 全量 2316 / 九段 E2E 261 |
| **C1-D-D-A** | Continuity 审阅持久化结构 | 新增受控 run 与 append-only 连续性问题表，关联 candidate / Story Bible version / source refs digest；不保存正文、prompt、原始响应 | 首次复审不通过：`issue_count` 与实际 issue 行数可不一致，实测声明 1 条却可插入 3 条 |
| **C1-D-D-A-REV-01** | issue 数量一致性 | 即时 INSERT guard 阻止插入超过 `issue_count`；deferred constraint trigger 在事务提交时要求 succeeded+passed=false 的实际问题数严格等于 issue_count | 本地复审通过：28 条真实 PostgreSQL；workflow 1118 / 全量 2344 / 九段 E2E 261 |
| **C1-D-D-B** | Continuity 成功结果持久化 | 复用 Continuity 只读装配 + Agent，一条事务原子写入 succeeded run 与完整 issue 明细；同输入幂等；失败零写入 | 待执行：不引入 running / failed 生命周期 / Worker / API / UI |
| **C1-E** | 高级可选能力 | 多稿 Writer、质量裁定、文风 Skill 包、跨卷伏笔视图、批量记忆维护；按真实痛点启用 | 可选，待 C1-D |
| **A3** | 检索与图谱（可选） | 设定检索、RAG、关系图；按个人版实际痛点决定是否引入 | 待评估 |
| **M2-B4** | 资源余额流水 | 表、API、UI、E2E | **暂停**（不删除） |
| **多人/运营** | 多作者、管理员运营、配额 | 既有账号体系扩展 | **后置** |

---

## 4. A1-1 的边界

**做了**：

- `chapters / generation_tasks / task_contexts / llm_call_logs` 四张表与约束；
- 任务状态机、`FOR UPDATE SKIP LOCKED` 领取、租约/心跳/回收/重试/取消/幂等；
- `ModelProvider` 统一接口、`MockProvider`、`OpenAICompatibleProvider`；
- `AgentDefinition` 与严格输入/输出 Schema 校验、确定性测试 Agent；
- 工作流 Kernel（固定步骤、检查点、错误分类、取消检查）；
- 服务层作者边界（作者 id 只来自会话；管理员无普通任务入口）。

**没做（明确不在本轮）**：

- Planner / Writer 业务 Agent 与任何正文生成；
- `chapter_contracts / chapter_candidates / chapter_versions`；
- 生成 API 与章节 UI；
- Reviewer / Continuity / Fact Agent；
- RAG、向量库、Neo4j；
- 资源流水（M2-B4，暂停）；
- 任何多人账号功能；
- `apps/worker` 常驻循环（A1-3C 才启用；A1-1/A1-3B 只创建任务，由测试内的 `WorkerRunner` 执行）。

> A1-3C 已把 `apps/worker` 接入常驻循环；本节保留 A1-1 当时的历史边界。

---

## 5. 阶段门槛（通用）

每个阶段合入前必须满足：

- `format:check` / `lint` / `typecheck` / `build:apps` 全通过；
- 新 migration 在**全新空库**成功，既有迁移不修改；
- 既有测试数量不减少，新增能力有独立测试；
- E2E 全通过（涉及 UI 的阶段）；
- 干净克隆可构建、可跑测试；
- `git diff --check` 无输出，工作区干净，本地提交、不推送。

---

## 6. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-04 | 建立本路线；个人可用版优先；M2-B4 暂停；A1-1 启动 |
| 2026-11-04 | A1-1-REV-01 复审通过；A1-2 单章候选流水线完成（无 HTTP API/UI，采纳与版本留给 A1-3） |
| 2026-11-04 | A1-2-REV-01 复审通过；A1-3A 候选采纳与正式版本完成（数据库 + 服务层，无 API/UI） |
| 2026-11-04 | A1-3A 复审通过；A1-3B 章节 / 生成任务 / 候选 / 采纳 HTTP API 完成（无 UI） |
| 2026-11-04 | A1-3B-REV-02 复审通过；A1-3C Worker 常驻循环、provider/model 预检与后端端到端闭环完成（无 UI） |
| 2026-11-04 | A1-3C-REV-01：循环状态机与健康检查（starting/ready/retrying/stopping/failed）、瞬态/永久错误分类、空库仅 P2021 重试、P2022/未知错误退出 1 |
| 2026-11-04 | A1-3C-REV-01 复审通过；A1-4A 章节工作台完成（生成 / 轮询 / 候选采纳 / 正式阅读），A1-4 拆分为 A1-4A / A1-4B |
| 2026-11-04 | A1-4A-REV-01：取消成功后作废 requestId（即使仍是 processing）、目标字数默认值收敛到 2500..4000、终态步骤改「最后步骤：…」 |
| 2026-11-04 | A1-4A-REV-02：顶部提示改为按任务状态推导（等待 / 完成 / 已取消 / 已请求取消；失败不出绿条），采纳提示覆盖生成提示 |
| 2026-11-04 | A1-4A-CI-FIX-01/02：Docker 启动顺序（先 postgres → 宿主串迁移 → 起四服务）落到 CI 与 `verify-local.sh`，并加无 Docker 的顺序守卫 |
| 2026-11-04 | A1-4A-CI-FIX-02B：Playwright 步骤显式注入宿主机 `DATABASE_URL`（127.0.0.1 + 本次 run 的 E2E 库），守卫新增 4 组夹具 |
| 2026-11-05 | A1-4B-A：人工章节版本保存（服务 + API），baseVersionId 乐观并发、finalized 回 in_review、审计 chapter.version_created |
| 2026-11-05 | A1-4B-B：章节工作台 Markdown 人工编辑器（`Ctrl+S`、dirty 取消确认、冲突重新载入、首版手写），A1-4B-C 承接 diff / 恢复 |
| 2026-11-05 | A1-4B-B-REV-01：应用内离开保护（返回 / 后退 / 退出登录先确认，保留 `beforeunload`）与冲突「载入最新版本」二次确认 |
| 2026-11-05 | A1-4B-B-REV-02：后退哨兵生命周期（dirty 归零即释放、确认离开先消费哨兵再导航），补齐撤销 / 冲突重载 / 退出登录 / 后退确认的 E2E |
| 2026-11-05 | A1-4B-C 拆分为 C-A（diff 服务 + 只读 API，本轮完成）与 C-B（diff UI / 历史恢复 / 定稿） |
| 2026-11-05 | A1-4B-C-B：版本对比 UI（按需展开、双选择器、行级标签、移动端）与历史版本恢复（`CHAPTER_VERSION_ALREADY_LATEST`、审计 `chapter.version_restored`）；定稿流程独立为 C-C，仍未实现 |
| 2026-11-05 | A1-4B-C-B-REV-01：diff 请求身份改为单调序号（选择器组合无法区分相同组合的旧请求），收起 / 切换 / 展开均使在途请求失效，旧请求不得写结果 / 错误 / loading |
| 2026-11-05 | A1-4B-C-C：章节定稿（只锁当前最新版本、同版本幂等、审计 chapter.finalized）；定稿后生成 / 采纳 / 恢复关闭，人工保存 revision 回到待定稿；不新增 final_version_id / migration |
| 2026-11-05 | A1-4B-C-C-REV-01：定稿入口增加编辑器 / 版本读取 / 恢复 / 保存 / 提交中的前置条件（编辑器打开时改提示），requestFinalize 同步防御；不改服务与 API |
| 2026-11-05 | A2-A：连续性事实候选（六类事实契约、`continuity.extractor@1.0.0`、`extractChapterFacts`、`chapter_fact_runs` / `chapter_fact_candidates`）；只产生候选，不写回任何实体 |
| 2026-11-05 | A2-A-REV-01：提交阶段二次校验（版本 / 定稿 / run 归属）、候选与 run 复合外键、running 租约 CAS 接管、重试元数据以本次实际 provider / model 为准、上下文按类型截断；同一未推送迁移内升级，不新增迁移 |
| 2026-11-05 | A2-A-REV-02：attempt fencing（`attempt_token` 每次重试轮换）；commit 成功写入与 `markRunFailed` 都以 token 做 CAS，旧 attempt 即使晚返回也不能提交、更不能把新 attempt 标 failed；新增 `CONTINUITY_EXTRACTION_LEASE_LOST` |
| 2026-11-05 | A2-B：连续性事实 API（提取 201/200 幂等、列表 factType 过滤 + 200 条上限 truncated、候选详情、run 状态）；显式 DTO + 只读，不新增 migration、不做 UI / 采纳 / 写回 |
| 2026-11-05 | A2-B-REV-01：`MODEL_PROVIDER=mock` 改用事实专用 Mock（`{"facts": []}`）；Provider 配置错误稳定映射 502 `CONTINUITY_EXTRACTION_FAILED`；列表改为单条 SQL（`COUNT(*) OVER()`），统计与集合同快照 |
| 2026-11-05 | A2-B-CI-FIX-01：`pnpm.overrides` 精确锁定 `caniuse-lite@1.0.30001822`（deploy --legacy 不读 lockfile 会漂移）；REVIEWED_PACKAGES 同步；`caniuse-lite` 加入 deploy 版本守卫并新增 22 项行为测试；全版本 CC-BY-4.0 仍不放行 |
| 2026-11-06 | A2-C-A 通过 CI #24（提交 `1482573`）：Reviewer Agent 契约、语义校验、专用 Mock 与 18 个纯单测进入已验收基线；A2-C-B 进入下一步 |
| 2026-11-06 | A2-C-B（本地，未推送）：独立 `chapter.review` 任务与同事务自动入队、`chapter_review_runs` / `chapter_review_issues`（复合外键 + 结论自洽 CHECK + append-only）、固定三步 `load_review_input → run_reviewer → persist_review_result`、失败隔离与 run 复用、取消/失败终态兜底触发器、终态后禁止追加 issue；新增 24 个 workflow 集成测试，migrations / 表 / 触发器 12 / 22 / 14；仍无检查结果 API / UI |
| 2026-11-06 | A2-D-A（本地，未推送）：`summarizer.chapter@1.0.0` 契约（输入 = 章节标识 + 正式版本追溯标识 + 正文，输出 = 单一 `summary`）、`assertSummarizerInput` / `validateSummarizerOutput`（标题 trim、摘要 1000 字、拒绝 Markdown 结构）、专用 Mock 与 `runChapterSummarizer`；17 个纯单测；无表 / 任务 / API / `priorSummaries` 接线 |
| 2026-11-06 | A2-D-B（本地，未推送）：定稿同事务入队 `chapter.summarize`、`chapter_summaries`（UNIQUE(source_version_id) + 复合外键 + 长度 / 空白 CHECK + append-only）、固定三步 `load_summary_input → summarize_chapter → persist_summary`、提交阶段定稿 / 最新版本二次校验、同版本 skip 与任务重试复用；新增 20 个 workflow 集成测试与 1 个定稿 API 用例，migrations / 表 / 触发器 13 / 23 / 15；仍无摘要读取 API / UI，`priorSummaries` 未接线 |
| 2026-11-06 | A2-D-B-REV-01（本地，未推送）：finalize 对 summary spec 做 best-effort 解析，`MODEL_NOT_CONFIGURED` 时只跳过摘要任务、定稿照常成功；确定性内部任务改按 requestId + taskType + chapterId + inputSnapshot 判等，配置漂移复用既有 task 且不覆盖 provider / model，可执行性仍由 Worker 预检决定；新增 5 个定稿 API 用例与 2 个 workflow 用例，全量单测 956 |
| 2026-11-06 | A2-D-C（本地，未推送）：Reviewer `priorSummaries` 接线 — 一条 SQL 选出「同作品 + 前序 chapterNo + 前章 finalized + 摘要对应该章当前最新正式版本」的最近 20 章并按升序放入输入；当前章 / 未来章 / 跨作品 / revision 旧摘要均排除，无摘要时为 []；`task_contexts` 只记 summary id 与前章号；新增 12 个 workflow 用例，全量单测 968 |
| 2026-11-06 | A2-C-D（本地，未推送）：`GET /works/:id/chapters/:chapterId/candidates/:candidateId/review` 只读接口（`getChapterReviewForAuthor`）— 任务按 work + chapter + `taskType='chapter.review'` + `review:<candidateId>` + 快照 candidateId 五重定位，run / issues 在 RepeatableRead 同快照读取；只回显白名单错误码与三步名，不返回正文 / prompt / provider / model / inputSnapshot / 租约；跨作品 / 错章节 / 错候选 / 无任务统一 404 `REVIEW_NOT_FOUND`，未登录 401、管理员 403；前端 `fetchChapterReview` 严格解析；新增 17 个只读 API 用例与 9 个解析用例，全量单测 994，E2E 118；仍无 Reviewer UI |
| 2026-11-06 | A2-C-E（本地，未推送）：章节工作台候选面板新增只读审阅面板 — 选中候选立即读取 `GET /candidates/:id/review`，`queued / processing / running` 按 1s → 2s → 5s 轮询、终态停止；状态文案覆盖等待 / 三步 / 通过 / 有问题（高·中·低统计）/ 失败 / 取消 / 异常 / `REVIEW_NOT_FOUND` 信息态；问题按 ordinal 展示 severity 与 type 中文标签，evidence 与 suggestion 纯文本渲染（无 `dangerouslySetInnerHTML`）；high severity 不禁用采纳，只提供读取失败的"重新读取"；审阅请求以单调序号隔离旧响应；新增 17 个纯函数用例与 9 个浏览器 E2E，全量单测 1011、E2E 127 |
| 2026-11-06 | A2-D-D（本地，未推送）：`GET /works/:id/chapters/:chapterId/versions/:versionId/summary` 只读接口（`getChapterVersionSummaryForAuthor`）— 摘要按 `sourceVersionId + chapterId + workId` 三条定位并 JOIN 版本号，历史版本读到自己的摘要；只回显 8 个字段（无正文 / task / provider / prompt）；版本不存在、无摘要、跨作品 / 跨章节 / 随机 id 统一 404 `SUMMARY_NOT_FOUND`，未登录 401、管理员 403；前端 `fetchChapterVersionSummary` 严格解析；新增 7 个 API 用例与 8 个解析用例，全量单测 1026、E2E 127；仍无摘要 UI |
| 2026-11-06 | A2-D-E（本地，未推送）：章节工作台的正式版本区新增只读摘要卡片 — 选中版本后按 `versionId` 读取摘要（单调序号 + abort 隔离旧请求、不轮询）；成功显示版本号 / 生成时间 / pre-wrap 纯文本摘要，`SUMMARY_NOT_FOUND` 给"该版本暂无摘要"信息态（含三种成因说明），5xx / 解析失败给局部「重新读取」；摘要读取失败不关闭编辑器、不清空草稿、不影响 diff / 恢复 / 定稿；新增 11 个纯函数用例与 9 个浏览器 E2E，全量单测 1037、E2E 136 |
| 2026-11-06 | A2-E（本地，未推送）：章节工作台新增事实审阅区 — ①提取入口受「章节 finalized + 选中当前最新正式版本 + 空闲」三重门禁，未定稿 / 历史版本只给原因说明；调用 `POST /facts/extract`，`created=true` 提示「已提取 N 条候选」、`false` 提示「已读取既有结果」，成功后按当前筛选重读列表且不自动采纳；错误码（IN_PROGRESS / LEASE_LOST / NOT_FINALIZED / SOURCE_VERSION_STALE / FACTS_INVALID / EXTRACTION_FAILED）各自映射稳定中文。②「全部 + 六类」筛选只在服务端做（`?factType=`），请求身份用单调序号而非 filter 值，旧响应静默；展示 total，`truncated=true` 必须提示「仅显示最近 200 条」；空态区分「还没有事实候选」与「当前筛选下没有候选」。③候选卡片只显示中文类型、版本号、创建时间、summary / reason（pre-wrap 纯文本）与简短 id / 安全名称，不显示正文 / prompt / provider / attemptToken；无接受 / 拒绝 / 批量 / 写回入口。新增 24 个纯函数用例与 12 个浏览器 E2E，全量单测 1061、E2E 148；无 migration |
| 2026-11-06 | A2-F-A（本地，未推送）：事实候选决策记录与 API — 新迁移 `chapter_fact_decisions`（`UNIQUE(candidate_id)`、`(candidate_id, source_version_id, chapter_id, work_id)` 复合候选外键 + 章节 / 版本复合外键、decision 白名单 CHECK、append-only 触发器；为复合外键给 candidates 增加身份唯一键），migrations / 表 / 触发器 14 / 24 / 16；`POST /works/:id/chapters/:chapterId/facts/:candidateId/decision` 只接受 `{decision}`，首次 201、同决定 200 `deduplicated=true`、不同决定 409 `CONTINUITY_FACT_ALREADY_DECIDED`、非定稿或旧版本 409 `CONTINUITY_FACT_DECISION_STALE`；`runWorkWrite` 内重查归属 / 成功 run / 定稿与最新版本，同事务写审计 `continuity.fact_decided`（detail 仅 ids 与 decision）；**不写回任何实体或物品事件**，无 UI / 批量 / 改判。新增 19 个服务集成用例与 14 个 API 用例，全量单测 1094、E2E 148 |
| 2026-11-06 | A2-F-B（本地，未推送）：事实列表与候选详情回显 `decision: { value, decidedAt } | null` — 列表用**单条 SQL LEFT JOIN**（`candidate_id + work_id + chapter_id` 三重归属条件）带出决定，`total` / `truncated` / 排序语义不变；详情按三条件读取；`value` 只接受 accepted / rejected，异常值或缺 `decidedAt` 一律按"未决定"处理；不返回 decidedBy / payload 副本；只读、无 migration、无新写接口；新增 11 个读取集成用例（含「1 次 `$queryRaw`、0 次决定代理访问」的 N+1 守卫）与 3 个 HTTP 回显用例，全量单测 1108、E2E 148 |
| 2026-11-06 | A2-F-C（本地，未推送）：事实候选决策 UI — ①未决定候选显示接受 / 拒绝按钮，门禁四件套：章节 `finalized`、`candidate.sourceVersionId === 当前最新正式版本 id`、`candidate.decision === null`、该候选没有在提交；章节未定稿给面板级说明「章节定稿后才能对事实候选做出决定。」，旧版本候选给候选级说明「仅当前最新定稿版本可做决定。」②已决候选显示「已接受」（成功色）/「已拒绝」（中性色）徽章 + 决定时间，隐藏接受 / 拒绝按钮，并声明「决定已记录；当前不会自动修改人物、物品、势力、关系或境界。」③成功（含同决定幂等 200 `deduplicated=true`）只更新该候选的 decision，不重载列表；冲突（`CONTINUITY_FACT_ALREADY_DECIDED`）/ 过期（`CONTINUITY_FACT_DECISION_STALE`）/ 网络错误各有稳定中文且只影响当前候选，不清空列表、不覆盖提取提示④每条候选独立 in-flight（用 ref 判定），双击与同时点两个按钮只发一个请求；事实列表有版本身份，切筛选后到达的旧响应完全静默；**没有**批量 / 撤销 / 改判 / 写回入口。新增 20 个纯函数用例与 10 个浏览器 E2E，全量单测 1128、E2E 158；无 migration |
| 2026-11-06 | A2-F-C-REV-01（本地，未推送）：移除 A2-F-C（`59bf06f`）顺带新增的越界 E2E 口令重置脚本 — 删除 `packages/auth/scripts/` 下的该文件、**不新增替代脚本**、不改事实决策 UI、不改 A2-E 的「无采纳 / 写回 / 批量入口」测试；本地 E2E 口令轮换仍由既有流程（`admin-flow` / `item-events-flow` + gitignore 内的 `.e2e-author.json`）处理，单文件重跑以干净库为前提。新增决策 D-035：凭据处理不进入仓库工具。无代码 / 测试 / migration 变化（单测 1128、E2E 158 不变） |
| 2026-11-06 | CI #25 绿色（提交 `07cb346`）：A2 Agent 功能链完成验收 — Reviewer 契约/执行/API/UI、Summarizer 契约/定稿任务/摘要/前章摘要/API/UI、事实提取/审阅/决策记录/回显/决策 UI；全量单测 1128、E2E 158、migrations / 表 / 触发器 14 / 24 / 16 |
| 2026-11-06 | 产品方向调整：固定 N1 八步向导方案废弃；改为 C1 单 Coordinator Agent 创作运行时（C1-A Runtime、C1-B 故事规划工具、C1-C 章节/记忆工具、C1-D 创作界面）；事实写回与高级审阅门禁后移 |
| 2026-11-06 | C1 方案 v2：把完整 Agent 能力地图纳入规划；Coordinator 仍是唯一语义调度者，其他能力明确区分 LLM Agent、确定性服务和混合服务；阶段调整为 C1-A Runtime + 动态问答壳、C1-B 故事规划与确认、C1-C 正文生产、C1-D 连续性与记忆、C1-E 高级可选能力。每阶段都交付最小 UI 纵向切片 |
| 2026-11-06 | C1 方案 v2.1：显式补齐工作流控制层 — Coordinator 动态语义路由 + 每个 tool 的固定 guard/execute/validate/commit 工作流 + PostgreSQL 事务/租约层；明确 run、候选、正文修订、记忆写回状态机，以及 Agent 判定与工作流放行/回退的职责边界 |
| 2026-11-07 | C1-A 本地完成（未推送）：`novel.coordinator@1.0.0`（只允许 `ask_user` / `finish`，不产生 `waiting_approval`）、`NOVEL_TOOL_WORKFLOWS`、`novel_runs` / `novel_run_steps` / `novel_agent_calls`（CHECK + 触发器 + append-only）、Worker 独立 novel 轮询与健康合并、4 个 API、`/novel-runs/[runId]` 动态问答页；migrations / 表 / 触发器 15 / 26 / 19；全量单测 1170、E2E 159；下一步 C1-B 故事规划与确认 |
| 2026-11-07 | C1-A 首次复审不通过：发现模型硬超时与 lease abort 混用导致误报 lease-lost / 可能重复调用、实际调用日志在取消或租约丢失时缺失、Mock 回显作者原文触发安全校验、隐藏页在途响应会继续轮询、`ask_user.options` 契约不一致、run 与问题分两次读取。新增 `C1-A-REV-01` 修复卡，C1-B 暂缓 |
| 2026-11-07 | C1-A-REV-01 代码修复完成（`a40a0dd`，本地）：超时/租约分离、即时调用遥测、Mock 脱敏、隐藏页轮询、options 0..6、读取同快照；全量单测 1179、E2E 160。复审仍未通过：Schema-invalid / invalid-JSON 调用 usage 可能丢失、lease fence 仍用应用时钟、docs/07/09 未收尾。新增 `C1-A-REV-02`，C1-B 继续暂缓 |
| 2026-11-07 | C1-A-REV-02 代码修复完成（本地）：Schema / invalid-JSON 失败调用保留已发生的 usage，Runtime 不再固定记 0；lease fence 与 `commitSuccess` / `commitFailure` / `failWithoutStep` 的条件 UPDATE 改由 PostgreSQL `clock_timestamp()` 判断；docs/07、docs/08、docs/09 同步；新增 10 个 workflow 用例，全量单测 1189、E2E 160，migrations / 表 / 触发器保持 15 / 26 / 19；等待复审 |
| 2026-11-07 | C1-A-REV-02 本地复审通过：代码、全量单测 1189、E2E 160、静态检查和构建均通过；仍未推送 / 未过远端 CI。C1-B 拆分为 C1-B-A1（artifact / Concept Agent）、C1-B-A2（Coordinator / API）、C1-B-A3（Concept UI）、C1-B-B（世界/人物/剧情）、C1-B-C（三级大纲）、C1-B-D（编辑与 Work 绑定） |
| 2026-11-07 | C1-B-A1 本地完成（未推送 / 待复审）：`novel_artifacts` / `novel_artifact_revisions` / `novel_artifact_decisions`（复合外键 + CHECK + append-only + 延迟一致性触发器）、`novel.concept@1.0.0` 严格 Schema 与语义校验、确定性 Mock、`createConceptCandidate` / `requestConceptApproval` / `decideConceptArtifact` / `readConceptArtifact`（run + artifact 双锁、双 fence、内容哈希幂等、`call_kind='tool'` 脱敏遥测）；`novel_runs` 状态机扩展 `waiting_approval`；不接 Coordinator / HTTP API / UI / Work；migrations / 表 / 触发器 16 / 29 / 25，全量单测 1227、E2E 160；下一步 C1-B-A2 |
| 2026-11-07 | C1-B-A1 首次复审不通过：数据库只检查当前 revision 是否存在 decision，未比较 decision 值，也允许 decision 插入后不更新 artifact 就提交；真实 PostgreSQL 已复现 `approved + rejected decision` 被接受。新增 C1-B-A1-REV-01，要求原地修改未推送 migration 并补 deferred 最终一致性触发器，C1-B-A2 暂缓 |
| 2026-11-07 | C1-B-A1-REV-01 修复完成（本地，未推送）：同一份未推送 migration 内让 `novel_artifacts_guard` 比较 decision 值，并新增 `novel_artifact_decision_consistency` 延迟约束触发器（decision AFTER INSERT + artifact AFTER INSERT/UPDATE）；workflow 457、全量 1230，空库 16 migrations / 29 表 / 27 触发器；等待复审后再进入 C1-B-A2 |
| 2026-11-07 | C1-B-A1-REV-01 本地复审通过：真实 PostgreSQL 正反一致性测试、全量单测 1230、E2E 160、静态检查与构建均通过；仍未推送 / 未过远端 CI。下一步 C1-B-A2（Coordinator / ToolWorkflow / API，不含 UI），之后 C1-B-A3 做 Concept UI/E2E |
| 2026-11-07 | C1-B-A2 本地完成（未推送 / 未过远端 CI）：Coordinator 1.1 四 action / 四工具严格配对、数据库动态 allowedTools、`concept.generate` / `artifact.request_approval` ToolWorkflow、模型调用外置 + 单步事务 fence、GET concept 与 decision API（201/200/409/404/401/403/Origin）、Mock 按 system prompt 分派；全量单测 1246、E2E 160、空库 16 migrations / 29 表 / 27 触发器 / 86 CHECK；两次灵敏度（allowedTools 门禁、decision version fence）均被测试捕获。下一步 C1-B-A3 Concept 候选 UI/E2E |
| 2026-11-07 | C1-B-A2 本地复审通过：Coordinator 1.1、动态 allowedTools、事务化 ToolWorkflow、Mock 分派和两个 API 均通过真实 PostgreSQL 与全量测试；全量 1246、E2E 160、静态检查和构建通过。仍未推送 / 未过远端 CI，下一步 C1-B-A3 Concept UI/E2E |
| 2026-11-07 | C1-B-A3 本地完成（未推送 / 待复审）：`NOVEL_COORDINATOR_MODE`（`mock-questions` 默认 / `mock-concept`）、Concept 候选卡与批准 / 退回、409 冲突重读、run + artifact 双单调序号 + abort、可见性暂停、严格 DTO（拒绝未知字段 / revision 不一致）与纯文本渲染；新增 10 条浏览器 E2E（真实闭环 + 404 / 局部重试 / XSS / 可见性 / 迟到响应 / 窄屏）；全量单测 1273、E2E 170、空库 16 migrations / 29 表 / 27 触发器 / 86 CHECK；两次灵敏度（按钮门禁、revision 一致性）均被捕获。下一步 C1-B-B |
| 2026-11-07 | C1-B-A3 本地复审通过：Worker `mock-concept` 配置、严格候选 DTO、批准 / 退回 UI、冲突重读、请求隔离、纯文本安全与 10 条 Concept E2E 均通过；全量 1273、E2E 170、静态检查和构建通过。仍未推送 / 未过远端 CI，下一步 C1-B-B1-A Worldbuilding artifact / Agent |
| 2026-11-07 | C1-B-B1-A 本地完成（未推送 / 待复审）：新增 migration 扩展 `artifact_type = concept \| world` 与 `schema_version = concept@1.0.0 \| world@1.0.0`，revision 增加 approved concept 依赖（自引用复合外键 + 触发器校验同 run / author / approved / current revision）；`novel.world@1.0.0` 严格 Schema / 语义校验、确定性 Mock、`createWorldCandidate` / `requestWorldApproval` / `decideWorldArtifact` / `readWorldArtifact`（依赖门禁、双 fence、内容哈希幂等、旧 Worker 不写 state、`call_kind='tool'` 脱敏遥测）；不接 Coordinator / API / UI / Work；下一步 C1-B-B1-B |
| 2026-11-07 | C1-B-B1-A 本地复审不通过：真实空库可提交 world artifact + `concept@1.0.0` revision，`schema_version` CHECK 未与 artifact type 绑定；其余 1311 单测、静态检查和构建通过。发出 `C1-B-B1-A-REV-01`：原地扩 revision guard，要求 concept / world 各自匹配唯一 schema，并补正反数据库用例；通过后再进入 B1-B |
| 2026-11-07 | C1-B-B1-A-REV-01 本地完成（未推送 / 待复审）：同一份未推送 migration 内让 revision guard 强制 `artifact_type ↔ schema_version` 一一对应（concept→`concept@1.0.0`、world→`world@1.0.0`），不放宽任何既有约束；新增 world+concept Schema、concept+world Schema 两条回滚用例与一条正确配对用例；全量单测 **1314**（workflow 508）、空库 **17 migrations / 29 表 / 27 触发器 / 87 CHECK**、E2E 回归；三次灵敏度（整体删除交叉检查后两条错误配对用例失败，另两次分侧删除各只令对应用例失败）已捕获 |
| 2026-11-07 | C1-B-B1-A-REV-01 本地复审通过：全新空库 17 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK；workflow 508、全量 1314、format / lint / typecheck / build 与 whitespace check 均通过。Worldbuilding 后续拆为 B1-B1（Coordinator + 通用审批 + API）与 B1-B2（UI + E2E），先发 B1-B1 |
| 2026-11-07 | C1-B-B1-B1 本地完成（未推送 / 待复审）：Coordinator 1.2（`call_tool → concept.generate \| world.generate`）、Runtime 从数据库实时推导 concept / world 双候选 allowedTools、`world.generate` ToolWorkflow（事务外模型调用 + 单步事务 fence）、通用 `artifact.request_approval` / decision 按数据库类型路由、`GET artifacts/world` 与 `mock-world`；workflow 529、web 496、全量 1343；空库 17 migrations / 29 表 / 27 触发器 / 87 CHECK；E2E 170 回归；两次灵敏度已验证（allowedTools 门禁与通用 decision 类型来源）；下一步 C1-B-B1-B2 World UI + E2E |
| 2026-11-08 | C1-B-B1-B1 首次复审不通过：生产 Runtime 1.2、世界生成、通用审批和 API 主链路通过；但 1.1 输出 Schema 使用全局工具枚举，导致 `AgentRunner` 接受 1.1 `call_tool + world.generate`。发出 REV-01，要求冻结 1.1 工具集合并补 Schema 正反用例；B1-B2 暂缓 |
| 2026-11-08 | C1-B-B1-B1-REV-01 本地完成（未推送 / 待复审）：`NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1` 的 tool 枚举改用 `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`（不含 `world.generate`），1.2 继续使用含 World 的新集合；新增 4 条独立边界用例（1.1 枚举、`AgentRunner` 1.1 拒绝 world / 接受 concept、1.2 接受 world）；workflow 533、全量 1347、E2E 170；空库 17 / 29 / 27 / 87 不变；灵敏度（恢复全局枚举）捕获 2 条失败用例 |
| 2026-11-08 | C1-B-B1-B1-REV-01 本地复审通过：1.1 输出 Schema 冻结为旧四工具集合，1.2 独立包含 `world.generate`；`AgentRunner` 正反用例、workflow 533、全量 1347、静态检查与 build 均通过。下一步 C1-B-B1-B2 World 候选 UI + E2E |
| 2026-11-08 | C1-B-B1-B2 本地完成（未推送 / 待复审）：World 严格 DTO / parser / fetch / decision、`novel-world-view` 纯展示策略、`/novel-runs/[runId]` World 卡、run / Concept / World 三路独立序号 + abort、隐藏暂停 / 可见刷新、409 / stale 重读、读取失败局部重试与 12 条 `@world` E2E；全量单测 **1374**（web 523）、三段 E2E **182**；空库 **17 / 29 / 27 / 87** 不变；两次灵敏度（去掉 run 门禁 → 按钮门禁用例失败；移除 World 序号 / abort 及 run / Concept 序号 → 迟到 World 用例失败）已捕获；下一步 C1-B-B2 Character Agent |
| 2026-11-08 | C1-B-B1-B2 本地复审通过：World 严格 DTO、候选卡、三路请求隔离、冲突重读、404 / 局部错误、XSS 与 12 条 `@world` E2E 均成立；全量 1374、E2E 182、空库计数、静态检查与 build 通过。Character 拆为 B2-A（artifact + Agent）、B2-B（Coordinator + API）、B2-C（UI + E2E），先发 B2-A |
| 2026-11-08 | C1-B-B2-A 本地完成（未推送 / 待复审）：`20261108090000_c1b_b2a_characters_artifact` 扩展 artifact type / schema 与 revision guard（characters → approved world 当前 revision，禁止直接依赖 concept）；`novel.characters@1.0.0`、严格输入输出 Schema、语义校验、确定性 Mock；服务层 prepare / commit / approval / decision / read、双 fence、规范 JSON 幂等、脱敏遥测；新增 46 条单测（Agent 25 + Service 21）；空库 **18 / 29 / 27 / 87**；全量单测 **1420**、E2E **182**；两次灵敏度（放宽依赖状态 → 依赖门禁用例失败；移除 approved 终态门禁 → 新 revision 用例失败）已捕获；不接 Coordinator / API / UI / E2E |
| 2026-11-08 | C1-B-B2-A 首次复审不通过：Characters Agent、依赖链、服务主流程与数据库约束通过；但 `readCharactersArtifact` 未按 artifact_type 过滤，真实 PostgreSQL 可把同 run 的 World 内容作为 Characters view 返回，`readConceptArtifact` 有同类问题。发出 REV-01，统一三个 typed reader 的类型隔离与 404 语义；B2-B 暂缓 |
| 2026-11-08 | C1-B-B2-A-REV-01 本地完成（未推送 / 待复审）：三个 read-by-id 在数据库条件中限定期望 `artifact_type`，并校验 revision 的 `schema_version` / `source_agent`；同 run 异类型 / 随机 / 跨 run / 跨作者 id 统一 `NOVEL_ARTIFACT_NOT_FOUND`，by-run reader 过滤不变；新增 9 条类型隔离用例（concept 2 + world 3 + characters 4）；workflow 588、全量 1429；空库 **18 / 29 / 27 / 87** 不变；三轮灵敏度（分别移除 concept / world / characters 的隔离）均捕获目标失败 |
| 2026-11-08 | C1-B-B2-A-REV-01 本地复审通过：Concept / World / Characters read-by-id 均限定 artifact_type，并校验 revision schema / source agent；异类型、随机、跨 run / author id 统一 404；workflow 588、全量 1429、空库 18 / 29 / 27 / 87、静态检查与 build 通过。下一步 B2-B Characters Coordinator 与 API |
| 2026-11-08 | C1-B-B2-B 本地完成（未推送 / 待复审）：Coordinator 1.3 加入 `characters.generate`，1.0 / 1.1 / 1.2 输入 / 输出工具集合与配对冻结；Runtime 按 concept → world → characters 三链计算 allowedTools，world 未 approved 时拒绝人物生成；新增 characters ToolWorkflow、通用审批 / decision 路由扩展、组合 Mock `characters` 模式与 `mock-characters` 配置、GET characters API 与严格 web DTO（不含 UI）；workflow 601、web 538、全量 1457、E2E 182；空库 18 / 29 / 27 / 87 不变；两项灵敏度均捕获目标失败 |
| 2026-11-08 | C1-B-B2-B 本地复审通过：1.2 工具契约冻结，1.3 三阶段 allowedTools、Characters ToolWorkflow、通用审批、GET API、Mock 与严格 DTO 均通过；workflow 601、web 538、全量 1457、E2E 182、空库计数、静态检查与 build 通过。下一步 C1-B-B2-C Characters UI + E2E |
| 2026-11-08 | C1-B-B2-C 本地完成（未推送 / 待复审）：Characters decision client（三字段请求体、严格响应 / 409 保留）、`novel-characters-view` 状态 / role / 版本 / 双门禁 / 冲突策略、`/novel-runs/[runId]` Characters 卡（World approved 才请求，四状态 + 404 / 局部重试与 2..12 角色卡）、run / Concept / World / Characters 四路序号 + abort 与 approved World `artifactId + revisionNo` 依赖校验、XSS 纯文本与 14 条 `@characters` E2E、四段编排（`mock-questions` / `mock-concept` / `mock-world` / `mock-characters`）；web 559、workflow 601、全量 1478、四段 E2E 196；空库 18 / 29 / 27 / 87 不变；两项灵敏度均捕获目标失败 |
| 2026-11-08 | C1-B-B2-C 本地复审通过：Characters decision client、角色卡与关系解析、World approved 门禁、四路请求隔离、409 重读、XSS 与 14 条 `@characters` E2E 均成立；全量 1478、四段 E2E 196、空库计数、静态检查与 build 通过。Plot 拆为 B3-A（artifact + Agent）、B3-B（Coordinator + API）、B3-C（UI + E2E），先发 B3-A |
| 2026-11-08 | C1-B-B3-A 本地复审通过：plot artifact / approved Characters 依赖、严格 Agent 引用校验、approved 前置投影、Mock、服务层双 fence / 幂等 / typed reader / 脱敏遥测均通过；workflow 651、全量 1528、空库 19 / 29 / 27 / 87、静态检查与 build 通过。下一步 B3-B Plot Coordinator 与 API |
| 2026-11-08 | C1-B-B3-B 本地实现完成：Coordinator 1.4 与 1.3 冻结、四链动态 allowedTools、`plot.generate` 同事务落库、通用审批路由 Plot、`mock-plot` 确定性全链与 `GET /artifacts/plot`；全量 1554、四段 E2E 196、空库 19 / 29 / 27 / 87、静态检查与 build 通过。下一步 B3-C Plot 候选 UI 与浏览器 E2E |
| 2026-11-08 | C1-B-B3-B 本地复审通过：1.3 契约冻结、1.4 四阶段 allowedTools、Plot ToolWorkflow、通用审批、GET API、Mock 与严格服务边界均通过；workflow 670、全量 1554、空库计数、静态检查与 build 通过。下一步 B3-C Plot UI + E2E |
| 2026-11-09 | C1-B-B3-C 本地完成（未推送 / 待复审）：Plot 严格 DTO / content parser、五路请求隔离、Characters approved 门禁、批准 / 退回与冲突重读、404 / 局部错误 / XSS / 窄屏与 14 条 `@plot` E2E；全量 1585、五段 E2E 210、空库 19 / 29 / 27 / 87 不变；静态检查与 build 通过 |
| 2026-11-09 | C1-B-B3-C 本地复审通过：Plot 严格 DTO / content、五路请求隔离、双门禁、冲突重读、404 / 局部错误 / XSS / 窄屏与 14 条 `@plot` E2E 均成立；独立复核全量 1585、五段 E2E 210、空库 19 / 29 / 27 / 87、静态检查和 build 通过。下一步 C1-B-C-A Master Outline artifact 与 Agent |
| 2026-11-09 | C1-B-C-A 本地完成（未推送 / 待复审）：master_outline artifact / `novel.outline.master` / `master_outline@1.0.0`、approved Plot 直接依赖与 approved 链二次校验、严格 Schema + 危险文本拒绝、确定性 Mock、服务层双 fence / 幂等 / 审批 / typed reader / 脱敏遥测；workflow 714、全量 1629、空库 20 / 29 / 27 / 87、静态检查与 build 通过。下一步等待本地复审 |
| 2026-11-09 | C1-B-C-A 本地复审不通过：主体实现与 1629 全量、210 E2E、空库 20 / 29 / 27 / 87、静态检查 / build 均通过；但 `artifact-approval.ts` 提前把 master_outline 接入既有 HTTP decision 分派，超出“不接 HTTP API”边界，且 docs/07、docs/09 提前写成复审通过并把 1629 错写为 1633。发 C1-B-C-A-REV-01 收敛边界与文档 |
| 2026-11-09 | C1-B-C-A-REV-01 本地完成（未推送 / 待复审）：撤回 `artifact-approval.ts` 的 master_outline 分派，HTTP decision route 仍只支持 concept / world / characters / plot；direct service 与四个审批函数保留；新增 2 条边界测试证明通用审批 / decision 对 master_outline 返回 404 且零副作用；workflow 716、全量 1631、五段 E2E 210、空库 20 / 29 / 27 / 87、静态检查与 build 通过。下一步等待 REV-01 复审 |
| 2026-11-09 | C1-B-C-A-REV-01 本地复审通过：generic approval / HTTP decision 已恢复只支持四类，direct service 完整保留；两条边界测试证明 master_outline 走通用审批 / decision 均 404 且零副作用；独立复核 workflow 716、全量 1631、五段 E2E 210、空库 20 / 29 / 27 / 87、静态检查与 build 通过。下一步 C1-B-C-B Volume Outline artifact、Agent 与服务层 |
| 2026-11-09 | C1-B-C-B 本地完成（未推送 / 待复审）：volume_outline artifact / `novel.outline.volume` / `volume_outline@1.0.0`、approved Master Outline 直接依赖与 approved 链二次校验、严格 Schema + 危险文本拒绝、确定性 Mock、服务层双 fence / 幂等 / 审批 / typed reader / 脱敏遥测；未改 `artifact-approval.ts`、未接 Coordinator / Runtime / HTTP / UI；空库 21 / 29 / 27 / 87。下一步等待本地复审 |
| 2026-11-10 | C1-B-C-B 本地复审通过：volume_outline artifact、approved Master Outline 直接依赖、approved 全链二次校验、严格 Agent / Mock / direct service、typed reader 与 generic approval 边界均成立；独立复核 workflow 761、全量 1676、五段 E2E 210、空库 21 / 29 / 27 / 87、静态检查与 build 通过。下一步 C1-B-C-C Chapter Outline artifact 与 Agent |
| 2026-11-10 | C1-B-C-C 本地完成（未推送 / 待复审）：chapter_outline artifact / `novel.outline.chapter` / `chapter_outline@1.0.0`、approved Volume Outline 直接依赖与 approved 全链二次校验、严格 Schema（卷数 / ordinal / chapterNo 全书连续 / title 唯一 / scene ordinal / characterKey 白名单）+ 危险文本拒绝、确定性 Mock、服务层双 fence / 幂等 / 审批 / typed reader / 脱敏遥测；未改 `artifact-approval.ts`、未接 Coordinator / Runtime / HTTP / UI；空库 22 / 29 / 27 / 87。下一步等待本地复审 |
| 2026-11-10 | C1-B-C-C 本地复审通过：chapter_outline artifact、approved Volume Outline 直接依赖、approved 全链二次校验、卷覆盖 / chapterNo / scene / characterKey 语义、确定性 Mock、direct service 与 generic approval 边界均成立；独立复核 workflow 806、全量 1721、五段 E2E 210、空库 22 / 29 / 27 / 87、静态检查与 build 通过。下一步 C1-B-C-D 三级大纲 Runtime 与 API |
| 2026-11-10 | C1-B-C-D 本地完成（未推送 / 待复审）：Coordinator 1.5（1.4 工具集合冻结）、`outline.master.generate` / `outline.volume.generate` / `outline.chapter.generate` 三个 ToolWorkflow、七层 approved 依赖动态 allowedTools、stateSummary 三级大纲引用、七类通用审批 / decision 按数据库类型分派、三个只读 GET API、`mock-outlines` 确定性全链；未做大纲 UI / 浏览器 E2E、未绑定 Work、未改表；全量 1738、五段 E2E 210、空库 22 / 29 / 27 / 87、静态检查与 build 通过；两项灵敏度均捕获目标失败 |
| 2026-11-10 | C1-B-C-D 本地复审通过：Coordinator 1.5 与 1.4 冻结、三工具、七层 allowedTools、事务提交 / fence / 幂等、七类审批、三个白名单 GET API 和 `mock-outlines` 全链均成立；独立复核全量 1738、五段 E2E 210、空库 22 / 29 / 27 / 87、静态检查与 build 通过。下一步 C1-B-C-E 三级大纲候选 UI 与浏览器 E2E |
| 2026-11-10 | C1-B-C-E 本地完成（未推送 / 待复审）：三类严格 DTO / content parser、三张大纲卡、依赖链与按钮双门禁、八路请求隔离、404 / 局部错误 / XSS / 窄屏与 17 条 `@outlines` E2E；全量 1775、六段 E2E 227（160 + 10 + 12 + 14 + 14 + 17）、空库 22 / 29 / 27 / 87 不变；两处灵敏度分别捕获按钮门禁与依赖不匹配用例；静态检查与 build 通过。未做 Work 绑定 / Story Bible / 正文 |
| 2026-11-10 | C1-B-C-E 本地复审通过：三类 DTO / content parser、三张大纲卡、逐层依赖与按钮双门禁、八路请求隔离、409 / 404 / XSS / 窄屏与 17 条 `@outlines` E2E 均成立；独立复核全量 1775、六段 E2E 227、空库 22 / 29 / 27 / 87、静态检查与 build 通过。C1-B-D 拆为先做 D-A 一次性 Work 绑定核心 |
| 2026-11-10 | C1-B-D-A 本地完成（未推送 / 待复审）：`novel_run_work_bindings` append-only 表 + INSERT guard / immutable 触发器 + 复合外键；`bindNovelRunToWorkCore`（Work 级 advisory lock、锁序 run → work → binding、事务内重读、幂等 / 改绑 / 复用 / 并发 / 零副作用）与两个只读 reader；16 条真实 PostgreSQL 测试；全量 1791（workflow 835）、六段 E2E 227、空库 23 / 30 / 29 / 88、静态检查与 build 通过；两项灵敏度分别捕获 approved 门禁与 `UNIQUE(work_id)`。未做 Work 创建 / Story Bible / 正文 / HTTP / UI，未推送 |
| 2026-11-10 | C1-B-D-A 本地复审通过：绑定表唯一键 / 复合外键 / INSERT guard / append-only、Work 级锁序、事务内重读、幂等 / 改绑 / 复用 / 并发 / 零副作用均成立；独立复核全量 1791、六段 E2E 227、空库 23 / 30 / 29 / 88、静态检查与 build 通过。`works` 无软删列，软删场景按 Work 不存在处理并已记录。下一步 C1-B-D-B Story Bible 初始投影核心 |
| 2026-11-10 | C1-B-D-B 本地完成（未推送 / 待复审）：`story_bibles` / `story_bible_versions` / `story_bible_nodes` 三表 + 七类 revision 复合外键 / INSERT guard / append-only / parent 自引用 / `current_version` 延迟一致性；`projectStoryBibleV1`（Work 级 advisory lock、七类 approved 当前 revision 链校验、确定性节点与 digest、同 digest 幂等）与三个只读 reader；13 条真实 PostgreSQL 测试；全量 1804（workflow 848）、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过；两项灵敏度分别捕获 world → concept 依赖门禁与 node parent 复合外键。未做编辑 / v2 / Entity 写回 / 正文 / HTTP / UI，未推送 |
| 2026-11-10 | C1-B-D-B 本地复审通过：三表约束、七类 approved current revision 快照、依赖链、规范化节点、parent 自引用、digest 幂等、并发初始化与 RepeatableRead 读取均成立；独立复核全量 1804、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过。下一步原 C1-B-D-C，后续拆分为 C1-B-D-C-A revision 服务 |
| 2026-11-10 | C1-B-D-C-A 本地完成（未推送 / 待复审）：无 migration；`createStoryBibleRevision`（完整节点集、7 字段白名单、parent 悬空/自指/环校验、metadata ≤4096 bytes 与敏感键拒绝、expected fence、七类 source guard、继承 source、不含 versionNo 的规范化 digest、同 digest 幂等、append-only v2+）与 `listStoryBibleVersions`（versionNo 倒序、manifest 白名单）；15 条真实 PostgreSQL 测试；全量 1819（workflow 863）、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过；两项灵敏度分别捕获 expected fence 与 digest 规范排序。未做 HTTP API / DTO / client、UI / 历史列表 / diff / 撤销 / 恢复、Coordinator / Runtime、Entity / 正文、推送远端 |
| 2026-11-10 | C1-B-D-C-A 首次本地复审不通过：主事务 / fence / source 继承 / append-only / 历史读取成立，但敏感 metadata 键变体（`accessToken` / `clientSecret` / `authorization`）被接受；`<svg/onload=...>` 绕过主动内容检查；现有 XSS 用例因提交单节点且 parent 悬空而可能被 parent 错误掩盖；已存在的 v1 CRLF 正文按当前节点原样重提会生成伪 v2 而非 dedup。复审已发出 REV-01 修复卡，API / UI 不得开始 |
| 2026-11-10 | C1-B-D-C-A-REV-01 本地实现完成（未推送 / 待复审）：敏感 metadata 键改为语义族（token / secret / authorization / private key 等，递归 object + array，targetKey / characterKeys 不误判）；主动内容 helper 覆盖标准标签、slash 分隔属性、注释与允许空白的 `javascript:`；XSS 用例改用 `parentKey=null` 唯一有效根节点；新增 `canonicalText`（CRLF / CR → LF + trim）并同时用于新输入与数据库 current nodes；新增 5 条测试；全量 1824（workflow 868）、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过；三项灵敏度分别捕获精确匹配回退、旧正则回退与 current nodes 跳过 canonical |
| 2026-11-10 | C1-B-D-C-A-REV-01 本地复审通过：33 条 Story Bible 真实 PostgreSQL 用例通过；语义族 metadata 键、slash 分隔主动内容、有效根节点 XSS、CRLF / CR canonical digest 均成立；服务主事务、expected fence、source 继承、append-only、并发与历史读取未回归；workflow typecheck 与 whitespace check 通过。下一步 C1-B-D-C-B Story Bible 只读 HTTP API，不提前接 revision POST / UI |
| 2026-11-10 | C1-B-D-C-B 本地实现完成（未推送 / 待复审）：无 migration；新增 `readStoryBibleByWork` 与 4 个只读 GET（当前 manifest、版本列表、指定版本 manifest、当前 / 历史 nodes）；DTO 白名单、401 / 403、畸形 workId 与跨作者统一 404、versionNo 正整数 400、nodes 未知 query 400、no-store、读取零写入；9 条真实 PostgreSQL / route handler 测试；全量 1833（workflow 868、web 647）、六段 E2E 227、空库 24 / 33 / 35 / 101、format / lint / typecheck / build / whitespace check 通过；两项灵敏度分别捕获 authorId 过滤缺失与 nodes 忽略 versionNo。未做 revision POST / decision / diff / 撤销 / 恢复 / UI / client / 推送 |
| 2026-11-10 | C1-B-D-C-B 本地复审通过：4 个只读 GET、Work + author 归属解析、manifest / history / nodes DTO、401 / 403 / 统一 404、历史隔离与零写入成立；9 条真实 PostgreSQL route handler 用例与 web typecheck 独立复跑通过。下一步 C1-B-D-C-C revision POST，不提前接 UI；顺带统一重复 query 参数拒绝语义 |
| 2026-11-10 | C1-B-D-C-C 本地实现完成（未推送 / 待复审）：`POST /api/works/:workId/story-bible/revisions`、32MB 字符上限与 Content-Length 预检、严格顶层白名单、Work + 会话归属解析、201 新版本 / 200 dedup / 409 stale 与并发、401 / 403 / 统一 404、no-store 与零写入；11 条真实 PostgreSQL / route handler 用例；nodes 重复 `versionNo` query 收紧为 400；全量 1844（workflow 868、web 658）、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过；两项灵敏度分别捕获 expected fence 缺失与越界字段透传。未做 UI / client / decision / 自动 revision / 正文 |
| 2026-11-11 | C1-B-D-C-C 首次本地复审不通过：POST 主事务、201/200/409、归属、顶层白名单、并发、零写入与重复 query 收紧成立；但 Content-Length（字节）直接与 32MB 字符阈值比较，合法 CJK 完整节点集可在约 11.6M 字符 / 34MB UTF-8 时被 400 拒绝。提交还把状态提前写成“本地复审通过”。发出 REV-01，分离字符上限与 wire-byte 上限并纠正状态；UI 暂缓 |
| 2026-11-11 | C1-B-D-C-C-REV-01 本地实现完成（待复审）：`MAX_REVISION_TEXT_CHARS=32MiB` 只给 `readJsonObject`，`MAX_REVISION_WIRE_BYTES=96MiB` 只给严格解析的 Content-Length；新增 620×18k 中文正例（字符 <32M、UTF-8 >32MiB，整链 201 并读回 620 个 v3 节点）、96MiB+1 与 `abc` / `-1` / `1.5` 负例且零事务；14 条 route handler、web 661、全量 1847、六段 E2E 227、空库 24 / 33 / 35 / 101；两项灵敏度分别捕获阈值回退与预检删除。UI / client 仍未开始 |
| 2026-11-11 | C1-B-D-C-C-REV-01 本地复审通过：字符 / wire-byte 两套上限分离；14 条真实 PostgreSQL / route handler 用例与 web typecheck 独立复跑通过；CJK 620 × 18k 中文在 11.2M 字符 / 33.6MB wire bytes 下返回 201，96MiB+1 与畸形 Content-Length 均 400。下一步 C1-B-D-C-D web client，不提前接 UI |
| 2026-11-11 | C1-B-D-C-D 本地实现完成待复审：10 个严格 DTO、7 个 parser、4 个 GET + 1 个 POST；request builder 只发 `expectedCurrentVersion` 与 7 字段 node，非法本地参数不发请求；21 条纯单测，web 682 / 全量 1868 / 六段 E2E 227；无 migration，空库 24 / 33 / 35 / 101。下一步 Story Bible UI / E2E 独立卡 |
| 2026-11-11 | C1-B-D-C-D 首次本地复审不通过：21 条现有用例通过，主 DTO / fetch / 请求最小化成立；但 revision result 接受 `nodeCount=0` 与 `1001`，nodes response 接受空集合；request builder 未按 service trim `nodeKey/parentKey`，合法 `" premise "` + child `"premise"` 被本地误拒绝。发 REV-01 统一 1..1000 边界与 canonical key/text；UI 暂缓 |
| 2026-11-11 | C1-B-D-C-D-REV-01 本地实现完成（待复审）：revision result / nodes response 严格 1..1000（空 / 1001 → `INTERNAL_ERROR`，本地 request → `VALIDATION_FAILED` 且不发 fetch）；新增 `canonicalStoryBibleText`，request 在去重 / parent / 自指 / 环检测 / 序列化前 trim `nodeKey/parentKey` 并 canonical `title/body`，成功请求只发 7 字段；client 用例 21 → 27；web 688、全量 1874、workflow 868、六段 E2E 227、空库 24 / 33 / 35 / 101；两项灵敏度分别捕获数量边界放宽与 key trim 删除。未做 UI / 后端 / migration / 推送 |
| 2026-11-11 | C1-B-D-C-D-REV-01 本地复审通过：27 条定点 client 测试与 web typecheck 独立复跑通过；revision result / nodes 数量严格 1..1000，request 在去重与图校验前 canonical key/text，trim 后冲突与环均不发请求。下一步 C1-B-D-C-E Story Bible 只读查看 / 版本历史 UI，不提前接编辑 / E2E |
| 2026-11-11 | C1-B-D-C-E 本地实现完成待复审：Work 页入口 + `/works/[id]/story-bible` 只读页，复用 4 个严格 DTO fetch；manifest / versions / selected manifest / nodes 四路序号 + AbortController 隔离；404 信息态、版本列表局部降级、节点服务端顺序、纯文本 / metadata 展示；无编辑 / 保存 / diff / 恢复 / 自动 revision。14 条纯单测，web 702 / 全量 1888 / 六段 E2E 227；无 migration，空库 24 / 33 / 35 / 101；两项灵敏度（stale 与 404）均被捕获。下一步复审后再做编辑 UI 与独立 E2E |
| 2026-11-11 | C1-B-D-C-E 首次本地复审不通过：14 条展示策略用例与 web typecheck 成立，主只读边界成立；但刷新 manifest 会 abort 下游请求却不结束 versions / selected manifest / nodes loading，刷新请求失败时可能永久停在“正在读取”；版本列表加载期间同时显示“正在读取版本列表”和“暂无历史版本”。发 REV-01，编辑 UI / E2E 暂缓 |
| 2026-11-11 | C1-B-D-C-E-REV-01 本地实现完成待复审：`invalidateStoryBibleDownstreamRequests` 在 manifest 刷新 abort 下游后立即把三路 loading 置 false 并清局部错误（abort 不显示为失败、不丢已展示数据）；版本列表状态显式包含 `loading`，页面只消费 `loading → unavailable → empty → ready`，不再与“暂无历史版本”并存。测试 14 → 19；web 707、全量 1893、六段 E2E 227、空库 24 / 33 / 35 / 101；两项灵敏度分别捕获“保留原 loading”和“忽略 loading 参数”。编辑 UI / E2E 仍后置 |
| 2026-11-11 | C1-B-D-C-E-REV-01 本地复审不通过：19 条 helper 用例与 web typecheck 通过，loading state 本身已修复；但页面仍用“数据为空”推断展示态。历史版本请求被刷新取消后，`activeVersion=null` 仍显示“正在读取版本信息/来源”；nodes 为空仍显示“该版本没有节点”，把取消/不可用误报为 loading 或合法空数据。发 REV-02，UI / E2E 暂缓 |
| 2026-11-11 | C1-B-D-C-E-REV-02 本地实现完成待复审：新增 `storyBibleVersionDetailState` 与 `storyBibleNodesDisplayState`（`loading / ready / unavailable`）；来源摘要 / 列表不再用 `activeVersion === null` 推断 loading，取消 / 失败显示“版本信息暂不可用”并可重试；节点区 loading 优先，失败或 0 节点一律“节点暂不可用”，删除“该版本没有节点”，保留局部错误与重试。测试 19 → 25；web 713、全量 1899、六段 E2E 227、空库 24 / 33 / 35 / 101；两项灵敏度分别捕获“空版本判 loading”和“0 节点判 ready”。编辑 UI / E2E 仍后置 |
| 2026-11-11 | C1-B-D-C-E-REV-02 本地复审通过：25 条定点 UI helper 测试与 web typecheck 独立复跑通过；版本详情 / nodes 显式三态，取消或 0 节点不再渲染为 loading / 合法空数据。下一步 C1-B-D-C-F 当前版本 title/body 编辑与保存，不提前做结构编辑 / E2E |
| 2026-11-11 | C1-B-D-C-F 本地实现完成待复审：新增 `novel-story-bible-editor` helper；当前版本 title/body 编辑、完整 7 字段草稿、dirty / 取消确认、400/409/404 分类、保存互斥与旧响应隔离；14 条纯单测，web 727 / 全量 1913 / 六段 E2E 227；无 migration，空库 24 / 33 / 35 / 101；两项灵敏度（编辑门禁、dirty）均被捕获。不含结构编辑 / diff / 撤销恢复 / 自动 revision / E2E |
| 2026-11-11 | C1-B-D-C-F 首次本地复审不通过：14 条纯策略用例与 web typecheck 成立，编辑器 helper / 请求体 / 409 分类成立；但保存请求在途时 title/body 输入、版本选择与刷新仍可操作。旧保存成功后会 resetEditing + reload，保存期间新输入被无提示丢弃。发 REV-01，锁住所有会改变 draft 或查看上下文的操作；结构与 E2E 暂缓 |
| 2026-11-11 | C1-B-D-C-F-REV-01 本地实现完成待复审：新增 `isStoryBibleEditorLocked` 单一真值源与 `StoryBibleEditorAction` 动作白名单，派生 `canMutateStoryBibleDraft` / `canChangeStoryBibleViewContext`；`saving` 时 title/body、版本选择、刷新、返回、退出与编辑 / 保存 / 取消全部锁定，六个 handler 用 `savingRef.current` 同步守卫且返回链接不依赖 `aria-disabled`；成功响应校验 save seq + edit session 后只清理提交快照，新草稿保留。测试 14 → 18；web 731、全量 1917、六段 E2E 227、空库 24 / 33 / 35 / 101；两项灵敏度（锁恒 false、action guard 恒 true）均被捕获。无 migration，不含结构编辑 / E2E |
| 2026-11-11 | C1-B-D-C-F-REV-01 本地复审通过：18 条定点测试与 web typecheck 独立复跑通过；保存中输入、版本选择、刷新、返回、退出及编辑 / 保存 / 取消均由同一 `savingRef` 同步锁保护，成功响应经 save seq + edit session 双重校验。下一步拆出 C1-B-D-C-G 结构编辑草稿模型，先做纯操作与树校验，结构 UI / E2E 后置 |
| 2026-11-11 | C1-B-D-C-G 本地实现完成待复审：新增 `novel-story-bible-structure` 纯 helper；7 字段不可变草稿，add / delete / move / reparent / changeNodeType / updateMetadata 六类操作，前后端同构的节点数 / 7 字段 / nodeType / key / parent / 环 / ordinal / canonical 文本 / metadata / 主动内容统一校验，dirty 与现有 `buildStoryBibleRevisionRequest` 接线；错误只带 `{ code, nodeKey?, field? }` 且不回显原文。28 条纯单测，web 759 / 全量 1945 / 六段 E2E 227、空库 24 / 33 / 35 / 101；无 migration；两项灵敏度（reparent 环检测、metadata 敏感键族）均被捕获。不含页面 / 弹窗 / 拖拽 / 表单、结构 E2E、API / service / DB、自动 revision |
| 2026-11-11 | C1-B-D-C-G 本地复审通过：28 条结构草稿测试、Story Bible helper 四文件 98 条回归、web typecheck / lint / format / production build 独立通过；六类操作、环检测、metadata 安全族、dirty 与 revision request 接线成立。下一步拆出 C1-B-D-C-H-A，只接 nodeType / metadata UI，增删移动改父与 E2E 继续后置 |
| 2026-11-11 | C1-B-D-C-H-A 首次本地复审不通过：18 条 helper 测试、web typecheck / lint / format 通过，nodeType / metadata 主路径与 F 保存锁成立；但非法 metadata 文本未进入 dirty，取消 / 离页可无提示丢弃作者输入；metadata 文本 Record 使用普通对象，合法 nodeKey `__proto__` / `constructor` / `toString` 等会与原型冲突。发 REV-01，仅修 merged dirty、Map 与缺项错误，不进入 H-B |
| 2026-11-11 | C1-B-D-C-H-A-REV-01 本地实现：新增 `isStoryBibleStructureEditorDirty`，取消 / 离页 / 保存统一 merged dirty；metadata 文本改 `ReadonlyMap`，原型同名 nodeKey 安全；缺项返回 `METADATA_TEXT_MISSING`。新增 5 条（23 条），web 782 / 全量 1968、E2E 227；不进入 H-B |
| 2026-11-11 | C1-B-D-C-H-A-REV-01 本地复审不通过：23 条测试、web typecheck / lint / format 通过，Map 与 merged dirty 成立；但保存按钮从 `!draftDirty || editLocked` 重新变成仅看 dirty，非法 metadata 使 merged dirty=true 后按钮可点击，违反“非法文本禁用保存”。发 REV-02，只补 submit gate 与 4 条准入测试 |
| 2026-11-11 | C1-B-D-C-H-A-REV-02 本地实现：新增 `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)` = `dirty && !locked && errors.length === 0`，页面保存按钮只消费该 helper；取消 / beforeunload 继续用 merged dirty，非法文本仍保留输入并禁用保存。新增 4 条（27 条），web 786 / 全量 1972、E2E 227、空库 24 / 33 / 35 / 101；不进入 H-B |
| 2026-11-11 | C1-B-D-C-H-A-REV-02 本地复审通过：27 条结构编辑器测试、三文件 73 条回归、web typecheck / lint / format / production build 独立通过；`canSubmitStoryBibleStructureEditor` 将 dirty、保存锁与 metadata 错误分离，非法文本保持禁用保存。下一步 H-B-A 新增 / 删除节点 UI |
| 2026-11-11 | C1-B-D-C-H-B-A 本地实现：`nextStoryBibleSiblingOrdinal` / `createStoryBibleNodeInput` / `add`·`delete...WithMeta`；编辑态新增表单与叶节点删除，草稿与 metadata Map 原子同步；有子节点 `NODE_HAS_CHILDREN`、只剩一个 `DRAFT_LAST_NODE`、超限 `ORDINAL_EXHAUSTED`；新增 14 条（41 条），web 800 / 全量 1986、六段 E2E 227、空库 24 / 33 / 35 / 101；不含移动 / 改父 / 拖拽 / 结构 E2E |
| 2026-11-12 | C1-B-D-C-H-B-A 首次本地复审不通过：41 条结构编辑器测试、web typecheck / lint / format / production build 通过，新增 / 删除与 Map 同步主路径成立；但新增表单只填写未提交时不进入取消 / 离页 dirty，可能无提示丢失作者输入。发 REV-01，只补表单 leave-dirty，不改变 submit gate |
| 2026-11-12 | C1-B-D-C-H-B-A-REV-01 本地实现：`STORY_BIBLE_EMPTY_NEW_NODE_FORM` 基线 + `isStoryBibleNewNodeFormDirty`；页面 `leaveDirty = draftDirty || newNodeFormDirty` 用于取消确认 / `beforeunload`，保存按钮仍只消费 submit gate；新增 7 条（48 条），web 807 / 全量 1993、六段 E2E 227、空库 24 / 33 / 35 / 101；不含移动 / 改父 / 结构 E2E |
| 2026-11-12 | C1-B-D-C-H-B-A-REV-01 本地复审通过：48 条结构编辑器测试、web typecheck / lint / format / production build 独立通过；`isStoryBibleNewNodeFormDirty` 与 `leaveDirty` 正确分离取消/离页保护，表单单独 dirty 不启用 submit gate。下一步 H-B-B-A 同级前移 / 后移 |
| 2026-11-12 | C1-B-D-C-H-B-B-A 本地复审通过：57 条结构编辑器测试、web typecheck / lint / format / production build 独立通过；同级移动边界、跨父组、dirty、Map / parentKey 与原型同名 key 均成立。下一步 H-B-B-B 改父 UI |
| 2026-11-12 | C1-B-D-C-H-B-B-B 本地实现：`reparentStoryBibleNode` 薄适配 G 的 `reparentStoryBibleStructureNode`；编辑态父节点选择器仅过滤自身，自身 / 后代 / 环 / 不存在父由 G 拒绝并显示固定文案；成功立即 dirty，数组顺序 / metadata Map / 文本字段不变；新增 11 条（68 条），web 827 / 全量 2013、六段 E2E 227、空库 24 / 33 / 35 / 101；不含拖拽 / 结构 E2E |
| 2026-11-12 | C1-B-D-C-H-B-B-A 本地实现：`canMoveStoryBibleNodeInDirection` / `moveStoryBibleNodeWithDirection` 薄适配 G 的 `moveStoryBibleStructureNode`；编辑态上移 / 下移按钮受保存锁与边界双门禁，只改兄弟 ordinal，数组顺序 / parentKey / metadata Map 不变；新增 9 条（57 条），web 816 / 全量 2002、六段 E2E 227、空库 24 / 33 / 35 / 101；不含改父 / 拖拽 / 结构 E2E |
| 2026-11-12 | C1-B-D-C-H-B-B-C-A 本地实现：`canDropStoryBibleNode` 只放行同父组且非自身的源 / 目标；`moveStoryBibleNodeToSiblingIndex` 按 G 维护的 ordinal 计算兄弟索引差并逐步调用 `moveStoryBibleStructureNode`，不按数组下标重排；编辑态拖拽把手与 drop 复用保存锁，跨组释放只显示“只能在同级节点间拖拽。”且不改草稿 / metadata Map，成功立即 dirty；新增 11 条（79 条），web 838 / 全量 2024、六段 E2E 227、空库 24 / 33 / 35 / 101；不含跨父拖拽 / 触摸手势 / 结构 E2E |
| 2026-11-12 | C1-B-D-C-H-B-B-C-A 本地复审通过：79 条结构编辑器测试、web typecheck / lint / format / production build 独立通过；同父组拖拽、跨组拒绝、G ordinal、dirty、Map / 字段与原型同名 key 均成立。下一步 H-C-A 结构编辑 E2E |
| 2026-11-12 | C1-B-D-C-H-C-A-REV-01 本地实现：新增第 10 条结构持久化用例（v3 新增 / 删除 / move / reparent → 保存 v4 → 页面重读断言节点集合、parentKey、ordinal、字段与 metadata，并断言 v3 历史不被覆盖）；`expectNextDialog` 改为 `waitForEvent('dialog')` 硬等待 + 固定文案，dismiss 保持编辑态与输入、二次 accept 才退出；`@story-bible-structure` 13 → 14、总 E2E 240 → 241，web 838 / 全量 2024、空库 24 / 33 / 35 / 101 不变；灵敏度：保存丢新增节点与取消跳过 confirm 各失败 1 条，还原后 14/14 |
| 2026-11-12 | C1-B-D-C-H-C-A 首次本地复审不通过：13 条 spec 可加载、typecheck / lint / format 通过；主要场景存在，但唯一保存闭环只保存文本 / 类型 / metadata，新增 / 删除 / move / reparent / drag 均在保存前取消，无法证明结构编辑端到端落库；leave-dirty 使用一次性 dialog listener 但未硬等待，取消确认未出现时测试仍可能通过。发 REV-01 补结构持久化与 dialog 强断言 |
| 2026-11-12 | C1-B-D-C-H-C-A-REV-01 本地复审通过：14 条 `@story-bible-structure` 全绿；v3 新增 / 删除 / move / reparent 后保存 v4 并重读字段与 v3 历史，leave-dirty dialog 硬断言成立；七段 E2E 总 241，单测 2024、空库 24 / 33 / 35 / 101、静态检查与 build 通过。结构编辑链完成，下一步 D-D-A |
| 2026-11-12 | C1-B-D-D-A 本地复审通过：`initializeStoryBibleForRun` 只串联正式 binding / projection，6 字段 DTO、首次 / 重试双 dedup、binding 复用、404 / 409、投影失败保留 binding 与修复后 retry 均成立；14 条真实 PostgreSQL、workflow 882 / 全量 2038、七段 E2E 241、空库 24 / 33 / 35 / 101、静态检查与 build 通过。下一步 D-D-B HTTP API |
| 2026-11-12 | C1-B-D-D-B 本地实现：新增 `POST /api/novel-runs/:runId/bind-work`，身份只取作者会话、请求体仅 `{workId}`；顺序为可信 Origin → 会话 → runId UUID → JSON 体 → 白名单 → workId UUID → `initializeStoryBibleForRun`；成功只回 6 字段 DTO，首次双非 dedup **201**、任一 dedup **200**、no-store；401 / 403 / 400 / 统一 404 / 稳定 409 沿用底层，投影失败保留 binding 且响应只有 `error`；新增 14 条 route handler；web 838 → **852**、全量 2038 → **2052**、workflow 882 不变、七段 E2E **241**、空库 24 / 33 / 35 / 101；灵敏度：忽略会话改读 body authorId → 10 条失败，仅在双 dedup 时返回 200 → 2 条失败，还原后 14/14；无 migration / UI / client |
| 2026-11-13 | C1-B-D-D-B 本地复审通过：Codex 独立重跑 14 条 route handler、全量 2052、七段 E2E 241、空库 24 / 33 / 35 / 101 以及 format / lint / typecheck / production build / whitespace check；会话身份、请求白名单、201/200 双 dedup、统一错误映射和安全 DTO 均成立。状态码灵敏度把“任一 dedup → 200”改为“双 dedup → 200”后准确失败 2 条，恢复后 14/14。下一步 D-D-C 严格客户端 parser / fetch，不含 UI / E2E |
| 2026-11-13 | C1-B-D-D-C 本地复审通过：Codex 独立重跑 16 条 client、全量 2068、七段 E2E 241、空库 24 / 33 / 35 / 101 与全部静态检查；严格 6 字段 parser、本地 UUID 零请求、200/201 与稳定错误码均成立。灵敏度忽略未知字段失败 2 条、只接受 201 失败 1 条，恢复后 16/16。下一步 D-D-D-A 绑定状态只读 API |
| 2026-11-13 | C1-B-D-D-D-A 本地实现：新增 `GET /api/novel-runs/:runId/binding`，只读 `readWorkBindingByRun`，返回 bindingId / runId / workId / chapterOutlineArtifactId / chapterOutlineRevisionNo / boundAt 六字段；401 / 403 与随机 / 畸形 / 跨作者 / 无 binding 统一 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`；`Cache-Control: no-store`、零写入；新增 10 条 route handler 测试；web 868 → **878**、全量 2068 → **2078**、workflow 882 不变、七段 E2E **241**、空库 24 / 33 / 35 / 101；灵敏度：去 authorId 过滤失败 1 条、响应加 authorId 失败 2 条，恢复后 10/10；无 migration / client / UI / E2E |
| 2026-11-13 | C1-B-D-D-C 本地复审通过：Codex 独立重跑 16 条 client 测试、全量 2068、七段 E2E 241、空库 24 / 33 / 35 / 101 与 format / lint / typecheck / production build / whitespace check；严格 6 字段 parser、UUID / 状态 / 错误码边界成立。两项灵敏度均真实失败并恢复，16/16。下一步 D-D-D-A 绑定状态只读 API，不含 client / UI / E2E |
| 2026-11-13 | C1-B-D-D-D-A 本地复审通过：Codex 独立重跑 10 条真实 PostgreSQL route handler、全量 2078、七段 E2E 241、空库 24 / 33 / 35 / 101 与 format / lint / typecheck / production build / whitespace check；身份只取会话，6 字段 DTO、统一 404、no-store 与零写入成立。两项灵敏度分别捕获缺失 author 过滤与敏感字段注入，恢复后 10/10。下一步 D-D-D-B 绑定状态严格 client，不含 UI / E2E |
| 2026-11-13 | C1-B-D-D-D-B 本地复审通过：Codex 独立重跑 14 条 client 测试、全量 2092、七段 E2E 241、空库 24 / 33 / 35 / 101 与 format / lint / typecheck / production build / whitespace check；GET 形态、严格 6 字段、200-only 与稳定错误码成立。两项灵敏度分别失败 2 / 1 条，恢复后 14/14。下一步 D-D-D-C Work 绑定初始化 UI，不含新 E2E |
| 2026-11-13 | C1-B-D-D-D-C 本地实现：run 页新增「绑定作品与故事圣经」区（`NovelBindingSection`），未完成 run 只显示等待文案且不请求；完成后并行读 binding + Work，200 显示 Work / 版本 / 时间 / Story Bible 入口，`NOVEL_RUN_WORK_BINDING_NOT_FOUND` 视为未绑定，其它失败局部可重试；Work 选择 + 一次初始化，独立 AbortController + 单调序号、单独 in-flight ref、卸载不写状态；新增 `apps/web/src/lib/novel-binding-view.ts` 与 13 条纯 / 静态测试；web 892 → **905**、全量 2092 → **2105**、workflow 882 不变、七段 E2E **241**、空库 24 / 33 / 35 / 101；灵敏度：门禁忽略 in-flight 失败 1 条、404 误判失败 2 条，恢复后 13/13；无 migration / 新 E2E |
| 2026-11-13 | C1-B-D-D-D-C 首次本地复审不通过：未完成等待、404 未绑定、Work 选择、一次初始化、请求隔离和 Story Bible 链接成立；但已绑定摘要没有展示 `chapterOutlineArtifactId`，只显示 revision，未满足任务卡“chapter outline artifact / revision”要求；现有测试也弱化为版本文案。发 REV-01，只补 artifact 身份展示与测试 |
| 2026-11-13 | C1-B-D-D-D-C-REV-01 本地复审通过：Codex 独立重跑 15 条 UI / 静态测试、全量 2107、七段 E2E 241、空库 24 / 33 / 35 / 101 与 lint / typecheck / production build / whitespace check；artifact 短 id 只取 `chapterOutlineArtifactId`，并与 revision、时间并列展示。两项灵敏度分别失败 1 条，恢复后 15/15。format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。下一步 D-D-D-D Work 绑定初始化 E2E |
| 2026-11-13 | C1-B-D-D-D-D 本地复审通过：fresh DB 下 admin-flow 19 与 `@binding` 10/10，八段生产 E2E **251**、全量 2107、空库 24 / 33 / 35 / 101 与 lint / typecheck / build / whitespace check 通过；format 首次命中 PG WAL 瞬时 ENOENT，重跑通过。fresh DB 灵敏度分别捕获 artifact 摘要缺失与双击 POST 2 次，恢复后 10/10。C1-B-D 完成，下一步仅拆出 C1-C-A Composer 上下文核心 |
| 2026-11-13 | C1-B-D-D-D-B 本地实现：`apps/web/src/lib/api.ts` 新增 `NovelRunWorkBinding` / `parseNovelRunWorkBinding` / `fetchNovelRunWorkBinding`；只 GET `/api/novel-runs/:runId/binding`，同源、无 body / query、可选 signal；runId 本地 UUID 校验不发请求；成功只接受 200 且恰好 6 字段（四个 UUID、revision 正整数、`boundAt` 可解析），畸形收敛 `INTERNAL_ERROR`；新增 14 条 client 测试；web 878 → **892**、全量 2078 → **2092**、workflow 882 不变、七段 E2E **241**、空库 24 / 33 / 35 / 101；灵敏度：忽略未知字段失败 2 条、接受任意 2xx 失败 1 条，还原后 14/14；无 migration / UI / E2E |
| 2026-11-13 | C1-B-D-D-D-C-REV-01 本地实现：`novel-binding-view.ts` 新增 `novelBindingArtifactText(binding)`，只读 `chapterOutlineArtifactId` 输出「章节结构候选：abcd1234…」安全短 id；run 页绑定摘要新增 `data-testid="novel-binding-artifact"` 行，与 revision、绑定时间并列；新增 2 条测试并保留原 13 条，共 15 条；web 905 → **907**、全量 2105 → **2107**、workflow 882 不变、七段 E2E **241**、空库 24 / 33 / 35 / 101；灵敏度：删除页面 artifact 行失败 1 条、helper 改输出 revision 失败 1 条，还原后 15/15；无 migration / API / client / 初始化流程改动 |
| 2026-11-13 | C1-B-D-D-D-D 本地实现：新增 `apps/web/e2e/novel-binding-fixture.ts`（正式服务造七类 approved 当前 revision → completed run；可选一次性绑定 + Story Bible v1 投影，run 全程持锁）与 `apps/web/e2e/novel-binding-flow.spec.ts` **10 条** `@binding`（未绑定选择器 / 真实初始化摘要与入口 / 双击单 POST / 预绑定 / 未完成 0 请求 / Work 空与失败重试 / binding 500 重试 / 409 固定文案 / 390×844 / 敏感字段）；八段 E2E 241 → **251**；web 907、全量 2107、workflow 882 不变；空库 24 / 33 / 35 / 101；灵敏度：删 artifact 摘要行失败第 2 条、移除 in-flight 守卫失败第 3 条（POST 计数 2），还原后 10/10；无 production / migration / 新后门 |
| 2026-11-13 | C1-C-A 首次本地复审不通过：现有 25 条测试通过，但 `<svg/onload=alert(1)>` 被 `validateNovelChapterComposerOutput` 实际接受；Composer 自建主动内容正则弱于 Story Bible 已验收规则，缺少 slash 分隔属性、HTML 注释和可空白 javascript 伪协议。发 REV-01，禁止继续 Runtime / Writer 接线 |
| 2026-11-13 | C1-C-A-REV-01 本地复审通过：Codex 实测原 `<svg/onload=alert(1)>` 绕过已收敛为 `AGENT_OUTPUT_INVALID`；共享 active-content helper 与 Story Bible 四条规则等价，Composer 全部输出字段统一走 helper。定点 30/30、全量 2137、八段 E2E 251、空库 24 / 33 / 35 / 101、lint / typecheck / build / whitespace 通过；灵敏度分别命中 slash 3 条与 javascript 1 条，恢复后 30/30。下一步 C1-C-B 先修 Story Bible 可读地点标题，解除风险 100 |
| 2026-11-13 | C1-C-B 本地复审通过：Story Bible 新投影 location title/body 均使用 approved World 实际地点文本，key / ordinal / metadata 不变；reader 与 Composer context 不再得到「地点 N」，同一 binding 重投影 dedup 且既有 append-only 节点不改写。Story Bible 37/37、workflow 916 / 全量 2141、八段 E2E 251、空库 24 / 33 / 35 / 101、静态检查与 build 通过；灵敏度恢复「地点 N」失败 2 条、body 改序号失败 1 条，恢复后 37/37。下一步 C1-C-C Composer DB 输入装配 |
| 2026-11-13 | C1-C-C Trae 实现完成、待本地复审：新增 `composeNovelChapterContract`，在 RepeatableRead 只读事务内校验 completed run / 正式 binding / approved 当前 Chapter Outline / Story Bible header、current version、七类 source refs / nodes，并按 review 同规则装配前章 finalized 摘要，再纯调用现有 Composer；成功与失败均零业务写入，返回安全 DTO。新增 17 条真实 PostgreSQL；workflow 916 → 933、全量 2141 → 2158、八段 E2E 251、空库 24 / 33 / 35 / 101；灵敏度分别命中 2 条与 1 条，恢复后 17/17 |
| 2026-11-13 | C1-C-C 本地复审通过：Codex 独立复跑 17 条真实 PostgreSQL、全量 2158、八段 E2E 251、空库 24 / 33 / 35 / 101 与 lint / typecheck / build / whitespace check；format 首次命中运行中 PostgreSQL 数据目录瞬时 ENOENT，原样重跑通过。DB 装配顺序、作者与 binding 隔离、approved 当前 revision、Story Bible 七类 source refs、前章 finalized 摘要、Provider 后零业务写入与安全 DTO 均成立。灵敏度分别捕获 source refs 放宽 1 条与前章摘要范围放宽 1 条，恢复后 17/17。下一步 C1-C-D Composer 合同持久化 |
| 2026-11-13 | C1-C-D 首次本地复审不通过：现有 14/14 真实 PostgreSQL 与主落库路径成立，但 Provider 后只比较 Chapter Outline、Story Bible version 与当前 approved 状态，没有保存并比较初次 Composer 输入的七组 source refs `(artifactId, revisionNo)`。实验把 Concept revision 改为另一个 approved 当前 revision、同步同一 Story Bible version 的 ref 后，合同仍成功写入。现有 source refs 用例只改为 rejected，不能覆盖该缺口。发 REV-01，只修内部快照与逐组比较，公开 DTO 不变 |
| 2026-11-13 | C1-C-D-REV-01 Trae 实现完成、待本地复审：C1-C-C 内部新增七类 `{artifactId, revisionNo}` 快照（公开 10 字段 DTO 不变），持久化改走内部 `composeNovelChapterContractWithSnapshot`，Provider 后在写锁事务内逐组精确比较，失败消息为「Composer source refs 精确不匹配」。新增 5 条真实 PostgreSQL（Concept / World / Characters / Plot revision 变化 + 七 refs 不变成功）；workflow 947 → 952、全量 2172 → 2177、八段 E2E 251、空库 24 / 33 / 35 / 101；灵敏度分别命中 4 条与 4 条，恢复后 19/19 |
| 2026-11-14 | C1-C-D-REV-01 本地复审通过：内部七类 source refs 快照与 Provider 后逐组 `artifactId + revisionNo` 比较成立，公开 Composer DTO 保持 10 字段。独立复跑 19/19、全量 2177、八段 E2E 251、空库 24 / 33 / 35 / 101 与静态检查 / build；format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。上一轮 Concept revision 1→2 绕过已被精确拒绝且零写入；独立灵敏度忽略 `revisionNo` 时 Concept / World / Characters / Plot 4 条失败，恢复后 19/19。下一步 C1-C-E Writer DB 输入装配与纯调用 |
| 2026-11-14 | C1-C-E 首次本地复审不通过：现有 16/16 与合同 / Story Bible / DTO / 零副作用主链成立；但伪造 `workerId` 仍成功调用 Writer，因为未校验 task `processing` / `locked_by` / 取消标记；合同点名人物在 Story Bible 全不匹配时仍回落到全部人物，冻结人物白名单被静默放宽。发 REV-01，只修两个 Provider 前门禁与对应回归 |
| 2026-11-15 | C1-C-E-REV-01 本地复审通过：三条只读 task fence 与合同人物精确白名单均成立，Provider 前错误路径独立且零调用。独立复跑 22/22、全量 2199、八段 E2E 251、空库 24 / 33 / 35 / 101 与静态检查 / build；两项灵敏度分别命中 1 条和 2 条，恢复后 22/22。Provider 调用期间的状态变化留给 C1-C-F 在候选写锁事务内重验。下一步 Writer candidate 持久化与 Reviewer 入队 |
| 2026-11-15 | C1-C-G Trae 实现完成、待本地复审：`createChapterDraftWorkflow` 的 `assemble_context` 按 Work + binding 作者路由，已绑定 Work 走 C1（`persistComposedChapterContract` → `persistNovelChapterCandidate`，legacy Planner / Writer / validate 步骤 no-op），未绑定保留 A1；C1 错误稳定失败、不静默回退；已有合同 / 候选跳过 Provider、缺 review task 同事务补齐、迟到 Worker `lease-lost`。新增 16 条真实 PostgreSQL / workflow；workflow 990 → **1006**、全量 2215 → **2231**（15 / 10 / 95 / 132 / 1006 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / HTTP / UI / Coordinator / ToolWorkflow；三项灵敏度分别命中路由、不得回退、幂等复用，恢复后 16/16 |
| 2026-11-15 | C1-C-F 本地复审通过：Provider 后 Work 写锁重验、七类 refs / Story Bible / 合同人物、candidate / in_review / 审计 / review task 同事务成立。独立复跑 16/16、全量 2215、八段 E2E 251、空库 24 / 33 / 35 / 101 与静态检查 / build；独立灵敏度删除写锁 fence 命中 2 条，删除 refs 快照比较命中 1 条，源码还原后 16/16。下一步 C1-C-G 接现有 chapter.draft workflow |
| 2026-11-15 | C1-C-G 首次本地复审不通过：16/16 路由与失败 / 幂等用例通过，C1 / legacy 互斥成立；但 C1 成功任务两次真实模型调用对应 `llm_call_logs=0`，违反每次调用必须计量契约；同时 task_contexts 在路由前写入 legacy Work / Entity 来源，未反映实际 StoryBible 输入。发 REV-01 修调用 telemetry 与上下文追溯 |
| 2026-11-15 | C1-C-G-REV-01 Trae 实现完成、待本地复审：新增透明 Provider 计量包装（每次实际 Composer / Writer 调用一条 `llm_call_logs`，success / failure 都写，失败保留 `callMetadata` 的 usage 否则 0，已有合同 / 候选跳过 Provider 不新增，重试逐次计量）与 C1 专用 `task_contexts`（chapter、Story Bible id/version、Chapter Outline artifact/revision、七类 `source_ref`、前章摘要序号；snippet ≤ 500；重试先删后插）。legacy 未绑定路径 task_contexts 逐行不变。原 16 条保留 + 新增 8 条；workflow 1006 → **1014**、全量 2231 → **2239**（15 / 10 / 95 / 132 / 1014 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Coordinator / ToolWorkflow；三项灵敏度分别命中 4 / 2 / 1 条，恢复后 24/24 |
| 2026-11-15 | C1-C-G-REV-01 复审不通过：task_contexts 实际来源正确，正常 Provider 成功 / 失败 / 重试也有日志；但 Provider 包装在 AgentRunner 与业务校验之前写入 success。无效 Composer JSON 实测任务 `AGENT_OUTPUT_INVALID`，日志却是 success / null error。发 REV-02，把计量移到完整 Agent + 业务校验边界 |
| 2026-11-15 | C1-C-G-REV-02 Trae 实现完成、待本地复审：`withLlmCallTelemetry` 改为调用收集器，Provider 只记录每次实际调用的安全元数据；Composer 在 `runNovelChapterComposer`（JSON / Schema + 语义校验）后、Writer 在 `prepareDraftText` 后调用 `commitSuccess`，失败调用 `commitFailure`（`AgentOutputInvalidError` / 业务 `AGENT_OUTPUT_INVALID` / Provider error 统一 failure，保留 `callMetadata`）。原 24 条保留 + 新增 6 条（非法 JSON、语义无效、正文过短、超长、Provider 前失败 0 次 0 日志、Writer 超时保 metadata）；workflow 1014 → **1020**、全量 2239 → **2245**（15 / 10 / 95 / 132 / 1020 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Coordinator / ToolWorkflow；三项灵敏度分别命中 5 / 4 / 3 条，恢复后 30/30 |
| 2026-11-15 | C1-C-G-REV-02 本地复审通过：调用收集器只在完整 Agent + 业务 accepted 校验后提交 success，AgentOutputInvalid / 正文长度 / Provider 错误均写 failure 并保留 callMetadata，输入前置失败 0 日志。独立复跑 30/30、全量 2245、八段 E2E 251、空库 24 / 33 / 35 / 101 与静态检查 / build；上一轮 invalid Composer 实验现正确记为 failure。下一步 C1-C-H 绑定作品章节工作台 E2E |
| 2026-11-15 | C1-C-H Trae 实现完成、待本地复审：新增 `CHAPTER_MOCK_MODE`（默认 `a1-legacy` 不变，`mock-c1-chapters` 按 `novel.composer` / `writer.chapter` 身份分派，Writer 失败开关只对 C1 合同 + 固定 `style.tone` 生效）与 `apps/web/e2e/chapter-workbench-c1.spec.ts` 10 条 `@c1-writing`。浏览器路径覆盖已绑定 Work 成功合同 / 候选 / 计划 / 字数、Reviewer 自动入队与审阅区、同 task 复用、Composer / Writer / Story Bible 漂移失败不回退、未绑定 legacy、无泄漏、390×844。workflow 1020 → **1023**、worker 66 → **67**、全量 2245 → **2249**（15 / 10 / 95 / 132 / 1023 / 907 / 67）、E2E 八段 **251** → 九段 **261**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Runtime / ToolWorkflow；三项灵敏度分别命中第 1 / 第 5 / 第 3 条，恢复后 10/10。下一步 C1-D |
| 2026-11-15 | C1-C-H 本地复审通过：独立 `mock-c1-chapters` Worker 驱动 10 条 `@c1-writing`，完成绑定 Work 的合同 / 候选 / Reviewer UI、幂等、失败无 legacy 回退、未绑定 legacy、安全与移动端路径。独立复跑全量 2249、九段 E2E 261、空库 24 / 33 / 35 / 101 与静态检查 / build。C1-C 完成，下一步 C1-D-A Story Memory 快照 |
| 2026-11-15 | C1-D-A Trae 实现完成、待本地复审：新增 `packages/workflow/src/novel/story-memory-snapshot.ts`，`buildStoryMemorySnapshot(db, { authorId, workId, maxChapters })` 在**同一 RepeatableRead 事务**内读取 Work / Story Bible header 与当前版本 / binding / 七类 approved source refs / nodes / 当前版本摘要 / accepted current-version facts，返回 8 字段白名单 DTO。nodes 按 `nodeType / ordinal / nodeKey`、章节按 `chapterNo`、facts 按 `chapterNo / createdAt / candidateId` 稳定排序；`maxChapters` 服务端 clamp 100、facts 上限 500，超限显式 `truncated=true`；跨作者 / 不存在 / 无 Story Bible 统一 404，版本 / refs / 节点损坏统一 dependency invalid；成功与失败都零写入。workflow 1023 → **1036**（13 条真实 PostgreSQL）、全量 2249 → **2262**（15 / 10 / 95 / 132 / 1036 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Agent / Runtime / ToolWorkflow；三项灵敏度分别命中第 2 / 第 3+5 / 第 7+8 条，恢复后 13/13。下一步 C1-D 后续卡 |
| 2026-11-15 | C1-D-A 首次本地复审不通过：同快照、Story Bible / source refs、summaries 和大多 facts 规则成立；但 accepted facts 查询复用必须有 summary 的章节 CTE，无法返回“已定稿 + accepted 当前版本 fact + 暂无摘要”的事实。发 REV-01，解耦 eligible chapters / summary projection / accepted facts，并修正 truncated |
| 2026-11-15 | C1-D-A-REV-01 Trae 实现完成、待本地复审：`loadAcceptedFacts` 改用不带 `chapter_summaries` JOIN 的 eligible finalized CTE，`finalizedChapters` 仍 INNER JOIN 当前最新正式版本摘要；两者共用同一 `chapterNo / id` 顺序与前 `maxChapters` 章，因此无摘要章节不会丢 accepted fact，也不会出现伪造空摘要。新增 `countEligibleChapters`，`truncated = eligible 总数 > 选中章节数 或 accepted facts 总数 > 500`；被截断章节的 fact 不出现。保留原 13 条并新增 6 条真实 PostgreSQL（无摘要 fact、补摘要、部分无摘要、截断无摘要、truncated、防放宽过头）。workflow 1036 → **1042**、全量 2262 → **2268**（15 / 10 / 95 / 132 / 1042 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Agent / Runtime / ToolWorkflow；三项灵敏度分别命中第 14+16+18 / 第 8+17+18 / 第 5+14+15+16+18 条，恢复后 19/19。下一步 C1-D 后续卡 |
| 2026-11-15 | C1-D-A-REV-01 本地复审通过：facts / summaries 真正解耦，无摘要章节的 accepted current-version fact 不再丢失，摘要投影仍严格要求当前最新正式版本；rejected / undecided / stale 排除与合成 truncated 均保持。Codex 独立复跑 Story Memory 19/19、全量 2268、九段 E2E 261、空库 24 / 33 / 35 / 101 与静态检查 / build，未发现新缺陷。下一步 C1-D-B Continuity Agent 契约与确定性 Mock |
| 2026-11-15 | C1-D-B Trae 实现完成、待本地复审：新增 `packages/workflow/src/novel/continuity-agent.ts`（`novel.continuity@1.0.0`）与 `continuity-mock.ts`。输入顶层恰好 `chapter / draft / storyMemory`，Story Memory 严格复用快照安全投影 DTO；输出恰好 `passed / memoryTruncated / issues(0..20)`，七类 `realm / power / resource / item / knowledge / timeline / foreshadow`。代码侧 10 条语义门禁独立校验：evidence 必须是本次 draft 真实连续子串、explanation / suggestion 危险文本拒绝、passed 与 issues 一致、memoryTruncated 与输入一致、category+evidence 不重复、三类引用逐个命中投影并去重（重复直接拒绝），失败统一 `AGENT_OUTPUT_INVALID` 且只含路径与固定原因，语义失败保留 provider / model / usage / latency 元数据。`continuity.review` 只作常量预留，不在 `NOVEL_ALLOWED_TOOLS`、不进 Agent 定义、无 allowedTools 字段。Mock 确定性、`chapterNo % 7` 七类覆盖、evidence 取 draft 首段非空白连续文本（≤120 字）、引用取投影首项、truncated 跟随。新增 23 条纯内存测试；workflow 1042 → **1065**、全量 2268 → **2291**（15 / 10 / 95 / 132 / 1065 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**，静态与 build 全 0；无 migration / API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow / DB 服务。三项灵敏度分别命中第 10（+21）/ 第 14+15+16 / 第 12 条，恢复后 23/23。下一步 C1-D 后续卡 |
| 2026-11-15 | C1-D-B 首次本地复审不通过：23 条既有测试通过，合法契约、七类输出、evidence / 引用门禁与确定性 Mock 成立；但运行入口在 AgentRunner Schema 校验前构造语义上下文，缺失或 `null` 的 `storyMemory` 会先触发 TypeError。复审实测 `{}` 返回 `Cannot read properties of undefined (reading 'acceptedFacts')`，违反所有畸形输入统一 `AGENT_INPUT_INVALID` 且 Provider 0 次的卡面要求。发 REV-01，只调整校验顺序并补畸形输入回归 |
| 2026-11-15 | C1-D-B-REV-01 Trae 实现完成、待本地复审：`runNovelContinuity` 改为先 `runner.run`，输入 Schema 失败由 AgentRunner 原生抛 `AGENT_INPUT_INVALID`、Provider 0 次；只有输入通过且输出符合 Schema 后才构造语义上下文并跑 evidence / 引用 / truncated 门禁。未改输入 / 输出 Schema、七类、Mock、`continuity.review` 常量或 allowedTools。新增表驱动畸形输入回归 `{}`、缺 `storyMemory`、`storyMemory=null`、`acceptedFacts=null`、`storyBibleNodes=null` / 缺失、`finalizedChapters=null`、数组元素 `null`×2，每例断言稳定错误码、非 TypeError、Provider 0 次、不回显哨兵值；另加合法输入 + 伪造 evidence 保留 callMetadata。25 条纯内存；workflow 1065 → **1067**、全量 2291 → **2293**（15 / 10 / 95 / 132 / 1067 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**，静态与 build 全 0。灵敏度：把上下文构造挪回 `runner.run` 之前 → 第 24 条退回 TypeError；恢复后 25/25。下一步 C1-D 后续卡 |
| 2026-11-15 | C1-D-B-REV-01 本地复审通过：输入校验顺序正确，缺失 / `null` / 畸形嵌套输入均稳定 `AGENT_INPUT_INVALID` 且 Provider 0 次，合法输入的语义失败仍保留 callMetadata。Codex 独立复跑 25/25、全量 2293、九段 E2E 261、空库 24 / 33 / 35 / 101 与 lint / typecheck / format / build / whitespace check，未发现新缺陷。下一步 C1-D-C Continuity 候选只读输入装配与纯调用服务 |
| 2026-11-15 | C1-D-C Trae 实现完成、待本地复审：新增 `packages/workflow/src/novel/continuity-service.ts` 的 `reviewNovelChapterCandidateContinuity`。同一 `RepeatableRead` 事务内依次校验 Work 属 author、Chapter 属 Work、Candidate 同属 Work + Chapter 且 `status='candidate'`，复用抽出的 `buildStoryMemorySnapshotInTransaction` 组装严格 `NovelContinuityInput`；事务提交后才以 `temperature: 0` 调 `runNovelContinuity`。返回 12 字段白名单 DTO，候选正文只作 `draft`；Provider error / `AGENT_INPUT_INVALID` / `AGENT_OUTPUT_INVALID` 原样传播，不持久化问题、不写 `task_contexts` / audit / Story Bible / `llm_call_logs`。`buildStoryMemorySnapshot` 公开入口行为与 19 条既有测试不变。新增 20 条真实 PostgreSQL；workflow 1067 → **1087**、全量 2293 → **2313**（15 / 10 / 95 / 132 / 1087 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**，静态与 build 全 0；无 migration / API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow / 持久化服务 / 新错误码。三项灵敏度分别命中第 12 / 第 14 / 第 1+2+19 条，恢复后 64/64。下一步 C1-D 收尾评估 |
| 2026-11-16 | C1-D-C 首次本地复审不通过：64 条定向测试和主链门禁通过；但 `reviewNovelChapterCandidateContinuity` 用 `input.maxChapters ?? 50`，显式 `null` 被错误视为缺省并实际调用 Agent。卡面要求所有非安全正整数统一 `VALIDATION_FAILED` 且 Provider 0 次。发 REV-01，只调整 `undefined` 与非法值分流，并补 `null` / 非数字 / `NaN` / `Infinity` / 负数 / 0 / 小数表驱动回归 |
| 2026-11-16 | C1-D-C-REV-01 Trae 实现完成、待本地复审：`reviewNovelChapterCandidateContinuity` 改为只有 `undefined` 使用默认 50，显式 `null` / 字符串 / 布尔 / 对象 / `NaN` / `±Infinity` / 0 / 负数 / 小数原样交给 Story Memory 既有 `normalizeMaxChapters`，统一 `VALIDATION_FAILED` 且 Provider 0 次；服务层不复制长度校验、不 catch 成默认值。未改同事务装配、12 字段 DTO、身份门禁、Agent / Mock、调用边界。新增 3 条表驱动（第 21–23 条），原 20 条保留；23 条真实 PostgreSQL。workflow 1087 → **1090**、全量 2313 → **2316**（15 / 10 / 95 / 132 / 1090 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**，静态与 build 全 0；无 migration / API / UI / 新错误码。灵敏度：恢复 `?? 50` → 第 22 条 `null` 用例失败，还原后 23/23。下一步 C1-D 收尾评估 |
| 2026-11-16 | C1-D-C-REV-01 本地复审通过：`null` 实测现在返回 `VALIDATION_FAILED` 且 Provider 0 次，全部非法运行时值稳定失败，合法值 clamp / truncated 正确。Codex 独立复跑 67/67、全量 2316、九段 E2E 261、空库 24 / 33 / 35 / 101 与 lint / typecheck / build / format / whitespace check，未发现新缺陷。下一步 C1-D-D-A Continuity 审阅持久化表结构与约束 |
| 2026-11-16 | C1-D-D-A Trae 实现完成、待本地复审：新增 migration `20261116100000_c1d_d_a_continuity_review_persistence`，建 `novel_continuity_review_runs`（同候选 + `input_digest` 幂等、结论自洽 CHECK、Story Bible 版本复合外键、受控 UPDATE、DELETE 拒绝）与 `novel_continuity_review_issues`（复合 run 外键、`(run_id, ordinal)` 唯一且从 0 连续、只允许 `succeeded + passed=false`、append-only、引用数组 0..20 不重复），并补 `story_bibles(id, work_id)` 唯一索引让 Story Bible 版本锁定 Work。新增 23 条真实 PostgreSQL；workflow 1090 → **1113**、全量 2316 → **2339**（15 / 10 / 95 / 132 / 1113 / 907 / 67）、九段 E2E **261** 回归、空库 **25 / 35 / 39 / 116**，静态与 build 全 0；不做服务 / Provider / API / UI / Worker / Coordinator / Runtime / ToolWorkflow，无新错误码。三项灵敏度分别命中第 11 / 18 / 22 条，恢复后 23/23。下一步 C1-D-D-B 持久化服务 |
| 2026-11-16 | C1-D-D-A 首次本地复审不通过：23 条既有测试通过，但 issue INSERT guard 未限制插入数量，也未在事务提交时核对实际 issue 行数。复审实验以 `issue_count=1` 的 succeeded+passed=false run 连续插入 3 条问题，全部成功，最终 actualCount=3。发 REV-01，增加即时 upper-bound 与 deferred exact-count 约束 |
| 2026-11-16 | C1-D-D-A-REV-01 Trae 实现完成、待本地复审：issue INSERT guard 读出 `issue_count` 并要求 `ordinal < issue_count`，超量第二条即时拒绝；新增 `CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`，提交时对 `succeeded + passed=false` 的 run 校验实际 issue 行数严格等于 `issue_count`，少插整事务回滚、多插由即时 guard 先拒；`passed=true / running / failed` 不参与该分支，issue 仍 append-only、succeeded run 仍不可更新。未新增 migration，未改服务 / Provider / Worker / API / UI。测试 23 → **28** 条真实 PostgreSQL；workflow 1113 → **1118**、全量 2339 → **2344**（15 / 10 / 95 / 132 / 1118 / 907 / 67）、九段 E2E **261** 回归、空库 **25 / 35 / 40 / 116**，静态与 build 全 0。两项灵敏度分别命中第 26 / 25 条，恢复后 28/28。下一步 C1-D-D-B 持久化服务 |
| 2026-11-16 | C1-D-D-A-REV-01 本地复审通过：`issue_count=1` 第二条被即时拒绝，实测保持 1/1；少插 deferred 提交失败并整体回滚，精确 1 / 2 条成功。Codex 独立复跑数据库 28/28、全量 2344、九段 E2E 261、空库 25 / 35 / 40 / 116 与 lint / typecheck / build / format / whitespace check，未发现新缺陷。下一步 C1-D-D-B Continuity 成功结果原子持久化服务 |
