# 09 项目记忆（当前事实快照）

- 更新日期：2026-12-01
- 最后已验收产品基线：`07cb346`（A2-F-C-REV-01）
- 对应 CI：A2-F-C-REV-01，CI #25 绿色
- 本地收口候选：Next.js **16.4.6** 安全补丁已并入 `main`；当前代码树本地验证
  全仓 **2838**、九段 E2E **318**、空库 **28 / 37 / 44 / 131** 与 production
  build 通过。GitHub 当前网络不可达，尚未推送，也未形成新的远端 CI 验收基线。
- 远端 CI #27 首次运行发现 `novel-world-runtime` 跨并行测试领取 queued run 的
  既有测试隔离缺陷：`claimAuthorId` 让 runtime 测试限定到本文件作者，并把
  “跨 run”干扰数据延后到目标 run 进入待确认态后创建，消除同毫秒 `created_at`
  并列时的 UUID 次序抖动。新增隔离回归后全仓 **2838**、workflow **1377**；
  灵敏度移除领取范围过滤可稳定复现目标失败。
- 第二轮 CI 的 verify 阶段已通过，浏览器 E2E 暴露出 CI 编排缺口：原工作流用一套
  默认 `a1-legacy` Worker 一次跑全部 spec，而 `@concept / @world / @characters /
  @plot / @outlines / @c1-writing` 分别要求不同 mock 模式。新增
  `scripts/run-ci-e2e.sh` 按既有九段顺序重启 Worker，Compose 透传
  `NOVEL_COORDINATOR_MODE / CHAPTER_MOCK_MODE`；本地九段真实服务复跑
  **318/318**、各段 exit 0。
- 当前产品阶段：A1 / A2 已验收；C1-A-REV-02、C1-B-A1-REV-01、C1-B-A2、
  C1-B-A3、C1-B-B1-A-REV-01 本地复审通过（均未推送、未过远端 CI）；
  C1-B-B1-B1-REV-01、C1-B-B1-B2 本地复审通过；
  C1-B-B2-A-REV-01、C1-B-B2-B 本地复审通过；
  C1-B-B2-C 本地复审通过；
  C1-B-B3-A 本地复审通过；
  C1-B-B3-B 本地复审通过；
  C1-B-B3-C 本地复审通过；
  C1-B-C-A-REV-01 本地复审通过；
  C1-B-C-B 本地复审通过；C1-B-C-C 本地复审通过；
  C1-B-C-D 本地复审通过；
  C1-B-C-E 本地复审通过；
  C1-B-D-A 本地复审通过；C1-B-D-B 本地复审通过；
  C1-B-D-C-A-REV-01、C1-B-D-C-B、C1-B-D-C-C-REV-01、
  C1-B-D-C-D-REV-01、C1-B-D-C-E-REV-02 本地复审通过；
  C1-B-D-C-F-REV-01 本地复审通过；
  C1-B-D-C-G 结构编辑草稿模型本地复审通过；
  C1-B-D-C-H-A-REV-02 本地复审通过；
  C1-B-D-C-H-B-A 新增 / 删除节点 UI（REV-01）本地复审通过；
  C1-B-D-C-H-B-B-A 同级前移 / 后移 UI 本地复审通过；
  C1-B-D-C-H-B-B-B 改父 UI 本地复审通过；
  C1-B-D-C-H-B-B-C-A 同级拖拽重排 UI 本地复审通过；
  C1-B-D-C-H-C-A-REV-01 结构持久化 E2E 本地复审通过（七段总 E2E 241）；
  C1-B-D-D-A binding + projection 编排服务本地复审通过（workflow 882 / 全量 2038）；
  C1-B-D-D-B binding / projection 初始化 API 本地复审通过（web 852 / 全量 2052）；
  C1-B-D-D-C 绑定初始化严格客户端本地复审通过（web 868 / 全量 2068）；
  C1-B-D-D-D-A 绑定状态只读 API 本地复审通过（web 878 / 全量 2078）；
  C1-B-D-D-D-B 绑定状态严格客户端本地复审通过（web 892 / 全量 2092）；
  C1-B-D-D-D-C Work 绑定初始化 UI 经 REV-01 本地复审通过（web 907 / 全量 2107）；
  C1-B-D-D-D-D Work 绑定初始化 E2E 本地复审通过（八段 E2E 251）；
  C1-C-A Composer Agent 契约经 REV-01 本地复审通过；
  C1-C-B Story Bible 可读地点标题本地复审通过
  （workflow 916 / 全量 2141）；
  C1-C-C Composer DB 输入装配与纯调用本地复审通过
  （workflow 933 / 全量 2158）；
  C1-C-D Composer 合同持久化经 REV-01 本地复审通过
  （workflow 952 / 全量 2177）；
  C1-C-E Writer 输入服务经 REV-01 本地复审通过
  （workflow 974 / 全量 2199）；
  C1-C-F Writer 候选持久化与 Reviewer 入队本地复审通过
  （workflow 990 / 全量 2215）；
  C1-C-G C1 chapter.draft 路由首次复审不通过；
  C1-C-G-REV-01 复审不通过；
  C1-C-G 经 REV-02 本地复审通过（workflow 1020 / 全量 2245）；
  C1-C-H 绑定作品章节工作台 E2E 本地复审通过
  （workflow 1023 / 全量 2249 / 九段 E2E 261）；
  C1-C 完成；
  C1-D-A Story Memory 快照首次复审不通过（accepted fact 被摘要存在性过滤）；
  C1-D-A-REV-01 facts / summaries 解耦本地复审通过
  （workflow 1042 / 全量 2268 / 九段 E2E 261）；
  C1-D-B Continuity Agent 契约与确定性 Mock 经 REV-01 本地复审通过
  （workflow 1065 / 全量 2291 / 九段 E2E 261）；
  C1-D-B-REV-01 输入校验顺序本地复审通过
  （workflow 1067 / 全量 2293 / 九段 E2E 261）；
  C1-D-C Continuity 候选只读输入装配与纯调用首次复审不通过
  （workflow 1087 / 全量 2313 / 九段 E2E 261）；
  C1-D-C-REV-01 `maxChapters` 运行时校验本地复审通过
  （workflow 1090 / 全量 2316 / 九段 E2E 261）；
  C1-D-D-A Continuity 审阅持久化表结构与约束首次复审不通过
  （workflow 1113 / 全量 2339 / 九段 E2E 261）
  C1-D-D-A-REV-01 issue 数量一致性本地复审通过
  （workflow 1118 / 全量 2344 / 九段 E2E 261）
  C1-D-D-B Continuity 成功结果原子持久化服务本地复审通过
  （workflow 1136 / 全量 2362 / 九段 E2E 261）
  C1-D-D-C-A Continuity run 生命周期结构首次复审不通过
  （workflow 1149 / 全量 2375 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-C-A-REV-01 新 run 首尝试强制本地复审通过
  （workflow 1153 / 全量 2379 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-C-B Continuity review 生命周期纯服务首次复审不通过
  （workflow 1173 / 全量 2399 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-C-B-REV-01 renew 过期竞态错误归一化本地复审通过
  （workflow 1175 / 全量 2401 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-C-C Continuity review running start / success completion 本地复审通过
  （workflow 1191 / 全量 2417 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-A Continuity review Provider 执行编排本地复审通过
  （workflow 1206 / 全量 2432 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-B Continuity review 显式 retry 执行本地复审通过
  （workflow 1216 / 全量 2442 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-C Continuity review 执行遥测首次复审不通过
  （workflow 1222 / 全量 2448 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-C-REV-01 执行遥测运行时校验本地复审通过
  （workflow 1231 / 全量 2457 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-D Continuity review 任务幂等入队首次复审不通过
  （workflow 1243 / 全量 2469 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-D-REV-01 入队幂等优先与原子边界本地复审通过
  （workflow 1249 / 全量 2475 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-E 任务输入与执行适配器本地复审通过
  （workflow 1263 / 全量 2489 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-F Provider 调用采集器与 llm_call_logs 本地复审通过
  （workflow 1279 / 全量 2505 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-G Continuity review WorkflowDefinition 本地复审通过
  （workflow 1295 / 全量 2521 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-H Continuity review Worker runtime 首次复审不通过
  （workflow 1303 / 全量 2537 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-H-REV-01 Worker runtime 测试隔离本地复审通过
  （worker 75 / 全量 2537 / 九段 E2E 261 / 专用临时库队列隔离）
  C1-D-D-D-I Continuity review 只读 API 首次复审不通过
  （web 923 / 全仓 2553 / 无 migration）
  C1-D-D-D-I-REV-01 稳定错误码白名单本地复审通过
  （web 925 / 全仓 2555 / 补 PROVIDER_ERROR + LEASE_EXHAUSTED）
  C1-D-D-D-J Continuity review 严格只读 client 本地复审通过
  （web 947 / 全仓 2577 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-K Continuity review 只读 UI 本地复审通过
  （web 965 / 全仓 2595 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121）
  C1-D-D-D-L Continuity review 自动轮询经 REV-01 本地复审通过
  （web 981 / 全仓 2611 / workflow 1303 / worker 75 / 无 migration）
  C1-D-D-D-M Continuity review browser E2E 本地复审通过
  （新增 10 条 @continuity-review；九段 E2E 261 → 271；web 981 /
  全仓 2611 / workflow 1303 / worker 75 / 无 migration）
  C1-D-D-D-N Continuity review 显式入队 API / client 本地复审通过
  （web 1000 / 全仓 2630 / workflow 1303 / worker 75 / 九段 E2E 271 /
  空库 25 / 35 / 40 / 121 / 无 migration）
  C1-D-D-D-O Continuity review 显式入队 UI 与浏览器 E2E 本地复审通过
  （web 1012 / 全仓 2642 / workflow 1303 / worker 75 / E2E 283 /
  空库 25 / 35 / 40 / 121 / 无 migration）
  C1-D-D-D-P 真实 Worker 全链 E2E 本地复审通过
  （新增 3 条 @c1-writing；E2E 283 → 286；web 1013 / 全仓 2643 /
  workflow 1303 / worker 75；无 migration；失败隔离走
  AgentInputInvalidError 非重试路径，attemptCount=1、Provider 0、
  1 条 failed run 0 issue；终态失败提供「重新读取」且只 GET 同一 task/run）
  卡内代码、真实 Worker 全链与独立完整 E2E 均已收口；下一步必须由用户
  决定连续性问题如何处置，问题处置、自动重试、采纳、写回与自动入队继续后移
  C1-D-D-D-Q-A Continuity 问题处置核心本地复审通过
  （新增 migration + 处置服务 + 14 条真实 PostgreSQL 测试；
  workflow 1303 → 1317 / 全仓 2643 → 2657 / web 1013 / worker 75 /
  九段 E2E 286 / 空库 25 / 35 / 40 / 121 → 26 / 36 / 42 / 122；
  仅 handled / ignored 首次不可变处置，未接 API / client / UI，
  不生成修订候选、不改正文 / 候选 / 正式版本 / Story Bible / Entity /
  WorkSetting、不自动重试或采纳；下一步 Q-B HTTP API / client）
  C1-D-D-D-Q-B Continuity 问题处置 API / client 本地复审通过
  （GET issue 只新增 `id` 与 `disposition(null|{decision,decidedAt})`；
  新增处置 POST：首次 201 / 同决定 200 dedup / 不同决定 409 / 归属与旧 run
  统一 404 / 400 / 401 / 403 / no-store；严格 client
  `saveContinuityIssueDisposition`，本地非法参数零请求；
  web 1013 → **1039** / 全仓 2657 → **2683** / workflow **1317** /
  worker **75** / 九段 E2E **286** / 空库 **26 / 36 / 42 / 122**；
  不加页面按钮、不生成修订候选、不改正文 / 候选 / 版本 / Story Bible /
  Entity / WorkSetting、不改 Q-A schema / 触发器 / 服务语义、无 migration）
  C1-D-D-D-Q-C Continuity 问题处置 UI / 浏览器 E2E 本地复审通过
  （未处置 issue 显示「标记已处理 / 忽略」与一次性「首次决定不可撤销」；
  已处置只显示徽标与时间；只调 Q-B `saveContinuityIssueDisposition`，
  成功立即真实 GET、不乐观伪造；同 tick 双击 1 次 POST；
  409 / 404 固定提示并重读、5xx / 网络局部重试、切换 / 重新读取 / 卸载
  abort 与迟到隔离；web 1039 → **1046** / 全仓 2683 → **2690** /
  workflow **1317** / worker **75** / 九段 E2E 286 → **296** /
  空库 **26 / 36 / 42 / 122**；无 migration、无 workflow / worker /
  Coordinator 变更；不自动采纳 / 写回、不生成修订候选、不加撤销 / 改判）
  C1-D-D-D-R-A Continuity 修订 Agent / 内存草稿本地复审通过
  （`novel.continuity.revision@1.0.0` + 确定性 Mock + 只读 RepeatableRead
  prepare + 事务外单次调用；只接受最新 `succeeded + passed=false` run 的
  单条未处置 issue；服务端 `countWords` 重算并校验完整替换 / 1200..200000
  字符 / 与原文不同 / evidence 逐字匹配 / summary 1..1000；唯一新错误码
  `CONTINUITY_REVISION_ISSUE_NOT_OPEN` 409；workflow 1317 → **1343** /
  全仓 2690 → **2716** / web **1046** / worker **75** / 九段 E2E **296** /
  空库 **26 / 36 / 42 / 122**；零业务表写入、不建 task、不写
  `llm_call_logs` / audit / `task_contexts`，不接 API / client / UI /
  Worker / Coordinator / Runtime / ToolWorkflow；下一步持久化 / commit 卡）
  C1-D-D-D-R-B Continuity 修订候选持久化本地复审通过
  （新增 append-only `novel_continuity_revision_candidates` + migration +
  `createNovelContinuityRevisionCandidate`：R-A 只读 prepare → source snapshot
  digest → 同键幂等（Provider 0 次）→ 事务外 Provider 恰 1 次 → runWorkWrite
  内重跑全部门禁 / 重算 digest 比较 / 重验输出 → INSERT；来源变化统一 409
  `CONTINUITY_REVISION_SOURCE_CHANGED` 零写入；复合外键 + INSERT guard +
  UPDATE / DELETE 拒绝；14 条真实 PostgreSQL 测试；workflow 1343 →
  **1357** / 全仓 2716 → **2730** / 九段 E2E **296** /
  空库 26 / 36 / 42 / 122 → **27 / 37 / 44 / 131**；
  不写现有候选 / 正式版本 / Story Bible / Entity / WorkSetting，不建 task、
  不接 API / client / UI / Worker / Coordinator；下一步作者可见的候选选择 /
  采纳或正式版本 commit 卡）
  C1-D-D-D-R-B-REV-01 schema / guard 引用完整性修复本地复审通过
  （补 `NovelContinuityRevisionCandidate` + ReviewRun / ReviewIssue Prisma
  model 与八处反向 relation；列 / @map / 唯一键 / 索引名 / 复合外键对齐，
  prisma validate / generate 通过，三张 continuity 表 migrate diff 为空；
  INSERT guard 增加 `source_revisions` 与 Story Bible version 七类
  artifactId / revisionNo 逐项比对；新增交换 / 篡改 revision / 换合法
  artifactId 负例与精确七项正例；workflow 1357 → **1358** / 全仓 2730 →
  **2731** / 九段 E2E **296** / 空库 **27 / 37 / 44 / 131**；
  服务、幂等、digest、append-only 与 Q-A / Q-B / Q-C / R-A 行为不变）
  C1-D-D-D-R-C Continuity 修订候选 API / client 本地复审通过
  （新增作者会话下的 GET|POST
  `.../continuity-review/issues/:issueId/revision-candidate`：POST body 恰
  `{runId}`、Provider 仅服务端配置、复用 R-B 服务（201 首次 / 200 同快照幂等 /
  409 来源变化 / 409 问题已处置 / 404 统一归属链）；GET 读取该 issue 最新候选，
  无候选 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；严格 20 字段 DTO、
  no-store、Origin / session / UUID / unknown-field 门禁；web 新增严格
  types / parser / `fetchContinuityRevisionCandidate` /
  `createContinuityRevisionCandidate`，本地非法零请求、GET dedup=false、
  POST 200/201 dedup 一致、signal、稳定错误码、不写 URL / storage / 日志；
  route **12** + client **16** 条测试；不接 UI / React / 浏览器 E2E / Worker /
  Coordinator / Runtime / ToolWorkflow，不改 R-B migration / guard / service
  与 Q-A / Q-B / Q-C、chapter candidates / versions、Story Bible / Entity /
  WorkSetting；无 migration；Codex 独立复跑 route 12/12 + client 16/16、
  全仓 2759、九段 E2E 296、空库 27 / 37 / 44 / 131、静态 / build /
  whitespace，两项灵敏度独立命中）
- C1-D-D-D-R-D Continuity 修订候选 UI 经 REV-01 本地复审通过：章节工作台只在
  continuity run `succeeded + passed=false`、issue 未处置、且该 issue 候选 GET
  明确 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 时显示「生成修订候选」；已有候选
  只读展示 changeSummary / addressedIssueEvidence / content / wordCount /
  createdAt 与七类来源摘要；POST 只带 `{runId}`，201 / 200 dedup 一致，同 tick
  双击仅 1 次，在途只锁当前 issue；409 问题已处置 / 来源变化、404、502、5xx /
  网络均局部隔离；切换候选 / 重新读取 / 卸载 abort + epoch，迟到响应不污染；
  纯文本、390×844 不溢出、不写 URL / storage / 日志；不自动生成 / 重试 /
  处置 / 采纳 / 替换正文；新增 helper **17** 条单测与浏览器 **11** 条 E2E；
  web 1074 → 1091、全仓 2759 → 2776、九段 E2E 296 → 307、空库
  27 / 37 / 44 / 131；不改 R-C route / service / parser、Q-A / Q-B / Q-C、
  chapter candidates / versions、Story Bible / Entity / WorkSetting、
  Worker / Coordinator / Runtime / ToolWorkflow；无 migration；REV-01 修复
  终态 run 在页面隐藏期间 ready 时永不补读：run succeeded 注册
  `visibilitychange` + `window focus`，恢复可见仅补读 idle / error 且无在途的
  issue，hidden 不发请求、不轮询，同 tick 双事件最多 1 次 GET；Codex 独立
  复跑目标 E2E 11/11、全仓 2776、九段 E2E 307、空库 27 / 37 / 44 / 131、
  lint / typecheck / build / whitespace，受控文件 Prettier 通过。按用户要求
  R-D 复审后停止，不创建下一卡
- C1-D-D-D-R-E-A 修订候选提交为正式章节版本（本地复审通过）：
  `chapter_versions.source` 增加 `revision` 与 `source_revision_candidate_id`；
  `revision` 同时绑定原章节候选与该修订候选，三来源列组合由一条 CHECK 精确
  约束，修订候选部分唯一，复合外键拒绝跨 Work / Chapter；新增
  `commitNovelContinuityRevisionAsChapterVersion`，在单个 `runWorkWrite` 内
  锁 Work / chapter / revision / source candidate，重读最新正式版本，逐字复制
  `content` / `wordCount` 追加新版本，来源候选只做一次 `candidate → adopted`，
  章节 `in_review`，写脱敏审计；同修订候选重放幂等（章节后来 finalized 也
  一样），来源候选已 adopted → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，
  不存在 / 跨作者 / 错链统一 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`，
  章节 finalized / abandoned → 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；
  **不重新检查 issue disposition**，已保存候选在 issue handled / ignored 后仍可
  提交；不接 API / UI / Worker / Coordinator / Runtime，不改 R-A / R-B / R-C /
  R-D、Q-A / Q-B / Q-C、既有 adopt / human / finalize，不自动采纳；
  新增 migration **1** 与真实 PostgreSQL **16** 条；workflow 1358 → **1374**、
  全仓 2776 → **2792**、九段 E2E **307**、空库
  28 / 37 / 44 / 131（CHECK 总数为保持 131，`source_check` 原位替换为三来源
  组合约束）；两项灵敏度先失败后恢复。Codex 独立复跑目标 PostgreSQL
  **16/16**、全仓 **2792**、完整九段 E2E **307**、空库
  **28 / 37 / 44 / 131**、Prisma validate / lint / typecheck / build /
  受控文件 Prettier / whitespace，未发现新缺陷；下一步 R-E-B API / strict client
- C1-D-D-D-R-E-B 修订候选提交 API / strict client 本地复审通过：
  新增作者会话下
  `POST .../continuity-review/issues/:issueId/revision-candidate/commit`，
  body 恰 `{ runId, revisionCandidateId }`，route 不写版本逻辑、直接复用 R-E-A
  `commitNovelContinuityRevisionAsChapterVersion`；R-E-A 服务新增可选
  expected source candidate / run / issue，三项在锁定修订候选的**同一条**
  `SELECT ... FOR UPDATE` 条件内精确匹配，错链统一 404
  `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`，不做事务外预读；首次 201 /
  同修订候选 200 dedup，409 source changed / chapter state / version conflict /
  concurrent，不重查 disposition；响应严格
  `{ version: { versionId, versionNo, wordCount, chapterStatus,
  sourceCandidateId, revisionCandidateId, deduplicated } }`、no-store、
  无正文 / provider / model。web 新增严格类型 / parser /
  `commitContinuityRevisionCandidate`（六 UUID 本地零请求、body exact、
  200/201 dedup 一致、signal、稳定错误码、不写 URL / storage / 日志），
  `versionSourceLabel` 增加 `revision → 修订`；route **12** 条真实 PostgreSQL、
  client **11** 条、service **2** 条期望归属用例；workflow 1374 → **1376**、
  web 1091 → **1114**、全仓 2792 → **2817**、九段 E2E **307**、空库
  **28 / 37 / 44 / 131**；两项灵敏度先失败后恢复。不接 UI / React /
  浏览器 E2E / Worker / Coordinator / Runtime，不改 R-A / R-B / R-C / R-D、
  R-E-A schema / migration、Q-A / Q-B / Q-C、adopt / human / finalize，
  无 migration；Codex 独立复跑目标 route+client 23/23、全仓 2817、完整
  九段 E2E 307、空库 28 / 37 / 44 / 131、lint / typecheck / build /
  受控文件 Prettier / whitespace，两项灵敏度独立命中；下一步 R-E-C
  提交按钮 UI / 浏览器 E2E
- C1-D-D-D-R-E-C 修订候选「提交为正式版本」UI 与浏览器 E2E 本地复审通过：
  只在 revision candidate `present`、source chapter candidate
  `status=candidate`、chapter 非 finalized / abandoned、候选 run / source
  candidate 与页面当前身份一致且本页未成功提交时显示唯一入口；issue
  disposition 不阻断。点击只开确认弹窗，固定说明新增仅追加正式版本、来源候选
  进入已采纳、不自动处置 Continuity 问题、不改 Story Bible / Entity /
  WorkSetting；取消零 POST。确认后只调 R-E-B
  `commitContinuityRevisionCandidate`（六项身份，body 仍恰
  `{ runId, revisionCandidateId }`），201 / 200 dedup 一致；成功不乐观伪造，
  真实 GET 刷新 source candidate / 正式版本并选中最新 / 章节状态，修订候选卡
  只读且入口隐藏，不处置 issue、不写回设定。404 / 409 来源变化 / 章节状态 /
  版本并发冲突固定提示并按范围重读；403 固定权限；502 / 5xx / 网络局部可重试
  并保留确认前内容；401 走会话；不回显正文。同 issue 同 tick 双击 1 次 POST，
  在途只锁当前 issue；提交 POST 独立 epoch / AbortController，切换候选 /
  重新读取 continuity / 成功刷新 / 卸载 abort 并递增，迟到响应静默。新增
  helper / 页面 **20** 条单测与浏览器 **11** 条 E2E；web 1114 → **1134**、全仓
  2817 → **2837**、九段 E2E 307 → **318**、空库 **28 / 37 / 44 / 131**；不改
  R-E-A service、R-E-B API / client / schema / migration、Q-A / Q-B / Q-C、
  adopt / human / finalize、Worker / Coordinator / Runtime，无 migration。
  Codex 独立复跑目标 helper / 页面单测 **20/20**、web typecheck、受控文件
  Prettier、whitespace；并在包含同一 R-E-C 代码的独立升级 worktree 复跑全仓
  **2837**、完整九段 E2E **318**、空库 **28 / 37 / 44 / 131** 与 build，
  未发现阻断项。
- Agent Bridge 已补强自动接力：`passed` 状态下，`next` / `watch` 会消费
  `nextTask`（可选 `nextCard`），在下一张卡唯一存在且工作区干净时自动切换为
  `ready_for_trae`、更新 `baseCommit` 并启动 Trae；缺卡、歧义或脏工作区保持
  `passed` 并在后续轮询重试。

当前本地提交状态一律以 `git status --short --branch` 为准，不在本文硬编码
“ahead / clean”等会随提交立即失效的信息。

> 本文是给新会话、新 Agent 和复审者的短上下文入口。
> 详细契约仍以 `docs/03` / `docs/04` / `docs/08` 和当前代码为准。
> 本文不重复全部历史，只记录当前真相、冻结决策、风险和下一步。

---

## 1. 当前已交付

### 账号、作品与设定中心

- 管理员/作者账号、会话、权限、审计；
- 作品、作品方向、人物、势力、境界、物品、功法；
- 物品持有人、物品事件流水、时间线与冲正；
- 作者归属隔离、管理员普通作品接口 403。

### A1 章节生产闭环

- `generation_tasks` 工作流状态机、租约、心跳、取消、重试、幂等；
- MockProvider / OpenAI 兼容 Provider；
- Planner Agent、Writer Agent；
- 章节合同 `chapter_contracts`、正文候选 `chapter_candidates`；
- 作者采纳候选后生成 append-only 正式版本 `chapter_versions`；
- Worker 常驻循环、provider/model 预检和健康检查；
- 章节列表、工作台、生成轮询、候选预览、采纳；
- Markdown 人工编辑器、人工版本保存；
- 正式版本 diff、历史版本恢复；
- 章节定稿；定稿后人工 revision 会回到 `in_review`。

### A2 连续性事实

- `continuity.extractor@1.0.0`；
- 六类事实候选：人物状态、关系、物品、境界、情节线索、人物位置；
- `chapter_fact_runs`、`chapter_fact_candidates`；
- 只允许定稿章节的当前最新正式版本；
- 同版本幂等、running 租约、attempt_token fencing；
- 提交阶段重新校验定稿状态和最新版本；
- 事实候选 append-only，不自动写回实体；
- 事实提取 API、候选列表/详情、run 状态；
- 默认 Mock 可成功提取空事实；
- 列表使用单条 SQL 保证 `total` 与集合同快照；
- 章节工作台事实审阅区：定稿最新版显式提取、六类筛选、total / truncated 提示、
  两种空态与局部重读；
- 事实候选决策 API：`chapter_fact_decisions`（UNIQUE(candidate_id) + 复合外键 +
  append-only），接受 / 拒绝只记录决定，**不写回任何实体或物品事件**；
  同决定幂等、不同决定 409、过期候选 409；
- 事实列表 / 详情回显 `decision: { value, decidedAt } | null`（单条 SQL LEFT JOIN、
  无 N+1），只暴露 value 与时间，不含 decidedBy；
- 事实审阅区的**决策 UI**：未决定候选显示接受 / 拒绝按钮（只在章节已定稿、
  候选属于当前最新正式版本时出现）；已决显示「已接受」/「已拒绝」徽章与决定时间，
  并声明"决定已记录；当前不会自动修改人物、物品、势力、关系或境界"；
  冲突 / 过期 / 网络错误各有稳定文案且只影响当前候选；
  每条候选独立 in-flight，双击与同时点两个按钮只发一个请求；
  列表有版本身份，切筛选后到达的旧决定响应被完全丢弃。
  **没有**批量决定、撤销、改判或写回入口。

### A2-C-A Reviewer Agent 契约（已验收）

- `reviewer.chapter@1.0.0`：严格输入 / 输出 Schema，正文上限 20 万字符；
- 输入只含章节标识、冻结合同、正文候选、四类安全实体摘要与前章摘要；
- `secret*`、prompt、模型原始响应、Key 等未声明字段一律拒绝；
- 输出为 `passed + issues[]`，问题只允许固定 severity / type 白名单；
- 代码语义校验拒绝空白、超长、非正文子串 evidence、重复 `type + evidence`
  以及 `passed` 与 issues 数量矛盾，统一为 `AGENT_OUTPUT_INVALID`；
- `createChapterReviewerMockProvider()` 默认无问题，可注入固定问题；
- 尚未接入 `chapter.draft`、数据库、API、UI 或 Worker。
- CI #24 绿色；提交 `1482573` 已进入远端 `main`。

### A2-C-B Reviewer 候选审阅执行与持久化（已验收）

- 独立 `chapter.review` 任务：输入只有 `{ candidateId }`，requestId `review:<candidateId>`；
- Writer 候选保存与审阅任务入队在**同一个作品锁事务**内提交，崩溃不会留下没有审阅任务的候选；
- `chapter_review_runs` / `chapter_review_issues`：`UNIQUE(candidate_id)`、
  `UNIQUE(generation_task_id)`、issue 复合外键、结论自洽 CHECK、append-only 触发器；
- issue 只允许写入 running run；succeeded / failed 终态后不可追加，避免 issue_count 失真；
- 固定三步 `load_review_input → run_reviewer → persist_review_result`；
- run 复用：成功跳过、失败重试复用同一行、失去租约的 running 被接管；
- 失败只影响 review task / run，不回滚候选、不改变章节状态与采纳权；
- 取消 / 重试用尽由 `generation_tasks_close_review_run` 触发器兜底，不留永久 running；
- 作者读接口只展示 `chapter.draft` 任务，审阅任务不会成为"最新正文任务"；
- 仍**没有**检查结果 API / UI，`priorSummaries` 固定为空（A2-D 未实现）。

### A2-D-A Summarizer Agent 契约（已验收）

- `summarizer.chapter@1.0.0`：输入只有章节标识、正式版本追溯标识与正文（1..200000 字符）；
- 标题 trim 后必须非空（Schema 兜不住纯空白，`assertSummarizerInput` 在代码侧拒绝）；
- 输出只有 `summary`（1..1000 字符），拒绝未知字段、空白、Markdown 标题与代码块；
- 错误统一 `AGENT_INPUT_INVALID` / `AGENT_OUTPUT_INVALID`，只带路径与固定原因；
- `createChapterSummarizerMockProvider()` 默认输出确定、非空，可注入固定 summary；
- `runChapterSummarizer()` 纯内存：输入校验 → AgentRunner → 专用语义校验；
- **未接**数据库、`chapter.summarize` 任务、Worker、API / UI，Reviewer 的
  `priorSummaries` 仍未接线。

### A2-D-B 定稿章节摘要任务与持久化（已验收）

- 章节定稿与 `chapter.summarize` 任务入队在**同一个作品锁事务**内提交；
- 任务输入只有 `{ sourceVersionId }`，requestId `summary:<sourceVersionId>`；
  provider / model 由 finalize API 在服务端解析，请求体与响应字段不变；
- `chapter_summaries`：`UNIQUE(source_version_id)`、复合外键、
  1..1000 字且 btrim 非空 CHECK、append-only 触发器；
- 固定三步 `load_summary_input → summarize_chapter → persist_summary`；
- 只处理"当前 finalized 且该版本是最新正式版本"；提交阶段再次校验，
  模型调用期间的 revision 会得到 `SUMMARY_SOURCE_VERSION_STALE` 且不写摘要；
- 已有同版本摘要 → skip（不调用模型）；任务重试复用同一 task；
- 失败 / 取消不修改章节、版本、候选、合同或采纳权，不写 audit_logs；
- 仍**没有**摘要读取 API / UI，Reviewer `priorSummaries` 仍固定为空。

### A2-D-B-REV-01 定稿不被摘要配置阻断（已验收）

- finalize 路由对 summary spec 做 best-effort 解析：`MODEL_NOT_CONFIGURED` →
  `summary = null`，**定稿照常成功**，只跳过摘要任务；
- 不伪造 provider / model 占位值，不构造模型请求，不联网，错误不进响应 / 日志 / 审计；
- 配置恢复后，同版本**再次幂等 finalize** 才补齐任务（无手动重建接口）；
- 确定性内部任务按 requestId + taskType + chapterId + inputSnapshot 判同一逻辑任务，
  **不再比较 input_hash**：配置漂移时复用既有 task 且不覆盖其 provider / model；
  旧 task 是否可执行仍由 Worker 预检决定（`TASK_MODEL_CONFIG_MISMATCH`）。

### A2-D-C Reviewer 前章摘要接线（已验收）

- `buildChapterReviewContext` 新增 `loadPriorSummaries()`：一条 SQL 选出
  「同作品 + `chapter_no <` 当前章 + 前章 `finalized` + 摘要对应该章当前最新正式版本」
  的摘要，按 `chapter_no DESC` 取 20 条再反转为升序；
- 当前章 / 未来章 / 跨作品 / 已 revision 的旧摘要都不会进入；
  重新定稿后使用新版本摘要；同一章节只一条；
- 无摘要时为 `[]`（不猜测、不用正文补）；
- `task_contexts` 新增 `chapter_summary` 来源：只记 summary id 与 `第N章摘要`，
  不复制摘要正文；
- 无 migration、无 API / UI。

### C1-A Coordinator Runtime 与动态问答（REV-02 复审通过，本地未推送）

- `novel.coordinator@1.0.0`：严格输入 / 输出 Schema，只允许 `ask_user` / `finish`；
  `ask_user` 允许 0–6 个选项（空数组表示开放式回答；非空时 trim 后非空且不重复），
  `finish` 必须带结束原因；输出中的 SQL / Prisma / 文件路径 / shell / HTML 片段一律拒绝；
- `NOVEL_TOOL_WORKFLOWS`：每个工具声明允许状态、输入 Schema、成功迁移、
  sideEffect、重试上限与超时；Runtime 负责工具白名单、状态迁移、预算、
  重复动作熔断、取消优先、租约 fencing 与落库；
- 超时与租约分离：`leaseAbort` 只响应心跳失败 / 取消 / 真实 fence 失败；
  每次 attempt 的 `attemptAbort` 只负责单次模型硬超时（可注入
  `modelCallTimeoutMs`，生产默认 60 秒）。超时记 `MODEL_TIMEOUT` 可重试调用；
- `novel_agent_calls` 是调用遥测：每次实际调用完成后立即追加（`step_id` 可为空），
  与 step / state 提交解耦；旧 Worker 可补真实调用遥测，但不得写 step / state；
  token 预算统计所有实际调用；
- 失败调用的 usage 保留：Schema 校验失败或内容 JSON 解析失败时，Provider 已返回的
  provider / model / usage / latency 会附在安全错误上并写入调用遥测；只有 Provider
  确实未返回 usage 时才记 0；错误与日志不含 prompt、原始输出或底层异常；
- 租约有效性由 PostgreSQL `clock_timestamp()` 判断，应用时钟漂移不影响 fence；
  `commitSuccess` / `commitFailure` / `failWithoutStep` 的条件 UPDATE 都再次校验
  `lease_until > clock_timestamp()`；
- `novel_runs` / `novel_run_steps` / `novel_agent_calls`：
  CHECK + 触发器保证状态迁移合法、`request_text` / `max_steps` / 归属不可变、
  step 与 call append-only、run 不可删除；
- Worker 新增独立 novel 轮询循环，与 generation 循环共用健康检查端口并合并状态；
- 4 个 API：创建、读取、回答（带 `expectedVersion`）、取消；
  `readNovelRun()` 在 `RepeatableRead` 同一快照读取 run 与最新成功 step；
- `/novel-runs/[runId]` 动态问答页：1s → 2s → 5s 轮询；页面隐藏时初始 tick 与
  后续调度都真正暂停，恢复可见立即补一次并重置退避；回答冲突提示并重取；
- C1-A 只产生 `waiting_user` / `completed` / `failed` / `cancelled`，
  **不产生 `waiting_approval`**；不创建 Work、章节或正文。

### C1-B-A1 故事候选域与 Concept Agent（REV-01 本地复审通过，未推送）

- 迁移 `20261107090000_c1b_a1_novel_artifacts`（同一份未推送迁移内修订，无新增 migration）：
  三张 append-only 候选表 `novel_artifacts` / `novel_artifact_revisions` /
  `novel_artifact_decisions`；复合外键把 revision / decision 钉到同一 run + author；
- 状态与 decision 最终一致性：`approved ⇔ 当前 revision decision = approved`，
  `rejected ⇔ rejected`，`draft / pending_approval ⇒ 当前 revision 无 decision`；
  由 `novel_artifacts_guard` 即时比较 decision 值，并由延迟约束触发器
  `novel_artifact_decision_consistency`（decision AFTER INSERT + artifact
  AFTER INSERT/UPDATE）在提交时再次校验；
- `current_revision` 与 revision 最大编号用**延迟约束触发器**在提交时校验；
- artifact 状态机：`draft → pending_approval → approved | rejected`，
  `rejected → draft`（仅随新 revision），approved 终态且禁止新 revision；
- `novel.concept@1.0.0`：输入只允许 `requestText` / `knownFacts[]` / `authorFocus`，
  输出严格 Schema（1–3 标题、3–6 卖点、1–5 主题、0–5 问题等），
  拒绝 HTML / Markdown / SQL / Prisma / 路径 / shell / 下一步工具 / 数据库写入意图，
  非法输出统一 `AGENT_OUTPUT_INVALID` 且不回显原文；
- `createNovelConceptMockProvider()` 确定性、不读时钟 / Key / 网络、不回显作者原文；
- `createConceptCandidate` / `requestConceptApproval` / `decideConceptArtifact` /
  `readConceptArtifact`：run + artifact 双行锁、`state_version` 与
  `current_revision` 双 fence、内容哈希幂等、同决定幂等 / 不同决定冲突；
- 每次实际模型调用写 `novel_agent_calls`（`call_kind='tool'`，`step_id` 可空），
  只存 provider / model / usage / latency / success / error_code，不存 prompt / 原始输出 / Key；
- 新错误码：`NOVEL_ARTIFACT_NOT_FOUND` / `NOVEL_ARTIFACT_VERSION_CONFLICT` /
  `NOVEL_ARTIFACT_DECISION_STALE` / `NOVEL_ARTIFACT_ALREADY_DECIDED` /
  `NOVEL_ARTIFACT_ALREADY_APPROVED`；跨作者与不存在统一 404；
- `novel_runs` 状态机扩展 `queued / running / waiting_user → waiting_approval`
  与 `waiting_approval → completed / failed / cancelled`；
- **不接** Coordinator / HTTP API / UI / E2E，不创建 Work，不生成其它 Agent。

### C1-B-A2 Coordinator 1.1 与 Concept Tools/API（本地复审通过，未推送）

- `novel.coordinator@1.1.0`：四 action（`ask_user` / `call_tool` /
  `request_approval` / `finish`）与四 tool 严格配对；顶层与 `input` 都拒绝未知字段；
  `focus` / `artifactId` / `revisionNo` 的互斥、格式与长度校验；保留 1.0.0；
- Runtime 从数据库推导 allowedTools（无 artifact / draft / rejected、draft、
  approved / pending_approval、waiting_approval 四种视图），不信任模型；
  `concept.generate` 与 `artifact.request_approval` 在 `waiting_approval` 一律拒绝；
- `concept.generate` / `artifact.request_approval` 注册为 ToolWorkflow：
  模型调用在长事务外，完成后立即写 `call_kind='tool'` 脱敏遥测；
  单步事务内 run 行锁 + `state_version` / `locked_by` / 数据库时钟 lease /
  取消优先 fence，artifact / revision / step / run 同事务提交，任一失败整体回滚；
- 旧 Worker 晚返回只保留真实调用遥测，不覆盖 artifact / step / run；
- GET `/api/novel-runs/:runId/artifacts/concept` 只读 DTO（无 prompt / provider /
  租约）；decision API 白名单 `{expectedVersion, revisionNo, decision}`，
  201/200/409/404/401/403/Origin；畸形 id 与跨作者统一 404；
- `createNovelMockProvider()` 按 system prompt 身份分派 Coordinator / Concept，
  未知 Agent 直接 `MODEL_INVALID_RESPONSE`，不静默回落；
- 全量单测 **1246**（新增 16）；E2E 160；空库 16 migrations / 29 表 /
  27 触发器 / 86 CHECK；**不改表**；
- 不含 Concept UI / World / Character / Plot / Outline / Work 绑定。

### C1-B-A3 Concept 候选 UI（本地复审通过，未推送）

- `NOVEL_COORDINATOR_MODE`（`mock-questions` 默认 / `mock-concept`）：
  Worker 仅在 mock 分支按模式构造组合 Provider；缺省保持既有问答行为，
  非法值在构造 Provider 前以 `WorkerConfigError` 失败且不回显原值；
- Concept 候选卡展示全部候选字段与 `版本 vN · revision N`，状态覆盖
  draft / pending_approval / approved / rejected、读取中、404 信息态、
  局部读取失败（保留已有候选 + 重新读取）；
- 批准 / 退回按钮只在 run `waiting_approval` 且候选 `pending_approval` 时出现；
  提交中两按钮禁用，双击 / 同时点两个按钮只发一个 decision；
- 决策成功后只更新当前候选状态并以服务端重读为准；409 / stale 冲突提示后
  自动重新读取 run + artifact；读取失败不清空已有候选；
- run 与 artifact 使用两条独立单调序号 + AbortController，迟到响应不覆盖；
  页面隐藏暂停轮询，恢复可见立即刷新；
- 所有候选字段走 React 文本节点（`pre-wrap`、`overflow-wrap: anywhere`），
  无 `dangerouslySetInnerHTML`；
- 前端 DTO 严格解析：拒绝未知字段（`stateSummary` / `lock` / `provider` 等）、
  非法 status / decision、`revisionNo !== currentRevision`、空 / 超长与越界数组；
  decision 请求体只发送 `{expectedVersion, revisionNo, decision}`；
- 全量单测 **1273**（web 488 / workflow 467 / works 132 / auth 95 / worker 66 /
  shared 15 / db 10）；浏览器 E2E **170**（既有 160 + Concept 10）；
  空库 16 migrations / 29 表 / 27 触发器 / 86 CHECK；**不改表**；
- 不含 World / Character / Plot / Outline、Work 绑定、增量编辑、撤销 / 改判、
  RAG / 图谱、新 Agent 或新 migration。

### C1-B-B1-A Worldbuilding artifact 与 Agent（REV-01 本地复审通过）

- 新增 migration `20261107120000_c1b_b1a_world_artifact`（不改已验收历史迁移）：
  `artifact_type` 扩展为 `concept | world`，revision `schema_version` 扩展为
  `concept@1.0.0 | world@1.0.0`；空库 **17 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- `novel_artifact_revisions` 新增 `depends_on_artifact_id` / `depends_on_revision_no`，
  自引用复合外键指向 `(artifact_id, revision_no)`；`novel_artifact_revisions_guard`
  要求 world revision 依赖同一 run / author、已 approved、current revision 匹配的
  concept，concept revision 不允许携带依赖；
- `novel.world@1.0.0`（工具名 `world.generate`，本卡未接 Runtime）：
  输入只允许 `requestText` / `knownFacts[]` / `authorFocus` / `approvedConcept`；
  输出 `overview` / `coreRules` 3–8 / `locations` 3–10 / `factions` 2–8 /
  `history` / `constraints` 3–8 / `openQuestions` 0–5；
  拒绝 HTML / Markdown / SQL / Prisma / 路径 / shell / 工具名 / 写库意图与正文类输出；
- `createNovelWorldMockProvider()` 确定性、不联网、不读时钟 / Key、不复制作者原文；
- `prepareWorldCandidate` / `commitWorldCandidate` / `requestWorldApproval` /
  `decideWorldArtifact` / `readWorldArtifact` / `readWorldArtifactByRun`：
  依赖门禁、run + artifact 双锁、`state_version` + `current_revision` 双 fence、
  规范 JSON 哈希幂等、同决定幂等、跨作者 404；
- 无 approved concept / draft / rejected → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；
  world `approved` 为终态，`rejected` 后允许 revision N+1；
- 旧 Worker 晚返回只保留 `call_kind='tool'` 脱敏遥测，不写 world / step / run state；
- 全量单测 **1314**（workflow 508 = 既有 505 + 3 条 REV-01 交叉配对用例）；
  浏览器 E2E 仍 **170**（本卡无 UI）；不含 Coordinator / API / UI / Work /
  Character / Plot / Outline。
- **Codex 复审不通过（2026-11-07）**：真实 PostgreSQL 可提交
  `artifact_type = world` 且 `schema_version = concept@1.0.0` 的 revision。
  `novel_artifact_revisions_schema_version_check` 只检查两个允许值，没有校验
  schema 与 artifact type 的对应关系。
- **C1-B-B1-A-REV-01 已修复**：在同一份未推送 migration 内让
  `novel_artifact_revisions_guard` 强制 `concept → concept@1.0.0`、
  `world → world@1.0.0`，未知 type 继续拒绝，不放宽任何既有约束；
  新增两条错误配对回滚用例与一条正确配对成功用例；
  删除交叉检查后两条错误配对用例失败（灵敏度已捕获）。
- **Codex REV-01 复审通过（2026-11-07）**：全新空库迁移、workflow 508、
  全量单测 1314、format / lint / typecheck / build 与 whitespace check 均通过；
  交叉约束没有放宽现有依赖、append-only、decision 一致性与 revision 单调性。

### C1-B-B1-B1 Worldbuilding Coordinator 与确认 API（REV-01 本地复审通过）

- Coordinator 升至 `novel.coordinator@1.2.0`：四个 action 不变，工具集合扩展为
  `ask_user → ask_user`、`call_tool → concept.generate | world.generate`、
  `request_approval → artifact.request_approval`、`finish → finish`；
  1.1 契约保留供历史测试，生产 Runtime 固定 1.2；
- Runtime 每次从数据库实时读取 concept / world 两个 artifact，计算 allowedTools：
  无 / rejected Concept → 概念生成；Concept draft → 送审；approved 无 World →
  `world.generate`；World draft → 送审；World rejected → 重新生成；
  World approved → 只允许问答 / finish；模型越权在调用工具前以
  `NOVEL_RUN_TOOL_NOT_ALLOWED` 拒绝；
- `world.generate` 注册为 ToolWorkflow：事务外 `prepareWorldCandidate` +
  立即脱敏遥测，单步事务内 `commitWorldCandidate` 与 step / run 一起提交；
  旧 Worker 晚返回只留真实调用遥测；
- `artifact.request_approval` 改为类型无关路由：按 `artifactId + runId + authorId`
  锁定真实 artifact，类型只来自数据库，随后分派 concept / world；decision 路由
  同理由服务端识别类型，请求体仍是 `{expectedVersion, revisionNo, decision}`；
- 新增 `GET /api/novel-runs/:runId/artifacts/world`：12 字段白名单、`no-store`、
  不返回 stateSummary / prompt / provider / model / 租约；跨作者 / 无候选 / 错 run
  统一 404；
- `NOVEL_COORDINATOR_MODE` 新增 `mock-world`；组合 Mock 按 system prompt 分派
  Coordinator / Concept / World，未知 Agent 直接失败；非法配置仍在构造 Provider 前失败；
- 不新增 migration；空库保持 **17 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 全量单测 **1347**（workflow 533、web 496、worker 66、auth 95、works 132、
  shared 15、db 10）；浏览器 E2E 回归 **170**；
- 不含 World UI / 新 E2E、Work 绑定、Character / Plot / Outline 或正式设定写回。
- **Codex 首次复审不通过（2026-11-08）**：`NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1`
  的 tool 枚举使用全局 `NOVEL_ALLOWED_TOOLS`，因此新增 `world.generate` 后
  1.1 Schema 也会接受它。`AgentRunner` 直接运行 1.1 已复现
  `call_tool + world.generate` 被 Schema 接受；语义 validator 能拒绝，但不能代替
  独立 Schema 边界。创建 `C1-B-B1-B1-REV-01` 冻结 1.1 工具集合。
- **C1-B-B1-B1-REV-01 修复（本地复审通过）**：
  `NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1` 的 `tool` 枚举改用
  `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`，Schema 层只接受
  `ask_user / concept.generate / artifact.request_approval / finish`；
  1.2 继续使用包含 `world.generate` 的新集合；生产 Runtime 仍固定 1.2。
  新增 4 条独立边界用例（1.1 枚举断言、`AgentRunner` 1.1 拒绝 world、
  1.1 接受 concept、1.2 接受 world）；全量单测 **1347**（workflow 533），
  E2E 170，空库 17 / 29 / 27 / 87 不变。
- **Codex REV-01 复审通过（2026-11-08）**：1.1 输出 Schema 只含
  `ask_user / concept.generate / artifact.request_approval / finish`，1.2 才含
  `world.generate`；`AgentRunner` 正反用例有效。workflow 533、全量 1347、
  静态检查、build 与 whitespace check 均通过。

### C1-B-B1-B2 Worldbuilding 候选 UI 与浏览器 E2E（本地复审通过）

- `apps/web/src/lib/api.ts` 新增 World 严格 DTO / Parser / `fetchWorldArtifact` /
  `decideWorldArtifact`：12 字段白名单、内容数量 / 长度边界、UUID、
  `currentRevision === revisionNo`、schema / source agent、decision 状态自洽、
  时间戳可解析；未知字段拒绝；解析失败收敛 `INTERNAL_ERROR`，404 保留
  `NOVEL_ARTIFACT_NOT_FOUND`；decision 请求体仍只有
  `{expectedVersion, revisionNo, decision}`，响应复用通用严格解析；
- `apps/web/src/lib/novel-world-view.ts` 固定状态文案、按钮双门禁
  （run `waiting_approval` + World `pending_approval`）、版本文案、
  批准 / 退回提示、404 信息态、冲突码与旧请求序号判定；
- `/novel-runs/[runId]` 新增 World 卡：Concept approved 后才读取 World；
  run / Concept / World 各用独立单调序号 + AbortController；World 依赖
  conceptArtifactId + conceptRevisionNo 校验；hidden 暂停、visible 立即刷新；
  冲突后重读 run + concept + world；读取失败保留已加载候选并显示局部重试；
  全部字段纯文本渲染，无 `dangerouslySetInnerHTML`；
- 浏览器 E2E 新增 12 条 `@world`：真实批准 / 退回闭环、双击去重、409 重读、
  404 信息态、局部重试、XSS 纯文本、hidden / visible、迟到响应、375 宽、
  未批准 Concept 与按钮双门禁；
- E2E 编排改为三段：`mock-questions`（非 `@concept` / `@world`）、
  `mock-concept`（`@concept`）、`mock-world`（`@world`），每段干净数据库
  与同一套凭据准备流程；
- 不新增 migration；空库保持 **17 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 全量单测 **1374**（web 523 = 既有 496 + 27 World / UI 用例）；
  浏览器 E2E **182** = 既有 170 + 12 `@world`；
- 灵敏度：① 去掉 `canDecideWorldArtifact` 的 run 状态门禁 → 按钮门禁用例失败；
  ② 移除 World 序号 / abort（并移除 readWorld 内 run / Concept 序号兜底）
  → 迟到 World 用例实际渲染成「旧世界观」并失败；恢复后两用例与全量套件重新通过；
- 不含 Work 绑定、Character / Plot / Outline、正式 WorldSetting / Entity 写回、
  增量编辑、撤销 / 改判、RAG / 图谱。
- **Codex 复审通过（2026-11-08）**：严格 DTO、候选卡、三路请求隔离、
  冲突重读、404 / 局部错误、XSS 与 12 条 `@world` E2E 均成立；全量 1374、
  E2E 182、空库计数、静态检查与 build 通过。

### C1-B-B2-A：Characters artifact 与 Agent（REV-01 本地复审通过）

- 新增 migration `20261108090000_c1b_b2a_characters_artifact`：
  `artifact_type` 扩展 `characters`；revision `schema_version` 扩展
  `characters@1.0.0`；`novel_artifact_revisions_guard` 增加 characters 分支，
  要求依赖同一 run / author、已 approved、current_revision 匹配的 world，
  禁止直接依赖 concept，拒绝 draft / rejected / pending_approval world；
- `packages/workflow/src/novel/characters-agent.ts`：`novel.characters@1.0.0`，
  严格输入 `requestText` / `knownFacts` / `authorFocus` /
  `approvedConcept` / `approvedWorld`；输出 `characters` 2..12、
  protagonist 1..3、personality 2..6 去重、relationships 0..12、
  characterKey / name 唯一与 slug 约束；危险文本统一 `AGENT_OUTPUT_INVALID`，
  不回显作者原文；
- `characters-mock.ts`：确定性 3 人（protagonist / antagonist / supporting +
  相互 relationship），不联网、不读时钟 / Key、不复制作者输入；
- `characters-service.ts`：prepare / commit / requestApproval / decision / read；
  `loadApprovedWorld` 只读 approved world 当前 revision 与其 pinned approved
  concept；commit 双 fence（`state_version` + `current_revision`）+
  规范 JSON 内容哈希幂等；旧 Worker 晚返回只留脱敏遥测；跨作者统一 404；
- 不接 Coordinator / HTTP API / UI / E2E，不创建 Work / Entity，不写回正式设定；
- 空库 **18 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 全量单测 **1420**（workflow 579 = 533 + 46，web 523 不变）；
- 浏览器 E2E 回归 **182**（三段全绿；本卡无 UI 变更）；
- 灵敏度：① 同时移除 prepare / commit 的 world `status='approved'` 过滤
  → 依赖门禁用例失败（数据库 guard 仍兜底）；② 移除 characters
  approved 终态门禁 → 「approved 后禁止继续生成」用例失败；恢复后 46 条
  characters 用例重新全绿。
- **Codex 首次复审不通过（2026-11-08）**：`readCharactersArtifact` 只按
  artifactId + runId + authorId 查询，没有限定 `artifact_type='characters'`。
  真实 PostgreSQL 已复现同一 run 的 World id 被当作 Characters view 返回；
  `readConceptArtifact` 也有同类问题。创建 `C1-B-B2-A-REV-01`，统一收口
  Concept / World / Characters read-by-id 的类型过滤与 404 语义。

#### C1-B-B2-A-REV-01：typed reader 类型隔离（本地复审通过）

- 无 migration、无表 / 约束 / 列变更，空库保持 18 / 29 / 27 / 87；
- 三个 read-by-id 在查询条件中限定期望 `artifact_type`
  （concept / world / characters），并在取回 revision 后校验
  `schema_version` 与 `source_agent` 与 reader 常量一致；
  两层任一不匹配都抛 `NOVEL_ARTIFACT_NOT_FOUND`，不再把异类型内容 cast
  成当前 reader 的 content 类型；
- 同 run 的 Concept / World / Characters 交叉 id、随机 id、跨 run、跨作者
  id 统一 404；by-run reader 既有的 artifact_type 过滤行为不变；
- 新增 9 条类型隔离用例：concept 2（World id → 404、by-run 只返回 concept）、
  world 3（Concept id → 404、Characters id → 404、by-run 空 / 有 world）、
  characters 4（World id → 404、Concept id → 404、随机 / 跨 run / 跨作者
  统一 404、by-run 无 characters 时 404 + 正确类型返回 schema / content）；
- workflow **588**、全量 **1429**；三段 E2E 182（无 UI 变更）；
- 三轮灵敏度：分别临时移除 concept / world / characters read-by-id 的类型条件
  与 revision 身份断言 → 目标用例失败（characters 2、world 2、concept 1），
  恢复后三文件 78 条重新全绿。
- **Codex REV-01 复审通过（2026-11-08）**：三个 read-by-id 均使用
  `artifact_type` 条件，并校验 revision 的 schema / source agent；错误类型、
  随机、跨 run、跨作者统一 404。workflow 588、format / lint / typecheck /
  build 与 whitespace check 通过。

### C1-B-B2-B：Characters Coordinator 与 API（本地复审通过）

- 无 migration；数据域沿用 B2-A 的 `characters` artifact / revision / decision；
- Coordinator 升至 `novel.coordinator@1.3.0`：action 仍为四个，`call_tool` 工具
  集合扩展为 `concept.generate | world.generate | characters.generate`；
- 1.0 / 1.1 / 1.2 输入 / 输出 Schema 与语义校验冻结：新增
  `NOVEL_COORDINATOR_V1_2_TOOL_NAMES`（5 个工具）与
  `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_2`，历史版本不再引用可变全局工具数组；
- 新增 `NOVEL_COORDINATOR_INPUT_SCHEMA_V1_3` /
  `NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_3` / `NOVEL_COORDINATOR_AGENT_V1_3` /
  `validateNovelCoordinatorActionV1_3`；生产 Runtime 固定使用 1.3；
- Runtime `allowedTools` 扩展为 concept → world → characters 三链：无 / rejected
  characters 只允许 `characters.generate`，draft 只允许送审，
  pending_approval / approved 只允许 `ask_user` / `finish`；
  未 approved world 时 `characters.generate` 永远不在白名单；
- `characters.generate` 注册为 ToolWorkflow：事务外 `prepareCharactersCandidate`、
  事务内 `commitCharactersCandidate`，遥测 `call_kind='tool'`，失败整体回滚；
- 通用 `artifact.request_approval` 与 decision 路由扩展到 characters；
  类型只来自数据库 `artifact_type`，Concept / World 原有行为不变；
- 组合 Mock 增加 `characters` 分派（system prompt 身份 `你是 novel.characters`）
  与确定性 `characters` 模式（concept → world → characters 全链）；Worker 配置
  接受显式 `mock-characters`；
- 新增 `GET /api/novel-runs/:runId/artifacts/characters` 与 web `api.ts`
  严格 DTO / `fetchCharactersArtifact`；**本卡不包含 UI**（留给 B2-C）；
- 测试：workflow 601、web 538、全量 **1457**；三段 E2E 182 回归；
- 空库 **18 migrations / 29 表 / 27 触发器 / 87 CHECK** 不变；
- 灵敏度：① 把 1.2 Schema 临时改回全局工具数组 → 1.2 冻结用例失败；
  ② 移除 Runtime 的 world-approved 门禁（把 characters.generate 暴露给未批准
  world）→ 越权拒绝用例失败；恢复后全绿；
- **未做**：Characters 候选 UI / 浏览器 E2E（B2-C）、正式设定写回、Plot /
  Outline / Work 绑定。
- **Codex 复审通过（2026-11-08）**：Coordinator 1.2 冻结、1.3 三链门禁、
  Characters ToolWorkflow、通用审批 / decision、GET API、Mock 与严格 DTO 均成立；
  全量 1457、workflow 601、web 538、E2E 182、空库计数、静态检查与 build 通过。

### C1-B-B2-C：Characters 候选 UI 与浏览器 E2E（本地复审通过）

- 无 migration、无后端契约变更；复用 B2-B 的 GET characters API、通用
  decision API、Runtime 与 `mock-characters`；
- web `api.ts` 新增 `ChapterCharactersDecisionResult` /
  `parseChapterCharactersDecisionResult` / `decideCharactersArtifact`：POST 请求体
  只含 `{ expectedVersion, revisionNo, decision }`，不发 `artifactType`；响应要求
  `status === decision`、两个 UUID、正 revision / runVersion、可解析时间戳与
  boolean `deduplicated`，未知字段一律拒绝，畸形收敛 `INTERNAL_ERROR`，409
  稳定错误码原样抛出；
- 新增 `apps/web/src/lib/novel-characters-view.ts`：四状态中文标签 / 说明、
  `版本 vN · revision N`、`基于世界观版本 vN`、成功提示、404 信息态、
  冲突判定、run `waiting_approval` + artifact `pending_approval` 双门禁、
  三种 role 中文、secret 固定回退、`targetKey` 解析与「未知角色」回退、
  World `artifactId + revisionNo` 依赖比较与旧响应判定；
- `/novel-runs/[runId]` 新增 Characters 卡：World 未 approved 只显示固定等待态
  且不请求；World approved 后才读取 Characters；loading / 404 / 5xx / parser
  失败 / draft / pending / approved / rejected 全覆盖；角色卡展示 role 徽章、
  name / characterKey、identity、appearance、personality、coreGoal、motivation、
  innerConflict、secret 或「未填写故事内秘密」、growthArc、relationships；
  2..12 张按服务端顺序；不显示 prompt / provider / model / stateSummary /
  step decision / 租约 / Key；
- 请求隔离：run / Concept / World / Characters 各用独立单调序号 +
  AbortController；Characters 响应须同时通过 run 序号、Concept 序号、World
  序号与当前 approved World 的 `artifactId + revisionNo` 校验；hidden 暂停、
  visible 立即刷新四处；卸载 abort 并清 timer / listener；同一候选重读不能只靠
  `artifactId` 判新旧；
- 决策：批准 / 退回共用 in-flight ref，双击与同时点两个按钮只发一个 POST；
  409 / stale 后提示并重新读取 run + Concept + World + Characters，
  不清空已有候选；
- 全部字段使用 React 文本节点 + `pre-wrap`，不使用
  `dangerouslySetInnerHTML`；`targetKey` 未知只显示「未知角色」；
- 新增 `apps/web/e2e/novel-characters-flow.spec.ts`（`@characters`，14 条）：
  真实闭环、退回 revision 2 再批准、双击去重、409 重读、
  404 信息态、局部重试、XSS 纯文本、隐藏 / 可见、迟到旧响应、
  375 宽无溢出、World 未批准不请求、按钮门禁、relationship 回退、
  第 13 个角色 / 非法 DTO parser 拒绝；
- E2E 编排扩为四段：`mock-questions`（排除 `@concept|@world|@characters`）、
  `mock-concept`（`@concept`）、`mock-world`（`@world`）、
  `mock-characters`（`@characters`）；每段干净数据库 + 同套凭据，不按调用次数
  或随机值切换 Mock；
- 测试：web **559**（既有 538 + 21 Characters UI / client 用例）、workflow 601、
  全量 **1478**；四段 E2E **196**（160 + 10 + 12 + 14）；
- 空库 **18 migrations / 29 表 / 27 触发器 / 87 CHECK** 不变；
- 灵敏度：① 去掉 `canDecideCharactersArtifact` 的 run 状态门禁 → 按钮双门禁
  E2E 失败；② 去掉 Characters / run / Concept / World 序号 + abort 与
  approved World 依赖校验 → 迟到旧响应用例显示「旧人物」并失败；恢复后全绿；
- **未做**：Work 绑定、Plot / Outline、正式 Entity / 人物资料写回、增量编辑 /
  撤销 / 改判、RAG / 图谱；不推送远端。
- **Codex 复审通过（2026-11-08）**：decision client、角色卡、关系解析、
  四路请求隔离、World 依赖校验、冲突重读、XSS 与 14 条 `@characters` E2E
  均成立；全量 1478、四段 E2E 196、空库计数、静态检查与 build 通过。

### C1-B-B3-A Plot artifact、Agent 与服务层（本地复审通过）

- 新增 migration `20261108091000_c1b_b3a_plot_artifact`：
  `artifact_type` 扩展 `plot`，schema 扩展 `plot@1.0.0`，
  `novel_artifact_revisions_guard` 增加 plot 分支；不放宽任何既有约束；
- `novel.plot` / `plot@1.0.0` / `plot.generate`（未接入 Coordinator，
  `NOVEL_ALLOWED_TOOLS` 不变）：严格输入只允许 `requestText` / `knownFacts` /
  `authorFocus` / `approvedConcept` / `approvedWorld` / `approvedCharacters`；
- `approvedCharacters` 只投影 `characterKey / name / role / coreGoal /
  innerConflict`，`secret` / `relationships` 不进入 Plot；
- 输出主线 / 支线 / 伏笔候选（不是章节或分卷大纲）：
  `premise`、`centralConflict`、`stakes`、`turningPoints` 3..10（ordinal 从 1
  连续）、`climax`、`resolution`、`subplots` 0..6、`foreshadowing` 0..10、
  `openQuestions` 0..6；
- `characterKeys` 1..6、去重、必须命中 approved Characters；
- 拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 /
  写库意图 / 正文 / 章节或分卷大纲 / Story Bible；语义失败保留安全 usage；
- `createNovelPlotMockProvider()` 确定性、不联网 / 时钟 / Key；只读取
  approvedCharacters 的 key 作为引用，输出至少 3 转折 + 1 支线 + 1 伏笔，
  不复制任何上游原文；
- 服务层：`preparePlotCandidate` / `commitPlotCandidate` / `createPlotCandidate` /
  `requestPlotApproval` / `decidePlotArtifact` / `readPlotArtifact` /
  `readPlotArtifactByRun`；run + plot artifact 双锁、
  `state_version` + `current_revision` 双 fence、规范 JSON 幂等、
  approved 终态、rejected 后可生成 N+1、跨作者 / 随机 id / 异类型统一 404；
- 依赖链：prepare 前必须有 approved Characters 当前 revision，并沿 characters
  revision 的 world → concept 依赖链校验；commit 再校验 characters id /
  currentRevision 未变；plot revision 只在数据库记录 characters 依赖，
  不复制整条链；
- 每次实际调用写 `call_kind='tool'` 脱敏遥测；旧 Worker 晚返回只留遥测；
- 测试：workflow **651**（新增 50）、db 10、全量 **1528**；四段 E2E **196**
  回归；空库 **19 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 灵敏度：① 允许 draft / rejected Characters 进入 Plot 生成 → 依赖门禁用例
  失败；② 移除 approved Plot 终态门禁 → 新 revision 用例失败；恢复后全绿；
- **未做**：Coordinator / ToolWorkflow / HTTP / UI / 新 E2E、Work 绑定、
  全书 / 分卷 / 章节大纲、正式 Entity / Story Bible 写回、RAG / 图谱；
  不推送远端。
- **Codex 复审通过（2026-11-08）**：plot artifact / 依赖、Agent 引用校验、
  approved 前置投影、幂等 / 终态、typed reader、旧 Worker fence 与遥测均成立；
  全量 1528、workflow 651、空库 19 / 29 / 27 / 87、静态检查与 build 通过。

### C1-B-B3-B：Plot Coordinator 与确认 API（本地复审通过）

- **无新增 migration**：空库保持 **19 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- Coordinator 新增 `novel.coordinator@1.4.0`（生产 Runtime 固定 1.4）：
  `call_tool → concept.generate | world.generate | characters.generate |
  plot.generate`，其余 action → tool 配对不变；`call_tool` 仍只使用 `focus`，
  `request_approval` 只接受 `artifactId` / `revisionNo`；
- **1.3 冻结**：`NOVEL_COORDINATOR_V1_3_TOOL_NAMES`（6 项）与
  `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3` 供 1.3 输入 / 输出 Schema 与语义校验，
  新增 `plot.generate` 不放宽 1.3；1.0 / 1.1 / 1.2 / 1.3 均可独立回放；
- `NovelRunStateSummary` 增加 `plotArtifact: { artifactId, status, revisionNo } | null`；
  Runtime 每次从数据库重读 concept / world / characters / plot 真实状态并计算
  allowedTools（9 行表见 `docs/08` 36.18）；Characters 未 approved 不得
  `plot.generate`；任一 pending_approval 只允许 `ask_user` / `finish`；
- `plot.generate` ToolWorkflow：事务外 prepare、单步事务 commit（plot artifact /
  revision / step / run 同事务）、依赖失效
  `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`、同内容幂等、rejected N+1、approved 拒绝、
  `call_kind='tool'` 遥测；成功写 `stateSummary.plotArtifact` 与
  `artifactVersions.plot`；
- 通用审批扩展：approval 与 decision 按数据库 `artifact_type` 分派
  concept / world / characters / plot；锁顺序 run → artifact；同决定幂等、不同决定
  409、stale / version 409；跨作者 / 错 run / 随机 id / 错误类型统一 404；
  Concept / World / Characters 字段与状态码不变；
- Mock：`NOVEL_COORDINATOR_MODE` 增加 `mock-plot`（五个显式值）；组合 Provider 按
  `你是 novel.plot` 分派；确定性顺序 Concept → World → Characters → Plot →
  送审 → approved 后 finish，任一 rejected 只重做对应阶段；不联网 / 时钟 / Key /
  回显原文；
- API：新增 `GET /api/novel-runs/:runId/artifacts/plot`，只返回 12 个白名单字段
  （含 characters 依赖 id / revision）与 `no-store`；不返回 prompt / provider /
  model / stateSummary / step decision / 租约 / 正文；decision 路由不变；
- 测试：workflow **670**（新增 19）、web **566**（新增 7）、worker 66、
  全量 **1554**；四段 E2E **196** 回归（本卡无 UI）；空库计数不变；
- 灵敏度见 §8；
- **未做**：Plot 候选 UI / 浏览器 E2E（B3-C）、Work 绑定、全书 / 分卷 / 章节大纲、
  正式 Story Bible / Entity 写回、RAG / 图谱、新 migration、推送远端。
- **Codex 复审通过（2026-11-08）**：1.3 冻结、1.4 四链门禁、Plot ToolWorkflow、
  通用审批、Plot GET API、Mock 与脱敏均成立；独立 workflow 670、全量 1554、
  空库 19 / 29 / 27 / 87、静态检查与 build 通过；全量首跑的一次
  Plot runtime 测试抢 run 竞态在单独重跑 workflow 后消失。

### C1-B-B3-C：Plot 候选 UI 与浏览器 E2E（本地复审通过）

- **无新增 migration**：空库保持 **19 migrations / 29 表 / 27 触发器 / 87 CHECK**；
  不改 Server / Coordinator / Runtime / ToolWorkflow / API / Worker；
- 前端 API：`apps/web/src/lib/api.ts` 新增 Plot 类型与
  `parseChapterPlotContent` / `parseChapterPlotArtifact` /
  `parseChapterPlotDecisionResult` / `fetchPlotArtifact` / `decidePlotArtifact`；
  DTO 12 字段白名单、`currentRevision === revisionNo`、固定
  schema / source agent、状态与 decision 自洽、UUID / 时间戳；
- content 严格：转折 3..10 且 ordinal 从 1 连续、支线 ≤6、伏笔 ≤10、
  问题 ≤6、全部文本 trim 非空与长度上限；characterKeys 1..6、去重，
  并必须命中当前 approved Characters 的真实 key（悬空 key 拒绝）；
- 畸形响应收敛 `INTERNAL_ERROR` 500，不回显原文；404 保留
  `NOVEL_ARTIFACT_NOT_FOUND`；decision 只发送
  `{ expectedVersion, revisionNo, decision }`；
- `novel-plot-view.ts`：四状态标签 / 说明、等待态、版本与人物来源文案、
  双门禁、404 / 冲突 / 旧序号判定、转折 ordinal 稳定排序、
  人物名解析与「未知角色」回退、Characters `artifactId + revisionNo` 依赖比较；
- `/novel-runs/[runId]`：五路独立序号 + AbortController（run / Concept /
  World / Characters / Plot）；Characters approved 才请求 Plot；任一上游
  未批准 / 缺失 / 404 时清空并作废 Plot；依赖不匹配不展示；展示前提、核心冲突、
  赌注、转折、高潮、收束、支线、伏笔、待解答问题、版本与决定时间；
  批准 / 退回只在 run `waiting_approval` + Plot `pending_approval` 出现；
  双击 / 双按钮去重；409 / stale 重读五路；404 信息态；读取失败保留已有候选；
  XSS 纯文本；窄屏无溢出；
- E2E：`apps/web/e2e/novel-plot-flow.spec.ts` 14 条 `@plot`，覆盖真实
  Concept → World → Characters → Plot → 批准 / 结束、退回 v2、双击去重、
  409 重读五路、404、局部失败保留、XSS、隐藏暂停、迟到旧 Plot / run、
  375 窄屏、Characters 未批准不请求、按钮门禁、名称解析、parser 拒绝；
- 编排扩为五段：`mock-questions`（排除
  `@concept|@world|@characters|@plot`）、`mock-concept`、`mock-world`、
  `mock-characters`、`mock-plot`；
- 测试：web **597**（新增 31）、workflow 670、worker 66、全量 **1585**；
  五段 E2E **210**（196 + 14）；空库计数不变；
- 灵敏度见 §8；
- **未做**：Work 绑定、全书 / 分卷 / 章节大纲、Story Bible / Entity 写回、
  RAG / 图谱、新 migration、推送远端。
- **Codex 本地复审通过（2026-11-09）**：严格 DTO / content parser、五路序号与
  abort、Characters approved 门禁、按钮双门禁、409 重读、404 / 局部错误、
  XSS 纯文本、窄屏与 14 条 `@plot` E2E 均成立；独立复核全量 **1585**、
  五段 E2E **210**、空库 **19 / 29 / 27 / 87**、format / lint / typecheck /
  build 与 whitespace check 全部通过。

### C1-B-C-A：Master Outline artifact、Agent 与服务层（REV-01 本地复审通过）

- 新增 migration `20261109091000_c1b_c_a_master_outline_artifact`：
  `novel_artifacts_type_check` 扩展为
  `concept | world | characters | plot | master_outline`；revision schema CHECK
  扩展为五个 `@1.0.0`；revision guard 增加 master_outline 分支：必须依赖
  **同一 run / author、已 approved、current_revision 匹配**的 plot，直接依赖
  concept / world / characters 被拒绝；空库
  **20 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- Agent：`packages/workflow/src/novel/master-outline-agent.ts`，`novel.outline.master`、
  `1.0.0`、`master_outline@1.0.0`、工具名 `outline.master.generate`（不注册）；
  输入只含 `requestText` / `authorFocus` / 四类 approved 当前 revision；
  输出 `title / logline / themes / centralQuestion / characterArcs / acts /
  ending / openQuestions`，acts 3..7、arcs 1..8、themes 1..6、questions 0..6；
  代码侧校验 ordinal 连续、characterKey 命中所属 approved Characters 且去重、
  act title / theme / question 去重、危险文本拒绝（含正文片段、章节场景表、
  逐章计划、Volume / Chapter Outline、Story Bible）；
- Mock：`master-outline-mock.ts` 固定 3 幕、按 approved key 生成 1..3 条弧、
  2 条问题，只引用 characterKey，不复制上游正文 / 请求 / focus；组合
  `createNovelMockProvider` 按 `你是 novel.outline.master` 分派；
- 服务层：`master-outline-service.ts` prepare / commit / request / decide /
  read；prepare 读取 approved plot 当前 revision 并沿 approved revision
  重新校验 characters → world → concept；commit 行锁 + `state_version` +
  `current_revision` 双 fence；同内容幂等；rejected 后 revision N+1；
  approved 终态；typed reader 只接受 master_outline 且校验 schema / source；
  旧 Worker 晚返回只写脱敏遥测；仅 `novel-mock-provider.ts` 增加 Master
  Outline 身份分派；
- 测试：`novel-master-outline-agent.test.ts`（21）、
  `novel-master-outline-service.test.ts`（25，含 REV-01 2 条边界）；
  workflow **716**、db 10、web 597、worker 66、全量 **1631**；
  五段 E2E **210** 回归不变；
- 灵敏度见 §6；
- **未做**：Coordinator / Runtime / ToolWorkflow 接线、HTTP API、UI / 浏览器
  E2E、Work 绑定、分卷 / 章节大纲 / 逐章计划、Story Bible / 正式 Entity、
  RAG / 图谱、新表 / 新列、推送远端。
- **Codex 本地复审不通过（2026-11-09）**：实现主体、全量 **1629**、
  五段 E2E **210**、空库 **20 / 29 / 27 / 87**、静态检查与 build 均通过；
  但 `artifact-approval.ts` 提前把 `master_outline` 接入既有 HTTP decision
  分派，违反本卡“不接 HTTP API”边界；此外 docs/07、docs/09 提前声称复审通过，
  且把全量 1629 错写为 1633。
- **C1-B-C-A-REV-01（2026-11-09，本地已完成待复审）**：
  - 从 `artifact-approval.ts` 删除 master-outline service import、
    `ArtifactApprovalResult.artifactType` 的 `master_outline` 联合成员、
    `commitArtifactApprovalInTx` 与 `decideArtifact` 的 master_outline 分支，
    恢复四类注释；未改 HTTP route / web client / UI；
  - direct service `requestMasterOutlineApproval` /
    `decideMasterOutlineArtifact` / `decideMasterOutlineArtifactInTx` /
    `commitMasterOutlineApproval` 全部保留；
  - 新增 2 条真实 PostgreSQL 边界测试：通用审批拒绝 master_outline draft、
    通用 decision 拒绝 master_outline pending_approval，均 `404` 且零副作用；
  - workflow **716**、全量 **1631**；五段 E2E **210**、空库
    **20 / 29 / 27 / 87**、静态检查与 build 通过；
  - `git grep` 确认 `artifact-approval.ts` 无
    `master_outline` / `MASTER_OUTLINE` / `commitMasterOutline` /
    `decideMasterOutline` 命中。
- **Codex REV-01 复审通过（2026-11-09）**：generic approval / HTTP decision
  已恢复只支持 concept / world / characters / plot，direct service 完整保留；
  两条边界测试分别证明 master_outline draft / pending_approval 经通用入口
  返回 404 且无状态副作用；独立复核 workflow **716**、全量 **1631**、
  五段 E2E **210**、空库 **20 / 29 / 27 / 87**、format / lint / typecheck /
  build 与 whitespace check 全部通过。

### C1-B-C-B：Volume Outline artifact、Agent 与服务层（本地复审通过）

- 新增 migration `20261109093000_c1b_c_b_volume_outline_artifact`：
  `novel_artifacts_type_check` 扩展为
  `concept | world | characters | plot | master_outline | volume_outline`；
  revision schema CHECK 扩展为六个 `@1.0.0`；revision guard 增加 volume_outline
  分支：必须依赖**同一 run / author、已 approved、current_revision 匹配**的
  master_outline，直接依赖 concept / world / characters / plot / volume_outline
  自身被拒绝；不新增表 / 列，不放宽既有约束；空库
  **21 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- Agent：`packages/workflow/src/novel/volume-outline-agent.ts`，
  `novel.outline.volume`、`1.0.0`、`volume_outline@1.0.0`、工具名
  `outline.volume.generate`（不注册到 allowedTools / Coordinator / ToolWorkflow）；
  输入只含 `requestText` / `authorFocus` / 五类 approved 当前 revision；
  输出 `overview / volumes / openQuestions`，volumes 1..12、ordinal 连续、
  title ≤80、purpose ≤300、coreConflict / escalation / climax / outcome ≤400、
  characterKeys 1..6、openQuestions 0..6；
  代码侧校验 title / 卷内 characterKey / openQuestions 去重、characterKey 必须命中
  approved Characters、危险文本拒绝（含正文片段、章节场景表、逐章计划、
  Chapter Outline、Story Bible）；
- Mock：`volume-outline-mock.ts` 固定 3 个连续卷、每卷引用 approved
  characterKey，只引用 key，不复制上游正文 / 请求 / focus；组合
  `createNovelMockProvider` 按 `你是 novel.outline.volume` 分派；
- 服务层：`volume-outline-service.ts` prepare / commit / request / decide /
  read；prepare 读取 approved master_outline 当前 revision，并沿 approved
  revision 重新校验 plot → characters → world → concept；commit 行锁 +
  `state_version` + `current_revision` 双 fence，并复核 master_outline
  artifactId / revisionNo；同内容幂等；rejected 后 revision N+1；approved 终态；
  typed reader 只接受 volume_outline 且校验 schema / source；
  旧 Worker 晚返回只写脱敏遥测；仅 `novel-mock-provider.ts` 增加 Volume
  Outline 身份分派；`artifact-approval.ts` 未修改；
- 测试：`novel-volume-outline-agent.test.ts`（20）、
  `novel-volume-outline-service.test.ts`（25）；workflow **761**、db 10、
  web 597、worker 66、全量 **1676**；五段 E2E **210** 回归不变；
- 灵敏度见 §6；
- **未做**：Coordinator / Runtime / ToolWorkflow 接线、HTTP API、UI / 浏览器
  E2E、Work 绑定、Chapter Outline / 逐章计划、Story Bible / 正式 Entity、
  RAG / 图谱、新表 / 新列、推送远端。
- **Codex 本地复审通过（2026-11-10）**：volume_outline artifact、approved
  Master Outline 直接依赖、prepare 阶段 Master Outline → Plot → Characters →
  World → Concept 全链校验、严格 Agent / Mock / 服务层、幂等 / 终态 /
  typed reader / 脱敏遥测与 generic approval 边界均成立；独立复核 workflow
  **761**、全量 **1676**、五段 E2E **210**、空库 **21 / 29 / 27 / 87**、
  format / lint / typecheck / build 与 whitespace check 全部通过。

### C1-B-C-C：Chapter Outline artifact、Agent 与服务层（本地复审通过）

- 新增 migration `20261109100000_c1b_c_c_chapter_outline_artifact`：
  `novel_artifacts_type_check` 扩展为
  `concept | world | characters | plot | master_outline | volume_outline |
  chapter_outline`；revision schema CHECK 扩展为七个 `@1.0.0`；revision guard
  增加 chapter_outline 分支：必须依赖**同一 run / author、已 approved、
  current_revision 匹配**的 volume_outline，直接依赖 concept / world /
  characters / plot / master_outline / chapter_outline 自身被拒绝；不新增表 /
  列，不放宽既有约束；空库 **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- Agent：`packages/workflow/src/novel/chapter-outline-agent.ts`，
  `novel.outline.chapter`、`1.0.0`、`chapter_outline@1.0.0`、工具名
  `outline.chapter.generate`（不注册到 allowedTools / Coordinator / ToolWorkflow）；
  输入只含 `requestText` / `authorFocus` / 六类 approved 当前 revision；
  输出 `overview / volumes / openQuestions`，volumes 必须与 approved Volume
  Outline 的卷数 / ordinal / 顺序完全一致，每卷 chapters 1..20，chapterNo
  全书连续（不按卷重计）、title 全书唯一、scenes 1..5 且 ordinal 连续、
  characterKeys 1..6、foreshadowing 0..4、openQuestions 0..6；
  代码侧校验 title / characterKey / foreshadowing / openQuestions 去重、
  characterKey 必须命中 approved Characters、危险文本拒绝（含正文片段、
  完整对白稿、Story Bible、分卷大纲替代稿）；
- Mock：`chapter-outline-mock.ts` 严格跟随 approved Volume Outline 的卷数 /
  ordinal，每卷固定 3 章，chapterNo 全书连续，scene ordinal 连续，只引用
  approved characterKey，不复制上游正文 / 请求 / focus；组合
  `createNovelMockProvider` 按 `你是 novel.outline.chapter` 分派；
- 服务层：`chapter-outline-service.ts` prepare / commit / request / decide /
  read；prepare 读取 approved volume_outline 当前 revision，复核其
  master_outline 依赖后沿 approved revision 重新校验 plot → characters →
  world → concept；commit 行锁 + `state_version` + `current_revision` 双 fence，
  并复核 volume_outline artifactId / revisionNo；同内容幂等；rejected 后
  revision N+1；approved 终态；typed reader 只接受 chapter_outline 且校验
  schema / source；旧 Worker 晚返回只写脱敏遥测；仅
  `novel-mock-provider.ts` 增加 Chapter Outline 身份分派；
  `artifact-approval.ts` 未修改；
- 测试：`novel-chapter-outline-agent.test.ts`（20）、
  `novel-chapter-outline-service.test.ts`（25）；workflow **806**；五段 E2E
  **210** 回归不变；
- 灵敏度见 §6；
- **未做**：Coordinator / Runtime / ToolWorkflow 接线、HTTP API、UI / 浏览器
  E2E、Work 绑定、正文 / 逐章场景表渲染、Story Bible / 正式 Entity、
  RAG / 图谱、新表 / 新列、推送远端。
- **Codex 本地复审通过（2026-11-10）**：chapter_outline artifact、approved
  Volume Outline 直接依赖、approved 全链二次校验、卷覆盖 / chapterNo /
  scene ordinal / title / characterKey 语义、确定性 Mock、direct service
  与 generic approval 边界均成立；独立复核 workflow **806**、全量 **1721**、
  五段 E2E **210**、空库 **22 / 29 / 27 / 87**、format / lint / typecheck /
  build 与 whitespace check 全部通过。

### C1-B-C-E：三级大纲候选 UI 与浏览器 E2E（本地复审通过）

- `apps/web/src/lib/api.ts` 新增三类 GET DTO（12 字段白名单）/ 严格 content
  parser / fetch / decision：未知字段、错误 schema / source、revision 不一致、
  状态与 decision 不自洽一律 `INTERNAL_ERROR` 500；404 保留
  `NOVEL_ARTIFACT_NOT_FOUND`；decision 仍只发
  `expectedVersion / revisionNo / decision` 三字段；
- Master：themes 1..6、characterArcs 1..8（key 去重且命中 approved
  Characters）、acts 3..7 且 ordinal 连续；Volume：volumes 1..12、ordinal 连续、
  characterKeys 1..6；Chapter：卷结构必须与 approved Volume 完全一致、
  chapterNo 全书连续 ≤240、title 全书唯一、scenes 1..5、foreshadowing 0..4；
- `apps/web/src/lib/novel-outline-view.ts`：四状态中文标签 / 说明、上游
  approved 才加载、按钮双门禁、版本文案、来源文案（`基于剧情版本` /
  `基于全书结构版本` / `基于分卷结构版本`）、decision 提示、404 / 冲突 / 旧序号
  判定、acts / volumes / chapters / scenes 排序、characterKey 名称解析；
- 页面新增三张卡片：Master 在 Plot approved 后出现，Volume 在 Master approved
  后出现，Chapter 在 Volume approved 后出现；404 信息态、局部错误保留候选、
  冲突重读、双击只发一个 decision；
- 八路隔离：run / Concept / World / Characters / Plot / Master / Volume /
  Chapter 各自独立单调序号 + AbortController；任一上游序号被替换即整体丢弃；
  页面隐藏暂停八路，恢复可见立即刷新；
- 全部字段纯文本渲染，不使用 `dangerouslySetInnerHTML`；不写入 URL /
  localStorage；
- 测试：`novel-outline-client.test.ts`、`novel-outline-view.test.ts`、
  `novel-outline-flow.spec.ts`（17 条，含 4 条真实 `mock-outlines` 闭环）；
  web **638**、全量 **1775**、六段 E2E **227**、空库保持
  **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 灵敏度见 §6；
- **未做**：Work 绑定、Story Bible / 正式 Entity、正文 / 逐章场景表、新表 /
  新列 / migration、RAG / 图谱、推送远端。
- **Codex 本地复审通过（2026-11-10）**：三类 DTO / content parser、三张候选卡、
  逐层 approved 依赖、按钮双门禁、409 重读、八路序号 / abort、404 / 局部错误 /
  XSS / 窄屏与 17 条 `@outlines` E2E 均成立；独立复核全量 **1775**、
  六段 E2E **227**、空库 **22 / 29 / 27 / 87**、format / lint / typecheck /
  build 与 whitespace check 全部通过。

### C1-B-D-A：一次性 Work 绑定核心（本地复审通过）

- 新 migration `20261110100000_c1b_d_a_work_binding_core`：append-only 表
  `novel_run_work_bindings`（`run_id` / `author_id` / `work_id` /
  `chapter_outline_artifact_id` / `chapter_outline_revision_no` / `bound_at`）；
- 约束：`UNIQUE(run_id)`、`UNIQUE(work_id)`、`UNIQUE(run_id, author_id)`、
  `CHECK (chapter_outline_revision_no >= 1)`；复合外键钉住同 run / author 的
  `chapter_outline` artifact、其具体 revision 与 `works(id, author_id)`；
  INSERT guard 要求 `approved` + 当前 revision +
  `chapter_outline@1.0.0` + `novel.outline.chapter`；UPDATE / DELETE 一律拒绝；
- 服务：`bindNovelRunToWorkCore`（Work 级 advisory lock、锁序 run → work →
  binding、事务内重读、同 run / 同 Work 幂等 `deduplicated=true`、改绑 /
  复用 / 并发稳定 409、任意失败零副作用）；`readNovelRunWorkBinding` /
  `readWorkBindingByRun` 只返回 7 字段白名单；
- 错误码：`NOVEL_RUN_NOT_FOUND` / `WORK_NOT_FOUND` 404，
  `NOVEL_RUN_NOT_COMPLETED` / `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` /
  `NOVEL_RUN_ALREADY_BOUND` / `WORK_ALREADY_BOUND` /
  `NOVEL_RUN_WORK_BINDING_CONFLICT` 409，
  `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404；
- 测试：`packages/workflow/test/novel-work-binding-service.test.ts`（16 条真实
  PostgreSQL，含并发 / 幂等 / append-only / 绕过服务层直插）；
  workflow **835**、全量 **1791**、六段 E2E **227**、空库
  **23 migrations / 30 表 / 29 触发器 / 88 CHECK**；
- 灵敏度：去掉 approved 门禁 → pending 依赖用例失败；DROP
  `novel_run_work_bindings_work_id_key` → 唯一约束用例失败；
- **事实**：`works` 表没有软删列，"软删 Work" 无法按字面实现；测试以
  「Work 行不存在 → `WORK_NOT_FOUND`」覆盖并记录为偏差；
- **未做**：创建 Work、回写 `novel_artifacts.work_id`、Story Bible / 正式
  Entity 投影、正文 / 逐章场景表、Coordinator / HTTP API / UI、推送远端。
- **Codex 本地复审通过（2026-11-10）**：绑定双唯一键、同作者复合外键、
  INSERT guard、append-only、Work 级 advisory lock、事务内重读、幂等 / 改绑 /
  复用 / 并发 / 零副作用均成立；独立复核全量 **1791**、六段 E2E **227**、
  空库 **23 / 30 / 29 / 88**、静态检查与 build 全部通过。唯一偏差是任务卡
  误设了仓库不存在的 Work 软删字段；现行“Work 不存在”语义与模型一致。

### C1-B-D-B：Story Bible 初始投影核心（本地复审通过）

- 新 migration `20261110110000_c1b_d_b_story_bible_projection_core`：
  `story_bibles`（每 Work / binding 一行）、append-only
  `story_bible_versions`（七类 artifact / revision 引用 + `source_digest`）、
  append-only `story_bible_nodes`（白名单节点 + parent 自引用）；
- 约束：`UNIQUE(work_id)`、`UNIQUE(binding_id)`、
  `UNIQUE(story_bible_id, version_no)`、
  `UNIQUE(story_bible_id, version_no, node_key)`；七组
  `(artifact_id, revision_no)` 复合外键；node parent 自引用复合外键；
  `current_version = MAX(version_no)` 由 `DEFERRABLE INITIALLY DEFERRED`
  约束触发器保证；version / node UPDATE / DELETE 一律拒绝；
- 服务：`projectStoryBibleV1`（事务外读不可变 binding 取 workId → 事务内
  Work 级 advisory lock → 七类 approved 当前 revision 依赖链校验 → 机械
  生成确定性节点 → 规范 JSON digest → 同 digest 幂等返回 v1）；
  `readStoryBible` / `readStoryBibleVersion` / `readStoryBibleNodes` 使用
  RepeatableRead 快照；
- 节点：Concept / World / Characters + Relationships / Plot（主线 / 转折 /
  支线 / 伏笔 / 高潮 / 结局）/ Master acts / Volume / Chapter / Scene /
  Chapter foreshadowing / 七类 openQuestions；relationship → character、
  chapter → volume、scene / 章节伏笔 → chapter；question 保留来源类型；
- 错误码：`NOVEL_STORY_BIBLE_NOT_FOUND` 404、
  `NOVEL_STORY_BIBLE_CONFLICT` 409、
  `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID` 409；
- 测试：`packages/workflow/test/novel-story-bible-service.test.ts`（13 条
  真实 PostgreSQL，含并发 / 幂等 / 依赖缺失 / 断链 / append-only / 延迟一致性 /
  悬空 parent）；workflow **848**、全量 **1804**、六段 E2E **227**、空库
  **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；
- 灵敏度：注释 `assertDependsOn(world, conceptRef)` → 依赖链断点用例失败；
  `DROP CONSTRAINT story_bible_nodes_parent_fkey` → 悬空 parent 用例失败；
- 未做：编辑 / revision 历史 / v2、Entity / WorkSetting 写回、正文 / Chapter
  创建、Coordinator / HTTP API / UI、推送远端。
- **Codex 本地复审通过（2026-11-10）**：三表约束、七类 approved 当前 revision
  快照、逐层依赖链、规范化节点、parent 自引用、digest 幂等、并发初始化与
  RepeatableRead 读取均成立；独立复核全量 **1804**、六段 E2E **227**、
  空库 **24 / 33 / 35 / 101**、format / lint / typecheck / build 与
  whitespace check 全部通过。

### C1-B-D-C-A：Story Bible revision 服务（REV-01 本地复审通过）

- 无 migration：复用 `story_bibles` / `story_bible_versions` /
  `story_bible_nodes`，空库仍 24 migrations / 33 表 / 35 触发器 / 101 CHECK；
- `createStoryBibleRevision(db, { authorId, storyBibleId,
  expectedCurrentVersion, nodes })`：
  - 完整节点集 1..1000，node 仅 7 字段；未知字段 / 未知类型 / 重复 key /
    悬空 / 自指 / 环 / 空或超长 title / body / 非法 ordinal 统一
    `VALIDATION_FAILED`；
  - `metadata` 必须为 JSON object、规范 JSON UTF-8 ≤4096 bytes；递归拒绝
    `__proto__` / `constructor` / `prototype` 与 prompt / provider / model /
    raw response / key / API key / Cookie / token / password / secret；
    错误只含路径与固定原因；
  - 事务外只读 header 取 workId → 事务内 `lockWork` → 重读 header / current
    version / current nodes → expected fence → 七类 source guard → 规范化
    digest（sources + 完整节点集，稳定排序，不含 versionNo）；
  - 同 digest → 返回当前版本且 `deduplicated=true`，零写入；不同 → 同事务
    插入 `versionNo + 1` 完整节点副本并更新 `currentVersion`；旧版本永不改写；
  - source 原样继承当前版本，调用方不能通过入参修改；
- `listStoryBibleVersions` 按 `versionNo` 倒序返回 manifest 白名单
  （`storyBibleId / versionNo / sourceDigest / sources / createdAt`），
  不含 node title / body / prompt；
- 错误码复用 `VALIDATION_FAILED` / `NOVEL_STORY_BIBLE_NOT_FOUND` /
  `NOVEL_STORY_BIBLE_CONFLICT` / `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；
- 测试：`packages/workflow/test/novel-story-bible-service.test.ts` 共 33 条
  （C1-B-D-C-A 新增 15 条，REV-01 新增 5 条并修正 1 条 XSS 用例）；
  workflow **868**、全量 **1824**、六段 E2E **227**、空库
  **24 / 33 / 35 / 101**；
- **REV-01 修复**：
  - metadata 敏感键改为语义族匹配（token / secret / authorization /
    private key 等），递归覆盖 object / array；`targetKey` / `characterKeys`
    等普通创作元数据不误判；
  - 主动内容 helper 覆盖标准标签、slash 分隔属性（`<svg/onload>` /
    `<a/href>`）、HTML 注释与允许空白的 `javascript:`；XSS 用例改用
    `parentKey=null` 唯一有效根节点；
  - 新增 `canonicalText`（CRLF / CR → LF + trim），同时用于新输入与数据库
    current nodes；v1 CRLF 正文原样重提幂等，真正修改仍生成 v2 并写回 LF；
- 灵敏度：恢复敏感键精确匹配 → 语义族用例失败；恢复旧正则 →
  `<svg/onload>` 用例失败；current nodes 跳过 canonical → CRLF 幂等用例失败；
  三项恢复后全绿；
- 未做：HTTP API / decision / DTO / client、UI / 版本历史 / diff / 撤销 /
  恢复、Coordinator / Runtime / ToolWorkflow、Entity / WorkSetting / Chapter /
  正文、RAG / 图谱、新 migration、推送远端。
- **首次复审不通过（2026-11-10）**：
  - `metadata` 敏感键按“规范化后精确匹配”实现，实测 `accessToken` /
    `clientSecret` / `authorization` 可写入并创建 revision；
  - 主动内容正则实测接受 `<svg/onload=alert(1)>`；
  - XSS 原测试只提交一个带悬空 parent 的节点，即使内容检查缺失也会被 parent
    校验以同一 `VALIDATION_FAILED` 拦下，测试不能证明安全契约；
  - 已存在 v1 正文含 CRLF 时，`readStoryBibleNodes` 原样重提会被输入规范化成 LF，
    但 current nodes 重算 digest 未做同样规范化，实测生成伪 v2；
  - 主事务、expected fence、source 继承、append-only、并发与历史读取成立；
    上述四类必须由 REV-01 修复后才能进入 HTTP API。
  - **REV-01 已修复上述四类：语义族敏感键、slash 分隔主动内容、有效根节点
    XSS 用例、输入与 current nodes 共用 canonical text；详见上节与 AT-WF-423..430。**
  - **Codex REV-01 复审通过（2026-11-10）**：33 条 Story Bible 真实 PostgreSQL
    用例与 workflow typecheck 独立复跑通过；三项绕过均被有效测试覆盖，
    没有依赖 parent / 错误码碰巧相同；主事务、fence、source 继承、并发、
    append-only、历史读取与零业务副作用未回归。

### C1-B-D-C-B：Story Bible 只读 HTTP API（本地复审通过）

- 无 migration，不改表；空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；
- 新增 `readStoryBibleByWork(db, { authorId, workId })`：
  - 只接受会话作者 id + `workId`；畸形 `workId` / 跨作者 / Work 不存在 /
    Work 无 Story Bible 统一 `NOVEL_STORY_BIBLE_NOT_FOUND` 404，错误体一致；
  - 按 `workId + authorId` 读 header 与 current version，返回与
    `readStoryBible` 相同的 manifest 白名单；
- 4 个只读 GET：
  - `GET /api/works/:workId/story-bible` 当前 manifest；
  - `GET /api/works/:workId/story-bible/versions` 版本列表（versionNo DESC）；
  - `GET /api/works/:workId/story-bible/versions/[versionNo]` 指定版本 manifest；
  - `GET /api/works/:workId/story-bible/nodes?versionNo=N` 当前 / 指定版本 nodes；
- 校验与安全：
  - 未登录 401，非作者（含管理员）403；
  - `versionNo` 必须 `^[1-9][0-9]*$`，畸形值 `VALIDATION_FAILED` 400；
    合法但不存在 404；
  - `nodes` query 只接受 `versionNo`，未知 key `VALIDATION_FAILED` 400；
  - 全部响应 `Cache-Control: no-store`；
  - DTO 只含 manifest / version / nodes 白名单，不含 prompt / provider /
    model / 原始响应 / 租约 / run 内部字段；
- 读取零写入：不改 header / version / node / artifact / run；
- 测试：`apps/web/test/story-bible-read-api.test.ts` 9 条真实 PostgreSQL /
  route handler；web **647**、全量 **1833**、workflow 仍 **868**、
  六段 E2E 仍 **227**；
- 灵敏度：去掉 `authorId` 过滤 → 跨作者 404 用例失败；nodes 忽略
  `versionNo` → 历史 v1 用例失败；两项恢复后全绿；
- 风险：无新增；只读路径不产生写入，也不引入客户端信任边界；
- 未做：revision POST / decision / diff / 撤销 / 恢复、UI / E2E / client、
  Coordinator / Runtime / ToolWorkflow、Entity / WorkSetting / Chapter /
  正文、RAG / 图谱、新 migration、推送远端。
- **Codex 本地复审通过（2026-11-10）**：9 条 route handler 真实 PostgreSQL
  用例与 web typecheck 独立复跑通过；`workId + authorId` 归属解析、四个 GET、
  历史 nodes 隔离、DTO 白名单、401 / 403 / 统一 404、`no-store` 与零写入成立。
  非阻塞残余：重复 `versionNo` query 当前取首个值，由 C1-B-D-C-C 统一收紧。

### C1-B-D-C-C：Story Bible revision 写入 HTTP API（REV-01 本地复审通过）

- 无 migration，不改表；空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；
- 新增 `POST /api/works/:workId/story-bible/revisions`：
  - 顺序固定为 `assertTrustedOrigin` → `requireAuthorSession` → `Content-Length`
    预检 / `readJsonObject` → 顶层白名单 → `readStoryBibleByWork`
    → `createStoryBibleRevision`；
  - 两个上限是不同指标：`MAX_REVISION_TEXT_CHARS = 32 * 1024 * 1024` 只给
    `readJsonObject`（UTF-16 text length）；`MAX_REVISION_WIRE_BYTES =
    96 * 1024 * 1024` 只给 `Content-Length`（UTF-8 bytes），不能互相替代；
  - `Content-Length` 存在时严格按非负十进制整数解析，非数字 / 负数 / 小数 →
    400；超过 96MiB → 400；缺失时仍由 `readJsonObject` 检查字符数；
  - 顶层只允许 `expectedCurrentVersion` / `nodes`；`authorId` / `storyBibleId` /
    `versionNo` / `sources` 等一律 400，归属与来源只由会话与数据库推导；
  - 新版本 201，同内容只读幂等 200；响应只含
    `storyBibleId / versionNo / sourceDigest / nodeCount / deduplicated`；
  - stale / 并发 / dependency invalid 稳定 409；畸形 Work / 跨作者 / 无 Story Bible
    统一 `NOVEL_STORY_BIBLE_NOT_FOUND` 404；未登录 401、管理员 / 不可信 Origin 403；
    其它异常统一 `INTERNAL_ERROR` 500；全部 `no-store`；
  - node / metadata / 主动内容 / digest 规则完全复用 `createStoryBibleRevision`；
- 重复 query 参数收紧：`nodes` 出现两个及以上 `versionNo`（无论值是否相同）
  → 400 `VALIDATION_FAILED`；单一合法值行为不变；
- 测试：`apps/web/test/story-bible-revision-post-api.test.ts` 14 条真实 PostgreSQL /
  route handler（11 条原用例 + CJK wire-byte 正例 + 96MiB+1 负例 + 畸形
  Content-Length 负例）；web **661**、全量 **1847**、workflow 仍 **868**、
  六段 E2E 仍 **227**；
- 灵敏度（C1-B-D-C-C）：移除服务内 expected fence → stale 与并发用例失败；
  放开顶层白名单并透传 `authorId` / `sources` → 越界字段用例失败；
- 灵敏度（REV-01）：wire-byte 预检改回 32MiB → CJK 201 用例失败；删除
  `Content-Length` 预检 → 96MiB+1 与畸形 Content-Length 用例失败；恢复后全绿；
- 风险：无新增；写入入口只接受完整节点集，不新增客户端信任边界；
- 未做：client parser / UI / 版本历史 / diff / 撤销 / 恢复；自动 revision /
  自动采纳 / 后台重写；decision / Coordinator / Runtime / ToolWorkflow；
  Entity / WorkSetting / Chapter / 正文；RAG / 图谱；新 migration；推送远端。
- **首次 Codex 本地复审不通过（2026-11-11）**：
  - 11 条 route handler 用例独立复跑通过；201 / 200 / 409、归属、白名单、
    并发、零写入与重复 query 收紧成立；
  - `Content-Length` 表示 UTF-8 wire bytes，`readJsonObject` 限制的是
    UTF-16 text length；当时把两者都与同一个 `32 * 1024 * 1024` 比较；
  - 复审构造 620 个合法节点（每节点 18k 中文字符），raw JSON 约
    11.6M 字符、约 34MB UTF-8，小于服务契约但 Content-Length 预检返回 400；
  - 发 `C1-B-D-C-C-REV-01`，分离字符 / 字节上限；修正提交中提前写成的
    “本地复审通过”状态；UI 暂缓。
- **REV-01 本地复审通过（2026-11-11）**：两个独立常量与严格
  `Content-Length` 解析成立；14 条真实 PostgreSQL / route handler 用例与
  web typecheck 独立复跑通过；CJK 正例先断言 `rawBody.length < 32M`、
  `Buffer.byteLength(rawBody, 'utf8') > 32MiB` 且 `<= 96MiB`，再整链 201 并
  读回 620 个 v3 节点；96MiB+1 与畸形 Content-Length 均 400 且零事务。

### C1-B-D-C-D：Story Bible web client 与严格 parser（REV-01 本地复审通过）

- 无 migration，不改表；空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；
- `apps/web/src/lib/api.ts` 新增 10 个类型与 7 个严格 parser：
  - `StoryBibleSourceRef / StoryBibleSources / StoryBibleVersion /
    StoryBibleManifest / StoryBibleNodeType / StoryBibleNode / StoryBibleNodes /
    StoryBibleRevisionNodeInput / StoryBibleRevisionRequest /
    StoryBibleRevisionResult`；
  - `StoryBibleNodeType` 冻结为服务端 16 类白名单，不从运行时响应扩宽；
  - 每层对象都拒绝未知 / 缺失字段；UUID / 64 位小写 digest / 可解析时间戳；
  - `sources` 必须恰为七类；manifest 的 `version.storyBibleId` 与
    `version.versionNo` 必须分别与 header 一致；
  - 版本列表 `versionNo` 严格降序且无重复；
  - node 严格 9 字段；`nodeKey` 唯一、parent 命中同一集合、禁止自指与环；
    title / body trim 非空且 1..200 / 1..20,000；metadata 必须 JSON object；
  - revision result 严格 5 字段；任一矛盾或畸形成功响应收敛为
    `ApiError('INTERNAL_ERROR', status)`，不回显响应正文；
- 新增 5 个 fetch / request：
  - `fetchStoryBible` / `fetchStoryBibleVersions` / `fetchStoryBibleVersion` /
    `fetchStoryBibleNodes`：GET、`credentials: 'same-origin'`、可选 signal；
  - `saveStoryBibleRevision`：POST，只接受 200 / 201；请求体只含
    `expectedCurrentVersion` 与 `nodes`，每个 node 只序列化 7 个字段；
  - 客户端自校验 workId UUID、versionNo 安全正整数与 request 结构；
    非法参数直接 `ApiError('VALIDATION_FAILED', 400)`，不发请求；
  - 404 `NOVEL_STORY_BIBLE_NOT_FOUND`、409 `NOVEL_STORY_BIBLE_CONFLICT`、
    400 `VALIDATION_FAILED` 原样保留；不写 storage、不记录正文、body 不进 URL；
- 测试：`apps/web/test/novel-story-bible-client.test.ts` 21 条纯单测 / mock fetch，
  覆盖卡片 12 类要求（合法 DTO、每层畸形响应、sources、版本一致性、列表排序、
  node 越界 / 环、错误码透传、请求体白名单、本地非法参数不发请求）；
  web **682**、全量 **1868**、workflow 仍 **868**、六段 E2E 仍 **227**；
- 灵敏度（两项）：移除 manifest 的 version 一致性检查 → 对应用例失败；
  绕过 request 白名单让请求多带 `authorId` / node 多带 `storyBibleId` →
  请求体与「本地非法 request 不发请求」用例失败；恢复后 21 条全绿；
- 风险：无新增；UI 卡必须复用这些 DTO 与 parser，不得直接消费 unknown JSON；
- 未做：Story Bible 页面 / 编辑器 / 版本历史 UI；浏览器 E2E；自动 revision /
  自动采纳 / 后台重写；decision / Coordinator / Runtime / ToolWorkflow；
  Entity / WorkSetting / Chapter / 正文；RAG / 图谱；新 migration；推送远端。
- **首次 Codex 本地复审不通过（2026-11-11）**：
  - 21 条现有 mock-fetch 用例通过，主 DTO / fetch / 请求最小化成立；
  - revision result `nodeCount` 当前允许 0..1,000,000，而 service 完整节点集
    恒为 1..1000；`0` 被额外实验接受；
  - nodes response 接受空集合，并允许超过 1000 个节点；
  - request builder 未按 service trim `nodeKey/parentKey`；合法
    `" premise "` + child `"premise"` 被本地误拒绝；
  - 发 `C1-B-D-C-D-REV-01` 统一节点数量边界与 canonical key/text；UI 暂缓。
- **REV-01 本地复审通过（2026-11-11）**：
  - `STORY_BIBLE_LIMITS.nodeCount` 改为 1,000；revision result `nodeCount` 与
    nodes response 的 `nodes` 数组均严格 1..1000；空集合 / 1001 个节点在响应侧
    收敛 `INTERNAL_ERROR`，本地 request 侧 `VALIDATION_FAILED` 且不发 fetch；
  - 新增 `canonicalStoryBibleText(value)`：CRLF / CR → LF 后 trim，与服务端
    `canonicalText` 一致；revision request 在去重、parent 命中、自指、环检测与
    序列化之前先 trim `nodeKey` / `parentKey`、canonical `title` / `body`，
    成功请求只发送 canonical 后的 7 字段；metadata 规则仍交 API 服务；
  - `novel-story-bible-client.test.ts` 21 → **27** 条：新增 nodes / nodeCount
    边界、`" premise "` + parent `"premise"`、trim 后重复 key、trim 后悬空 /
    自指 / 环、title/body CRLF canonical；
  - web **688**、全量 **1874**（15 / 10 / 95 / 132 / 868 / 688 / 66）、
    workflow 仍 **868**；六段 E2E **227**；空库仍
    24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；
  - 灵敏度：① revision result / nodes 上限放宽回 0..1,000,000 → 2 条数量边界
    用例失败；② request 跳过 `nodeKey` / `parentKey` trim → canonical key 与
    重复 key 用例失败；恢复后 27/27 全绿；
  - 未做：Story Bible 页面 / 编辑器 / 版本历史 UI；浏览器 E2E；API / service /
    DB 改动；自动 revision / 自动采纳 / 后台重写；decision / Coordinator /
    Runtime / ToolWorkflow；Entity / WorkSetting / Chapter / 正文；
    RAG / 图谱；新 migration；推送远端。
  - **Codex 独立复跑 27 条 client 测试与 web typecheck，通过；风险 76 关闭。**

### C1-B-D-C 只读 UI（C1-B-D-C-E，REV-02 本地复审通过）

- 新增 Work 级页面 `/works/[id]/story-bible`，并在 Work 页提供入口；
- 只通过 `fetchStoryBible` / `fetchStoryBibleVersions` /
  `fetchStoryBibleVersion` / `fetchStoryBibleNodes` 读取，复用严格 DTO 与
  parser，不直接 fetch、不消费 `unknown` JSON；
- manifest / versions / selected manifest / nodes 各自独立单调序号 +
  `AbortController`；刷新或快速切换版本后，旧响应不得覆盖新选择；
- 404 `NOVEL_STORY_BIBLE_NOT_FOUND` 显示“尚未生成故事设定集”信息态，
  不当作 500；其他错误显示稳定文案与局部重试；
- 版本列表失败时保留当前版本展示，历史选择局部禁用并提示；节点读取失败
  只在节点区提示与重试，不丢版本摘要；
- 版本切换后读取对应 version manifest 与 nodes；节点严格按服务端顺序展示，
  不按 ordinal / 分组重排；正文与 metadata 用纯文本 `<pre>` / `pre-wrap`，
  不使用 `dangerouslySetInnerHTML`；
- 来源摘要默认显示前缀，可展开完整值；七类 source 只显示 artifactId 前 8 位
  与 revisionNo；
- 只读：无编辑、保存、撤销、恢复、diff、自动 revision 按钮；不写 URL /
  localStorage / 日志；
- 新增 `novel-story-bible-view.test.ts` **14** 条纯单测（16 类标签、版本 /
  来源文案、404、服务端顺序、父节点、metadata、stale、版本列表局部状态、
  只读策略、摘要前缀）；
- web **702**、全量 **1888**（15 / 10 / 95 / 132 / 868 / 702 / 66）、
  workflow 仍 **868**；六段 E2E **227**；空库仍
  24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；静态检查与 build 通过；
- 灵敏度：① `isStaleStoryBibleResponse` 恒返回 false → stale 用例失败；
  ② 移除 404 判定 → 未生成信息态用例失败；恢复后 14/14 全绿；
- 未做：编辑器 / 保存 / 版本 diff / 撤销 / 恢复 / 自动 revision；浏览器 E2E；
  API / service / DB 改动；Coordinator / Runtime / ToolWorkflow；正文生成；
  新 migration；推送远端。
- **首次 Codex 本地复审不通过（2026-11-11）**：
  - 14 条展示策略用例与 web typecheck 通过，主只读边界成立；
  - 刷新 manifest 会 abort 下游 versions / selected manifest / nodes 请求并递增
    序号，但没有同步把三个 loading state 置 false；如果刷新后的 manifest 请求
    失败，旧请求的 finally 因 stale 被跳过，页面可能永久停在“正在读取”；
  - 版本列表加载期间状态 helper 返回 empty，页面同时显示“正在读取版本列表”
    与“暂无历史版本”，状态文案自相矛盾；
  - 发 `C1-B-D-C-E-REV-01`；编辑 UI / E2E 暂缓。
- **REV-01 本地实现（2026-11-11）**：
  - 新增 `invalidateStoryBibleDownstreamRequests(state)`：manifest 刷新在
    abort 三个下游请求并递增序号后立即把 versions / selected manifest / nodes
    的 loading 置 false，并清空局部失败与错误文案；abort 不显示为失败，
    不清除已展示的旧版本 / 节点（仅 404 分支显式清空）；
  - `StoryBibleVersionsState` 增加 `loading`，`storyBibleVersionsState(count,
    failed, loading)` 优先级为 `loading → unavailable → empty → ready`；页面
    只消费单一状态，加载中只显示“正在读取版本列表…”，不再与“暂无历史版本”
    同时出现；
  - 六个下游 loading / error 字段合并为 `StoryBibleDownstreamState`，页面统一
    用函数式 `setDownstream` 更新，避免漏置 loading；四路序号 / AbortController
    语义未变；
  - 测试 14 → **19**：新增下游失效三 loading 归零并清失败、manifest 刷新失败后
    不留 loading / 失败态、纯函数、loading 优先 empty、unavailable 优先 empty、
    ready 仅非 loading / 非失败 / count>0；
  - 灵敏度：① downstream 失效保留原 loading → 2 条失效用例失败；② 版本状态
    忽略 loading 参数 → 3 条 loading / ready 用例失败；恢复后 19/19；
  - web **707**、全量 **1893**（15 / 10 / 95 / 132 / 868 / 707 / 66）、
    workflow 仍 **868**；六段 E2E **227**；空库仍
    24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；
    `format:check` / `lint` / `typecheck` / `build` / whitespace check 通过；
  - 未做不变：编辑 / 保存 / revision POST、版本 diff / 撤销 / 恢复、浏览器 E2E、
    API / service / DB、Coordinator / Runtime / ToolWorkflow、Entity /
    WorkSetting / Chapter / 正文、RAG / 图谱、新 migration、推送远端。
- **REV-01 复审不通过（2026-11-11）**：
  - 19 条 helper 用例与 web typecheck 通过，loading / empty / unavailable
    状态函数本身成立；
  - 页面仍用 `activeVersion === null` 直接显示“正在读取版本信息/来源”；
    历史版本请求被刷新取消且 manifest 刷新失败时，会长期显示假的读取文案；
  - 节点区仍以 `nodes.length === 0` 显示“该版本没有节点”，会把取消 / 不可用
    误报为合法空数据；
  - 发 `C1-B-D-C-E-REV-02`，要求版本详情与 nodes 显式区分
    `loading / ready / unavailable`；UI / E2E 暂缓。
- **REV-02 本地复审通过（2026-11-11）**：
  - 新增 `StoryBibleContentState = 'loading' | 'ready' | 'unavailable'`、
    `storyBibleVersionDetailState(hasVersion, loading, hasError)`（优先级
    `loading → ready → unavailable`）与 `storyBibleNodesDisplayState(loading,
    hasError, count)`（`loading → (hasError || count === 0) ? unavailable : ready`）；
  - 来源摘要 / 来源列表不再用 `activeVersion === null` 推断 loading：loading
    显示“正在读取版本信息…”，ready 显示 digest / sources，unavailable 显示固定
    “版本信息暂不可用”；selectedVersion 非空时可“重试读取版本”；
  - 节点区 loading 优先；失败或 0 节点显示“节点暂不可用”，保留局部错误文案与
    重试按钮；删除“该版本没有节点”，0 节点不再被当作合法 ready；已有 nodes
    数据与局部错误同时存在时不伪装成新版本成功内容；
  - 测试 19 → **25**：version detail 三态、取消后 unavailable 不是 loading、
    nodes loading 优先、error / count0 → unavailable、count>0 才 ready、
    0 节点永不 ready（6 条新增）；
  - 灵敏度：① version detail 在 loading=false 且无版本时返回 loading →
    2 条用例失败；② nodes 把 count0 判 ready → 2 条用例失败；恢复后 25/25；
  - web **713**、全量 **1899**（15 / 10 / 95 / 132 / 868 / 713 / 66）、
    workflow 仍 **868**；六段 E2E **227**；空库仍
    24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；
    `format:check` / `lint` / `typecheck` / `build` / whitespace check 通过；
  - 未做不变：编辑 / 保存 / revision POST、版本 diff / 撤销 / 恢复、浏览器 E2E、
    API / service / DB、Coordinator / Runtime / ToolWorkflow、Entity /
    WorkSetting / Chapter / 正文、RAG / 图谱、新 migration、推送远端。
  - **Codex 独立复跑 25 条展示 helper 测试与 web typecheck，通过；风险 79 关闭。**

### C1-B-D-C-F Story Bible 当前版本文本编辑（REV-01 本地复审通过）

- 新增 `apps/web/src/lib/novel-story-bible-editor.ts`：只处理当前版本 title /
  body 的草稿、dirty、校验、请求体与保存失败分类，不 fetch、不碰 DOM；
- 进入编辑时由当前 nodes 构建完整 7 字段草稿（nodeType / nodeKey / parentKey /
  ordinal / title / body / metadata），保持服务端顺序；title / body 不可变更新；
- 标题 trim 后 1..200、正文 trim 后 1..20,000；空白与超长在提交前阻止；
- dirty 按 nodeKey 对齐、顺序无关；取消 dirty 草稿二次确认，未保存修改触发
  `beforeunload`；
- 保存只提交 `expectedCurrentVersion` + 完整节点集 7 字段；成功后退出编辑、
  清草稿并重载 manifest / nodes；`savingRef` + 保存序号 + 编辑会话序号保证
  同一时间最多一个请求且旧响应不落到新会话；
- 失败分类：400 保留草稿并显示固定文案与字段提示；409 固定“内容已被其他操作
  更新”，提供显式“载入最新版本”（确认后丢弃草稿）；404 固定“故事设定集暂
  不可用”；其它固定“保存失败，请稍后重试”；
- 仅当前版本且 nodes ready 显示“编辑文本”；历史版本严格只读；页面不使用
  `dangerouslySetInnerHTML`；切换版本 / 刷新 / 资源 404 自动退出编辑并清草稿；
- 测试新增 **14** 条纯单测；web **727**、全量 **1913**
  （15 / 10 / 95 / 132 / 868 / 727 / 66）；六段 E2E **227**；空库仍
  24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；无 migration；
  `format:check` / `lint` / `typecheck` / `build` / whitespace check 通过；
- 两项灵敏度：① 编辑门禁忽略版本恒 true → 2 条用例失败；② dirty 恒 false →
  2 条用例失败；恢复后 14/14；
- 未做：结构编辑（新增 / 删除 / 重排 / 改父 / 改 nodeType / metadata）、历史
  版本编辑、版本 diff、撤销 / 恢复、自动 revision、浏览器 E2E、API / service /
  DB、Coordinator / Runtime / ToolWorkflow、Entity / WorkSetting / Chapter /
  正文、RAG / 图谱、新 migration、推送远端。
- **首次 Codex 本地复审不通过（2026-11-11）**：
  - 14 条纯策略用例与 web typecheck 通过，门禁、草稿、dirty、request body、
    409 分类和旧响应隔离成立；
  - 保存请求在途时 title / body 输入仍可编辑，版本选择与刷新仍可操作；
  - 若保存成功，页面会退出编辑并重载，保存期间新输入内容被无提示丢弃；
  - 发 `C1-B-D-C-F-REV-01`，保存中冻结所有 draft / 查看上下文变更入口，并在
    handler 中做同步守卫；结构编辑 / E2E 暂缓。

#### REV-01 保存中编辑锁（本地复审通过）

- 新增 `isStoryBibleEditorLocked(saving)` 作为唯一真值源，派生
  `canMutateStoryBibleDraft`（title / body）与 `canChangeStoryBibleViewContext`
  （版本选择 / 刷新 / 返回 / 退出），不按控件复制多套条件；
- 新增 `StoryBibleEditorAction` 动作白名单（start / save / cancel / draft /
  select-version / refresh / return / logout）与 `canRunStoryBibleEditorAction`，
  六个 handler 统一用 `savingRef.current` 同步守卫，不依赖 `disabled`；
- 返回作品链接用 click + `preventDefault` 阻止离开，同时保留 `aria-disabled`；
- 保存前记录 `submittedDraft` 快照，成功响应在 save seq 与 edit session 均有效时
  才清理；`shouldClearSubmittedStoryBibleDraft` 只清理同一草稿引用，未来放开
  并行编辑时不会静默丢弃新输入；新增 `isStaleStoryBibleSaveSession` 判定旧会话；
- 测试 14 → **18**；web **731**、全量 **1917**（15 / 10 / 95 / 132 / 868 / 731 /
  66）；六段 E2E **227**；空库仍 24 migrations / 33 表 / 35 distinct 触发器 /
  101 CHECK；无 migration；`format:check` / `lint` / `typecheck` / `build` /
  whitespace check 通过；
- 两项灵敏度：① 锁恒 false → 锁与动作白名单 2 条用例失败；② action guard 恒
  true → 白名单用例失败；恢复后 18/18；
- **Codex 独立复审通过（2026-11-11）**：18 条定点测试与 web typecheck 实跑
  通过；所有 draft 输入、版本选择、刷新、返回、退出、编辑 / 保存 / 取消入口
  都绑定同一 `saving` 锁，六个核心 handler 与返回 / 退出处理均使用
  `savingRef.current` 同步守卫；save seq + edit session 隔离旧响应。全量 /
  E2E 数字采用实现方报告；本机全量复跑受 `.env` 指向未启动 `postgres:5432`
  阻断，未发现代码断言失败。风险 80 / 81 关闭；
- 未做：结构编辑、历史版本编辑、diff、撤销 / 恢复、自动 revision、浏览器 E2E、
  API / service / DB、Coordinator / Runtime / ToolWorkflow、Entity /
  WorkSetting / Chapter / 正文、RAG / 图谱、新 migration、推送远端。

---

## 2. 当前冻结决策

### 控制层与 Agent

```text
Coordinator 选择下一个受控 action
Runtime 负责校验、门禁、工具执行、落库和状态推进
专用 Agent 产出候选
作者负责最终采纳
```

- Agent 不直接写数据库；
- 除 Coordinator 外，Agent 不决定下一步；
- Agent 不自动采纳；
- 不允许 Agent 自由对话或无限自动重写；
- 工作流使用 PostgreSQL 状态，不使用文件式 `status.md`。

### 正文版本

- 正式版本 append-only；
- AI 正文先进入候选，作者明确采纳后才成为正式版本；
- 定稿只锁定当前最新正式版本；
- 定稿后可以人工 revision，但会回到待定稿；
- 历史版本恢复会追加新版本，不覆盖旧版本。

### 事实与连续性

- FactExtractor 已在 A2 提前完成后端；
- 事实只从定稿版本产生；
- 事实候选不自动修改任何实体或物品事件；
- attempt_token 防止被接管旧调用晚返回后覆盖新调用；
- 用户尚未确认事实候选的采纳/拒绝语义和写回时机。

### 依赖与部署

- pnpm 固定 `10.34.9`，Node 固定 `22.22.2`；
- `pnpm deploy --legacy` 不读 workspace lockfile，deploy 后必须独立校验版本与许可证；
- `caniuse-lite` 精确锁定 `1.0.30001822`；
- CC-BY-4.0 不按许可证整体放行，只按包名和精确版本审阅；
- `caniuse-lite` 已属于 deploy 关键版本守卫。

### CI 连接串

- Web / Worker 容器：`@postgres:5432`；
- Playwright 与宿主机 Prisma：`@127.0.0.1:5432`；
- 首次启动顺序：PostgreSQL → `db:deploy` → 四服务；
- Worker 空库未迁移时保持健康端口生命、`retrying + 503`，迁移后自动 ready。

---

## 3. Agent 顺序与后续路线

当前确认的目标顺序：

| 阶段 | Agent / 能力 | 状态 |
| --- | --- | --- |
| A1 | Planner、Writer | 已完成 |
| A2-A/B | FactExtractor 后端与 API | 已完成；提前实现 |
| A2-C | Reviewer Agent | 已验收（CI #25）：契约、执行、持久化、结果 API 与展示 UI |
| A2-D | Summarizer Agent | 已验收（CI #25）：契约、定稿任务、摘要落库、前章摘要接线、摘要 API 与 UI |
| A2-E | 事实候选只读审阅 UI | 已验收（CI #25）：提取、六类筛选、total / truncated、空态与纯文本展示 |
| A2-F | 事实候选决策 | A2-F-A/B/C 已验收（CI #25）：决策记录/API、状态读取、决策 UI；不写回实体 |
| C1-A | Coordinator Runtime + 工作流 + 动态问答壳 | REV-02 本地复审通过：失败调用 usage 保留、数据库时钟 lease fence、隐藏轮询与 options 已验收；未推送 / 未过远端 CI |
| C1-B-A1 | 故事候选域与 Concept Agent | REV-01 本地复审通过：artifact 状态与当前 revision decision 值双向一致，全量 1230 / E2E 160 |
| C1-B-A2 | Coordinator 创意工具与确认 API | 本地复审通过：Coordinator 1.1、动态 allowedTools、事务化 concept / approval tool、GET / decision API；全量 1246 / E2E 160 |
| C1-B-A3 | Concept 候选 UI | 本地复审通过：候选展示、批准 / 拒绝、冲突重读、请求隔离与 10 条浏览器 E2E；全量 1273 / E2E 170 |
| C1-B-B1-A | Worldbuilding artifact 与 Agent | REV-01 本地复审通过：revision guard 已绑定 artifact_type ↔ schema_version；全量 1314 / E2E 170 |
| C1-B-B1-B1 | Worldbuilding Coordinator 与确认 API | REV-01 本地复审通过：1.1 Schema 冻结、1.2 支持 world、后端闭环完整 |
| C1-B-B1-B2 | Worldbuilding 候选 UI 与 E2E | 本地复审通过：World 展示、批准退回、冲突重读、请求隔离与 12 条 `@world` E2E；全量 1374 / E2E 182 |
| C1-B-B2-A | Characters artifact 与 Agent | REV-01 本地复审通过：三个 typed read-by-id 限定 artifact_type 并校验 schema / source agent；workflow 588 / 全量 1429 / E2E 182 |
| C1-B-B2-B | Characters Coordinator 与 API | 本地复审通过：Coordinator 1.3、1.2 工具集合冻结、`characters.generate`、三链 allowedTools、通用审批、GET API；workflow 601 / 全量 1457 / E2E 182 |
| C1-B-B2-C | Characters 候选 UI 与 E2E | 本地复审通过：角色卡、批准 / 退回、冲突重读、四路请求隔离、World 依赖校验与 14 条 `@characters` E2E；web 559 / 全量 1478 / E2E 196 |
| C1-B-B3-A | Plot artifact 与 Agent | 本地复审通过：plot 候选域、`novel.plot` / `plot@1.0.0`、approved Characters 依赖链、确定性 Mock、服务层与 50 条单测；workflow 651 / 全量 1528 / E2E 196 |
| C1-B-B3-B | Plot Coordinator 与 API | 本地复审通过：Coordinator 1.4 / 1.3 冻结、四链 allowedTools、`plot.generate`、通用审批、`mock-plot` 与 GET API；workflow 670 / 全量 1554 / E2E 196 |
| C1-B-B3-C | Plot 候选 UI 与 E2E | 本地复审通过：严格 DTO / content、五路隔离、两段门禁、批准退回、404 / 局部错误、XSS / 窄屏与 14 条 `@plot` E2E；全量 1585 / E2E 210 |
| C1-B-C | 三级大纲 | 全书 / 分卷 / 章节大纲候选与确认门禁；C1-B-C-E 本地复审通过 |
| C1-B-C-A | Master Outline artifact 与 Agent | REV-01 本地复审通过：master_outline 候选域、Agent、Mock、服务层与 direct approval / decision；通用 HTTP 分派保持四类 |
| C1-B-C-B | Volume Outline artifact 与 Agent | 本地复审通过：分卷结构候选、approved Master Outline 依赖、严格 Schema / Mock / 服务层；不接 Runtime/API/UI |
| C1-B-C-C | Chapter Outline artifact 与 Agent | 本地复审通过：章节结构候选、approved Volume Outline 依赖、严格 Schema / Mock / 服务层；不接 Runtime/API/UI |
| C1-B-C-D | 三级大纲 Runtime 与 API | 本地复审通过：Coordinator 1.5、1.4 工具集合冻结、三个 outline 工具、七层动态 allowedTools、事务提交、七类通用审批与三个只读 API；不含 UI / 浏览器 E2E |
| C1-B-C-E | 三级大纲候选 UI 与 E2E | 本地复审通过：三类候选卡片、依赖链与按钮双门禁、八路隔离、17 条 `@outlines` E2E；全量 1775 / E2E 227 |
| C1-B-D | 故事圣经编辑与 Work 绑定 | H-B-A REV-01 / H-B-B-A / H-B-B-B / H-B-B-C-A / H-C-A REV-01 / D-D-A / D-D-B / D-D-C / D-D-D-A / D-D-D-B / D-D-D-C-REV-01 / D-D-D-D 本地复审通过；下一步 C1-C-A |
| C1-B-D-A | 一次性 Work 绑定核心 | 本地复审通过：approved Chapter Outline → append-only run/work 绑定；16 条真实 PostgreSQL 测试；不投影 Story Bible / Entity |
| C1-B-D-B | Story Bible 初始投影核心 | 本地复审通过：七类 approved 当前 revision → 规范化 Story Bible v1 / 节点；13 条真实 PostgreSQL 测试；不接编辑、Entity 写回或 UI |
| C1-B-D-C | Story Bible 编辑版本历史 | A–H-C-A REV-01 本地复审通过；结构编辑链完成 |
| C1-B-D-C-A | Story Bible revision 服务 | REV-01 本地复审通过：完整节点集 → append-only v2+；敏感 metadata / 主动内容 / CRLF canonical digest；33 条真实 PostgreSQL 测试 |
| C1-B-D-C-B | Story Bible 只读 HTTP API | 本地复审通过：4 个只读 GET + `readStoryBibleByWork`；9 条真实 PostgreSQL / route handler 测试；不含 revision POST / UI |
| C1-B-D-C-C | Story Bible 写入 HTTP API | REV-01 本地复审通过：字符 / wire-byte 上限分离、严格 Content-Length、CJK 正例；201/200/409 与并发成立 |
| C1-B-D-C-D | Story Bible web client | REV-01 本地复审通过：nodeCount / nodes 1..1000 与 request canonical key/text 已对齐服务端；web 688 / 全量 1874 |
| C1-B-D-C-E | Story Bible 只读 UI | REV-02 本地复审通过：详情与节点显式 `loading / ready / unavailable`，取消或失败不再显示为读取中或合法空数据；25 条纯单测、web 713、全量 1899 |
| C1-B-D-C-F | Story Bible 文本编辑 UI | REV-01 本地复审通过：首次保存在途输入 / 上下文切换问题已修复，14 条原有用例保留 |
| C1-B-D-C-F-REV-01 | 保存中编辑锁 | 本地复审通过：`isStoryBibleEditorLocked` 单一真值源 + 动作白名单，draft / 版本 / 刷新 / 返回 / 退出全部锁定且 handler 同步守卫；18 条纯单测、web 731、全量 1917 |
| C1-B-D-C-G | Story Bible 结构编辑草稿模型 | 本地复审通过：新增 / 删除 / 同级移动 / 改父 / nodeType / metadata 纯操作、树校验、dirty 与 revision request 接线；28 条纯单测、四文件 98 条回归；web 759、全量 1945 |
| C1-B-D-C-H-A | nodeType 与 metadata 编辑 UI | REV-02 本地复审通过：Map / merged dirty / submit gate 均成立 |
| C1-B-D-C-H-A-REV-01 | metadata dirty 与 Map 安全 | 复审不通过，已由 REV-02 补齐保存门禁 |
| C1-B-D-C-H-A-REV-02 | metadata 错误保存门禁 | 本地复审通过：`canSubmitStoryBibleStructureEditor` 独立门禁；27 条结构编辑器测试、web 786 / 全量 1972 |
| C1-B-D-C-H-B-A | 新增 / 删除节点 UI | REV-01 本地复审通过：新增 / 删除、ordinal 与 metadata Map 同步成立 |
| C1-B-D-C-H-B-A-REV-01 | 新增表单离页保护 | 本地复审通过：`isStoryBibleNewNodeFormDirty` + `leaveDirty` 只保护取消 / 离页；48 条测试、web 807 / 全量 1993 |
| C1-B-D-C-H-B-B-A | 同级前移 / 后移 UI | 本地复审通过：57 条结构编辑器测试、web 816 / 全量 2002；边界与 G move 成立 |
| C1-B-D-C-H-B-B-B | 改父 UI | 本地复审通过：父节点选择器 + G reparent 校验；68 条结构编辑器测试、web 827 / 全量 2013 |
| C1-B-D-C-H-B-B-C-A | 同级拖拽重排 | 本地复审通过：79 条结构编辑器测试、web 838 / 全量 2024；同父组与 G ordinal 成立 |
| C1-B-D-C-H-C-A | Story Bible 结构编辑 E2E | REV-01 本地复审通过；14 条 `@story-bible-structure` |
| C1-B-D-C-H-C-A-REV-01 | 结构持久化 E2E | 本地复审通过：v3→v4 结构保存重读、dialog 硬断言；七段总 E2E 241 |
| C1-B-D-D-A | Work 绑定与 Story Bible 投影编排 | 本地复审通过：14 条真实 PostgreSQL；workflow 882 / 全量 2038 |
| C1-B-D-D-B | 绑定与初始化 HTTP API | 本地复审通过：`POST /api/novel-runs/:runId/bind-work`，会话身份 + 仅 `{workId}`、6 字段 DTO、201/200、401/403/400/404/409；14 条 route handler，web 852 / 全量 2052 |
| C1-B-D-D-C | 绑定初始化客户端 | 本地复审通过：严格本地 UUID 校验零请求、6 字段 parser（`versionNo=1`、`nodeCount` 正整数）、仅 200/201 与稳定错误码；16 条 client 测试，web 868 / 全量 2068 |
| C1-B-D-D-D-A | 绑定状态只读 API | 本地复审通过：`GET /api/novel-runs/:runId/binding` 6 字段白名单、401 / 403、统一 404、no-store、零写入；10 条 route handler，web 878 / 全量 2078 |
| C1-B-D-D-D-B | 绑定状态客户端 | 本地复审通过：严格 6 字段 parser、本地 UUID 校验零请求、仅接受 200、401 / 403 / 404 稳定码、可选 signal；14 条 client，web 892 / 全量 2092 |
| C1-B-D-D-D-C | Work 绑定初始化 UI | REV-01 本地复审通过：初始化主流程与 artifact / revision 摘要成立；15 条 UI / 静态测试 |
| C1-B-D-D-D-C-REV-01 | 绑定摘要 artifact 身份 | 本地复审通过：`novelBindingArtifactText` 只读 artifact UUID 输出安全短 id，页面摘要并列 revision / 时间；web 907 / 全量 2107 |
| C1-B-D-D-D-D | Work 绑定初始化 E2E | 本地复审通过：正式服务夹具 + 10 条 `@binding`；八段 E2E 251 |
| C1-C | 正文生产闭环 | 本地复审通过：完整 C1 写作链已接入现有章节工作台 |
| C1-C-A | Composer Agent 契约与纯调用 | REV-01 本地复审通过：共享主动内容 helper + 30 条测试；workflow 912 / 全量 2137 |
| C1-C-A-REV-01 | Composer 主动内容绕过 | 本地复审通过：Story Bible / Composer 共享 helper；workflow 912 / 全量 2137 |
| C1-C-B | Story Bible 可读地点标题 | 本地复审通过：新投影 location title/body 使用实际地点文本，reader / Composer context 不再退化；workflow 916 / 全量 2141 |
| C1-C-C | Composer DB 输入装配与纯调用 | 本地复审通过：RepeatableRead 只读装配 + 全部门禁先于 Provider；17 条真实 PostgreSQL；workflow 933 / 全量 2158 |
| C1-C-D | Composer 合同持久化 | REV-01 本地复审通过：Provider 后逐组比较七类 source refs 快照，合同 / 章节 / 审计语义成立；workflow 952 / 全量 2177 |
| C1-C-D-REV-01 | 精确复核七类 source refs | 本地复审通过：内部七组 `(artifactId, revisionNo)` 快照 + 逐组比较；公开 DTO 不变；19 条真实 PostgreSQL |
| C1-C-E | Writer DB 输入装配与纯调用 | REV-01 本地复审通过：Provider 前 task fence、合同人物白名单、正文校验与零副作用成立；workflow 974 / 全量 2199 |
| C1-C-E-REV-01 | Writer fence 与人物白名单 | 本地复审通过：三条 task 状态门禁独立，合同人物精确解析，空合同才回落；22 条真实 PostgreSQL |
| C1-C-F | Writer 候选持久化与 Reviewer 入队 | 本地复审通过：Provider 后写锁重验 fence / 合同 / 章节 / run / Story Bible / 七类 refs / 人物；candidate、`in_review`、审计、review task 同事务；16 条真实 PostgreSQL |
| C1-C-G | C1 chapter.draft 路由 | 首次复审不通过：C1 实际两次模型调用未写 llm_call_logs；task_contexts 记录 legacy 来源而非实际 C1 输入 |
| C1-C-G-REV-01 | C1 Worker 计量与上下文追溯 | 首次复审不通过；task_contexts 已通过，计量由 REV-02 修复 |
| C1-C-G-REV-02 | Agent 校验边界计量 | 本地复审通过：收集器 Provider 不写日志，完整 Agent + 业务校验后提交；失败写 failure 保 callMetadata；30 条 C1 tests |
| C1-C-H | 绑定作品章节写作 E2E | 本地复审通过：独立 `mock-c1-chapters` Worker + 10 条 `@c1-writing`；九段 E2E 261 |
| C1-D | 连续性与故事记忆 | 已拆分；C1-D-A / B / C / D-A / D-B / D-C-A-REV-01 / D-C-B-REV-01 / D-C-C / D-D-A / D-D-B / D-D-C-REV-01 / D-D-D-REV-01 / D-D-E / D-D-F / D-D-G 均本地复审通过；C1-D-D-D-H 首次复审不通过 |
| C1-D-A | Story Memory 只读快照 | 首次复审不通过：accepted fact 被“必须有 summary”的章节集合错误过滤 |
| C1-D-A-REV-01 | facts / summaries 解耦 | 本地复审通过：eligible finalized 集合不带 summary JOIN；摘要与 facts 独立子集；truncated 覆盖两者；19 条真实 PostgreSQL，workflow 1042 / 全量 2268 |
| C1-D-B | Continuity Agent 契约 | 首次复审不通过：入参 Schema 校验前先解引用 Story Memory，缺失 / `null` 输入抛 TypeError；合法主链 23 条通过 |
| C1-D-B-REV-01 | 输入校验顺序 | 本地复审通过：先 `runner.run` 后语义上下文；畸形输入统一 `AGENT_INPUT_INVALID` 且 Provider 0 次；25 条纯内存，workflow 1067 / 全量 2293 |
| C1-D-C | Continuity 候选输入装配 | 首次复审不通过：主链 20 条通过；显式 `maxChapters: null` 被 `??` 当成缺省 50 并实际调用 Agent |
| C1-D-C-REV-01 | `maxChapters` 运行时校验 | 本地复审通过：仅 `undefined` 使用默认 50；其他非法值统一 `VALIDATION_FAILED` 且 Provider 0 次；23 条真实 PostgreSQL，workflow 1090 / 全量 2316 |
| C1-D-D-A | Continuity 审阅持久化结构 | 首次复审不通过：`issue_count` 与实际 issue 行数可不一致，实测声明 1 条却可插入 3 条 |
| C1-D-D-A-REV-01 | issue 数量一致性 | 本地复审通过：即时 guard + deferred exact-count；28 条真实 PostgreSQL，workflow 1118 / 全量 2344 |
| C1-D-D-B | Continuity 成功结果持久化 | 本地复审通过：复用只读装配 + Agent，单事务原子写入 succeeded run 与完整 issues；同输入幂等、失败零写入；18 条真实 PostgreSQL，workflow 1136 / 全量 2362 |
| C1-D-D-C-A | Continuity 生命周期结构 | 首次复审不通过：INSERT 可显式写 `attempt_no=2`；验收编号复用 AT-WF-622 |
| C1-D-D-C-A-REV-01 | 首次 attempt 强制 | 本地复审通过：直接 SQL 非 1 新建返回 23001 且 0 行；persistence 45/45；workflow 1153 / 全量 2379 |
| C1-D-D-C-B | Continuity 生命周期纯服务 | 首次复审不通过：20 条主链测试通过，但 renew 读取与 UPDATE guard 之间过期时泄漏 Prisma P2010 / 23001 |
| C1-D-D-C-B-REV-01 | renew 过期竞态错误归一化 | 本地复审通过：竞态固定收敛、不同文案 23001 原样传播；22 条 lifecycle 全绿；workflow 1175 / 全量 2401 |
| C1-D-D-C-C | running start / success completion | 本地复审通过：创建 attempt 1 running 四态复用；按 worker / attempt / token fence 原子终结为 succeeded 并同事务写完整 issues；16 条真实 PostgreSQL，workflow 1191 / 全量 2417 |
| C1-D-D-D-A | Provider 执行编排 | 本地复审通过：同一 prepared snapshot 串联 start → Provider → success / fail；非 running 三态与输入门禁 Provider 0 次，失败固定码终结；15 条真实 PostgreSQL，workflow 1206 / 全量 2432 |
| C1-D-D-D-B | 显式 retry 执行 | 本地复审通过：默认 failed 仍 retry_required；显式 `retryFailed=true` 读同一 failed fence 后 claim N+1，同一 prepared 执行 Provider / success / fail；execution 25 条，workflow 1216 / 全量 2442 |
| C1-D-D-D-C | 执行遥测 | 首次复审不通过：31 条既有测试通过，但畸形 usage / latency 未校验，额外 usage 字段可进入成功 DTO |
| C1-D-D-D-C-REV-01 | 执行遥测运行时校验 | 本地复审通过：非负安全整数 token / latency，精确重建 usage；非法遥测固定 MODEL_INVALID_RESPONSE 失败；execution 40，workflow 1231 / 全仓 2457 |
| C1-D-D-D-D | 任务幂等入队 | 首次复审不通过：Candidate 状态后变 adopted 时，同 requestId 重试拿不回既有 task；校验与创建未在 Work 锁内原子化 |
| C1-D-D-D-D-REV-01 | 入队幂等优先与原子边界 | 本地复审通过：既有 task 幂等优先、Work 锁原子化、首次创建 / adoption 串行；enqueue 18、workflow 1249 / 全仓 2475 |
| C1-D-D-D-E | 任务输入与执行适配器 | 本地复审通过：严格 parser 14/14、四态透传、Provider 0/1 次；workflow 1263 / 全仓 2489 |
| C1-D-D-D-F | Provider 调用采集器与 llm_call_logs | 本地复审通过：Provider 包装、0/1 条日志、completion takeover 计量；collector 16、workflow 1279 / 全仓 2505 |
| C1-D-D-D-G | Continuity review WorkflowDefinition | 本地复审通过：单步骤 workflow + 入口 / 执行后 fence + 四态映射；Definition + Kernel 27、workflow 1295 / 全仓 2521 |
| C1-D-D-D-H | Continuity review Worker runtime | 首次复审不通过：产品定向通过，但新增 DB 测试受其它测试遗留 queued task 干扰，worker 全量不稳定 |
| C1-D-D-D-H-REV-01 | Worker runtime 测试隔离 | 本地复审通过：专用临时库 + 全部 migration + 队列隔离；连续三轮 worker 75/75、连续两轮全仓 2537、E2E 261；两项灵敏度命中 |
| C1-D-D-D-I | Continuity review 只读 API | 首次复审不通过：主链 / 404 / latest / 安全 DTO 成立，但漏 `PROVIDER_ERROR` 与 `LEASE_EXHAUSTED`，failed 错误返回 `errorCode=null` |
| C1-D-D-D-I-REV-01 | Continuity review 稳定错误码白名单 | 本地复审通过：生产来源与正反例成立，未知值仍 null；两项灵敏度命中，web 925 / 全仓 2555；数据库 / E2E 环境缺口保留 |
| C1-D-D-D-J | Continuity review 只读 client | 本地复审通过：严格解析 task / run / issues 与状态不变量，可选 signal 的只读 fetch；404 稳定码保留，未知形状收敛 INTERNAL_ERROR；22 条测试，全仓 2577 / E2E 261 / 空库 25 / 35 / 40 / 121 |
| C1-D-D-D-K | Continuity review 只读 UI | 本地复审通过：章节候选详情只读卡展示 task / run / issues 与四态；abort + 单调序号隔离；18 条测试，全仓 2595 / E2E 261 / 空库 25 / 35 / 40 / 121 |
| C1-D-D-D-L | Continuity review 自动轮询 | 本地复审通过：queued / processing / running 轮询、1s→2s→5s 退避、hidden 暂停、visible / focus 立即刷新；后台失败保留并继续展示上次 task/run/issues，只加局部错误并停止调度；16 条测试，web 981 / 全仓 2611 / workflow 1303 / worker 75；无 migration |
| C1-D-D-D-M | Continuity review browser E2E | 本地复审通过：新增 10 条 `@continuity-review` 浏览器生命周期 E2E；Codex 独立复跑完整 E2E 271（整脚本 exit 0）、全仓 2611；无 migration |
| C1-D-D-D-N | Continuity review 显式入队 API 与 client | 本地复审通过：作者显式 POST + 严格 client，服务端配置 provider / model，201/200 幂等与安全 404/409；route 11 + client 8；全仓 2630 / E2E 271；不自动入队、不含 UI |
| C1-D-D-D-O | Continuity review 显式入队 UI 与 E2E | 本地复审通过：404 信息态按钮、POST 防双击、成功重读并接管轮询、409/404/配置错误、candidate 切换隔离；helper 12 + 浏览器 12；web 1012 / 全仓 2642 / E2E 283 |
| C1-D-D-D-P | Continuity review 真实入队与 Worker E2E | 本地复审通过：真实 POST + generation task + mock-c1-chapters continuity Worker + 真实页面轮询回显；失败隔离走 AgentInputInvalidError 非重试路径（attemptCount=1、Provider 0、1 条 failed run 0 issue）；终态失败提供「重新读取」且只 GET；新增 3 条 `@c1-writing` + 1 条 panel 单测；Codex 独立实跑全仓 2643 / E2E 286 / 静态与 build；无 migration |
| C1-E | 高级可选能力 | 待 C1-D：多稿、质量裁定、文风 Skill、跨卷伏笔与批量记忆 |
| A3 | Consistency Agent、检索/图谱 | 待评估 |

说明：

- FactExtractor 比最初 Agent 时间表提前完成，不回退；
- 事实 UI 优先级低于 Reviewer / Summarizer；
- Reviewer 初期建议以结构化警告为主，不直接阻止作者采纳；
- Summarizer 只处理正式定稿版本；
- RAG、embedding、关系图和 Neo4j 不是当前前置。

---

## 4. 当前下一步

产品方向已根据作者选择重新收敛：只保留一个语义调度中心——Coordinator Agent。
现有 WorkflowKernel / Worker 保留为持久化、租约、重试和工具执行基础设施，不再
硬编码小说创作阶段顺序。

### C1-A 现状（REV-02 本地复审通过）

- Runtime / 工具工作流 / 三张表 / Worker 轮询 / 4 个 API / 动态问答页与浏览器 E2E 已完成；
- `C1-A-REV-01` 已修复六类复审问题：超时/租约分离、即时调用遥测、Mock 脱敏、
  隐藏页真正暂停轮询、`ask_user.options` 0..6、`readNovelRun()` 同快照读取；
- `C1-A-REV-02` 已修复三个 P2：Schema-invalid / invalid-JSON 失败调用保留已发生的
  usage；lease fence 与最终条件 UPDATE 改由数据库 `clock_timestamp()` 判断；
  `docs/07` / `docs/08` / `docs/09` 状态、测试数和已修复风险已同步；
- 当前 Runtime 从 C1-B-A2 起实际产生 `waiting_approval`：
  Coordinator 先 `concept.generate`，下一轮 `artifact.request_approval` 后进入确认态；
- C1-A-REV-02 已本地复审通过：全量单测 1189、E2E 160、15 migrations /
  26 表 / 19 触发器；尚未推送，也未经过远端 CI；
- C1-B-A1 已本地完成：artifact 三表、Concept Agent / Mock / 服务层；
  REV-01 已在同一份未推送 migration 内修复状态与 decision 最终一致性；
- C1-B-A1-REV-01 本地复审通过：即时 guard 比较 decision 值，
  新增延迟约束触发器 `novel_artifact_decision_consistency`，覆盖
  `approved + rejected decision` 与「只插 decision 不更新 artifact」两条漏洞；
- C1-B-A2 本地复审通过：Coordinator 1.1、动态 allowedTools、事务化 ToolWorkflow、
  Mock 分派与 GET / decision API 均通过全量测试和真实 PostgreSQL 验证；
- C1-B-B1-A 首次复审不通过：world artifact 类型、approved concept 依赖、
  Worldbuilding Agent / Mock 与服务层主流程已落地，但数据库没有强制
  artifact type ↔ schema version 一一对应；
- `C1-B-B1-A-REV-01` 本地复审通过：在同一份未推送 migration 内补齐
  type ↔ schema 交叉约束，新增两条错误配对回滚与一条正确配对成功用例；
  全量单测 1314，E2E 回归 170；
- `C1-B-B1-B1` 首次复审不通过：1.1 输出 Schema 的 tool 枚举被全局集合扩宽，
  `AgentRunner` 直接运行 1.1 会接受 `world.generate`；
- `C1-B-B1-B1-REV-01` 本地复审通过：1.1 Schema 冻结为旧工具集合，
  新增 4 条独立 Schema 边界用例；全量单测 1347（workflow 533），
  E2E 回归 170，空库 17 migrations / 29 表 / 27 触发器 / 87 CHECK 不变；
- `C1-B-B1-B2` 本地复审通过：World 严格 DTO、候选卡、
  批准 / 退回、按钮双门禁、run / Concept / World 三路序号与 abort、
  冲突后重读、局部重试、XSS 纯文本与 12 条 `@world` E2E；全量单测 1374
  （web 523），三段 E2E 182，空库 17 / 29 / 27 / 87 不变；
- `C1-B-B2-A` 首次复审不通过：characters artifact / schema、
  characters revision guard（approved world 当前 revision）、
  `novel.characters@1.0.0`、确定性 Mock、prepare / commit / approval /
  decision / read、双 fence、规范 JSON 幂等、脱敏遥测；新增 46 条单测，
  全量单测 1420（workflow 579），三段 E2E 182，空库
  18 migrations / 29 表 / 27 触发器 / 87 CHECK；但 typed read-by-id 存在
  artifact 类型混淆；
- `C1-B-B2-A-REV-01` 本地复审通过：Concept / World / Characters read-by-id 在查询条件
  限定 `artifact_type`，并校验 revision 的 `schema_version` / `source_agent`；
  异类型 / 随机 / 跨 run / 跨作者 id 统一 `NOVEL_ARTIFACT_NOT_FOUND`；
  新增 9 条类型隔离用例，workflow 588、全量 1429，空库 18 / 29 / 27 / 87 不变；
- `C1-B-B2-B` 本地复审通过：Coordinator 1.3、1.2 输入 / 输出工具集合冻结、
  `characters.generate`、concept → world → characters 三链 allowedTools、
  通用审批 / decision 路由与 GET API；workflow 601、全量 1457、E2E 182；
- `C1-B-B2-C` 本地复审通过：Characters decision client、候选卡、
  批准 / 退回、409 重读、四路请求隔离、World 依赖校验、XSS 纯文本与 14 条
  `@characters` E2E；web 559、全量 1478、四段 E2E 196；
- `C1-B-B3-C` 本地复审通过：Plot 严格 DTO / content、五路请求隔离、
  Characters approved 门禁、批准 / 退回、409 重读五路、404 / 局部错误、XSS /
  窄屏与 14 条 `@plot` E2E；web 597、全量 1585、五段 E2E 210；
- `C1-B-C-A` 首次复审不通过：实现主体与全量 / E2E / build 均通过，
  但提前接入既有 HTTP decision 分派并写错复审状态 / 1629 数字；
- `C1-B-C-A-REV-01` 本地复审通过：撤回 generic approval 分派、保留 direct
  service、新增 2 条边界测试；workflow 716 / 全量 1631；
- `C1-B-C-B` 本地复审通过：volume_outline 候选域、
  `novel.outline.volume` / `volume_outline@1.0.0`、approved Master Outline
  直接依赖与 approved 链二次校验、严格 Schema + 危险文本拒绝、确定性 Mock、
  双 fence / 幂等 / 审批 / typed reader / 脱敏遥测；未改
  `artifact-approval.ts`、未接 Coordinator / Runtime / HTTP / UI；
  workflow 761 / 全量 1676、五段 E2E 210、空库 21 / 29 / 27 / 87；
- `C1-B-C-C` 本地复审通过：chapter_outline 候选域、
  `novel.outline.chapter` / `chapter_outline@1.0.0`、approved Volume Outline
  直接依赖与 approved 全链二次校验、严格 Schema（卷数 / ordinal / chapterNo
  全书连续 / title 唯一 / scene ordinal / characterKey 白名单）+ 危险文本拒绝、
  确定性 Mock、双 fence / 幂等 / 审批 / typed reader / 脱敏遥测；未改
  `artifact-approval.ts`、未接 Coordinator / Runtime / HTTP / UI；
  workflow 806、空库 22 / 29 / 27 / 87；
- `C1-B-C-D` 本地复审通过：Coordinator 1.5（1.4 工具集合冻结）、
  `outline.master.generate` / `outline.volume.generate` / `outline.chapter.generate`
  三个 ToolWorkflow、七层 approved 依赖动态 allowedTools、stateSummary 三级
  大纲引用、七类通用审批 / decision 按数据库类型分派、三个只读 GET API、
  `mock-outlines` 确定性全链；全量 1738、五段 E2E 210、空库 22 / 29 / 27 / 87；
- 当前下一步：`C1-B-D-D-B` Work 绑定与 Story Bible 初始化 HTTP API；
  跨父拖拽 / 触摸手势暂不立项；
- 后续 Agent 接入时必须只读各自前置的 approved revision；
- C1-B 前置（已由 C1-B-D-A 处理）：`novel_runs.work_id` 在 C1-A migration 中不可变；
  一次性绑定改由 append-only `novel_run_work_bindings` 承载，绑定 approved
  Chapter Outline 当前 revision，校验 Work / run 同作者且各自只能绑定一次；
  本卡不创建 Work、不写回 `novel_artifacts.work_id`、不投影 Story Bible。

C1 方案 v2 已把完整 Agent 能力地图纳入规划：创意、世界观、人物、剧情、全书/分卷/
章节大纲、Composer、Writer、多稿、文风、Reviewer、Continuity、设定审查、文风审查、
Reviser、质量裁定、Summarizer、FactExtractor、Librarian、伏笔和故事一致性。
“全集”是能力地图，不代表每一项都必须是独立 LLM Agent：

- 纯语义生成优先由严格 Schema 的 LLM Agent 完成；
- 上下文装配、正式资料写回和故事状态投影以确定性服务为骨架；
- 多稿、质量裁定和高级文风能力是 C1-E 可选能力，不进入默认 MVP 主路径；
- 除 Coordinator 外，任何 Agent 都不能选择下一步或互相自由对话。

Agent 与工作流按两个维度落地：

- Agent 负责“谁做”：在节点内输出结构化候选或问题；
- Coordinator 动态编排层负责“语义上下一刀切哪里”；
- 每个 tool 内部仍有固定 guard → execute → validate → commit 工作流；
- PostgreSQL 状态、租约、fencing、重试、取消、回退和原子提交由确定性代码控制；
- Reviewer 等 Agent 只给问题，是否通过、修订、等待作者或失败由工作流门禁决定。

完整方案：`docs/plans/C1-coordinator-agent-runtime.md`。

C1-A 实施卡：`docs/tasks/C1-A-coordinator-runtime.md`（首次实现已提交 `a5e3707`，
复审不通过）。
C1-A-REV-01 卡：`docs/tasks/C1-A-REV-01-coordinator-runtime.md`（代码已提交
`a40a0dd`）。
C1-A-REV-02 卡：`docs/tasks/C1-A-REV-02-coordinator-runtime.md`（本地复审通过）。
C1-B-A1 卡：`docs/tasks/C1-B-A1-story-artifact-concept.md`（首次复审不通过）。
C1-B-A1-REV-01 卡：
`docs/tasks/C1-B-A1-REV-01-artifact-decision-consistency.md`（本地复审通过）。
C1-B-A2 卡：`docs/tasks/C1-B-A2-coordinator-concept-tools.md`（本地复审通过）。
C1-B-A3 卡：`docs/tasks/C1-B-A3-concept-ui.md`（本地复审通过）。
C1-B-B1-A 卡：`docs/tasks/C1-B-B1-A-worldbuilding-artifact-agent.md`（首次复审不通过）。
C1-B-B1-A-REV-01 卡：
`docs/tasks/C1-B-B1-A-REV-01-artifact-schema-mapping.md`（本地复审通过）。
C1-B-B1-B1 卡：
`docs/tasks/C1-B-B1-B1-worldbuilding-runtime-api.md`（首次复审不通过）。
C1-B-B1-B1-REV-01 卡：
`docs/tasks/C1-B-B1-B1-REV-01-freeze-coordinator-v1-1-schema.md`（本地复审通过）。
C1-B-B1-B2 卡：
`docs/tasks/C1-B-B1-B2-worldbuilding-ui-e2e.md`（本地复审通过）。
C1-B-B2-A 卡：
`docs/tasks/C1-B-B2-A-characters-artifact-agent.md`（首次复审不通过）。
C1-B-B2-A-REV-01 卡：
`docs/tasks/C1-B-B2-A-REV-01-artifact-read-type-isolation.md`（本地复审通过）。
C1-B-B2-B 卡：
`docs/tasks/C1-B-B2-B-characters-runtime-api.md`（本地复审通过）。
C1-B-B2-C 卡：
`docs/tasks/C1-B-B2-C-characters-ui-e2e.md`（本地复审通过）。
C1-B-B3-A 卡：
`docs/tasks/C1-B-B3-A-plot-artifact-agent.md`（本地复审通过）。
C1-B-B3-B 卡：
`docs/tasks/C1-B-B3-B-plot-runtime-api.md`（本地复审通过）。
C1-B-B3-C 卡：
`docs/tasks/C1-B-B3-C-plot-ui-e2e.md`（本地复审通过）。
C1-B-C-A 卡：
`docs/tasks/C1-B-C-A-master-outline-artifact-agent.md`（REV-01 后复审通过）。
C1-B-C-A-REV-01 卡：
`docs/tasks/C1-B-C-A-REV-01-remove-premature-http-dispatch.md`（本地复审通过）。
C1-B-C-B 卡：
`docs/tasks/C1-B-C-B-volume-outline-artifact-agent.md`（本地复审通过）。
C1-B-C-C 卡：
`docs/tasks/C1-B-C-C-chapter-outline-artifact-agent.md`（本地复审通过）。
C1-B-C-D 卡：
`docs/tasks/C1-B-C-D-outline-runtime-api.md`（本地复审通过）。
C1-B-C-E 卡：
`docs/tasks/C1-B-C-E-outline-ui-e2e.md`（本地复审通过）。
C1-B-D-A 卡：
`docs/tasks/C1-B-D-A-work-binding-core.md`（本地复审通过）。
C1-B-D-B 卡：
`docs/tasks/C1-B-D-B-story-bible-projection-core.md`（本地复审通过）。
C1-B-D-C 原卡：
`docs/tasks/C1-B-D-C-story-bible-editor-history.md`（范围过大，已拆分并暂停执行）。
C1-B-D-C-A 卡：
`docs/tasks/C1-B-D-C-A-story-bible-revision-service.md`（REV-01 后本地复审通过）。
C1-B-D-C-A-REV-01 卡：
`docs/tasks/C1-B-D-C-A-REV-01-revision-security-and-canonical-digest.md`
（本地复审通过）。
C1-B-D-C-B 卡：
`docs/tasks/C1-B-D-C-B-story-bible-read-api.md`（本地复审通过）。
C1-B-D-C-C 卡：
`docs/tasks/C1-B-D-C-C-story-bible-revision-post-api.md`（首次复审不通过）。
C1-B-D-C-C-REV-01 卡：
`docs/tasks/C1-B-D-C-C-REV-01-body-limit-units.md`（本地复审通过）。
C1-B-D-C-D 卡：
`docs/tasks/C1-B-D-C-D-story-bible-client-parser.md`（首次复审不通过）。
C1-B-D-C-D-REV-01 卡：
`docs/tasks/C1-B-D-C-D-REV-01-client-contract-normalization.md`（本地复审通过）。
C1-B-D-C-E 卡：
`docs/tasks/C1-B-D-C-E-story-bible-readonly-ui.md`（首次复审不通过）。
C1-B-D-C-E-REV-01 卡：
`docs/tasks/C1-B-D-C-E-REV-01-refresh-loading-state.md`（复审不通过）。
C1-B-D-C-E-REV-02 卡：
`docs/tasks/C1-B-D-C-E-REV-02-downstream-unavailable-ux.md`（本地复审通过）。
C1-B-D-C-F 卡：
`docs/tasks/C1-B-D-C-F-story-bible-text-editor.md`（首次复审不通过）。
C1-B-D-C-F-REV-01 卡：
`docs/tasks/C1-B-D-C-F-REV-01-save-inflight-lock.md`（本地复审通过）。
C1-B-D-C-G 卡：
`docs/tasks/C1-B-D-C-G-structure-draft-core.md`（本地复审通过）。
C1-B-D-C-H-A 卡：
`docs/tasks/C1-B-D-C-H-A-node-type-metadata-ui.md`（首次复审不通过）。
C1-B-D-C-H-A-REV-01 卡：
`docs/tasks/C1-B-D-C-H-A-REV-01-metadata-dirty-and-key-safety.md`（复审不通过）。
C1-B-D-C-H-A-REV-02 卡：
`docs/tasks/C1-B-D-C-H-A-REV-02-save-button-gate.md`（本地复审通过）。
C1-B-D-C-H-B-A 卡：
`docs/tasks/C1-B-D-C-H-B-A-add-delete-ui.md`（首次复审不通过）。
C1-B-D-C-H-B-A-REV-01 卡：
`docs/tasks/C1-B-D-C-H-B-A-REV-01-new-form-dirty.md`（本地复审通过）。
C1-B-D-C-H-B-B-A 卡：
`docs/tasks/C1-B-D-C-H-B-B-A-sibling-move-ui.md`（本地复审通过）。
C1-B-D-C-H-B-B-B 卡：
`docs/tasks/C1-B-D-C-H-B-B-B-reparent-ui.md`（本地复审通过）。
C1-B-D-C-H-B-B-C-A 卡：
`docs/tasks/C1-B-D-C-H-B-B-C-A-sibling-drag-ui.md`（本地复审通过）。
C1-B-D-C-H-C-A 卡：
`docs/tasks/C1-B-D-C-H-C-A-structure-e2e.md`（首次复审不通过，由 REV-01 修复）。
C1-B-D-C-H-C-A-REV-01 卡：
`docs/tasks/C1-B-D-C-H-C-A-REV-01-structure-persistence-e2e.md`（本地复审通过）。
C1-B-D-D-A 卡：
`docs/tasks/C1-B-D-D-A-binding-projection-service.md`（本地复审通过）。
C1-B-D-D-B 卡：
`docs/tasks/C1-B-D-D-B-binding-projection-api.md`（本地复审通过）。
C1-B-D-D-C 卡：
`docs/tasks/C1-B-D-D-C-bind-work-client.md`（本地复审通过）。
C1-B-D-D-D-A 卡：
`docs/tasks/C1-B-D-D-D-A-binding-read-api.md`（本地复审通过）。
C1-B-D-D-D-B 卡：
`docs/tasks/C1-B-D-D-D-B-binding-read-client.md`（本地复审通过）。
C1-B-D-D-D-C 卡：
`docs/tasks/C1-B-D-D-D-C-binding-ui.md`（首次复审不通过）。
C1-B-D-D-D-C-REV-01 卡：
`docs/tasks/C1-B-D-D-D-C-REV-01-binding-artifact-identity.md`（本地复审通过）。
C1-B-D-D-D-D 卡：
`docs/tasks/C1-B-D-D-D-D-binding-e2e.md`（本地复审通过）。
C1-C-A 卡：
`docs/tasks/C1-C-A-composer-contract.md`（首次复审不通过）。
C1-C-A-REV-01 卡：
`docs/tasks/C1-C-A-REV-01-active-content-bypass.md`（本地复审通过）。
C1-C-B 卡：
`docs/tasks/C1-C-B-readable-location-titles.md`（本地复审通过）。
C1-C-D 卡：
`docs/tasks/C1-C-D-composer-contract-persistence.md`（首次复审不通过）。
C1-C-D-REV-01 卡：
`docs/tasks/C1-C-D-REV-01-source-ref-snapshot.md`（本地复审通过）。
C1-C-E 卡：
`docs/tasks/C1-C-E-writer-input-service.md`（首次复审不通过）。
C1-C-E-REV-01 卡：
`docs/tasks/C1-C-E-REV-01-writer-fence-and-character-gates.md`（本地复审通过）。
C1-C-F 卡：
`docs/tasks/C1-C-F-writer-candidate-persistence.md`（本地复审通过）。
C1-C-G 卡：
`docs/tasks/C1-C-G-c1-chapter-draft-workflow.md`（首次复审不通过）。
C1-C-G-REV-01 卡：
`docs/tasks/C1-C-G-REV-01-c1-worker-telemetry-context.md`（复审不通过）。
C1-C-G-REV-02 卡：
`docs/tasks/C1-C-G-REV-02-agent-boundary-telemetry.md`（本地复审通过）。
C1-C-H 卡：
`docs/tasks/C1-C-H-bound-work-chapter-e2e.md`（本地复审通过）。
C1-D-A 卡：
`docs/tasks/C1-D-A-story-memory-snapshot.md`（首次复审不通过）。
C1-D-A-REV-01 卡：
`docs/tasks/C1-D-A-REV-01-facts-independent-of-summary.md`（本地复审通过）。
C1-D-B 卡：
`docs/tasks/C1-D-B-continuity-agent.md`（首次复审不通过）。
C1-D-B-REV-01 卡：
`docs/tasks/C1-D-B-REV-01-input-validation-order.md`（本地复审通过）。
C1-D-C 卡：
`docs/tasks/C1-D-C-continuity-candidate-service.md`（首次复审不通过）。
C1-D-C-REV-01 卡：
`docs/tasks/C1-D-C-REV-01-max-chapters-runtime-validation.md`（本地复审通过）。
C1-D-D-A 卡：
`docs/tasks/C1-D-D-A-continuity-review-persistence-schema.md`（首次复审不通过）。
C1-D-D-A-REV-01 卡：
`docs/tasks/C1-D-D-A-REV-01-issue-count-consistency.md`（本地复审通过）。
C1-D-D-B 卡：
`docs/tasks/C1-D-D-B-continuity-success-persistence-service.md`（本地复审通过）。
C1-D-D-C-A 卡：
`docs/tasks/C1-D-D-C-A-continuity-review-lifecycle-schema.md`（首次复审不通过）。
C1-D-D-C-A-REV-01 卡：
`docs/tasks/C1-D-D-C-A-REV-01-initial-attempt-and-acceptance-ids.md`（本地复审通过）。
C1-D-D-C-B 卡：
`docs/tasks/C1-D-D-C-B-continuity-review-lifecycle-service.md`（首次复审不通过）。
C1-D-D-C-B-REV-01 卡：
`docs/tasks/C1-D-D-C-B-REV-01-renew-lease-expiry-error.md`（本地复审通过）。
C1-D-D-C-C 卡：
`docs/tasks/C1-D-D-C-C-running-start-success-completion.md`（本地复审通过）。
C1-D-D-D-A 卡：
`docs/tasks/C1-D-D-D-A-continuity-review-execution-service.md`（本地复审通过）。
C1-D-D-D-B 卡：
`docs/tasks/C1-D-D-D-B-continuity-review-explicit-retry.md`（本地复审通过）。
C1-D-D-D-C 卡：
`docs/tasks/C1-D-D-D-C-continuity-review-execution-telemetry.md`（首次复审不通过）。
C1-D-D-D-C-REV-01 卡：
`docs/tasks/C1-D-D-D-C-REV-01-telemetry-runtime-validation.md`（本地复审通过）。
C1-D-D-D-D 卡：
`docs/tasks/C1-D-D-D-D-continuity-review-task-enqueue.md`（首次复审不通过）。
C1-D-D-D-D-REV-01 卡：
`docs/tasks/C1-D-D-D-D-REV-01-enqueue-idempotency-precedence.md`（本地复审通过）。
C1-D-D-D-E 卡：
`docs/tasks/C1-D-D-D-E-continuity-review-task-adapter.md`（本地复审通过）。
C1-D-D-D-F 卡：
`docs/tasks/C1-D-D-D-F-continuity-review-call-collector.md`（本地复审通过）。
C1-D-D-D-G 卡：
`docs/tasks/C1-D-D-D-G-continuity-review-workflow-definition.md`（本地复审通过）。
C1-D-D-D-H 卡：
`docs/tasks/C1-D-D-D-H-continuity-review-worker-runtime.md`（首次复审不通过）。
C1-D-D-D-H-REV-01 卡：
`docs/tasks/C1-D-D-D-H-REV-01-worker-test-isolation.md`（本地复审通过）。
C1-D-D-D-I 卡：
`docs/tasks/C1-D-D-D-I-continuity-review-read-api.md`（首次复审不通过）。
C1-D-D-D-I-REV-01 卡：
`docs/tasks/C1-D-D-D-I-REV-01-stable-error-code-allowlist.md`（本地复审通过）。
C1-D-D-D-J 卡：
`docs/tasks/C1-D-D-D-J-continuity-review-read-client.md`（本地复审通过）。
C1-D-D-D-K 卡：
`docs/tasks/C1-D-D-D-K-continuity-review-read-ui.md`（本地复审通过）。

当前下一步：

- `C1-B-D-A` 本地复审通过：append-only 一次性 Work 绑定、Work 级
  advisory lock、事务内重读、幂等 / 并发 / 零副作用与 16 条真实 PostgreSQL
  测试；全量 1791、空库 23 / 30 / 29 / 88；
- `C1-B-D-B` 本地复审通过：`story_bibles` / `story_bible_versions` /
  `story_bible_nodes` 三表、七类 approved 当前 revision 链校验、确定性节点与
  digest、同 digest 幂等与三个只读 reader；13 条真实 PostgreSQL 测试；
  全量 1804、空库 24 / 33 / 35 / 101；
- `C1-B-D-C-A-REV-01` 本地复审通过：语义族敏感键、统一主动内容 helper、
  有效根节点 XSS 用例、输入与 current nodes 共用 `canonicalText`；
  33 条 Story Bible 真实 PostgreSQL 测试与 workflow typecheck 通过；
  workflow 868、全量 1824、空库 24 / 33 / 35 / 101；
- `C1-B-D-C-B` 本地复审通过：4 个只读 GET、Work + author 归属解析、
  版本列表 / 历史 manifest / nodes、DTO 白名单、统一 404 与零写入；
  9 条真实 PostgreSQL route handler 测试与 web typecheck 通过；
  web 647、全量 1833；
- `C1-B-D-C-C-REV-01` 本地复审通过：`MAX_REVISION_TEXT_CHARS = 32MiB` 与
  `MAX_REVISION_WIRE_BYTES = 96MiB` 分离，严格 Content-Length 解析；
  CJK 620 × 18k 正例整链 201 并读回、96MiB+1 与畸形值 400 零事务；
  14 条 route handler 与 web typecheck 独立复跑通过；web 661、全量 1847；
- `C1-B-D-C-D-REV-01` 本地复审通过：27 条 client 测试与 web typecheck；
  nodeCount / nodes 严格 1..1000，request canonical key/text；
- `C1-B-D-C-E-REV-01` 复审不通过：loading state 已修正，但页面仍从数据为空
  推断“正在读取”或“没有节点”，取消 / 不可用会被误报；
- `C1-B-D-C-E-REV-02` 本地复审通过：version detail 与 nodes 显式
  `loading / ready / unavailable`；取消 / 失败显示固定不可用文案与重试，
  0 节点不再显示为“没有节点”；25 条纯单测、web 713、全量 1899；
- `C1-B-D-C-F` 首次复审不通过：14 条策略测试通过，但保存中仍可修改 draft /
  切换版本 / 刷新，保存成功会静默丢弃期间新输入；
- `C1-B-D-C-F-REV-01` 本地复审通过：`isStoryBibleEditorLocked` 单一真值源，
  保存中 title/body、版本选择、刷新、返回、退出与编辑 / 保存 / 取消全部锁定，
  六个 handler 用 `savingRef.current` 同步守卫；成功响应校验 seq + session 后
  只清理提交快照；18 条纯单测与 web typecheck 独立复跑通过，web 731、
  全量 1917、六段 E2E 227；
- `C1-B-D-C-G` 本地复审通过：`novel-story-bible-structure` 纯 helper，
  7 字段草稿、add / delete / move / reparent / changeNodeType / updateMetadata、
  树与 metadata 统一校验、dirty 与现有 revision request 接线；28 条纯单测、
  四文件 98 条回归与 web typecheck / lint / format / build 独立通过；web 759、
  全量 1945；错误只带 `{ code, nodeKey?, field? }`，不回显原文；
- `C1-B-D-C-H-A-REV-02` 本地复审通过：submit gate
  `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`
  将 dirty、保存锁与 metadata 错误分离，页面保存按钮只消费该 helper；
  27 条结构编辑器测试、三文件 73 条回归与 web typecheck / lint / format /
  build 独立通过；web 786、全量 1972、六段 E2E 227、空库 24 / 33 / 35 / 101；
- `C1-B-D-C-H-B-A` 首次复审不通过：新增表单（nodeType / nodeKey / parentKey /
  title / body）+ 叶节点删除；`nextStoryBibleSiblingOrdinal`、`createStoryBibleNodeInput`、
  `add` / `delete...WithMeta` 与 metadata Map 同步成立；但有子节点 / 最后节点
  风险之外又发现新增表单只填写未提交时不进入取消 / 离页 dirty，可能丢失输入；
- `C1-B-D-C-H-B-A-REV-01` 本地复审通过：新增
  `isStoryBibleNewNodeFormDirty`（基线 `concept / '' / null / '' / ''`，逐字段
  精确比较，纯空白也算输入），页面 `leaveDirty = draftDirty ||
  newNodeFormDirty` 只用于取消确认与 `beforeunload`，保存按钮继续只消费
  submit gate；新增 7 条（48 条），web 807 / 全量 1993、六段 E2E 227；
- `C1-B-D-C-H-B-B-A` 本地复审通过：`canMoveStoryBibleNodeInDirection` /
  `moveStoryBibleNodeWithDirection` 对 G 的 `moveStoryBibleStructureNode` 做薄
  适配，首尾返回原草稿；页面编辑态上移 / 下移按钮受保存锁与边界双门禁，
  移动只改兄弟 ordinal，数组顺序 / parentKey / metadata Map 不变；新增 9 条
  （57 条），web 816 / 全量 2002、六段 E2E 227；
- `C1-B-D-C-H-B-B-B` 本地复审通过：`reparentStoryBibleNode` 薄适配 G 的
  `reparentStoryBibleStructureNode`，父节点选择器只过滤自身、后代 / 环由 G
  拒绝；新增 11 条（68 条），web 827 / 全量 2013、六段 E2E 227；
- `C1-B-D-C-H-B-B-C-A` 本地复审通过：`canDropStoryBibleNode` 只放行同父组且
  非自身的源 / 目标；`moveStoryBibleNodeToSiblingIndex` 按 G 维护的 ordinal
  计算索引差并逐步调用 `moveStoryBibleStructureNode`，不按数组下标重排；
  编辑态拖拽把手复用保存锁，跨组释放只显示固定提示、草稿与 metadata Map
  不变，成功立即 dirty；新增 11 条（79 条），web 838 / 全量 2024、
  六段 E2E 227、空库 24 / 33 / 35 / 101；
- `C1-B-D-C-H-C-A` 首次复审不通过：新增 `@story-bible-structure` 浏览器段 13 条，
  作为第七段在 Worker 停止后运行；夹具复用共享作者，作品走 `POST /api/works`，
  七类 approved 链 → 绑定 → 投影全部调用 `@novel/workflow`，之后在同一事务内
  为 v1 追加 XSS 节点并写入固定 5 节点 v2；覆盖编辑 / 增删 / 移动 / 改父 /
  同父拖拽 / 跨组拒绝 / metadata 门禁 / leave-dirty 与 `beforeunload` /
  版本递增 / 历史只读 / XSS / 390×844；既有六段 227 回归，总 E2E 240；
- `C1-B-D-C-H-C-A-REV-01` 本地复审通过：新增结构持久化用例（v3 → 新增 / 删除 /
  move / reparent → 保存 v4 → 页面重读断言节点集合、parentKey、ordinal、
  字段与 metadata，并断言 v3 历史不被覆盖）；`expectNextDialog` 用
  `waitForEvent('dialog')` 硬等待、断言固定文案，dismiss 后仍在编辑态且输入保持，
  第二次 accept 才退出；`@story-bible-structure` 14 条，总 E2E 241；
  灵敏度：保存丢 `persist_*` 节点 → 持久化用例失败；取消跳过 confirm →
  取消确认用例失败；
- `C1-B-D-D-A` 本地复审通过：新增 `initializeStoryBibleForRun(db, { authorId,
  runId, workId })`，只串联现有 `bindNovelRunToWorkCore` → `projectStoryBibleV1`；
  DTO 固定 6 字段（bindingId / bindingDeduplicated / storyBibleId / versionNo /
  versionDeduplicated / nodeCount），不返回 prompt / provider / model / lease /
  stateSummary / 正文；首次调用两个 dedup 均 false，重试分别体现 binding dedup
  与同 digest 投影 dedup；绑定先提交、投影后提交，投影失败时 binding 保留、
  Story Bible 三表整体回滚、错误原样传播，修复依赖后可复用同一 binding retry；
  新增 `packages/workflow/test/novel-binding-projection-service.test.ts` 14 条
  真实 PostgreSQL；无 migration，空库 24 / 33 / 35 / 101；
- `C1-B-D-D-B` 本地复审通过：新增 `POST /api/novel-runs/:runId/bind-work`，
  顺序为可信 Origin → 作者会话 → runId UUID 形态 → JSON 请求体 → 顶层白名单 →
  workId UUID 形态 → `initializeStoryBibleForRun`；身份只取会话，请求体严格仅
  `{ workId }`；成功只回 6 字段 DTO，首次双非 dedup 201，任一 dedup 200 且
  `no-store`；错误映射 401 / 403 / 400（畸形 runId / workId / body）/ 统一 404 /
  稳定 409；投影失败保留 binding 且响应只有 `error`；新增
  `apps/web/test/novel-bind-work-api.test.ts` 14 条 route handler；web 838 → 852、
  全量 2038 → 2052；Codex 独立重跑定点 14 / 全量 2052 / 七段 E2E 241 /
  空库 24 / 33 / 35 / 101 与全部静态检查；无 migration；
- `C1-B-D-D-C` 本地复审通过：`apps/web/src/lib/api.ts` 新增
  `NovelRunWorkInitializationResult` / `parseNovelRunWorkInitializationResult` /
  `initializeNovelRunWork`；本地 UUID 校验不发请求、body 仅 `{ workId }`、可选
  signal；成功只接受 200 / 201 且恰好 6 字段（`versionNo=1`、`nodeCount` 正整数），
  畸形收敛 `INTERNAL_ERROR` 且不回显正文；补齐 401 / 403 / 404 / 409 稳定码映射；
  新增 `apps/web/test/novel-bind-work-client.test.ts` 16 条；web 852 → 868、
  全量 2052 → 2068；Codex 独立重跑定点 16 / 全量 2068 / 七段 E2E 241 /
  空库 24 / 33 / 35 / 101 与全部静态检查；无 migration；
- `C1-B-D-D-D-A` 本地复审通过：新增 `GET /api/novel-runs/:runId/binding`，
  身份只取作者会话，只读 `readWorkBindingByRun`；200 只回 6 字段
  （bindingId / runId / workId / chapterOutlineArtifactId /
  chapterOutlineRevisionNo / boundAt），401 / 403 与随机 / 畸形 / 跨作者 /
  无 binding 统一 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`，错误体只有 `error`；
  `Cache-Control: no-store`、读取零写入；新增
  `apps/web/test/novel-binding-read-api.test.ts` 10 条；web 868 → 878、
  全量 2068 → 2078；Codex 独立重跑定点 10 / 全量 2078 / 七段 E2E 241 /
  空库 24 / 33 / 35 / 101 与全部静态检查；无 migration；
- `C1-B-D-D-D-B` 本地复审通过：`apps/web/src/lib/api.ts` 新增
  `NovelRunWorkBinding` / `parseNovelRunWorkBinding` /
  `fetchNovelRunWorkBinding`；只 GET `/api/novel-runs/:runId/binding`，同源、
  无 body / query、可选 signal；runId 本地 UUID 校验不发请求；成功只接受 200
  且恰好 6 字段（四个 UUID、revision 正整数、`boundAt` 可解析），
  畸形收敛 `INTERNAL_ERROR`；新增 `apps/web/test/novel-binding-read-client.test.ts`
  14 条；web 878 → 892、全量 2078 → 2092；Codex 独立重跑定点 14 / 全量 2092 /
  七段 E2E 241 / 空库 24 / 33 / 35 / 101 与全部静态检查；无 migration；
- `C1-B-D-D-D-C` 首次复审不通过，REV-01 本地复审通过：run 页新增
  「绑定作品与故事圣经」区，未完成
  run 只显示等待文案且不请求；完成后并行读 binding + Work，200 显示 Work /
  版本 / 时间 / Story Bible 入口，`NOVEL_RUN_WORK_BINDING_NOT_FOUND` 视为未绑定，
  其它失败局部可重试；Work 选择 + 一次初始化，binding 用独立 AbortController
  + 单调序号、初始化用单独 in-flight ref、卸载不写状态；新增
  `apps/web/src/lib/novel-binding-view.ts` 与 13 条测试；web 892 → 905、
  全量 2092 → 2105；无 migration，空库 24 / 33 / 35 / 101；
- `C1-B-D-D-D-C-REV-01` 本地复审通过：`novel-binding-view.ts` 新增
  `novelBindingArtifactText(binding)`，只读 `chapterOutlineArtifactId` 输出
  「章节结构候选：abcd1234…」；run 页摘要新增
  `data-testid="novel-binding-artifact"` 行，与 revision、绑定时间并列；新增
  2 条测试并保留原 13 条，共 15 条；web 905 → 907、全量 2105 → 2107；
  Codex 独立重跑定点 15 / 全量 2107 / 七段 E2E 241 / 空库 24 / 33 / 35 / 101
  与 lint / typecheck / build；format 首次命中 PG WAL 瞬时 ENOENT，重跑通过；
- `C1-B-D-D-D-D` 本地复审通过：新增 `apps/web/e2e/novel-binding-fixture.ts`
  （正式服务造七类 approved → completed run；可选绑定 + Story Bible v1，run 持锁）
  与 `apps/web/e2e/novel-binding-flow.spec.ts` 10 条 `@binding`；八段 E2E 241 → **251**；
  web 907 / 全量 2107 / workflow 882 不变；无 migration，空库 24 / 33 / 35 / 101；
  灵敏度：删 artifact 摘要行 → 第 2 条失败、移除 in-flight 守卫 → 第 3 条失败（POST 计数 2），
  均还原；Codex 在 fresh DB 独立复跑 admin 19 + binding 10、八段 E2E 251 / 全量 2107 /
  空库 24 / 33 / 35 / 101 与静态检查；format 首次命中 PG WAL 瞬时 ENOENT，重跑通过；
- `C1-C-C` 本地复审通过：新增
  `packages/workflow/src/novel/chapter-composer-service.ts` 的
  `composeNovelChapterContract`，在 RepeatableRead 只读事务内校验 completed
  bound run、正式 binding、approved 当前 Chapter Outline、Story Bible header /
  current version / 七类 source refs / nodes，并按 `chapter/review.ts` 同规则
  装配前章 finalized 摘要；Provider 调用前完成全部门禁，成功后返回安全 DTO，
  成功与失败均零业务写入。新增 17 条真实 PostgreSQL；workflow 916 → **933**、
  全量 2141 → **2158**、八段 E2E **251**、空库 24 / 33 / 35 / 101；灵敏度：
  去掉 Story Bible current / source 校验失败 2 条，放宽摘要过滤失败 1 条，
  恢复后 17/17；Codex 独立复跑 17 条真实 PostgreSQL、全量 2158、八段
  E2E 251、空库 24 / 33 / 35 / 101 与 lint / typecheck / build /
  whitespace check；format 首次命中运行中 PostgreSQL 数据目录瞬时 ENOENT，
  原样重跑通过。独立灵敏度分别移除 source refs 校验和放宽前章摘要范围，
  各命中 1 条，恢复后 17/17；
- `C1-C-D` 首次复审不通过：新增
  `packages/workflow/src/novel/chapter-contract-persistence-service.ts` 的
  `persistComposedChapterContract`，先复用 C1-C-C compose，再在 Work 写锁事务内
  `assertTaskFence` 并复核 task 类型 / Work / Chapter / author / chapterNo、
  completed bound run、Chapter Outline / Story Bible 引用与七类 approved 当前
  revision，最后只调用抽取出的 `freezeChapterContractInTransaction` 落库；
  未另造锁序、审计或版本分配。同 task 重试复用合同，不同 task 同 chapter
  `version_no + 1`；Provider 失败 / 引用变化 / 章节并发定稿整体回滚。新增
  14 条真实 PostgreSQL 全绿，但 Provider 后只比较 Chapter Outline、
  Story Bible version 与当前 approved 状态，没有保存并比较初次 Composer 的
  七组 `(artifactId, revisionNo)`。复审实验把 Concept revision 改为另一个
  approved 当前 revision、同步同一 Story Bible version 的 ref 后，合同仍成功
  写入；现有 source refs 用例只改为 rejected，不能覆盖该缺口；
- `C1-C-D-REV-01` 本地复审通过：C1-C-C 的
  `ComposerSources` 内部保留七类 `{artifactId, revisionNo}` 精确快照（公开
  10 字段 DTO 不变），持久化改走内部
  `composeNovelChapterContractWithSnapshot`；Provider 返回后在 Work 写锁事务内
  重新读取七类 refs，并按初次快照逐组比较 `artifactId + revisionNo`，任一变化
  抛 `TASK_INPUT_INVALID`，消息为「Composer source refs 精确不匹配」而不是
  「artifact 非 approved」。新增 5 条真实 PostgreSQL（Concept revision
  1→2、World / Characters / Plot 参数化、七 refs 不变成功）；Codex 独立复跑
  19/19、全量 **2177**、八段 E2E **251**、空库 24 / 33 / 35 / 101 与
  lint / typecheck / build / whitespace check；format 首次命中 PG WAL 瞬时
  ENOENT，原样重跑通过。独立灵敏度忽略 `revisionNo` 时 4 条失败，恢复后
  19/19；
- `C1-C-E` 首次复审不通过：新增
  `packages/workflow/src/novel/writer-input-service.ts` 的
  `composeNovelChapterDraft`，在 RepeatableRead 只读事务内校验
  `chapter.draft` task / Work / Chapter 与 fence 一致、frozen 合同
  work / chapter / task 归属一致、章节状态至少 `outlined`、一次性 binding
  与绑定 run 作者一致，并复用 `loadComposerSources` 读取 Story Bible 当前
  版本、七类 approved 当前 revision 与前章 finalized 摘要；Provider 在事务外
  调用现有 `WRITER_CHAPTER_AGENT`，正文走 `prepareDraftText`。合同
  goal / mustInclude / mustNotInclude / characters / scenes / targetWords 原样
  进入 Writer，characters / realms 只从 Story Bible 节点与前章摘要确定性映射；
  成功与失败均不写候选 / 正式版本 / 章节 / Entity / WorkSetting，不建
  Reviewer task，无 migration。现有 16 条真实 PostgreSQL 全绿，但复审实验
  证明 fence 的 `workerId` 仅校验非空，伪造 worker 仍调用 Writer；合同点名
  人物在 Story Bible 当前全不匹配时仍回落为全部人物，冻结白名单被放宽；
- `C1-C-E-REV-01` 本地复审通过：
  `writer-input-service.ts` 在 RepeatableRead 只读事务内读取
  `generation_tasks.status / locked_by / cancel_requested_at`（不取
  `FOR UPDATE`），要求 `processing`、`locked_by = fence.workerId`、未取消，
  任一不满足在 Provider 前抛 `TASK_INPUT_INVALID`；`contract.characters`
  非空时逐个精确命中 approved Story Bible 当前 `character` 节点标题，缺失任一
  即拒绝，命中节点按 Story Bible 稳定顺序进入 Writer，只有空人物合同才回落
  全部人物。Codex 独立复跑 22/22、全量 **2199**、八段 E2E **251**、空库
  24 / 33 / 35 / 101 与 lint / typecheck / build / whitespace check；独立
  灵敏度删除 worker 比对仅 1 条失败、恢复旧回落同时 2 条失败，源码还原后
  22/22；
- 边界确认：Provider 前只读 fence 不拦截模型调用期间的状态变化；候选写锁
  事务必须重新 `assertTaskFence`。下一阶段执行 `C1-C-F`：Provider 返回后重验
  worker / cancel、frozen contract、Story Bible current/revision、合同人物与
  Provider 返回 refs，再复用候选持久化写 candidate、`in_review`、审计和
  `chapter.review` task；不接 Runtime / API / UI；
- `C1-C-F` 本地复审通过：新增
  `packages/workflow/src/novel/chapter-candidate-persistence-service.ts` 的
  `persistNovelChapterCandidate(db, { authorId, fence, style, provider,
  reviewTaskSpec })`。Provider 前复用 `markChapterDrafting`，模型调用走
  `composeNovelChapterDraft`（长事务外）；同 task 已有候选时 Provider 0 次。
  Provider 返回后重新进入 Work 写锁事务，不复用 Provider 前快照：重执行
  `assertTaskFence`、task 类型、Work 作者、章节开放状态、frozen 合同归属、
  completed bound run、Story Bible 当前版本、七类 approved 当前 revision、
  合同人物全部命中，并将 Provider 调用时的合同 / outline / Story Bible /
  七类 refs 与事务内重读逐项比对；任一失败零写入。写入复用抽取的
  `persistChapterCandidateInTransaction`：候选、章节 `in_review`、
  `chapter.candidate_created` 审计、`chapter.review` task 同事务。幂等：
  同 task 复用候选且不重复审计、缺 review task 同事务补齐、不同 task 同
  chapter 独立；Provider 失败章节保留 `drafting`，写入失败整体回滚。
  Codex 独立复跑 16/16、全量 **2215**、八段 E2E **251**、空库
  24 / 33 / 35 / 101 与 lint / typecheck / build / whitespace check；独立
  灵敏度删除写锁 fence 同时命中 stale worker / cancel 2 条，删除七类 refs
  快照循环命中 refs 漂移 1 条，源码还原后 16/16；
- `C1-C-G` 首次复审不通过：`createChapterDraftWorkflow` 的
  `assemble_context` 按 `fence.workId` 读取 `novel_run_work_bindings` 并校验
  binding 作者与 Work 作者一致；存在正式 binding 才走 C1，缺 binding 保持 A1。
  C1 路径复用 `persistComposedChapterContract`（`runId` 取 binding、
  `chapterNo` 取已校验 Chapter、style / targetWords 取任务输入经服务端默认值）
  与 `persistNovelChapterCandidate`（同 fence / style / Provider、服务端
  `reviewTaskSpec`）；legacy 的 `plan_chapter` / `write_draft` / `validate_draft`
  在 C1 下 no-op，不新增 Coordinator / Runtime / tool 循环。C1 错误稳定失败，
  不 catch 后回退 legacy。合同步骤在 `loadExistingContract` 非空时跳过
  Composer Provider；候选步骤沿用 Provider 0 次复用与缺 Reviewer task 补齐；
  迟到 Worker 由写锁 `assertTaskFence` 拒绝。现有 16 条与全量 / E2E 全绿，
  但复审实验发现 C1 两次真实模型调用对应 `llm_call_logs=0`；同时
  task_contexts 在路由前记录 legacy Work / Entity，而实际 Composer / Writer
  使用 StoryBible / outline / refs / 前章摘要，导致调用计量与上下文追溯失真；
- `C1-C-G-REV-01` 复审不通过：Worker 在把 Provider 交给
  `persistComposedChapterContract` / `persistNovelChapterCandidate` 前套内部
  透明计量包装，每次实际 `generateJson` 写一条安全 `llm_call_logs`
  （stage 稳定映射 `agent:novel.composer@1.0.0` / `agent:writer.chapter@1.0.0`；
  success / failure 都写，失败保留 `callMetadata` 的 provider / model / usage /
  latency，否则 0；`errorCode` 只用稳定码；已有合同 / 候选跳过 Provider 不新增；
  重试逐次计量）。`assemble_context` 改为先读 binding 再写 `task_contexts`：
  legacy 未绑定路径保持原 `buildChapterDraftContext` 行；C1 路由改用内部
  `buildC1TaskContextSources`（复用 `loadComposerSources`）记录 chapter、
  Story Bible id/version、Chapter Outline artifact/revision、七类
  `source_ref`、前章摘要序号，snippet ≤ 500，不写 prompt / 正文 / Key /
  Cookie；重试仍先删后插。原 16 条保留 + 新增 8 条；workflow 1006 → **1014**、
  全量 2231 → **2239**（15 / 10 / 95 / 132 / 1014 / 907 / 66）、八段 E2E
  **251**、空库 **24 / 33 / 35 / 101**。这些正常路径与 task_contexts 修复有效，
  但计量包装位于裸 Provider 层，Provider 返回后立即写 success；随后 Agent
  Schema / 语义或 `prepareDraftText` 失败时，任务实际 `AGENT_OUTPUT_INVALID`，
  日志却为 success；
- `C1-C-G-REV-02` 本地复审通过：`withLlmCallTelemetry` 改为
  `createAgentCallTelemetry` 调用收集器，包装 Provider 只收集每次实际调用的
  stage / provider / model / usage / latency，不写日志；Composer 在
  `runNovelChapterComposer`（JSON / Schema + 语义校验）后、Writer 在
  AgentRunner 与 `prepareDraftText` 都通过后 `commitSuccess()`，失败
  `commitFailure(error)`（`AgentOutputInvalidError` / 业务
  `AGENT_OUTPUT_INVALID` / Provider error 统一 failure，保留 `callMetadata`；
  Provider 未返回时 usage 0、latency 本地测量）。每次实际调用恰好一条日志，
  输入在 Provider 前失败时不写；已有合同 / 候选 Provider 0 次不新增；
  telemetry 通过可选第三参数传入 Composer / Writer 与两个持久化服务，公开
  DTO、路由、合同、candidate、Reviewer 与 task_contexts 均未改。原 24 条保留
  + 新增 6 条。Codex 独立复跑 30/30、全量 **2245**、八段 E2E **251**、空库
  24 / 33 / 35 / 101 与 lint / typecheck / build / whitespace check；
  上一轮 invalid Composer 实验现正确写一条 `AGENT_OUTPUT_INVALID` failure；
- `C1-C-H` 本地复审通过：Worker 新增 `CHAPTER_MOCK_MODE`
  （默认 `a1-legacy` 行为不变；`mock-c1-chapters` 按 `novel.composer` /
  `writer.chapter` 身份分派，Writer 失败开关只对 C1 合同目标标记 + 固定
  `style.tone` 生效）。新增 `apps/web/e2e/chapter-workbench-c1.spec.ts` 10 条
  `@c1-writing` 与正式服务夹具：已绑定 Work 成功合同 / 候选 / 计划 / 字数、
  Reviewer 自动入队与审阅区、同 task 复用（合同 / 候选 / 日志不新增）、
  Composer `AGENT_INPUT_INVALID` / Writer `AGENT_OUTPUT_INVALID` 合同保留 /
  Story Bible 漂移 `WORKFLOW_INTERNAL_ERROR` 三种失败均无候选、0 日志且不回退
  legacy、未绑定 Work 继续 A1、无 prompt / 正文泄漏、390×844 不横向撑破。
  Codex 独立复跑全量 **2249**、九段 E2E **261**（`@c1-writing` 10/10）、
  空库 24 / 33 / 35 / 101 与 lint / typecheck / build / whitespace check；
  默认 A1 legacy mode 未变，C1 / legacy 浏览器路径均成立；
- C1-C 完成；
- `C1-D-A` 首次复审不通过：新增
  `packages/workflow/src/novel/story-memory-snapshot.ts`，
  `buildStoryMemorySnapshot(db, { authorId, workId, maxChapters })` 在同一个
  `RepeatableRead` 事务内读取 Work / Story Bible header 与当前版本 / binding /
  七类 approved source refs / nodes / 当前版本摘要 / accepted current-version
  facts，返回 8 字段白名单 DTO。同快照、Story Bible / source refs、summary
  投影和大部分 fact 过滤成立；但 accepted facts 复用了必须有 summary 的章节
  CTE，导致“finalized + accepted current-version fact + 暂无摘要”的 fact
  被静默丢弃。复审实验实际 finalizedChapters / acceptedFacts 均为空；
- 下一阶段执行 `C1-D-A-REV-01`：eligible finalized chapters、summary 投影、
  accepted facts 三者解耦；facts 不要求摘要存在，但仍要求 current version /
  accepted / succeeded run；`truncated` 同时反映章节与 facts 上限；
- `C1-D-A-REV-01` 本地复审通过：
  `loadAcceptedFacts` 改用不带 `chapter_summaries` JOIN 的 eligible finalized
  CTE，`finalizedChapters` 仍 INNER JOIN 当前最新正式版本摘要；两者共用
  `chapterNo / id` 顺序与前 `maxChapters` 章。新增 `countEligibleChapters`，
  `truncated = eligible 总数 > 选中章节数 或 accepted facts 总数 > 500`；
  被截断章节的 fact 不出现，无摘要章节的 accepted fact 不再丢失，也不伪造
  空摘要。原 13 条保留 + 新增 6 条真实 PostgreSQL；workflow 1036 → **1042**、
  全量 2262 → **2268**（15 / 10 / 95 / 132 / 1042 / 907 / 67）、九段 E2E
  **261** 回归、空库 24 / 33 / 35 / 101 与 lint / typecheck / format / build
  全 0；三项灵敏度分别命中第 14+16+18 / 第 8+17+18 / 第 5+14+15+16+18 条，
  恢复后 19/19。Codex 独立复跑无新缺陷；下一步只做 C1-D-B Continuity
  Agent 契约与确定性 Mock，仍不接 DB 服务 / Coordinator / ToolWorkflow / API / UI；
- `C1-D-B` 首次复审不通过：新增
  `packages/workflow/src/novel/continuity-agent.ts` 与 `continuity-mock.ts`。
  `novel.continuity@1.0.0` 输入顶层恰好 `chapter / draft / storyMemory`
  （Story Memory 严格复用快照安全投影），输出恰好
  `passed / memoryTruncated / issues(0..20)`；七类 `realm / power / resource /
  item / knowledge / timeline / foreshadow`。代码侧 10 条语义门禁：evidence
  必须是本次 draft 真实连续子串、explanation / suggestion 危险文本拒绝、
  passed 与 issues 一致、memoryTruncated 与输入一致、category+evidence 不重复、
  三类引用逐个命中投影并各自去重（重复直接拒绝），失败统一
  `AGENT_OUTPUT_INVALID` 且只含路径与固定原因，语义失败保留 provider / model /
  usage / latency 元数据。`continuity.review` 只作常量预留，不在
  `NOVEL_ALLOWED_TOOLS`、不进 Agent 定义。Mock 确定性、`chapterNo % 7` 七类
  覆盖、evidence 取 draft 首段非空白连续文本（≤120 字）、引用取投影首项、
  truncated 跟随。新增 23 条纯内存测试；workflow 1042 → **1065**、全量
  2268 → **2291**（15 / 10 / 95 / 132 / 1065 / 907 / 67）、九段 E2E **261**
  回归、空库 24 / 33 / 35 / 101 与 lint / typecheck / format / build 全 0；
  三项灵敏度分别命中第 10（+21）/ 第 14+15+16 / 第 12 条，恢复后 23/23。
  但 `runNovelContinuity` 在 AgentRunner 输入 Schema 校验前调用
  `resolveNovelContinuityContext(input)`，`{}` 实测抛
  `TypeError: Cannot read properties of undefined (reading 'acceptedFacts')`；
  `storyMemory=null`、数组为 `null` 或缺少字段同样绕过稳定输入错误。下一步
  C1-D-B-REV-01 只修校验顺序并补 Provider 0 次回归；
- `C1-D-B-REV-01` 本地复审通过：`runNovelContinuity` 改为先
  `runner.run`，输入 Schema 失败由 AgentRunner 原生抛 `AGENT_INPUT_INVALID`、
  Provider 0 次；只有输入通过且输出符合 Schema 后才构造语义上下文并执行
  evidence / 引用 / truncated 门禁。未改输入 / 输出 Schema、七类、Mock、
  `continuity.review` 常量与 allowedTools。新增表驱动 9 类畸形输入回归并
  断言稳定错误码、非 TypeError、Provider 0 次、不回显哨兵值；另加合法输入
  + 伪造 evidence 保留 callMetadata。25 条纯内存；workflow 1065 → **1067**、
  全量 2291 → **2293**（15 / 10 / 95 / 132 / 1067 / 907 / 67）、九段 E2E
  **261** 回归、空库 24 / 33 / 35 / 101 与 lint / typecheck / format / build
  全 0；灵敏度：把上下文构造挪回 `runner.run` 之前 → 第 24 条退回 TypeError，
  恢复后 25/25。Codex 独立复跑无新缺陷；下一步只做 C1-D-C Continuity 候选
  只读输入装配与纯调用服务，不持久化问题、不接 Runtime / ToolWorkflow / API / UI；
- `C1-D-C` Trae 实现完成、待本地复审：新增
  `reviewNovelChapterCandidateContinuity`，在同一个 `RepeatableRead` 事务内
  依次校验 Work 属 author、Chapter 属 Work、Candidate 同属 Work + Chapter 且
  `status='candidate'`，并复用抽出的
  `buildStoryMemorySnapshotInTransaction` 组装严格 `NovelContinuityInput`；
  事务提交后才 `runNovelContinuity(new AgentRunner(provider), input,
  { temperature: 0 })`。返回 12 字段白名单 DTO；候选正文只作为 `draft`，
  不持久化问题、不写 `task_contexts` / audit / Story Bible / `llm_call_logs`。
  `buildStoryMemorySnapshot` 公开入口行为、错误码与 19 条既有测试不变。
  20 条真实 PostgreSQL；workflow 1067 → **1087**、全量 2293 → **2313**
  （15 / 10 / 95 / 132 / 1087 / 907 / 67）、九段 E2E **261** 回归、空库
  24 / 33 / 35 / 101 与 lint / typecheck / format / build 全 0；三项灵敏度
  分别命中第 12 / 第 14 / 第 1+2+19 条，恢复后三文件 64/64。下一步只做
  C1-D 收尾评估，不接 Coordinator / Runtime / ToolWorkflow / API / UI；
- `C1-D-C` 首次复审不通过：Continuity Agent 25、Story Memory 19、Service 20
  共 64 条定向测试通过，合法候选、同事务装配、12 字段 DTO、身份门禁、
  Provider 0 次与零写入主链成立；但服务用
  `input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS`，显式 `null`
  被错误当成缺省 50，实测成功调用 Agent。卡面要求所有非安全正整数统一
  `VALIDATION_FAILED`。下一步 C1-D-C-REV-01 只修 `undefined` 与非法值分流，
  并补非数字 / `NaN` / `Infinity` / 0 / 负数 / 小数回归；
- `C1-D-C-REV-01` 本地复审通过：`maxChapters` 改为只有
  `undefined` 使用默认 50，`null` / 字符串 / 布尔 / 对象 / `NaN` /
  `±Infinity` / 0 / 负数 / 小数原样交给 Story Memory 的
  `normalizeMaxChapters`，统一 `VALIDATION_FAILED` 且 Provider 0 次；
  服务层不复制长度校验、不 catch 成默认值。未改同事务装配、12 字段 DTO、
  身份门禁、Agent / Mock 与调用边界。新增第 21–23 条表驱动（原 20 条保留），
  23 条真实 PostgreSQL；workflow 1087 → **1090**、全量 2313 → **2316**
  （15 / 10 / 95 / 132 / 1090 / 907 / 67）、九段 E2E **261** 回归、空库
  24 / 33 / 35 / 101 与静态 / build 全 0。灵敏度：恢复 `?? 50` → 第 22 条
  `null` 用例失败，还原后 23/23。Codex 独立复验 `null` 稳定
  `VALIDATION_FAILED` 且 Provider 0 次；下一步只做 C1-D-D-A 持久化 migration /
  约束 / 真实 PostgreSQL 测试，不接服务 / Worker / API / UI；
- `C1-D-D-A` 首次复审不通过：migration
  `20261116100000_c1d_d_a_continuity_review_persistence` 新增
  `novel_continuity_review_runs`（同候选 + `input_digest` 幂等、结论自洽 CHECK、
  Story Bible 版本复合外键、受控 UPDATE、DELETE 拒绝）与
  `novel_continuity_review_issues`（复合 run 外键、`(run_id, ordinal)` 唯一且
  从 0 连续、只允许 `succeeded + passed=false`、append-only、引用数组 0..20
  不重复），并补 `story_bibles(id, work_id)` 唯一索引。新增 23 条真实 PostgreSQL；
  workflow 1090 → **1113**、全量 2316 → **2339**（15 / 10 / 95 / 132 / 1113 /
  907 / 67）、九段 E2E **261** 回归、空库 **25 / 35 / 39 / 116** 与静态 /
  build 全 0。三项灵敏度分别命中第 11 / 18 / 22 条，恢复后 23/23。下一步只做
  issue 数量一致性修复；复审实验以 issue_count=1 的 run 插入 3 条问题，
  全部成功，最终 actualCount=3；
- `C1-D-D-A-REV-01` 本地复审通过：只改未推送 migration，
  issue INSERT guard 读出 `issue_count` 并要求 `ordinal < issue_count`；
  新增 `DEFERRABLE INITIALLY DEFERRED` 约束触发器，提交时对
  `succeeded + passed=false` 的 run 校验 `COUNT(issues) = issue_count`，
  少插整事务回滚、多插由即时 guard 先拒；`passed=true / running / failed`
  不参与该分支，issue 仍 append-only、succeeded run 仍不可更新。测试 23 → **28**
  条真实 PostgreSQL（第 24–28 条新增，原 23 条保留且合法 run + issue 改为
  同事务写入）；workflow 1113 → **1118**、全量 2339 → **2344**
  （15 / 10 / 95 / 132 / 1118 / 907 / 67）、九段 E2E **261** 回归、空库
  **25 / 35 / 40 / 116** 与静态 / build 全 0。两项灵敏度分别命中第 26 / 25 条，
  恢复并重建测试库后 28/28。Codex 独立复验 issue_count=1 第二条即时拒绝，
  保持 1/1；少插 deferred 回滚。下一步只做 C1-D-D-B 成功结果原子持久化服务，
  不引入 running / failed 生命周期 / Worker / API / UI；
- `C1-D-D-B` 本地复审通过：新增
  `packages/workflow/src/novel/continuity-review-store.ts` 的
  `persistNovelChapterCandidateContinuityReview`，并把 C1-D-C 装配抽成
  `prepareNovelChapterCandidateContinuityInput` 供只读入口与新服务共用；
  `source_revisions_digest` / `input_digest` 用 `stableStringify` + SHA-256。
  Provider 前按 `(candidate_id, input_digest)` 命中 succeeded 直接读回
  （`deduplicated=true`、`usage=null`、Provider 0 次），非 succeeded 同 digest
  行稳定 `WORKFLOW_INTERNAL_ERROR` 不覆盖；未命中才 `temperature: 0` 调 Agent。
  成功后 `runWorkWrite` 单事务内再查同 digest，写 1 条 succeeded run + 按
  ordinal 全部 issue，deferred exact-count 不关闭 / 不绕过，任一行失败整体
  回滚；Provider / 输入 / 输出错误零写入，15 字段 DTO 不含正文 / prompt /
  原始响应 / digest / source JSON / 租约。新增 18 条真实 PostgreSQL；workflow
  1118 → **1136**、全量 2344 → **2362**（15 / 10 / 95 / 132 / 1136 / 907 / 67）、
  九段 E2E **261** 回归、空库 **25 / 35 / 40 / 116** 与静态 / build 全 0；
  无 migration / API / UI / Worker / Coordinator / Runtime / ToolWorkflow /
  新错误码。三项灵敏度分别命中第 2 / 3 / 1 条（少插触发 `RestrictViolation`），
  恢复后 18/18。Codex 独立复跑同输入 Provider 0、并发唯一落库与 DTO 泄漏用例，
  未发现新缺陷；下一步只做 C1-D-D-C-A 生命周期 migration / 约束 / 测试，
  不接 claim 服务 / Worker / API；
- `C1-D-D-C-A` 首次复审不通过：修改尚未推送的
  `20261116100000_c1d_d_a_continuity_review_persistence`（不新增 migration，
  避免同一批表出现两份权威定义），`novel_continuity_review_runs` 增加
  `attempt_no`（默认 1）/ `attempt_token`（默认 `gen_random_uuid()`）/
  `locked_by` / `lease_until` / `heartbeat_at`，并加 5 个 CHECK：attempt_no>=1、
  locked_by 非空白、running 锁三件套齐全、succeeded/failed 锁全空、
  running 时 `lease_until > heartbeat_at >= started_at`。guard 扩展为：
  attempt 身份仅 `failed→running` 可变且必须精确 +1、换 token、刷新
  started_at；running 期间不可换 locked_by，只能未过期续租且不得缩短；
  running→终态必须清锁。`outcome_check`、状态白名单、succeeded 终态、
  issue 的即时 upper-bound 与 deferred exact-count、append-only 全部复用，
  没有第二份实现。测试 28 → **41** 条真实 PostgreSQL（既有 fixture 改用
  合法租约，新增 13 条），store 18 条随结构更新断言后保持全绿；workflow
  1136 → **1149**、全量 2362 → **2375**（15 / 10 / 95 / 132 / 1149 / 907 / 67）、
  九段 E2E **261** 回归、空库 **25 / 35 / 40 / 121**（同 migration 新增 5 个
  CHECK）；无 claim / renew / fail / retry 服务、无 Worker / API / UI / 新错误码。
  三项灵敏度分别命中第 39 / 30 / 35 条，恢复后 41/41。复审实验新建
  running + `attempt_no=2` 被接受；下一步 C1-D-D-C-A-REV-01 强制所有 INSERT
  attempt_no=1，并修正重复验收编号；
- `C1-D-D-C-A-REV-01` 本地复审通过：在
  `novel_continuity_review_runs_insert_guard` 的 `BEGIN` 最前面加
  `IF NEW.attempt_no <> 1` 拒绝，running / succeeded / failed 三类新建 run
  都只能从 attempt 1 开始；省略列仍走 `DEFAULT 1`，显式 1 通过，0 / 2 / 负数
  被拒。`attempt_no >= 1` CHECK、token 默认与轮换、`failed→running` 精确 +1、
  lease 续租 / 过期、终态清锁、状态白名单、succeeded 终态、exact-count /
  append-only 全部未动，无新 migration。persistence 41 → **45** 条真实
  PostgreSQL（裸 INSERT 验证默认 1；显式 1；2/0/-1 拒绝且 0 行、错误不回显
  Work / candidate / digest；succeeded/failed 伪造被拒且原 failed 行不变）；
  workflow 1149 → **1153**、全量 2375 → **2379**（15 / 10 / 95 / 132 / 1153 /
  907 / 67）、九段 E2E **261**、空库 **25 / 35 / 40 / 121** 与静态 / build
  全 0。一项灵敏度命中第 44 条，恢复后 45/45。Codex 独立 SQL 探针确认
  `attempt_no=2` 新建现在由 `23001` 拒绝且 0 行；全量第二个干净轮次 2379
  全绿。首轮既有 store 并发 Provider 计数有一次调度型波动，焦点连续复跑
  与完整复跑均通过，不要求并发双方都调用 Provider，故不阻断。下一步只做
  C1-D-D-C-B claim / renew / fail / retry / takeover 纯服务生命周期，暂不接
  Provider 成功持久化 / Worker / API / UI；
- `C1-D-D-C-B` 首次复审不通过：新增
  `packages/workflow/src/novel/continuity-review-lifecycle.ts` 并导出 claim /
  renew / fail / expired takeover / read 与 `CONTINUITY_REVIEW_LEASE_MS`。
  写操作固定“只读 workId → `runWorkWrite` → 事务内 `FOR UPDATE` → 重验
  作者 / 状态 / worker / attemptNo / attemptToken → 写”，不满足零副作用。
  claim 只接受 failed，同事务 attempt+1、换 token、刷新 started_at、数据库
  时钟租约；renew 用 `GREATEST` 只延不缩，过期与 fence 不符统一
  `NOVEL_RUN_LEASE_LOST`；fail 只收固定安全码并清锁、保持 attempt 身份；
  takeover 以旧 worker fence + 过期判断，同事务先 failed（`LEASE_EXPIRED`）
  再 failed→running，换新 worker / token / attempt；read 为 14 字段白名单，
  时间由 SQL 生成 UTC ISO。错误固定为 `TASK_INPUT_INVALID` /
  `NOVEL_RUN_LEASE_LOST` / `WORKFLOW_INTERNAL_ERROR`，无 migration / Provider /
  Worker / API / UI。新增 **20** 条真实 PostgreSQL；workflow 1153 → **1173**、
  全量 2379 → **2399**（15 / 10 / 95 / 132 / 1173 / 907 / 67）、九段 E2E
  **261**、空库 **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别
  命中第 2 / 13 / 7 条，恢复后 20/20。复审用临时 BEFORE UPDATE trigger
  延迟 1.5 秒，让 lease 在服务首读后、数据库 guard 再次取时钟前过期；
  实际向调用方泄漏 Prisma `P2010 / PostgreSQL 23001`，不是
  `NOVEL_RUN_LEASE_LOST`。下一步只做 C1-D-D-C-B-REV-01 精确错误归一化；
- `C1-D-D-C-B-REV-01` 本地复审通过：renew 的 UPDATE 外层只把
  Prisma `P2010` + PostgreSQL `23001` + 固定文案
  `continuity review run 的 lease 已过期，不能续租` 三项同时匹配的错误转成
  `NOVEL_RUN_LEASE_LOST`；按 Prisma 7 driver adapter 实际结构
  `meta.driverAdapterError.cause.originalCode / originalMessage` 判定并兼容旧
  `meta.code`，其它 `23001` 原样传播。新增 2 条真实 PostgreSQL：`aaa_*`
  BEFORE UPDATE trigger + `pg_sleep(1.5)`（`WHEN OLD.id = 本 run`）稳定复现
  竞态，断言固定文案与逐字段不变；`aab_*` trigger 抛不同文案 `23001`，
  断言不误吞；临时对象 `finally` 删除并断言 `pg_trigger` / `pg_proc` 为 0。
  lifecycle 20 → **22**；workflow 1173 → **1175**、全量 2399 → **2401**
  （15 / 10 / 95 / 132 / 1175 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。既有 store 第 12 条并发断言
  按先前复审说明收敛为 Provider 调用 1 或 2 次，唯一 run / issues 契约不变。
  一项灵敏度命中第 21 条，恢复后 22/22。Codex 独立复跑 lifecycle 22/22、
  persistence + store 63/63、全量 2401、九段 E2E 261，并确认临时数据库对象
  为 0 后，本地复审通过；下一步只做 C1-D-D-C-C running start / success
  completion，不调用 Provider / Worker / API / UI；
- `C1-D-D-C-C` 本地复审通过：`continuity-review-store.ts` 内部导出
  共享 `buildSourceRevisionsDigest` / `buildInputDigest` /
  `readNovelContinuityReviewIssues`（不进入公开 index，D-B 成功持久化继续用
  同一实现）；`continuity-service.ts` 抽出不含 Provider 的
  `PrepareNovelContinuityCandidateInput`。新增
  `packages/workflow/src/novel/continuity-review-attempts.ts`：
  `startNovelContinuityReviewAttempt` 复用同一 RepeatableRead 装配与 digest，
  在 `runWorkWrite` 内按 `(candidate_id, input_digest)` 锁读，无行时插入
  running（`attempt_no` / `attempt_token` 交给数据库默认值，`locked_by` 与
  `clock_timestamp()` 租约显式写入），succeeded → terminal（零写入、复用安全
  issues reader），running → busy（不覆盖 owner / token / lease），failed →
  retry_required（不自动 claim）；并发 start 由 Work 锁串行化只产生一条 run。
  `completeNovelContinuityReviewAttemptSuccess` 先只读取 workId，事务内
  `FOR UPDATE` 同时匹配 running / worker / attemptNo / attemptToken，更新
  succeeded、清空租约并按 ordinal 同事务写全部 issues；`passed=true` 0 条、
  `passed=false` 1..20 条且提交时与 `issue_count` 严格一致；fence 不符 /
  不存在 / 跨作者统一 `NOVEL_RUN_LEASE_LOST` 且零写入，issue 写入异常或少写
  由 deferred exact-count 整体回滚、run 保持 running。两个服务都不调用
  Provider，不改 claim / renew / fail / takeover / read，无 migration。新增
  **16** 条真实 PostgreSQL；workflow 1175 → **1191**、全量 2401 → **2417**
  （15 / 10 / 95 / 132 / 1191 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中第 1 / 11 /
  10 条（去掉锁字段写入、去掉 attempt token fence、少写最后一条 issue），
  恢复后 16/16。Codex 独立复跑定向 16/16、workflow 1191/1191、全量 2417、
  workflow typecheck、涉及文件 ESLint / Prettier 与 whitespace check，未发现
  阻断项；下一步只做 C1-D-D-D-A Provider 执行编排；
- `C1-D-D-D-A` 本地复审通过：`continuity-review-attempts.ts` 抽出内部
  `startNovelContinuityReviewAttemptFromPrepared`，原 start 先校验 / prepare /
  算 digest 再委托，四态与既有 16 条测试不变。新增
  `packages/workflow/src/novel/continuity-review-execution.ts`（不进入 index）：
  `executeNovelContinuityReviewAttempt` 只 prepare 一次，用同一
  `prepared.continuityInput` 调 `runNovelContinuity`，并用同一 prepared 创建 /
  复用 run；初始 provider / model 取 `provider.name` 与
  `resolveModel(NOVEL_CONTINUITY_AGENT)`，成功后用实际
  `result.provider / result.model` completion。terminal / busy /
  retry_required 与输入门禁 Provider 0 次；Provider / Agent 失败先用本轮
  worker / attemptNo / attemptToken 终结为 failed，只写固定安全码
  （四类 MODEL_* 保留、其它 ModelProviderError → PROVIDER_ERROR、
  Agent 输入 / 输出 → AGENT_INPUT_INVALID / AGENT_OUTPUT_INVALID、
  未知 → WORKFLOW_STEP_FAILED）再原样重抛；fail 或 completion fence 丢失
  传播 `NOVEL_RUN_LEASE_LOST`，不覆盖 takeover 新 attempt。新增 **15** 条
  真实 PostgreSQL；workflow 1191 → **1206**、全量 2417 → **2432**
  （15 / 10 / 95 / 132 / 1206 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中第 3 / 9 /
  12 条（terminal 仍调 Provider、失败跳过 fail 写入、completion 忽略
  LEASE_LOST），恢复后 15/15。Codex 独立复跑新增 15/15、workflow 1206/1206、
  全量 2432、typecheck、ESLint、Prettier、whitespace 与 build，未发现阻断项；
  下一步只做 C1-D-D-D-B 显式 retry 执行，不接 Worker / API / UI；
- `C1-D-D-D-B` 本地复审通过：`executeNovelContinuityReviewAttempt`
  新增 `retryFailed`（默认 false，failed 仍 `retry_required`、Provider 0 次、
  零写入）。显式 true 时读取同一 failed run 的 lifecycle fence，确认
  work / chapter / candidate 与 prepared 一致后调既有
  `claimNovelContinuityReviewRetry` 升级到 N+1，再用同一 prepared 执行；
  claim 新增可选 `provider / model`，与 takeover 共用的 `updateToRunning`
  在同一事务写入当前服务端身份（未提供保持原值）。抽取
  `executeRunningNovelContinuityReviewAttempt`，新 run 与 retry 共用同一
  Provider / 错误映射 / completion / fail。read 后 claim 前 token 变化或
  takeover → LEASE_LOST、Provider 0；completion / fail 前 takeover 不覆盖
  新 attempt。新增 **10** 条真实 PostgreSQL（execution 15 → **25**）；
  workflow 1206 → **1216**、全量 2432 → **2442**
  （15 / 10 / 95 / 132 / 1216 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中第 16 /
  22 / 18 条（默认自动 claim、claim 去掉 token fence、retry 另起逻辑漏
  fail），恢复后 25/25。Codex 独立复跑 execution 25/25、workflow 1216/1216、
  全量 2442、typecheck、ESLint、Prettier、whitespace 与 build，未发现阻断项；
  下一步只做 C1-D-D-D-C 执行遥测，不接 Worker / API / UI；
- `C1-D-D-D-C` 首次复审不通过：执行层成功结果新增
  `NovelContinuityReviewExecutionSuccessRecord`（completion DTO +
  `usage: ModelUsage` + `latencyMs`），`executeRunningNovelContinuityReviewAttempt`
  在 completion 成功后返回本轮 `result.usage / result.latencyMs`；新 run 与
  显式 retry 成功一致，terminal / busy / retry_required 不含这两个字段、
  Provider 0 次且不读历史行伪造。失败路径先写 failed 再原样重抛，
  `ModelProviderError` / `AgentOutputInvalidError` 的 `callMetadata` 保留；
  usage / latency 不进入 completion DTO、数据库、digest 或幂等键，不写
  `llm_call_logs`。新增 **6** 条真实 PostgreSQL（execution 25 → **31**）；
  workflow 1216 → **1222**、全量 2442 → **2448**
  （15 / 10 / 95 / 132 / 1222 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中第 26 /
  28 / 29 条（硬编码 0 计量、retry 覆盖旧计量、terminal 伪造计量），
  恢复后 31/31。malformed Provider 探针进一步返回负 token、1.5 completion、
  NaN latency 与额外 `prompt` 字段，当前实现仍 succeeded 并原样展开 usage，
  证明运行时白名单缺失；下一步只做 C1-D-D-D-C-REV-01 精确校验与安全重建；
- `C1-D-D-D-C-REV-01` 本地复审通过：新增内部纯函数
  `sanitizeNovelContinuityExecutionTelemetry`，在 `runNovelContinuity` 成功后、
  completion 前校验 `usage` 非 null 对象、`promptTokens / completionTokens /
  latencyMs` 均为非负安全整数（0 合法；拒绝负 / 小数 / NaN / Infinity /
  缺失 / 错误类型），并**重建** `{ usage: { promptTokens, completionTokens },
  latencyMs }`，丢弃 Provider 原始 usage 上的额外字段。非法遥测在现有
  Provider try / catch 内抛固定
  `ModelProviderError('MODEL_INVALID_RESPONSE', '模型调用遥测不合法')`，走既有
  失败路径写 `error_code=MODEL_INVALID_RESPONSE`、无 issue、清锁并原样重抛；
  new run 与显式 retry 共用。新增 **9** 条真实 PostgreSQL（execution 31 →
  **40**）；workflow 1222 → **1231**、全量 2448 → **2457**
  （15 / 10 / 95 / 132 / 1231 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中第 32 /
  35 / 37 条（删除 token 校验、删除 latency 校验、返回原 usage 对象），
  恢复后 40/40。Codex 独立复跑 execution 40/40、workflow 1231/1231、全仓
  2457，并验证 typecheck / build / ESLint / Prettier / whitespace 与空库
  25 / 35 / 40 / 121；未发现阻断项。下一步只做 C1-D-D-D-D Continuity
  review 任务幂等入队，不注册 Worker / 不调 Provider / 不建 run；
- `C1-D-D-D-D` 首次复审不通过：新增内部
  `packages/workflow/src/novel/continuity-review-enqueue.ts`，函数
  `enqueueNovelChapterCandidateContinuityReview` 规范 UUID / `maxChapters` →
  `requireOwnedWork`（不存在 / 跨作者既有安全 `NOT_FOUND`）→ 只读校验
  Candidate 同时属于同一 Work + Chapter 且 `status='candidate'`（失败统一
  `CHAPTER_CANDIDATE_NOT_FOUND`，adopted 按不存在处理）→ 复用
  `createGenerationTask`。任务类型固定 `continuity.review`，snapshot 只含
  `{ candidateId, maxChapters? }`，不调
  `prepareNovelChapterCandidateContinuityInput`、不读 Story Memory / 正文；
  不调 Provider、不建 run / issue、不写 task_contexts / llm_call_logs /
  audit。新增 **12** 条真实 PostgreSQL；workflow 1231 → **1243**、全量
  2457 → **2469**（15 / 10 / 95 / 132 / 1243 / 907 / 67）、九段 E2E
  **261**、空库 **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度
  分别命中第 6 / 8 / 12 条（去掉 Work / Chapter 边界、去掉
  `status='candidate'`、snapshot 多放 `requestText`），恢复后 12/12。
  复审先成功入队，再把同一 Candidate 改 adopted，以完全相同 requestId /
  snapshot 重试，当前实现先执行 Candidate 状态门禁并返回
  `CHAPTER_CANDIDATE_NOT_FOUND`，无法拿回既有 task；同时 Candidate 校验与
  `createGenerationTask` 不在同一 Work 写锁事务，存在竞争窗口。下一步只做
  C1-D-D-D-D-REV-01 的幂等优先与原子化；
- `C1-D-D-D-D-REV-01` 本地复审通过：整张入队决策移入
  `runWorkWrite`；锁内先按 `(work_id, request_id)` 查既有 task，命中时
  不读 Candidate，直接由 `createGenerationTask` 复核 fingerprint（同 →
  `created=false`；异 → `TASK_REQUEST_CONFLICT`）；仅未命中才校验 Candidate
  属于 Work + Chapter 且 `status='candidate'`。实现中发现 PostgreSQL 唯一
  冲突会中止整个事务（25P02），queue 内部的冲突复核查询随即失效，因此
  `createGenerationTask` 改为插入前只读命中既有行（同 hash 返回 / 异 hash
  冲突），唯一冲突兜底保留给跨连接并发。新增 **6** 条真实 PostgreSQL
  （准入后 adopted / 删除仍幂等、异 fingerprint 冲突、无既有 + adopted
  404、并发首次创建与 adoption 串行化、幂等路径零副作用）；workflow
  1243 → **1249**、全量 2469 → **2475**（15 / 10 / 95 / 132 / 1249 /
  907 / 67）、九段 E2E **261**、空库 **25 / 35 / 40 / 121** 与静态 /
  build 全 0。三项灵敏度分别命中第 13 / 17 / 14 条，恢复后 18/18。
  Codex 独立复跑 enqueue 18/18、queue+enqueue 45/45、workflow 1249/1249、
  全仓 2475，并确认 lint / typecheck / build / 格式 / whitespace 与空库
  25 / 35 / 40 / 121；未发现阻断项。下一步只做 C1-D-D-D-E 严格任务
  input parser 与执行适配器，不注册 Worker、不写日志；
- `C1-D-D-D-E` 本地复审通过：新增内部
  `packages/workflow/src/novel/continuity-review-task-adapter.ts`。
  `parseNovelContinuityReviewTaskInput` 只接受 null 原型或普通对象，且只允许
  `candidateId / maxChapters` 两个键；candidateId 必须是 UUID 并统一小写；
  maxChapters 只有 `undefined` 表示省略，显式 null / 0 / 负数 / 小数 /
  NaN / Infinity / 字符串 / boolean / 非安全整数一律固定
  `TASK_INPUT_INVALID`，不复制原对象、不回显输入。适配器
  `executeNovelContinuityReviewTask` 先 parse，再把 parser 的 candidateId /
  maxChapters 与服务端 author / work / chapter / worker 组合后调用
  `executeNovelContinuityReviewAttempt`，provider / signal / leaseMs 透传，
  四态原样返回；不传 `retryFailed`，failed 只返回 `retry_required`。
  terminal / busy / retry_required 与 parser 失败均 Provider 0 次、零写入；
  不注册 Worker / workflow、不写 task_contexts / llm_call_logs / audit、
  不改 task / candidate / chapter 状态；不进入 `src/index.ts`。新增 **14**
  条测试（8 条纯 parser + 6 条真实 PostgreSQL）；workflow 1249 → **1263**、
  全量 2475 → **2489**（15 / 10 / 95 / 132 / 1263 / 907 / 67）、九段 E2E
  **261**、空库 **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度
  分别命中第 4 / 6 / 12 条（允许未知键、`??` 吞 null、自动
  `retryFailed=true`），恢复后 14/14。Codex 独立复跑 adapter 14/14、
  三文件 72/72、workflow 1263/1263、全仓 2489，并确认 lint / typecheck /
  build / Prettier / whitespace 与空库 25 / 35 / 40 / 121；未发现阻断项。
  下一步只做 C1-D-D-D-F Provider collector 与 llm_call_logs；
- `C1-D-D-D-F` 本地复审通过：新增内部
  `packages/workflow/src/novel/continuity-review-call-collector.ts`。
  `createContinuityReviewTelemetryProvider` 代理 name / defaultModel，
  每次 `generateJson` 成功采集安全 provider / model / usage / latency；
  `ModelProviderError.callMetadata` 存在时采集该 metadata 并原样重抛原错误；
  无 metadata 的错误不采集；usage 重建为两 token 字段；非法 metadata 固定
  `MODEL_INVALID_RESPONSE` 且不采集；同一 attempt 第二次 `generateJson`
  直接稳定失败。`executeAndRecordNovelContinuityReviewTask` 用采集器包装
  Provider 调用 D-E 适配器：0 次调用不写日志，1 次调用写恰好 1 条
  （成功 `success=true`；执行期错误 `success=false` + 稳定码，含 completion /
  fail 前 takeover 的 `NOVEL_RUN_LEASE_LOST`）；stage 固定
  `agent:novel.continuity@<promptVersion>`；写日志失败原样传播。不写
  task_contexts / audit、不改 task / candidate / chapter 状态、不注册
  Worker / workflow、不进入 `src/index.ts`。新增 **16** 条测试（5 条纯
  collector + 11 条真实 PostgreSQL）；workflow 1263 → **1279**、全量
  2489 → **2505**（15 / 10 / 95 / 132 / 1279 / 907 / 67）、九段 E2E
  **261**、空库 **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度
  分别命中第 10 / 12 / 14 条（跳过失败采集、0 次伪造日志、原 usage
  额外字段），恢复后 16/16。Codex 独立复跑 collector 16/16、三文件 70/70、
  workflow 1279/1279、全仓 2505，并确认 lint / typecheck / build /
  Prettier / whitespace 与空库 25 / 35 / 40 / 121；未发现阻断项。
  下一步只做 C1-D-D-D-G WorkflowDefinition 与 task fence / 四态映射，
  不注册 Worker 进程；
- `C1-D-D-D-G` 本地复审通过：新增内部
  `packages/workflow/src/novel/continuity-review-workflow.ts`，
  `createNovelContinuityReviewWorkflow({ db, provider })` 返回
  `taskType='continuity.review'`、单步骤 `execute_continuity_review`。
  入口 fence 校验 chapterId / workerId、同一 Work + Chapter、
  `taskType='continuity.review'`、`status='processing'`、
  `locked_by=当前 Worker`、无 cancel 请求；authorId 只从 task → work 关系
  读出。执行复用 D-E 适配器 + D-F 采集器；succeeded / terminal → 步骤成功，
  busy → 可重试 `WORKFLOW_STEP_FAILED`，retry_required → 不可重试
  `WORKFLOW_STEP_FAILED`，Provider / Agent / lease 错误原样传播；执行后再次
  调 `isCancelled()` 并重读 task ownership，丢失抛 `TaskLeaseLostError`。
  `WorkflowStepContext` 增加 `isCancelled`（Kernel 透传现有选项）；
  `src/index.ts` 只新增工厂与 options 类型。不注册 Worker / runtime、不写
  task_contexts / audit、不改 task / candidate / chapter 状态。新增 **16**
  条 Kernel 测试；workflow 1279 → **1295**、全量 2505 → **2521**
  （15 / 10 / 95 / 132 / 1295 / 907 / 67）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中第
  4–7 / 10–11 / 13–15 条（去入口 fence、busy / retry 当成功、去执行后
  fence），恢复后 16/16。Codex 独立复跑 Definition + Kernel 27/27、
  workflow 1295/1295、全仓 2521，并确认 lint / typecheck / build /
  Prettier / whitespace 与空库 25 / 35 / 40 / 121；未发现阻断项。
  下一步只做 C1-D-D-D-H Worker runtime 注册与 continuity mock；
- `C1-D-D-D-H` 首次复审不通过：`apps/worker/src/runtime.ts` 把
  `createNovelContinuityReviewWorkflow({ db, provider })` 注册进
  generation-task registry，并继续用**同一个** `provider` 实例做
  WorkerRunner 预检；novel coordinator 仍用独立 `novelRunner /
  novelProvider`。Mock 模式新增 generation 专用组合 Provider：按 system
  prompt 中的 `novel.continuity` 身份分派到既有
  `createNovelContinuityMockProvider`，其余身份仍走
  `createChapterMockProvider`；身份保持 `mock / mock-model`，不联网、确定性。
  `WorkerRuntime` 新增 `registry`（供测试 / 诊断）。新增 **16** 条测试
  （workflow 8 条 runOnce 集成 + worker 5 条 mock / 注册 + 3 条 runtime DB
  runOnce）；worker 67 → **75**、workflow 1295 → **1303**、全量 2521 →
  **2537**（15 / 10 / 95 / 132 / 1303 / 907 / 75）、九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。三项灵敏度分别命中
  registry 注册 / mock 分派 / Provider 漂移用例，恢复后 75/75 + 1303/1303。
  但独立首跑 worker 全量时，`continuity-runtime-db` 的 model mismatch
  用例领取到另一个测试遗留的 `chapter.draft` queued task，目标任务仍
  queued、无目标 errorCode；第二次 worker 全量 75/75，证明测试依赖全局
  队列和执行顺序。下一步只做 C1-D-D-D-H-REV-01 测试隔离；
- `C1-D-D-D-H-REV-01` 本地复审通过：`continuity-runtime-db`
  改为专用临时数据库（空库部署全部 migration，afterAll
  `DROP DATABASE ... WITH (FORCE)`）；队列级清理前用
  `current_database()` 校验库名，suite setup 先注入无关
  `chapter.draft` queued task，再隔离所有 `queued / processing` 任务并
  断言队列为空。afterEach 按本套件 workId 清理任务与 continuity
  run / issue，并断言无可领取残留；成功用例同场再建新任务验证后续仍可
  succeeded。只改测试，不改 Worker / workflow / Provider / mock /
  runtime，无 migration。连续三轮 worker **75/75**、全仓 **2537**；
  在共享测试库预置 `chapter.draft` 时三轮仍 75/75。两项灵敏度分别命中
  隔离缺失与 afterEach 缺失。Codex 独立复跑连续三轮 worker 75/75、
  连续两轮全仓 2537、九段 E2E 261 与空库 25 / 35 / 40 / 121；
  一次与本提交无关的既有 `novel-plot-runtime` 偶发失败，定向复跑与后续
  连续全量均通过，保留为基线风险。下一步只做 C1-D-D-D-I continuity
  review 只读 API，不接 UI、不触发重试 / 写回；
- `C1-D-D-D-I` 实现完成、待本地复审：新增内部只读
  `getNovelChapterCandidateContinuityReviewForAuthor` 与
  `GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review`。
  候选必须同时属于当前 Work + Chapter 且 Work 属于当前 author；task 按
  `taskType='continuity.review'` + `input_snapshot.candidateId` 定位，task /
  run 均取 `created_at DESC, id DESC` 最近一条。候选不存在 / 跨作品 /
  跨章节 / 跨作者 / 从未入队 / 畸形 UUID 统一 404
  `CONTINUITY_REVIEW_NOT_FOUND`；已入队但无 run → 200 + `run=null`。DTO
  只含 task `status / currentStep / errorCode` 与 run 的 id、status、passed、
  issueCount、memoryTruncated、errorCode、attemptNo、三个时间戳和 ordinal
  升序 issues；不返回正文、prompt、digest、snapshot、requestId、租约、
  attemptToken、provider / model。只读零副作用，不触发任务 / Provider，
  无 migration。新增 **16** 条真实 PostgreSQL + route handler 测试；
  web 907 → **923**、全仓 2537 → **2553**（15 / 10 / 95 / 132 / 1303 / 923 /
  75），workflow 1303、worker 75 不变；九段 E2E **261**、空库
  **25 / 35 / 40 / 121** 与静态 / build 全 0。两项灵敏度分别命中候选归属
  缺失与 latest 选择错误；
- `C1-D-D-D-I` 首次本地复审不通过：实现提交 `210d159` 的范围、测试清单与声明
  数字成立，format / lint / typecheck / build / whitespace 也通过；但只读白名单
  与真实稳定码集合不一致。执行层会把通用 `ModelProviderError` 稳定落为
  `PROVIDER_ERROR`，队列会把租约重试用尽落为 `LEASE_EXHAUSTED`，接口当前都把
  二者变成 `null`。无数据库假事务探针已复现 task / run 两个 `errorCode=null`。
  REV-01 只补两个安全码与对应真实 PostgreSQL 正反例；未知内部值继续收敛为
  `null`。本机 PostgreSQL 被回收且无 Docker / psql / WSL，数据库测试与 E2E 本轮
  未独立复跑，不能把环境缺失当成通过证据。下一步 C1-D-D-D-I-REV-01；
- `C1-D-D-D-I-REV-01` 本地复审通过：只改只读 DTO 白名单与测试 / 文档。
  白名单补齐执行层通用码 `PROVIDER_ERROR` 与队列租约重试用尽码
  `LEASE_EXHAUSTED`，保留既有 `LEASE_EXPIRED`；task / run 继续共用同一白名单，
  未知 / 内部值仍收敛为 `null`。新增 2 条真实 PostgreSQL + route handler 正反例：
  `failed + PROVIDER_ERROR` 的 task / run 都原样返回；task `LEASE_EXHAUSTED` +
  run `LEASE_EXPIRED` 都原样返回。web 923 → **925**、全仓 2553 → **2555**
  （15 / 10 / 95 / 132 / 1303 / 925 / 75）；workflow 1303、worker 75 不变；
  九段 E2E **261**、空库 **25 / 35 / 40 / 121** 与静态 / build 全 0。两项
  灵敏度分别命中从白名单移除 `PROVIDER_ERROR` / `LEASE_EXHAUSTED`。Codex
  复审确认实现提交 `2c69a79` 未改执行 / 队列 / DTO 形状，生产函数无数据库探针
  与 Vitest 收集数核对通过；format / lint / typecheck / build / whitespace
  通过。本机 PostgreSQL 端口未监听且无 Docker / psql / pg_ctl，真实 DB 测试、
  九段 E2E 与空库迁移未独立复跑，作为环境缺口保留。下一步只做
  C1-D-D-D-J 严格只读 client，不接 UI / E2E；
- `C1-D-D-D-J` 本地复审通过：新增 `apps/web/src/lib/continuity-review-view.ts`
  严格 parser（每层 exact-key，含 Symbol 键；task / run / issue 字段与状态、
  severity、category 全白名单；UUID、安全整数、时间戳与引用数组边界；succeeded /
  running / failed 的 passed / finishedAt / issueCount / issues 不变量）与
  `fetchContinuityReview` 只读 GET（本地 UUID 校验零请求、仅接受 200、可选
  signal 原样透传、形状错误收敛 `INTERNAL_ERROR`、404
  `CONTINUITY_REVIEW_NOT_FOUND` 保留）。`ApiErrorCode` / 中文文案只新增该
  404 稳定码，不加其它业务码。新增 **22** 条纯 parser + fetch 测试，不依赖
  数据库或浏览器；web 925 → **947**。两项灵敏度分别命中 issueCount 一致性
  与 exact-key 拒绝，恢复后 22/22。Codex 恢复 PostgreSQL 后独立实跑全仓
  **2577**、九段 E2E **261**、空库 **25 / 35 / 40 / 121**；format / lint /
  typecheck / build / whitespace 通过，未发现阻断项。下一步只做
  C1-D-D-D-K 只读 UI，不接轮询、动作或 E2E；
- `C1-D-D-D-K` 本地复审通过：章节候选详情新增只读 Continuity review 卡；
  只有候选详情成功后才读取，AbortController + 单调序号 + candidate id
  三重隔离旧响应；idle / loading / ready / not_found / error 与
  task / run / issues、引用、稳定码均按纯文本展示。18 条目标测试、全仓
  **2595**、九段 E2E **261**、空库 **25 / 35 / 40 / 121** 与静态 / build
  全部独立通过；两项灵敏度命中并还原。按用户要求 K 后暂停，C1-D-D-D-L
  轮询与 browser E2E 未建卡、未开始；
- `C1-D-D-D-L` 本地复审通过：Continuity review
  只读卡增加自动轮询。`shouldPollContinuityReview` 只在 task `queued /
  processing` 或 run `running` 时返回 true；`nextContinuityReviewPollDelay`
  按 1s → 2s → 5s 退避、5s 封顶、非法值回 1s；`continuityReviewPollingAction`
  统一推导 `idle / schedule / refresh-now / stop`。章节页只在 `ready` 且
  可轮询时调度，hidden 清 timer 不请求，visible / focus 立即后台刷新并重置
  退避；切换候选、手动重读、终态、卸载停止旧循环，继续用 candidate id +
  AbortController + 单调序号防迟到覆盖。后台轮询不切 loading / 不清数据；
  失败时 `continuityReviewPanelView` 对 `error / not_found + 已有数据`
  继续暴露原 task / run / runMissing / issues，只覆盖局部失败文案、
  `tone='warn'` 与 `canReload=true`，并停止调度；`data=null` 的初次失败仍
  保持完整错误 / 信息态。新增 16 条纯 helper 测试（12 条轮询 + 4 条失败
  保留结果）；web 965 → **981**、全仓 2595 → **2611**，workflow 1303 /
  worker 75 不变；无 migration。两轮四项灵敏度（shouldPoll 恒 false、
  hidden 仍 refresh、关闭 data 保留分支、允许 error 继续调度）分别命中
  5 / 1 / 3 / 2 条失败并还原。Codex 独立实跑目标 **34/34**、全仓
  **2611** 与静态 / build 通过；按卡面不做 browser E2E，九段 E2E 未在本轮
  重新执行，留待 C1-D-D-D-M；M 卡已创建并准备派发；
- `C1-D-D-D-M` 本地复审通过：新增 10 条 `@continuity-review` 浏览器
  E2E，覆盖自动更新、真实退避、hidden / visible / focus、candidate 切换与
  手动重读隔离、终态停止、后台失败保留结果、只读 / 安全 / 移动端边界。
  Codex 独立复跑目标 **10/10**、全仓 **2611**、完整 E2E **271** 且整脚本
  exit 0；`format` / `lint` / `typecheck` / `build` / whitespace 通过。
  随后按显式授权完成 `C1-D-D-D-N`：作者显式请求审阅的 POST API 与严格
  client；provider / model 只取服务端配置，不自动入队，UI / 浏览器 E2E
  留到后续；
- `C1-D-D-D-N` 本地复审通过：显式 POST 只接受 UUID `requestId`，
  provider / model 只取服务端配置；route 首次 201、同 requestId 200、
  异 fingerprint 409，归属 / 状态失败安全 404，配置不可用稳定 502；
  严格 client 校验四参数、POST 形状、created 与 HTTP 状态一致性和稳定
  错误码。Codex 独立实跑 route **11/11**、client **8/8**、web **1000**、
  全仓 **2630**、完整 E2E **271** 与静态 / build 通过；两项灵敏度命中并
  恢复。按用户要求在 N 后暂停，不创建下一张卡；
- `C1-D-D-D-O` 本地复审通过：404 信息态新增唯一作者入口
  「请求连续性审阅」，接 N 的 `requestContinuityReview`。门禁收敛到
  `canRequestContinuityReview` / `continuityReviewEnqueueControl`：仅
  当前候选 `status='candidate'`、continuity GET `not_found`、无已解析
  数据、无在途请求时显示；已有任务、后台失败保留的旧结果、loading /
  error、adopted 均不显示。点击只用 `crypto.randomUUID()` 生成 requestId
  并只发一次 POST，成功立即 GET 交回 M 的既有轮询；同 tick 双击由 ref +
  disabled 双重挡住；401 / 403 / 404 / 409 / 502 / 500 分别走会话、固定
  权限、信息态、固定冲突重读、局部可重试文案且不回显正文；切换候选 /
  手动重读 / 卸载 abort 旧 POST 并自增序号，迟到响应完全静默。新增
  **12** 条 helper 单测与 **12** 条 `@continuity-review` 浏览器 E2E
  （M 原 10 条原断言保留）；web 1000 → **1012**、全仓 2630 → **2642**，
  workflow **1303** / worker **75** 不变；九段 E2E 271 → **283**；空库
  **25 / 35 / 40 / 121**（无 migration）。两项灵敏度（移除 not_found
  门禁、移除双击防护）分别命中门禁单测与第 13 条 `Expected 1 / Received
  2` 并还原。不自动入队，不做问题处置 / 重试 / 采纳 / 写回，不改 N
  client / route / service、Worker、Provider、DB。
- `C1-D-D-D-O` 本地复审通过：Codex 独立实跑 web **1012**、全仓
  **2642**、完整 E2E **283**（九段 exit 0）与静态 / build 通过；显式
  请求按钮门禁、POST 单次、成功 GET 接管、错误分支和迟到隔离均成立。
  两项灵敏度命中并恢复。按用户要求在 O 后暂停，不创建下一张卡；

- `C1-D-D-D-Q-A` 本地复审通过：新增 migration
  `20261125120000_c1d_ddd_qa_continuity_issue_disposition` 与
  `continuity-issue-disposition-service.ts`。只允许作者对当前最新
  `succeeded + passed=false` run 的单条 issue 首次做 `handled / ignored`
  处置：开事务 → `lockWork` → 事务内重读 Work / 候选 / run / issue →
  幂等 / 冲突 → 插入。同 decision 幂等且不刷新 `decidedAt`；不同 decision
  稳定 409 `CONTINUITY_ISSUE_DISPOSITION_CONFLICT`；issue 不存在、跨作者、
  错误 work / chapter / candidate / run、非最新 run、issue 不属于
  succeeded + passed=false run 统一 404 `CONTINUITY_ISSUE_NOT_FOUND`；
  畸形 UUID / 非法 decision 为 `VALIDATION_FAILED`；失败零写入。数据库用
  `issue_id` 主键、五列复合外键、`works(id, author_id)` 归属外键、INSERT
  guard（succeeded / passed=false / 最新 run）与 append-only 触发器兜底。
  新增 **14** 条真实 PostgreSQL 测试；workflow 1303 → **1317**、全仓
  2643 → **2657**、web **1013** / worker **75**、九段 E2E **286**、空库
  **26 / 36 / 42 / 122**。三项可恢复灵敏度分别命中冲突分支、服务
  latest-run 条件与迁移 `passed` guard，恢复后 14/14。不接 API / client /
  UI，不生成修订候选，不改正文 / 候选 / 正式版本 / Story Bible / Entity /
  WorkSetting，不自动重试 / 采纳 / 写回，不修改已验收 migration。
- **C1-D-D-D-Q-B Continuity 问题处置 HTTP API 与严格 client（本地复审通过）**：
  `GET .../continuity-review` 的 `run.issues` 每项只新增 `id` 与
  `disposition(null | { decision, decidedAt })`，由只读服务在同一
  `RepeatableRead` 快照内 `LEFT JOIN` 处置表投影，仍只返回最新 run、`ordinal`
  升序且原字段不变；新增
  `POST .../continuity-review/issues/:issueId/disposition`，body 只允许
  `{ runId, decision }`，author 只来自会话，首次 201、同 decision 200
  `deduplicated=true`、不同 decision 409、归属 / 旧 run 统一 404、未知字段 /
  非 object / 非法 decision / 畸形 UUID 400、全部 `no-store`，不调 Provider、
  不建 task、失败零写入。web parser 要求 issue `id` 唯一、`disposition`
  exact-key；新增 `saveContinuityIssueDisposition`（本地零请求、200/201
  `deduplicated` 一致性、稳定错误码、不写 storage / URL / 日志）。新增处置
  route **10** 条真实 PostgreSQL 与 client **11** 条测试，既有 read / view /
  panel / E2E fixture 同步新字段且原断言不放松；页面保持只读，不加按钮、不
  调用新 client。两项灵敏度（GET 处置 join 恒不命中、client 删除 dedup 一致性）
  命中并恢复。不生成修订候选，不改正文 / 候选 / 正式版本 / Story Bible /
  Entity / WorkSetting、Q-A schema / 触发器 / 服务业务语义、Agent / Worker /
  Queue，无 migration。
  本地复审由 Codex 独立复跑 disposition route **10/10**、client **11/11**、
  全仓 **2683**、空库 **26 / 36 / 42 / 122** 与静态 / build；九段整跑首轮
  仅发生 Chromium `newPage: Target crashed`，随后同一构建在全新库重跑
  `admin-flow + chapter-workbench` **70/70**，其余八段 exit 0，286 条覆盖闭合。
- **C1-D-D-D-R-A Continuity 修订 Agent 与内存草稿（本地复审通过）**：
  新增 `novel.continuity.revision@1.0.0`（`continuity_revision_draft@1.0.0`、
  step `continuity.revision.generate`，只作常量不注册工具）、确定性修订
  Mock 与只读 `RepeatableRead` prepare / 生成服务。只接受当前候选最新
  `succeeded + passed=false` run 中的单条未处置 issue，输入 `chapter /
  draft / issue / contract / storyMemory` 全部 exact-key，输入语义校验
  evidence 连续子串与三类引用命中同一快照（失败 Provider 0 次）；输出
  `revisedContent / addressedIssueEvidence / changeSummary`，服务端
  `countWords` 重算并校验 1200..200000 字符、与原文不同、evidence 逐字相等、
  summary 1..1000，失败统一 `AGENT_OUTPUT_INVALID` 且不回显正文。门禁顺序：
  Work → Chapter → candidate → 原冻结合同 → 最新 run → runId →
  issue 归属 → 无 disposition → Story Memory 快照 → 引用命中；畸形 UUID /
  `maxChapters` 为 `VALIDATION_FAILED`，链 / 归属 / latest-run 统一 404
  `CONTINUITY_ISSUE_NOT_FOUND`，已处置为 409
  `CONTINUITY_REVISION_ISSUE_NOT_OPEN`（本卡唯一新错误码）。模型调用在事务
  之外且恰好 1 次；返回七类 `sourceRevisions`、`memoryTruncated`、服务端
  重算的 `revisedWordCount`，不含 prompt / raw response / Key / Cookie /
  租约。新增 Agent/Mock **13** 条与真实 PostgreSQL **13** 条测试；
  workflow 1317 → **1343**、全仓 2690 → **2716**、web **1046** / worker
  **75**、九段 E2E **296**、空库 **26 / 36 / 42 / 122**；两项灵敏度
  （移除 disposition 门禁、移除 evidence 精确校验）先失败后恢复 26/26。
  全程零业务表写入、不建 task、不写 `llm_call_logs` / audit /
  `task_contexts`，不接 API / client / UI / Worker / Coordinator / Runtime /
  ToolWorkflow，无 migration；下一步持久化 / commit 卡。
- **C1-D-D-D-R-B 修订候选持久化**：新增 append-only
  `novel_continuity_revision_candidates`（迁移
  `20261126100000_c1d_ddd_rb_continuity_revision_candidate`）与
  `createNovelContinuityRevisionCandidate`。固定顺序：R-A 只读 prepare →
  计算 `source_snapshot_digest`（source candidate 正文、run / issue 全字段、
  冻结合同、Story Bible id/version、七类 refs、与 Agent 同一安全 Story Memory
  投影）→ 查 `(source_issue_id, source_snapshot_digest)` 既有行（命中直接返回
  `deduplicated=true`，Provider 0 次）→ 事务外 Provider 恰 1 次 →
  `runWorkWrite` Work 锁事务内重跑 R-A 全部门禁、重算 digest 比较、重验输出、
  复合外键 INSERT。来源变化（正文 / run / issue / disposition / Story Memory /
  Story Bible 版本 / refs）统一 409 `CONTINUITY_REVISION_SOURCE_CHANGED` 零写入；
  并发同快照由锁 + 唯一键 + `ON CONFLICT DO NOTHING` 收敛为一行。DB guard
  兜底旧 run / 已处置 / 错版本 / 跨链 / 非 candidate / 非法 content、digest、
  refs，UPDATE / DELETE 由 append-only 触发器拒绝。新增真实 PostgreSQL
  **14** 条；workflow 1343 → **1357**、全仓 2716 → **2730**、九段 E2E
  **296**、空库 **27 / 37 / 44 / 131**；两项灵敏度（移除写锁 digest 重验、
  移除幂等早退）先失败后恢复 14/14。不写现有候选 / 正式版本 / Story Bible /
  Entity / WorkSetting，不建 task、不写 `task_contexts` / `llm_call_logs` /
  audit，不接 API / client / UI / Worker / Coordinator / Runtime /
  ToolWorkflow；下一步作者可见的候选选择 / 采纳或正式版本 commit 卡。
- **C1-D-D-D-R-B-REV-01**：修复复审两个阻断项。①`schema.prisma` 新增
  `NovelContinuityRevisionCandidate`、`NovelContinuityReviewRun`、
  `NovelContinuityReviewIssue` 三个 model（全部列 / @map / 类型 / 唯一键 /
  索引 / 复合外键 map），并在 User / Work / Chapter / ChapterCandidate /
  ReviewRun / ReviewIssue / StoryBible / StoryBibleVersion 补 8 处反向
  relation；`prisma validate`、`prisma generate` 通过，三张 continuity 表
  `migrate diff` 为空；migration 补直接 `author_id` 外键与 User relation
  对齐。②INSERT guard 新增 `source_revisions` 与所选 Story Bible version
  七类 `artifactId / revisionNo` 逐项比对（排序后比较），伪造 / 交换 /
  篡改 / 换 id 全部拒绝。新增 1 条真实 PostgreSQL 测试（含 3 个负例 + 1 个
  正例）；workflow 1357 → **1358**、全仓 2730 → **2731**、九段 E2E **296**、
  空库 **27 / 37 / 44 / 131**；三项灵敏度先失败后恢复 15/15；未改服务语义、
  API / client / UI / Worker / Coordinator / Runtime / ToolWorkflow。
- **C1-D-D-D-R-C 修订候选 API 与 client（本地复审通过）**：新增作者会话下的
  `GET|POST /api/works/:workId/chapters/:chapterId/candidates/:candidateId/
  continuity-review/issues/:issueId/revision-candidate`。POST body 恰
  `{ runId }`，provider / model 仅服务端配置，直接复用 R-B
  `createNovelContinuityRevisionCandidate`（不重写 provider / source digest /
  幂等）：首次 201、同 issue + 同来源快照 200 `deduplicated=true`、issue 已
  处置 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`、生成期间来源变化 409
  `CONTINUITY_REVISION_SOURCE_CHANGED`、归属 / 旧 run / 跨作者统一 404
  `CONTINUITY_ISSUE_NOT_FOUND`、未知字段 / 畸形 UUID 400 `VALIDATION_FAILED`、
  Provider 配置失败 502 `MODEL_NOT_CONFIGURED`。GET 经新增只读
  `RepeatableRead` 服务读取该 issue 最新候选（`created_at DESC, id DESC`），
  无候选 / 跨作者 / 错链统一 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；
  已处置 issue 的既有候选仍可读。响应恰为 R-B 的 20 字段 DTO、`no-store`。
  web `api.ts` 新增严格 types / parser 与 `fetchContinuityRevisionCandidate` /
  `createContinuityRevisionCandidate`：本地非法 UUID 零请求、GET
  `deduplicated` 必须 `false`、POST 201/200 与 dedup 严格一致、支持 signal、
  400/401/403/404/409 稳定码原样保留、不写 URL / localStorage /
  sessionStorage / 日志。新增 route **12** + client **16** 条测试；不接
  UI / React / 浏览器 E2E / Worker / Coordinator / Runtime / ToolWorkflow，
  不改 R-B migration / guard / service、Q-A / Q-B / Q-C、chapter candidates /
  versions、Story Bible / Entity / WorkSetting；无 migration。Codex 独立
  复跑 route **12/12** + client **16/16**、全仓 **2759**、九段 E2E **296**、
  空库 **27 / 37 / 44 / 131**、format / lint / typecheck / build /
  whitespace；两项灵敏度独立命中。
- **时间戳写入教训**：Prisma 用 JS `Date` 参数写 `timestamptz` 时按本地时间
  序列化，和数据库会话时区不一致会产生小时级偏移（本轮实测 +8h）。凡涉及
  租约、过期、`clock_timestamp()` 比较的字段，读写一律用 SQL 时间表达式
  （`clock_timestamp() ± interval`），不要传 JS `Date`；测试 fixture 同样。
- 在后续卡之前不编辑 Story Bible 以外实体、不写 `work_settings` / `entities` /
  `entity_attributes`、不创建 Chapter / 正文。

C1-A 同时交付最小“写新小说”动态问答页，确保每个阶段都有作者可感知的纵向切片。

C1 的默认产品路径是“核心创意 → 世界观 → 人物 → 剧情 → 全书/分卷/章节大纲 →
故事圣经确认 → 开始写作”，但这是 Coordinator 的默认判断，不是 Runtime 写死的阶段。
作者可以要求先补世界观、退回重做人物，或直接调整已确认大纲。

A2 的 Agent 功能链已经通过 CI #25：

```text
定稿 → 摘要 → Reviewer（含前章摘要）→ 事实提取 → 事实审阅 → 接受/拒绝记录
```

当前事实侧已经形成“提取 → 只读审阅 → 决策记录 → 决策回显 → 决策 UI”的闭环。

C1 完成前，A2 的实体写回、摘要批量视图、高级 Reviewer 门禁和人工重检不抢占主线；
其中事实写回在 C1-D 由 Librarian 的确定性事务承接，仍必须服从作者确认与版本有效性。

尚待产品确认：

- high severity 是否阻止候选展示/采纳，还是只警告（当前实现落库 + 页面展示，**不阻断**采纳）；
- Reviewer 是否每次 Writer 后自动运行（当前是自动入队，但没有开关）；
- Reviewer 失败是否影响正文候选保存（当前明确不影响）；
- 是否允许作者手动重新检查（当前没有入口，只有读取失败时的"重新读取"）。

建议默认（已按此实现）：

- Reviewer 问题只警告，不自动阻止作者；
- Reviewer 自身失败不回滚已保存的 Writer 候选；
- 作者可显式查看警告后采纳；
- 后续根据真实误报率决定是否加强对采纳的门禁。

---

## 5. 已暂停 / 后置

- M2-B4 资源余额流水：暂停，不删除；
- 多作者邀请、运营配额：后置；
- 事实自动写回人物/物品/势力/关系/境界：未做；
- 事实接受/拒绝：未做；
- RAG / embedding / 图数据库：未做；
- 自动无限重写循环：明确不做。

---

## 6. 当前质量基线

截至最后已验收基线 `07cb346`：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1128** |
| 浏览器 E2E | **158** |
| migrations | **14** |
| 数据表 | **24** |
| 数据库触发器 | **16** |
| deploy 版本守卫行为测试 | 22 |

A2-C-A 新增 18 个 workflow 纯单测，workflow 包当时 **262** 个测试。
migrations / 数据表 / 触发器保持 **11 / 20 / 10**。

A2 完整 Agent 能力链通过 CI #25 后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1128**（web 445 / workflow 368 / works 132 / auth 95 / worker 63 / shared 15 / db 10） |
| 浏览器 E2E | **158** |
| migrations | **14** |
| 数据表 | **24** |
| 数据库触发器 | **16** |

新增 24 个 workflow 集成测试（`chapter-review-workflow.test.ts`）；
另有 1 个既有用例拆成两个参数化用例（正文状态 drafting / in_review）；
A2-D-A 再新增 17 个纯单测（`chapter-summarizer-agent.test.ts`）；
A2-D-B 新增 20 个 workflow 集成测试（`chapter-summary-workflow.test.ts`）
与 1 个定稿 API 用例；A2-D-B-REV-01 再补 5 个定稿 API 用例与 2 个 workflow 用例；
A2-D-C 新增 12 个 workflow 用例（前章摘要选择规则）；
A2-C-D 新增 17 个只读 API 用例（`chapter-review-api.test.ts`）与 9 个
响应解析用例（`chapter-review-view.test.ts`）；A2-C-E 再新增 17 个面板纯函数用例
（`chapter-review-panel.test.ts`）与 9 个浏览器 E2E（`chapter-review-ui.spec.ts`）；
A2-D-D 再新增 7 个摘要只读 API 用例（`chapter-summary-api.test.ts`）与 8 个
响应解析用例（`chapter-summary-view.test.ts`）；A2-D-E 又新增 11 个摘要卡片纯函数用例
（`chapter-summary-panel.test.ts`）与 9 个浏览器 E2E（`chapter-summary-ui.spec.ts`）；
A2-E 再新增 24 个事实面板纯函数用例（`chapter-facts-panel.test.ts`）与 12 个浏览器 E2E
（`chapter-facts-ui.spec.ts`）；A2-F-A 再新增 19 个决策服务集成用例
（`chapter-fact-decision.test.ts`）与 14 个决策 API 用例
（`chapter-fact-decision-api.test.ts`）；A2-F-B 再新增 11 个决策读取集成用例
（`chapter-fact-decision-read.test.ts`，含单条 SQL / 无 N+1 的计数代理守卫）
与 3 个 HTTP 层决策回显用例（并入 `chapter-facts-api.test.ts`）；
A2-F-C 再新增 20 个决策面板纯函数用例（`chapter-fact-decision.test.ts`）
与 10 个浏览器 E2E（`chapter-fact-decision-ui.spec.ts`），
因此 web **445**、workflow **368**、全量 **1128**、E2E **158**。

C1-A 首次完成（REV-01 修复前）的历史数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1170**（web 457 / workflow 398 / works 132 / auth 95 / worker 63 / shared 15 / db 10） |
| 浏览器 E2E | **159** |
| migrations | **15** |
| 数据表 | **26**（不含 `_prisma_migrations`） |
| 数据库触发器 | **19** |

C1-A-REV-01 修复完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1179**（web 458 / workflow 406 / works 132 / auth 95 / worker 63 / shared 15 / db 10） |
| 浏览器 E2E | **160** |
| migrations | **15** |
| 数据表 | **26**（不含 `_prisma_migrations`） |
| 数据库触发器 | **19** |

REV-01 新增 8 个 workflow 用例、1 个 web 用例与 1 个浏览器 E2E
（`novel-run-visibility.spec.ts`）。两处灵敏度验证：

1. Mock 输出回显作者原文（移除脱敏过滤）→ Mock 安全用例失败；
2. 模型硬超时复用 lease abort → 「超时不应误判为 lease-lost」用例失败；
   恢复后相关测试全绿。

C1-A-REV-02 修复后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1189**（web 458 / workflow 416 / works 132 / auth 95 / worker 63 / shared 15 / db 10） |
| 浏览器 E2E | **160** |
| migrations | **15** |
| 数据表 | **26**（不含 `_prisma_migrations`） |
| 数据库触发器 | **19** |

REV-02 新增 10 个 workflow 用例（`novel-runtime.test.ts`）：
5 个失败调用 usage 保留 / token 预算累计，5 个数据库时钟租约 fence
（应用时钟偏快 / 偏慢、fence 后 UPDATE 前过期、心跳 locked_by / state_version）。

C1-B-A1 + REV-01 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1230**（web 458 / workflow 457 / works 132 / auth 95 / worker 63 / shared 15 / db 10） |
| 浏览器 E2E | **160**（本卡与 REV-01 均无新增 E2E） |
| migrations | **16** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |

C1-B-A1 新增 38 个 workflow 用例：15 个 Concept Agent / Mock 纯单测
（`novel-concept-agent.test.ts`）与 23 个真实 PostgreSQL 用例
（`novel-concept-service.test.ts`，覆盖三表约束、append-only、状态机、
approved 终态、内容长度、revision / decision 一致性、幂等、双 fence、
跨作者 404、失败调用脱敏遥测）。REV-01 在 `novel-concept-service.test.ts`
新增 3 个真实 PostgreSQL 用例（decision 值错配、只插 decision 不更新 artifact、
正确 rejected + 新 revision 不误报），该文件共 26 个用例。
空库 migration 与 E2E 都在全新库上重跑：
29 表 / 16 migrations / 27 触发器 / 86 CHECK。

C1-B-A1-REV-01 的灵敏度验证：

1. 仅删除两个 `novel_artifact_decision_consistency` 延迟约束触发器 →
   「提交时一致性：只插入 decision 不更新 artifact 时提交失败」失败
   （1 failed / 457），证明 deferred 触发器是拦截该反向路径的唯一防线；
2. 同时把 `novel_artifacts_guard` 回退为只判 `EXISTS` 并删除 deferred 触发器 →
   「终态比较：decision 值必须与 approved / rejected 完全一致」与
   「提交时一致性：只插入 decision 不更新 artifact 时提交失败」双双失败
   （2 failed / 457），证明 decision 值比较是拦截值错配的必要条件；
   仅回退 guard 而保留 deferred 时，值错配仍由 deferred 拦截，说明两层互补；
   两处改动均已还原，空库重迁移后 workflow 恢复 457 全绿。

C1-B-A1 的三处灵敏度验证：

1. 删除事务内 approved 门禁（保留调用前快照门禁）→
   「旧 Worker 晚返回：批准后不能覆盖新 artifact state」失败（1/454）；
2. 删除 `decideConceptArtifact` 的 `expectedRunVersion` fence →
   「旧 expectedRunVersion / 旧 revision 使用稳定错误且不留决定」失败（1/454）；
3. 删除 tool 遥测的 `error_code` 字段 →
   「失败调用仍写脱敏遥测（provider / model / usage / error_code）」失败（1/454）；
   三处改动均已还原，workflow 恢复全绿。


A2-F-C 的两处灵敏度验证：

1. 去掉同一候选的 in-flight 判定（改用 state）→ 「双击与同时点两个按钮只发一个请求」
   用例失败；
2. 去掉"候选必须属于当前最新正式版本"的门禁 → 「旧版本候选没有决定按钮」用例失败。

A2-F-C 附带把 A2-E E2E 的「事实区没有任何接受 / 拒绝 / 写回入口」用例改为
「事实区没有采纳 / 写回 / 批量入口」：接受 / 拒绝从 A2-F-C 起是**合法入口**，
必须保留的边界是"不写回、不批量"。

C1-B-A3 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1273**（web 488 / workflow 467 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **170**（既有 160 + Concept UI 10） |
| migrations | **16** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |

C1-B-A3 的两处灵敏度验证：

1. `canDecideConceptArtifact` 去掉 run / artifact 状态门禁（只要有候选即可操作）→
   「只在 run waiting_approval + 候选 pending_approval 时可操作」失败
   （1 failed / 10）；
2. 前端 DTO 去掉 `revisionNo !== currentRevision` 校验 →
   「拒绝非法 status / decision / revision」失败（1 failed / 14）；
   两处改动均已还原，相关测试恢复全绿。

C1-B-B1-A-REV-01 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1314**（web 488 / workflow 508 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **170**（既有 160 + Concept UI 10；本卡无 UI） |
| migrations | **17** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B1-A-REV-01 的灵敏度验证（三次）：

1. 临时从 revision guard 移除 `artifact_type ↔ schema_version` 交叉检查 →
   「world artifact + concept@1.0.0 必须被拒绝」「concept artifact + world@1.0.0
   必须被拒绝」两条用例失败（2 failed / 19 skipped）；
2. 只移除 world 分支检查 → 仅 world 用例失败、concept 用例通过；
   只移除 concept 分支检查 → 仅 concept 用例失败、world 用例通过；
3. 按 migration 文件恢复 guard 后，同一文件 21 条用例全部通过；
   改动已还原，相关检查重新全绿。

C1-B-B1-A 的三处灵敏度验证（历史）：

1. `loadApprovedConcept` 与提交阶段依赖查询去掉 `status = 'approved'` →
   「draft concept 不能进入 world 生成」「rejected concept 不能进入 world 生成」
   失败（2 failed / 18）；
2. `prepareWorldCandidate` 与 `commitWorldCandidate` 去掉 approved world 门禁 →
   「approved 后禁止继续生成」失败（1 failed / 18）；
3. 删除数据库 `novel_artifacts_type_check` →
   「artifact_type / schema_version 的 CHECK 定义包含 world」失败（1 failed / 18）；
   三处改动均已还原，相关测试恢复全绿。

C1-B-B1-B1-REV-01 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1347**（web 496 / workflow 533 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **170**（既有 160 + Concept UI 10；本卡无 UI） |
| migrations | **17** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B1-B1 的两处灵敏度验证：

1. 临时把 `world.generate` 加入「concept 为 null」的 allowedTools →
   「未 approved Concept 时伪造调用被拒绝」失败（1 failed / 8 passed）；
2. 把通用 decision 的类型来源从数据库 `artifact_type` 改为请求 `revisionNo` →
   「通用 decision 批准 World」「不同决定 / 旧 revision」「并发同决定」
   三条用例失败（3 failed / 5 passed）；
   两处改动均已还原，相关测试恢复全绿。

C1-B-B1-B1-REV-01 的灵敏度验证：

把 1.1 输出 Schema 的 `tool` 枚举临时恢复为全局 `NOVEL_ALLOWED_TOOLS` →
「1.1 枚举不含 world」「AgentRunner 1.1 拒绝 world」两条失败
（2 failed / 20 passed）；恢复冻结集合后全绿。

C1-B-B2-C 完成并复审通过后的历史数字（B3-A 之前）：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1478**（web 559 / workflow 601 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **196**（凭据与回归 160 + Concept 10 + World 12 + Characters 14） |
| migrations | **18** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B2-C 的两处灵敏度验证：

1. 临时去掉 `canDecideCharactersArtifact` 的 run `waiting_approval` 门禁
   → 「Characters 批准 / 退回按钮只在正确 run + artifact 状态出现」失败；
   恢复后全绿；
2. 临时移除 Characters / run / Concept / World 序号 + abort 与 approved World
   依赖校验 → 「旧 run / World / Characters 响应晚返回不覆盖新状态」显示
   「旧人物」并失败；恢复后全绿。

C1-B-B3-A 完成并复审通过后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1528**（web 559 / workflow 651 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **196**（凭据与回归 160 + Concept 10 + World 12 + Characters 14；B3-A 无 UI 变更，回归沿用） |
| migrations | **19** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B3-A 的两处灵敏度验证：

1. 临时允许 draft / rejected Characters 进入 Plot 生成
   → 「draft / rejected characters 不能进入 plot 生成」失败；恢复后全绿；
2. 临时移除 approved Plot 终态门禁
   → 「approved 后禁止继续生成」失败；恢复后全绿。

C1-B-B3-B 完成并复审通过后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1554**（web 566 / workflow 670 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **196**（凭据与回归 160 + Concept 10 + World 12 + Characters 14；B3-B 无 UI 变更，回归沿用） |
| migrations | **19** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B3-B 的两处灵敏度验证：

1. 从 allowedTools 删除「Characters approved 才能 Plot」分支，让 Characters approved
   条件恒真 → 「Characters 未 approved 时伪造 plot.generate 被拒绝」与
   「依赖链失效」用例失败；恢复后全绿；
2. 让通用 approval / decision 忽略 Plot 类型（只认 concept / world / characters），
   同时移除 Plot current revision fence → Plot 类型路由与 revision / stale 用例失败；
   恢复后全绿。

C1-B-B3-C 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1585**（web 597 / workflow 670 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **210**（凭据与回归 160 + Concept 10 + World 12 + Characters 14 + Plot 14） |
| migrations | **19** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B3-C 的两处灵敏度验证：

1. 临时把 `canDecidePlotArtifact` 的 run + artifact 双门禁改为只判空
   → 「按钮只在 run waiting_approval + Plot pending_approval 出现」E2E 失败
   （期望 0 个「批准」按钮，实际 1 个）；恢复后全绿；
2. 临时移除 `readPlot` 的 `abort` 与五路序号判定
   → 「迟到旧 Plot / run 响应晚返回不覆盖新状态」E2E 失败
   （旧响应覆盖后显示「旧版剧情前提」）；恢复后全绿。

C1-B-C-B 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1676**（web 597 / workflow 761 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **210**（凭据与回归 160 + Concept 10 + World 12 + Characters 14 + Plot 14；本卡无 UI 变更，回归沿用） |
| migrations | **21** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-C-A 的两处灵敏度验证：

1. 临时移除 `loadApprovedPlot` 的 `status = 'approved'` 过滤与 commit 阶段
   `plotRevisionNo` 复核 → 「draft / rejected Plot 不能生成 Master Outline」
   与「commit 阶段 Plot revision 变化被拒绝」用例失败；恢复后全绿；
2. 临时移除 `readMasterOutlineArtifact` / `readMasterOutlineArtifactByRun` 的
   `artifact_type = 'master_outline'` 条件与 revision 身份断言
   → 「typed reader 拒绝同 run 的 plot artifact」用例失败；恢复后全绿。

C1-B-C-A-REV-01 的两处灵敏度验证：

1. 临时恢复 `decideArtifact` 的 master_outline 分支
   → 「通用 decideArtifact 拒绝 master_outline pending_approval」失败；恢复后全绿；
2. 临时恢复 `commitArtifactApprovalInTx` 的 master_outline 分支
   → 「通用 commitArtifactApprovalInTx 拒绝 master_outline draft」失败；恢复后全绿。

C1-B-C-B 的两处灵敏度验证：

1. 临时移除 `loadApprovedChain` 对 approved plot 的
   `currentRevision === dependsOnRevisionNo` 校验
   → 「master_outline → plot → characters → world → concept 链失效时拒绝生成」
   失败；恢复后全绿；
2. 临时移除 `readArtifact` 的 `artifact_type = 'volume_outline'` 条件与 revision
   身份断言 → 「typed reader 只接受 volume_outline artifact」失败（读取同 run 的
   master_outline 成功）；恢复后全绿。

C1-B-C-C 的两处灵敏度验证：

1. 临时同时移除 prepare / commit 对 approved volume_outline 的 `status='approved'`
   过滤 → 「仅有 draft / rejected / pending volume_outline 时拒绝生成」失败
   （draft 分卷被接受并成功写入 chapter_outline）；恢复后 45 条全绿；
2. 临时移除 `readArtifact` 的 `artifact_type = 'chapter_outline'` 条件与 revision
   身份断言 → 「typed reader 只接受 chapter_outline artifact」失败（读取同 run 的
   volume_outline 成功）；恢复后 45 条全绿。

C1-B-C-D 的两处灵敏度验证：

1. 临时让 `allowedToolsForPlot` 的 `draft` 分支返回 Master Outline 白名单
   → 「Plot draft → 下一轮只允许 request approval，其它工具被拒绝」失败
   （allowedTools 出现 `outline.master.generate`）；恢复后全绿；
2. 临时移除 `decideMasterOutlineArtifactInTx` 的
   `current_revision !== revisionNo` 与 `state_version !== expectedRunVersion`
   fence → 「旧 version / stale revision」用例失败（`currentVersion - 1`
   被接受并成功批准）；恢复后 13 条全绿。

C1-B-C-D 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1738**（web 601 / workflow 819 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **210**（五段生产模式；无 UI 变更，回归全绿） |
| migrations | **22** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-C-E 的两处灵敏度验证：

1. 临时把 `canDecideOutlineArtifact` 改为只判候选 `pending_approval`（去掉 run
   `waiting_approval` 门禁）→ 「大纲批准 / 退回按钮只在正确 run + artifact 状态
   出现」失败（run `waiting_user` 时按钮出现、`novel-volume-outline-awaiting-run`
   消失），其它世界 / 人物 / Plot 门禁用例仍绿；恢复后全绿；
2. 临时让页面 `readMaster` 的 `stale()` 恒为 `false` 并跳过
   `matchesApprovedPlot` → 「依赖 id + revision 不匹配时不展示候选」失败（旧 Plot
   依赖的 Master 被展示）；「迟到旧 Master / run」仍绿，因为刷新时
   `AbortController` 已取消在途旧请求，说明迟到保护同时依赖取消与序号两层；
   恢复后全绿。

C1-B-C-E 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1775**（web 638 / workflow 819 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **227**（六段生产模式：A 160 + B concept 10 + C world 12 + D characters 14 + E plot 14 + F outlines 17） |
| migrations | **22** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-D-A 的两处灵敏度验证：

1. 临时去掉 INSERT guard 的 `artifact.status = 'approved'` 判断 → 「chapter_outline
   仅 pending_approval 时依赖错误」失败（写入被其它约束以
   `NOVEL_RUN_WORK_BINDING_CONFLICT` 拒绝而不是依赖错误）；恢复后全绿；
2. 临时 `DROP INDEX novel_run_work_bindings_work_id_key` → 「数据库唯一约束拒绝同一
   Work 第二行（绕过服务层检查）」失败；仅靠 advisory lock 与服务层 `existingByWork`
   兜底时并发用例仍绿，说明该用例确实依赖数据库唯一约束；恢复后全绿。

C1-B-D-A 完成后的历史数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1791**（web 638 / workflow 835 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **227**（六段生产模式，无 UI 变更，回归全绿） |
| migrations | **23** |
| 数据表 | **30**（不含 `_prisma_migrations`） |
| 数据库触发器 | **29**（distinct trigger） |
| CHECK 约束 | **88** |

C1-B-D-B 的两处灵敏度验证：

1. 临时注释 `assertDependsOn(world, conceptRef)` → 「依赖链断点（world revision
   未指向 concept）」失败：预期抛出 `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，
   实际成功；恢复后 13 条全绿；
2. 临时 `DROP CONSTRAINT story_bible_nodes_parent_fkey` → 「悬空 parent_key 被
   复合外键拒绝」失败：写入实际成功；恢复复合外键（同 story_bible / version
   自引用）后 13 条全绿。

C1-B-D-B 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1804**（web 638 / workflow 848 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **227**（六段生产模式：A 160 + B concept 10 + C world 12 + D characters 14 + E plot 14 + F outlines 17；本卡无 UI 变更，回归全绿） |
| migrations | **24** |
| 数据表 | **33**（不含 `_prisma_migrations`） |
| 数据库触发器 | **35**（distinct trigger） |
| CHECK 约束 | **101** |

C1-B-B2-A-REV-01 完成后的历史数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1429**（web 523 / workflow 588 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **182**（既有 170 + Concept 10 + World 12；本轮无 UI / API 变更，回归沿用） |
| migrations | **18** |
| 数据表 | **29**（不含 `_prisma_migrations`） |
| 数据库触发器 | **27**（distinct trigger） |
| CHECK 约束 | **87** |

C1-B-B2-A-REV-01 的灵敏度验证（三轮，分别针对三个 typed reader）：

- 临时移除 `readCharactersArtifact` 的 `artifact_type` 条件与 revision 身份断言
  → 2 条类型隔离用例失败（World / Concept id）；恢复后全绿；
- 临时移除 `readWorldArtifact` 的同两层保护 → 2 条用例失败
  （Concept / Characters id）；恢复后全绿；
- 临时移除 `readConceptArtifact` 的同两层保护 → 1 条用例失败
  （World id）；恢复后三文件 78 条全绿；
- 单独移除 `artifact_type` 条件但保留 `schema_version` / `source_agent` 断言时
  用例仍通过，说明两层保护都能独立拦截，最终按完整移除隔离验证。

C1-B-B2-A 的灵敏度验证（两次）：

1. 同时移除 `loadApprovedWorld` 与 commit 阶段依赖查询的
   `status = 'approved'` → 「draft / rejected world 不能进入 characters 生成」
   失败（数据库 revision guard 仍兜底拒绝）；
2. 移除 prepare / commit 的 characters approved 终态门禁 →
   「approved 后禁止继续生成」失败；
   两处改动均已还原，46 条 characters 用例恢复全绿。

本机环境备注：15GB RAM 且系统 commit 接近上限时，`next build` 默认
15 个 build worker 会 OOM；本地验证临时把 `experimental.cpus` 限制为 2，
该配置不进入提交（CI 为 4 vCPU，不受影响）；E2E 本地改为
`next build` + `next start` 生产模式运行，避免 `next dev` 首次编译导致
登录页 hydration 延迟。

最近新增质量门禁：

- attempt fencing；
- 事实提交阶段二次校验；
- candidate/run 复合外键；
- deploy `caniuse-lite` 精确版本守卫；
- 默认 Mock 事实提取；
- 单 SQL 列表快照；
- Reviewer 输入字段封锁与 evidence 子串校验；
- 审阅任务的**任务行锁 + `locked_by` fence**（旧 Worker 晚返回写不进 issue）；
- review run 的结论自洽 CHECK 与 append-only 触发器；issue 只能在 running run 追加；
- review 任务终态时由触发器关闭 running run（取消不留下永久 running）；
- 元数据摘要（实体摘要加载）在事实提取与 Reviewer 之间共用同一套 secret 过滤；
- 审阅结果只读接口按 `work + chapter + taskType + requestId + 快照 candidateId` 五重定位，
  run / issues 用 RepeatableRead 同快照读取；只回显白名单错误码与三步名；
- UI 侧以**单调序号**（不是候选 id）作审阅请求身份，旧请求 / 旧轮询一律静默；
  evidence 与 suggestion 全程纯文本渲染，high severity 不改变采纳可用性；
- 事实面板的过滤键是**单调序号**（不是 filter 值），截断必须显式提示，
  提取入口同时受"定稿 + 最新版本 + 空闲"三重门禁；
- 事实决策 `UNIQUE(candidate_id)` + 复合候选外键 + append-only：同决定幂等、
  不同决定 409、过期候选 409，数据库最多一行、审计最多一条；
- 事实列表用单条 SQL LEFT JOIN 带出决策（不放大行数、不做 N+1），
  测试用计数代理守卫「1 次 `$queryRaw`、0 次决定代理访问」；
- 摘要只读接口按 `source_version_id + chapter_id + work_id` 三条件定位，
  历史版本读自己的摘要；HTTP 层只回显 8 个字段，无正文 / 任务 / provider；
- 摘要卡片以**单调序号 + abort** 隔离旧请求，摘要正文走 React 文本节点（pre-wrap），
  读取失败不影响编辑器草稿与任何版本操作。
- Concept 候选 DTO 拒绝未知字段（`stateSummary` / lease / provider / model），
  decision 请求体只允许 `{expectedVersion, revisionNo, decision}`；
- Concept UI 用两条**独立单调序号 + abort**（run / artifact）并交叉校验，
  迟到的旧 run / artifact 响应不覆盖当前状态；
- Concept 按钮门禁同时依赖 run `waiting_approval` 与候选 `pending_approval`，
  提交 in-flight 去重，冲突后强制重读 run + artifact；
- Coordinator 1.3 的 allowedTools 每次从 concept / world / characters 三个 artifact
  的数据库状态计算，不信任模型或 `state_summary` 快照；越权工具在调用前拒绝；
- World approval / decision 由数据库 `artifact_type` 决定路由，请求体不接受类型；
  跨作者、跨 run、随机 artifact id 统一 404；
- `world.generate` 与 concept 生成共用「事务外模型调用 + 即时脱敏遥测 +
  单步事务 run 行锁 / `state_version` / 数据库时钟租约 / 取消优先 fence」；
- characters revision guard 与 world 同构：`characters → characters@1.0.0`、
  依赖必须是同一 run / author、已 approved、current_revision 匹配的 world，
  禁止直接依赖 concept，拒绝 draft / rejected / pending_approval world；
- `novel.characters` 输入只含 approved concept / world 的安全结构化内容；
  `characterKey` / `name` 唯一、slug 2..32、protagonist 1..3、
  relationships 目标必须是同一候选中的另一人物；错误不回显作者原文或模型输出；
- characters 提交沿用规范 JSON 内容哈希幂等与双 fence；旧 Worker 晚返回
  只保留真实 `call_kind='tool'` 遥测；跨作者 / 跨 run / 随机 id 统一 404。

C1-B-D-C-F-REV-01 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1917**（web 731 / workflow 868 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **227**（六段生产模式回归；本卡未新增 E2E 用例） |
| migrations | **24** |
| 数据表 | **33**（不含 `_prisma_migrations`） |
| 数据库触发器 | **35**（distinct trigger） |
| CHECK 约束 | **101** |

C1-B-D-C-G 完成后的当前数字：

| 项目 | 数量 |
| --- | --- |
| 全量单测 | **1945**（web 759 / workflow 868 / works 132 / auth 95 / worker 66 / shared 15 / db 10） |
| 浏览器 E2E | **227**（六段生产模式回归；本卡未新增 E2E 用例） |
| migrations | **24** |
| 数据表 | **33**（不含 `_prisma_migrations`） |
| 数据库触发器 | **35**（distinct trigger） |
| CHECK 约束 | **101** |

两项灵敏度：

1. 去掉 reparent 的后代 / 环检测 → 「reparent 到后代或既有环拒绝」失败
   （1 failed / 28）；
2. 清空 metadata 敏感键的子串 / 后缀族 → 「metadata 递归拒绝敏感键族」与
   「错误结果不回显 title / body / metadata 原文」失败（2 failed / 28）；
   两处改动均已还原，28/28 恢复全绿。

**Codex 独立复审通过（2026-11-11）**：28 条结构草稿定点测试、Story Bible
helper 四文件 98 条回归、web typecheck / lint / format / production build 与
whitespace check 实跑通过；六类操作、环 / 自指 / 后代检测、metadata 语义族、
canonical dirty 与 revision request 接线成立，错误不含作者原文。全量 1945 /
六段 E2E 227 采用实现方报告。

C1-D-D-D-J 完成后的当前收集基线：

| 项目 | 数量 |
| --- | --- |
| web 单测（收集） | **947**（925 → 947，新增 22 条纯 client / parser） |
| workflow 单测（收集） | **1303**（未改 workflow） |
| worker 单测 | **75**（未改 worker；Codex 复审实跑） |
| 全仓实跑 | **2577**（15 / 10 / 95 / 132 / 1303 / 947 / 75） |
| 浏览器 E2E | **261**（Codex 复审实跑） |
| migrations / 表 / 触发器 / CHECK | **25 / 35 / 40 / 121**（无 migration） |

C1-D-D-D-K 完成后的当前收集基线：

| 项目 | 数量 |
| --- | --- |
| web 单测（收集） | **965**（947 → 965，新增 18 条纯展示 helper） |
| workflow 单测（收集） | **1303**（未改 workflow） |
| worker 单测 | **75**（未改 worker） |
| 全仓实跑 | **2595**（15 / 10 / 95 / 132 / 1303 / 965 / 75） |
| 浏览器 E2E | **261**（九段生产模式，未新增 E2E 用例） |
| migrations / 表 / 触发器 / CHECK | **25 / 35 / 40 / 121**（无 migration） |

C1-D-D-D-R-A 完成后的当前收集基线（Codex 独立复跑）：

| 项目 | 数量 |
| --- | --- |
| workflow 单测 | **1343**（1317 → 1343，新增 26 条 Agent / Mock 与真实 PostgreSQL） |
| web 单测 | **1046**（未改 web） |
| worker 单测 | **75**（未改 worker） |
| 全仓实跑 | **2716**（15 / 10 / 95 / 132 / 1343 / 1046 / 75） |
| 浏览器 E2E | **296**（九段生产模式，本卡未新增 E2E） |
| migrations / 表 / 触发器 / CHECK | **26 / 36 / 42 / 122**（无 migration） |

C1-D-D-D-R-B 完成后的当前收集基线（本地实跑）：

| 项目 | 数量 |
| --- | --- |
| workflow 单测 | **1357**（1343 → 1357，新增 14 条真实 PostgreSQL） |
| web 单测 | **1046**（未改 web） |
| worker 单测 | **75**（未改 worker） |
| 全仓离线实跑 | **2730**（web 1046 + workflow 1357 + worker 75 + 其余 252） |
| 浏览器 E2E | **296**（九段生产模式，本卡未新增 E2E） |
| migrations / 表 / 触发器 / CHECK | **27 / 37 / 44 / 131** |

C1-D-D-D-R-B-REV-01 完成后的当前收集基线（本地实跑）：

| 项目 | 数量 |
| --- | --- |
| workflow 单测 | **1358**（1357 → 1358，新增 1 条真实 PostgreSQL 引用完整性测试） |
| web 单测 | **1046**（未改 web） |
| worker 单测 | **75**（未改 worker） |
| 全仓离线实跑 | **2731**（web 1046 + workflow 1358 + worker 75 + 其余 252） |
| 浏览器 E2E | **296**（九段生产模式，本轮未新增 E2E） |
| migrations / 表 / 触发器 / CHECK | **27 / 37 / 44 / 131**（无新 migration；仅补强既有未推送 migration） |

C1-D-D-D-R-C 完成后的当前收集基线（本地实跑）：

| 项目 | 数量 |
| --- | --- |
| workflow 单测 | **1358**（未改 workflow 服务语义；仅新增只读读取服务） |
| web 单测 | **1074**（1046 → 1074，新增 route 12 + client 16） |
| worker 单测 | **75**（未改 worker） |
| 全仓离线实跑 | **2759**（web 1074 + workflow 1358 + worker 75 + 其余 252） |
| 浏览器 E2E | **296**（九段生产模式，本卡不接 UI / 浏览器 E2E） |
| migrations / 表 / 触发器 / CHECK | **27 / 37 / 44 / 131**（无新 migration） |



## 7. 活跃风险

1. 上下文文档过长，历史聊天不能作为当前事实来源；
2. `docs/06-open-questions.md` 含有已完成或已冻结的问题；
3. `docs/04` 与 `docs/08` 体量大，只应按任务局部读取；
4. Reviewer / Summarizer 的产品门禁尚未确认；
5. 事实候选质量尚未经过真实章节批量审阅；
6. 本地 PostgreSQL 可能被后台进程回收，测试前必须确认连接；
7. Prisma/应用时间写库与数据库时钟在部分环境可能有偏移，关键租约和时间戳优先使用数据库时钟；
8. Reviewer 结论已在候选面板展示（A2-C-E），但 UI 只反映**最近一次** run：问题 append-only、
   run 复用同一行，重新审阅会覆盖作者的看到的历史结论；没有"审阅历史"视图；
9. 只读接口用确定性 `review:<candidateId>` 定位任务：A2-C-B 之前的历史候选没有审阅任务，
   统一 404 `REVIEW_NOT_FOUND`，前端必须把这种情况展示成"未审阅"而不是错误；
10. 每次正文生成都会多出一个 `chapter.review` 任务，Worker 吞吐与真实模型成本相应增加；
11. `summarizer.chapter@1.0.0` 只有契约，摘要既不落库也无人消费；真实摘要质量与
    长度分布尚未经过样本验证；
12. 摘要已有只读 API（A2-D-D）与展示 UI（A2-D-E），但只在**选中版本时**按需读取：
    仍没有"哪些版本已有摘要"的列表，作者需要逐个版本点开才知道；
13. 定稿后再人工 revision 会让已排队的旧摘要任务以
    `SUMMARY_CHAPTER_NOT_FINALIZED` / `SOURCE_VERSION_STALE` 失败（预期行为，
    但会在任务列表里留下失败记录，后续需要只读 UI 时要注意展示口径）；
14. 真实模型下每次定稿都会额外产生一次摘要调用，成本与延迟尚未评估；
15. 模型配置不可用期间定稿的章节**不会自动补摘要任务**：必须由作者再次幂等定稿，
    当前没有手动重建入口，也没有提示；配置长期不可用会让摘要长期缺失；
16. `priorSummaries` 只覆盖「已定稿且有摘要」的前 20 章：未定稿章节、摘要失败或
    配置长期不可用期间定稿的章节会静默缺失，Reviewer 无法感知"这里本该有摘要"；
17. 审阅问题的 `evidence` 是正文原句，会随只读接口与页面原样展示给作者；当前只对作品作者
    可见（管理员 403），若将来开放给编辑 / 读者角色，需要重新评估这一字段的暴露边界；
18. 候选预览期间会按 1s → 2s → 5s 轮询审阅结果：单作者单页面可接受，但多候选反复预览
    会产生额外只读请求；页面隐藏后不会继续安排轮询，但隐藏瞬间已排定的一个请求仍可能完成；
19. 审阅面板只覆盖"当前选中的候选"：候选列表本身不显示审阅徽标，作者仍需逐个预览才能
    看到有没有问题；
20. 摘要接口只有 404 一种"没有"语义：UI 只能给"可能仍在生成、生成失败，或定稿时模型未配置"
    的统一说明，无法告诉作者到底属于哪种，也没有轮询；
21. 历史版本摘要可读，但**没有列表接口**：作者必须知道版本 id 才能查询，
    做 UI 时需要按版本逐个请求（当前没有批量能力）；
22. 事实列表是**章节级**而非版本级：多次提取（不同版本）的候选会混在同一列表里，
    只能靠卡片上的「版本 vN」区分；旧版本候选不会被隐藏，也没有"仅看当前版本"的筛选；
23. 事实候选没有"已读 / 已处理"标记：
    作者看完只能自己记住，重复提取也不会告知"这条是新出现的"；
24. 提取是**同步 HTTP**：真实模型下按钮会一直显示「提取中…」直到整个提取完成，
    期间没有进度、不能取消；超时或网络中断后需重新点击（已有 run 会幂等复用）；
25. 事实面板不读 run 状态：只显示候选列表，看不到"上次提取失败 / 被取消"，
    失败只体现在一次性的提取错误提示上（刷新后消失）；
26. 决策 UI 从 A2-F-C 起可用，但**没有决策历史视图**：页面只显示当前列表里
    候选的决定徽标；被过滤掉的候选的决定看不到，也没有"这条是谁决定的"入口；
27. 决策是**终态且不可撤销**：选错只能等新版本的新候选，没有改判 / 撤销入口；
    这张卡有意如此（append-only），但真实使用中误点代价不低；
28. 决策与**写回**之间没有约束：A2-F-A 只记录"可作为写回输入"，
    真正写回实体 / 物品事件时仍需一方校验"决定仍有效"，否则可能出现
    "候选已过期但决定被当作最新"的错觉；
29. 决策不区分"谁看过"：可以决定一条从未在 UI 展示过的候选（当前也没有 UI），
    审计只记录决定本身，不记录来源（手动 / 批量 / 未来自动）；
30. 列表 / 详情回显的 `decision` 是**读取时快照**：页面拿到后不会自动刷新，
    同一候选在别处被决定后，当前页面要重新读取才能看到（决策 UI 需要自带刷新策略）；
31. 回显只有 `value` 与 `decidedAt`，没有 `decidedBy`：多人协作或未来引入编辑角色时，
    无法从页面回答"这是谁决定的"（审计日志里有，但不对外开放）；
32. 决定与候选一对一、候选按**章节**聚合：旧版本候选的 `decision` 仍会显示（历史记录），
    但按 A2-F-A 已不能再对它做新决定——UI 必须自己区分"可决策"与"仅历史"；
33. 决策 UI 的决定结果**只更新当前列表里那一条候选**：如果期间切了筛选，
    迟到的响应会被完全丢弃（列表版本身份），页面需要重新读取才能看到决定；
    这是"旧响应不覆盖新列表"的取舍，与 A2-E 的筛选行为一致。
34. 现有入口仍是“先建作品、再逐章生成”，世界观和人物通过设定中心手工维护；
    缺少作者期望的“核心创意 → 世界观 → 人物 → 全书/分卷/章节大纲 → 开始写作”
    动态创作入口。C1-A 先交付 Runtime 与动态问答壳，C1-B 再接入故事规划 Agent。
35. Coordinator 是唯一路线决策者，调度质量成为新的单点风险：模型可能反复询问、
    过早写作或漏掉关键规划；必须以工具清单、硬门禁、预算、循环熔断和可恢复状态兜底。
36. 完整 Agent 全集会放大模型调用次数、延迟和费用；C1-B/C/D 必须按工具独立预算，
    多稿与质量裁定只能作为可选能力，不能默认串行全开。
37. 故事候选使用带 `schema_version` 的 revision；如果各 artifact type 只共用一个宽松
    JSON Schema，会出现“能存不能验证”的漂移风险。每种候选仍需独立业务语义校验。
38. 动态调度产生更多合法路径，E2E 不能只测一条固定问卷；至少覆盖先世界观、先人物、
    退回修改和确认后再写作等不同路径，并验证已确认产物不会被静默覆盖。
39. Agent 与工作流的职责必须同时验收：只实现一个“模型调用循环”不足以称为工作流系统；
    每个 tool 都要有 guard、允许状态、成功迁移、失败分类、重试上限、幂等提交与回退路径，
    否则 Coordinator 仍可能绕过业务门禁。
40. C1-A 默认使用 Mock Coordinator；真实模型下的提问质量、轮次长度与费用尚未验证，
    C1-B 接入真实规划工具后必须重新校准追问上限与预算。
41. 旧 Worker 的迟到结果由条件 UPDATE + 租约/版本 fence 丢弃，但被中断的 running run
    要等 sweep 周期才会重排；期间该 run 不会被第二个 Worker 领取，表现为短暂停滞。
42. （已处理，C1-B-A1 / A2）`novel_runs` 状态迁移已放行
    `queued / running / waiting_user → waiting_approval` 与
    `waiting_approval → completed / failed / cancelled`；新增状态仍必须走 migration + CHECK。
43. （已修复，C1-A-REV-01）模型硬超时已与 lease abort 拆成独立 signal，
    `attemptAbort` 不参与 fence；超时不再被误判为 lease-lost，且有有限重试上限。
44. （已修复，C1-A-REV-01 / REV-02）调用日志已与 step/state 提交解耦；
    Schema-invalid / invalid-JSON 失败调用也会保留 Provider 已返回的 usage，
    token 预算覆盖所有实际模型调用；只有 Provider 未返回 usage 时才记 0。
45. （已处理，C1-B-D-A）`novel_runs.work_id` 仍不可变；一次性绑定改由 append-only
    `novel_run_work_bindings` 承载，校验 approved Chapter Outline 当前 revision、
    同作者与 `UNIQUE(run_id)` / `UNIQUE(work_id)`，不放开任意更新。
46. Concept 候选目前只有服务层：approved 候选还不能被后续 Agent 读取为正式输入；
    C1-B-A2 接入时必须只读已批准 revision，禁止把 draft / rejected 当成设定。
47. （已修复，C1-B-A2）Runtime 已实际产生 `waiting_approval`：
    `artifact.request_approval` 提交后 run 进入确认态；作者确认仍由 A3 的 UI 或
    decision API 签发。
48. （部分处理，C1-B-D-A）artifact 的 `work_id` 仍固定为 NULL；run ↔ Work 的
    一次性关系只存在于 `novel_run_work_bindings`，正式投影前不能把候选视为作品级设定。
49. Concept 的“不安全文本”校验是启发式正则，真实模型可能用同义表达绕过；
    它只用于档住明显越权输出，不能替代 Runtime 的工具白名单与作者确认。
50. approved Concept 尚未被任何后续 Agent 读取为正式输入：C1-B-B 接入时必须只读
    approved revision，禁止把 draft / rejected / pending_approval 当成设定。
51. （已缓解，C1-B-A3）decision UI 已可用：作者可在候选卡上批准 / 退回；
    提交后以服务端重读为准。真实误操作代价仍需样本验证。
52. （已缓解，C1-B-B3-B）动态 allowedTools 已覆盖 concept / world / characters /
    plot；新增 Outline 类型时仍必须扩展映射并补对应回归。
53. Concept UI 的 artifact 读取与 run 轮询同 tick 发起：单作者可接受，但多标签页
    或长时间停留会增加只读请求；页面隐藏会暂停，恢复可见立即刷新 run + artifact。
54. 当前 E2E 使用四段 Worker 模式：`mock-questions`、`mock-concept`、`mock-world`、
    `mock-characters`；新增 Plot UI 时必须继续给 Plot 独立段落，避免用调用次数或
    随机行为切换 Mock。
55. 决策成功后页面乐观隐藏按钮并立即重读，但 run 状态最多一个轮询周期后才显示
    `queued / completed`；验收以最终 run 终态为准，不能依赖瞬时状态。
56. decision 成功响应解析目前只校验 status / decision 各自在枚举内，未显式要求
    `status === decision`；服务端数据库约束已保证一致，后续修改解析器时补防御交叉校验。
57. 当前页面没有页面内切换 run 的入口，decision 请求也没有独立 run 身份序号；
    将来加入 run 列表或同页切换时，必须补 decision 的 runId / 序号隔离。
58. ~~（C1-B-B1-A 复审失败）`schema_version` 的 CHECK 只校验允许值集合，没有与
    artifact type 绑定；真实 PostgreSQL 可产生 world artifact + concept schema。~~
    已由 `C1-B-B1-A-REV-01` 修复并复审通过：revision guard 强制 type ↔ schema
    一一对应，并有两条错误配对回滚用例与一条正确配对成功用例；删除交叉检查的
    灵敏度验证会捕获两条错误配对用例。
59. （已缓解，C1-B-B3-A）approved Characters 现在由 Plot Agent 只读消费；
    draft / rejected / pending 前置不会进入后续 Agent。approved Plot 尚未被
    Outline 消费；Coordinator 1.4 只按数据库状态开放工具，真实模型是否总能选择
    正确下一阶段仍需样本验证。
60. 动态 allowedTools 当前覆盖 concept / world / characters / plot；新增
    Outline 时必须继续扩展映射并补对应回归，不能复用一份宽松白名单。
61. ~~（C1-B-B1-B1 复审失败）历史 Coordinator 1.1 的输出 Schema 使用全局
    `NOVEL_ALLOWED_TOOLS`，增加 `world.generate` 后 1.1 Schema 也被扩宽；
    `AgentRunner` 可接受 1.1 `call_tool + world.generate`。~~
    已由 `C1-B-B1-B1-REV-01` 修复并复审通过：1.1 枚举冻结为
    `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`，Schema 层与 `AgentRunner` 独立拒绝
    `world.generate`；灵敏度验证捕获 2 条失败用例。新增工具时仍禁止把全局集合
    复用到历史 Schema。
62. World 页面在 Concept dependency 不匹配时会安全丢弃响应，但如果此前尚未
    加载过 World，`worldLoading` 可能保持到下一次轮询 / 重试。数据库 trigger 保证
    正常服务端不会产生该组合，因此本轮不阻塞；加入同页 run 切换或对抗性响应
    测试时应在 mismatch 分支显式结束 loading 并给出稳定提示。
63. ~~（C1-B-B2-A 复审失败）Concept / Characters 的 read-by-id 未限定
    artifact_type；同 run 的 World id 可被当作另一种 typed view 返回。~~
    REV-01 已在三个 typed read-by-id 的数据库条件中限定期望类型，并校验
    revision 的 `schema_version` / `source_agent`，异类型 id 统一
    `NOVEL_ARTIFACT_NOT_FOUND`；已复审通过并关闭。
64. Characters 页面在依赖的 World artifact / revision 不匹配时会安全丢弃响应，
    但如果尚未加载过 Characters，`charactersLoading` 可能保持到下一次轮询 /
    重试。数据库 trigger 保证正常服务端不会产生该组合；加入同页 run 切换或
    对抗性依赖响应测试时，应在 mismatch 分支显式结束 loading 并给出稳定提示。
65. `novel_run_work_bindings` 只记录「哪个 run 初始化了哪个 Work」，不携带任何
    Story Bible 投影快照；投影卡必须以 binding + approved chapter_outline 当前
    revision 为唯一输入，并在投影事务内重读，不能信任页面快照。
66. `works` 表没有软删列，"软删 Work" 无法按字面实现；当前以 Work 行不存在统一
    `WORK_NOT_FOUND`。若后续引入软删，必须同步收紧绑定门禁、只读 reader 与测试，
    不能只依赖调用方过滤。
67. 绑定是 append-only 且 `UNIQUE(run_id)` / `UNIQUE(work_id)`：一旦写错无法改绑
    或删除，只能新建 run；UI / Coordinator 接入前必须给出明确的一次性提示，
    避免作者误选 Work。
68. Story Bible v1 投影把上游候选正文机械复制进 `story_bible_nodes.title/body`，
    节点是初始快照而不是可编辑事实源；编辑 / v2 卡必须新增 revision 而不是原地
    改节点，并且要在提交时继续保证 `current_version = MAX(version_no)`。当前
    同 binding 只允许一个 digest，若后续上游合法变化，需要先明确“何时允许 v2”
    再放开 digest 冲突。
69. ~~（C1-B-D-C-A 复审失败）敏感 metadata 键曾仅做
    规范化后精确匹配，`accessToken` / `clientSecret` / `authorization` 等
    变体可绕过。REV-01 改为语义族匹配（token / secret / authorization /
    private key 等），并补递归 object + array 正反用例；灵敏度：恢复精确
    匹配时该用例失败。已复审通过并关闭。~~
70. ~~（C1-B-D-C-A 复审失败）主动内容检查曾接受
    `<svg/onload=...>`，且原 XSS 测试使用悬空 parent，无法区分内容校验与
    父子校验。REV-01 改用 `parentKey=null` 唯一有效根节点，覆盖 slash
    delimited 事件属性、大小写 HTML、注释与 metadata 字符串；灵敏度：恢复
    旧正则时 `<svg/onload>` 用例失败。已复审通过并关闭。~~
71. ~~（C1-B-D-C-A 复审失败）已存在 v1 body 含 CRLF
    时，原样重提会因只规范化输入、不规范化 current nodes 而生成伪 v2。
    REV-01 对“输入节点”和“数据库当前节点”使用同一 `canonicalText`，再比较
    digest；灵敏度：current nodes 跳过 canonical 时 CRLF 幂等用例失败。
    已复审通过并关闭。~~
72. ~~（C1-B-D-C-B 复审残余，C1-B-D-C-C 已处理）只读 nodes 路由对重复
    `versionNo` query 参数取首个值。C1-B-D-C-C 改用 `getAll('versionNo')`，
    两个及以上（含同值）统一 `VALIDATION_FAILED` 400，并补
    `versionNo=1&versionNo=2` / `versionNo=2&versionNo=2` 用例。~~
73. （Story Bible 编辑 UI 卡）Story Bible 写入 API、web client 与只读页面已就绪，
    但尚无作者编辑 / 版本历史 diff / 撤销 / 恢复。后续编辑 UI 卡必须复用严格
    DTO 与 5 字段响应，不把 node body 写入 URL / localStorage / 日志。
74. ~~（C1-B-D-C-C 复审失败）`Content-Length` 是 UTF-8 wire
    bytes，`readJsonObject` 的 `maxLength` 是 UTF-16 text length；首版把两者
    都与同一个 32MB 阈值比较。REV-01 已拆成
    `MAX_REVISION_TEXT_CHARS = 32MiB` 与 `MAX_REVISION_WIRE_BYTES = 96MiB`，
    并补 CJK 正例、96MiB+1 与畸形 Content-Length 负例；已复审通过并关闭。~~
75. ~~（C1-B-D-C-D）Story Bible API 已完成，但 web client 尚未复审通过；页面不得
    直接消费 `unknown` JSON。C1-B-D-C-D 已补齐 10 个严格 DTO、7 个 parser、
    4 个 GET 与 1 个 POST；节点数量边界与 request canonical key 问题已由 REV-01
    修复并复审通过。~~
76. ~~（C1-B-D-C-D 复审失败）revision result / nodes
    response 未按服务端完整节点集 1..1000 约束；request builder 未按 service trim
    `nodeKey` / `parentKey`，导致合法首尾空格 key 被本地误拒绝。REV-01 已在本地
    改为 1..1000 并按 service 先 trim / canonical 再校验、去重与序列化；
    已复审通过并关闭。~~
77. （C1-B-D-C-E）Story Bible 只读页面已本地实现（待复审），但尚无编辑器与
    浏览器 E2E。复审通过后先做作者编辑 / 保存 UI，再单独做 E2E，避免重新
    合成超大卡。
78. ~~（C1-B-D-C-E 复审失败）manifest 刷新会 abort 下游
    三个请求但未结束对应 loading；刷新失败时旧 finally 因 stale 跳过，可能
    永久停在“正在读取”。版本列表 loading 期间又被判为 empty，文案冲突。
    REV-01 已新增下游失效 helper 并让版本列表状态显式包含 loading；状态函数
    本身通过复审。~~
79. ~~（C1-B-D-C-E REV-01 复审失败）页面仍从数据为空
    推断展示态：历史版本请求被取消后 activeVersion null 会显示“正在读取版本
    信息/来源”；nodes 为空会显示“该版本没有节点”，把 unavailable 误报成
    loading / empty。REV-02 已新增 version detail / nodes 三态 helper，页面
    不再用数据为空推断；已复审通过并关闭。~~
80. ~~（C1-B-D-C-F）当前版本 title/body 编辑与保存首版在保存中仍可修改
    draft / 切换版本 / 刷新，保存成功会静默丢弃期间新输入。REV-01 已统一
    保存锁并补齐 handler 同步守卫；已复审通过并关闭。~~
81. ~~（C1-B-D-C-F-REV-01）保存请求在途时已冻结 title/body、版本选择、刷新、
    返回、退出与编辑 / 保存 / 取消，八个 handler 均使用 `savingRef.current`
    同步守卫；Codex 复核未发现遗漏入口，已复审通过并关闭。后续结构增删 /
    重排由 C1-B-D-C-G 独立实现，不在本卡顺手扩大。~~
82. ~~（C1-B-D-C-H-A）结构草稿 helper 已就绪，但页面尚未接入 nodeType /
    metadata 编辑器。H-A 已接入并复用 G / F；首版复审问题由 REV-01 处理。~~
83. ~~（C1-B-D-C-H-A-REV-01）非法 metadata 文本必须参与取消 / 离页 dirty：
    结构 semantic dirty 仍由 G 判断，但 `metadataErrors.length > 0` 必须进入
    merged dirty。metadata 文本集合必须使用 `ReadonlyMap<string, string>`，
    因为合法 nodeKey 可与 Object 原型属性同名；map 缺项必须返回
    `METADATA_TEXT_MISSING`，不得静默跳过。上述实现已成立。~~
84. ~~（C1-B-D-C-H-A-REV-02）dirty 与 submit gate 必须分离：非法 metadata 文本
    进入 merged dirty 后，保存按钮不能因 draftDirty=true 重新启用。提交准入
    必须是 `draftDirty && !editLocked && metadataErrors.length === 0`；
    handler 内复检保留为第二道防线。已复审通过并关闭。~~
85. ~~（C1-B-D-C-H-B-A）新增 / 删除节点必须原子同步完整草稿与 metadata Map；
    新增 ordinal 归入目标父组末尾，超限固定报错；删除有子节点或最后一个节点
    必须拒绝。H-B-A 已用 `nextStoryBibleSiblingOrdinal` + `add` / `delete...
    WithMeta` 实现，41 条测试与 web 800 / 全量 1986 通过；移动 / 改父 / 拖拽
    留给 H-B-B，待复审。~~
86. ~~（C1-B-D-C-H-B-A-REV-01）新增节点表单的未提交输入必须参与取消 / 离页
    保护，但不能启用保存按钮。页面需用 `leaveDirty = draftDirty ||
    newNodeFormDirty`，保存继续只消费 `canSubmitStoryBibleStructureEditor`；
    不能用表单输入驱动 submit gate。REV-01 已实现，待复审。~~
87. ~~（C1-B-D-C-H-B-B-A）同级移动必须继续只改兄弟组 ordinal，不得改 parentKey、
    数组顺序或 metadata Map；首尾按钮禁用，handler 复用保存锁，submit gate
    仍只消费 `canSubmitStoryBibleStructureEditor`。改父 / 拖拽留给后续卡。
    已实现（57 条测试，web 816 / 全量 2002），待复审。~~
88. ~~（C1-B-D-C-H-B-B-B）改父只能通过 G 的 reparent 校验自身、后代、环、
    父存在与两组 ordinal；页面过滤仅供展示，不能替代 G。成功后 metadata Map、
    数组顺序与文本 / 类型字段不变，失败原草稿不变；拖拽和 E2E 后续单独处理。
    已实现（68 条测试，web 827 / 全量 2013），待复审。~~
89. ~~（C1-B-D-C-H-B-B-C-A）同级拖拽只能使用 G 的 move 逐步调整兄弟组 ordinal，
    不得按数组下标直接重排；跨 parent 或源 / 目标不存在必须稳定拒绝。成功
    不改 parentKey、文本 / 类型或 metadata Map，并立即 dirty；handler 复用保存锁。
    已实现（79 条测试，web 838 / 全量 2024），待复审。~~
90. ~~（C1-B-D-C-H-C-A）结构编辑必须补真实浏览器闭环，至少覆盖 metadata /
    nodeType、新增 / 删除、移动、改父、同父拖拽、跨组拒绝、取消 / 离页保护、
    submit gate、保存后版本递增、历史版本只读、XSS 与窄屏；不得用生产测试后门
    或 skip / fixme 掩盖失败。跨父拖拽和触摸手势不作为本卡阻塞项。
    已实现（13 条 `@story-bible-structure`，总 E2E 240），待复审。~~
91. ~~（C1-B-D-C-H-C-A-REV-01）结构 E2E 必须证明新增 / 删除 / move / reparent
    等结构变化保存后真实存在于新版本，而不只是草稿态显示；至少从 v3 保存到
    v4 并重读断言。leave-dirty 用例必须硬等待 dialog 出现、断言文案，不能只
    注册宽松 listener；否则取消确认失效仍可能全绿。
    已实现（14 条 / 总 E2E 241），待复审。~~
92. ~~（C1-B-D-D-A）binding / projection 编排层不得复制底层锁与约束，也不得为
    了回滚删除 append-only binding。binding 成功后 projection 失败时保留
    binding；修复依赖后允许用同 binding retry。任何失败不得返回半成功 DTO。
    已实现（14 条测试，workflow 882 / 全量 2038），待复审。~~
93. ~~（C1-B-D-D-B）HTTP 初始化接口必须只从作者会话取身份，请求体严格仅
    `{workId}`；首次双非 dedup 为 201，任一 dedup 为 200。错误沿用底层
    401/403/400/404/409，不返回 Prisma / prompt / 正文；不新增 UI/client/E2E。
    已完成并本地复审通过（14 条 route handler，web 852 / 全量 2052）。~~
94. ~~（C1-B-D-D-C）绑定初始化客户端必须本地校验 runId / workId、只发送
    `{workId}`，成功只接受 200 / 201 与恰好 6 字段 DTO；未知字段、错误类型、
    非 v1 / 非正整数与其余 2xx 必须收敛安全错误，稳定码原样保留。
    已完成并本地复审通过（16 条 client 测试，web 868 / 全量 2068）。~~
95. ~~（C1-B-D-D-D-A）绑定状态 GET 必须只从作者会话取身份，成功只返回
    6 字段；不存在 / 无 binding / 跨作者 / 畸形 runId 统一 404，读取零写入。
    已完成并本地复审通过（10 条真实 PostgreSQL route handler，
    web 878 / 全量 2078）。~~
96. ~~（C1-B-D-D-D-B）绑定状态客户端必须 GET 路径、无 body / query，成功只
    接受 200 与恰好 6 字段；本地 UUID 校验零请求，404 / 401 / 403 稳定码保留，
    畸形响应收敛 INTERNAL_ERROR。已完成并本地复审通过（14 条 client，
    web 892 / 全量 2092）。~~
97. ~~（C1-B-D-D-D-C-REV-01）绑定摘要必须同时展示 chapter outline artifact
    身份与 revision，不能只用“章节结构候选版本：vN”代替 artifact /
    revision 二元信息。页面静态断言必须确认 artifact helper / test id 接线，
    helper 测试必须使用已知 artifact UUID 验证短 id。
    已完成并本地复审通过（15 条测试，web 907 / 全量 2107）。~~
98. ~~（C1-B-D-D-D-D）Work 绑定 E2E 必须证明真实初始化、预绑定摘要、未完成零
    请求、局部错误 / 重试、双击单 POST、移动端与敏感字段隔离；成功主链必须走
    真实 API / DB，错误态才允许 route mock。
    已完成并本地复审通过（10 条 `@binding`，八段 E2E 251）。~~
99. ~~（C1-C-A）Composer 只做纯契约与纯调用：输入严格白名单（requestText /
    authorFocus / chapterNo / approved Chapter Outline 引用与内容 / approved
    Story Bible 版本与节点 / 前章摘要 / style / targetWords），输出复用现有
    章节合同字段；chapterNo 在 approved Chapter Outline 中唯一命中，角色名只能
    解析自 character 节点标题，场景地点只能来自 location 节点标题，mustInclude
    必须覆盖目标章节 foreshadowing，targetWords 不得被模型改写；虚构字段、
    characterKey、正文 / 对白稿 / 大纲替代稿、HTML / SQL / Prisma / 路径 /
    shell / tool 名 / prompt / provider / model / 密钥一律拒绝，错误不回显原文；
    Mock 不复制 requestText、不读网络 / 时钟 / 随机数 / Key，同输入 byte-equivalent。
    已实现（25 条测试，workflow 907 / 全量 2132），待复审。~~
100. ~~（C1-C-B）Story Bible 投影的 `location` 节点标题曾是机械生成的
     「地点 N」，正文在 body；Composer 只接受 location 节点标题会退化为
     「地点 N」。已修复：新投影 `title` / `body` 都使用 approved World
     `locations[]` 的实际文本，`nodeKey` / `ordinal` / `metadata` 不变，
     digest 随可读标题稳定重算；既有 append-only 节点不迁移、不改写。
     37 条 Story Bible 测试，已复审通过。~~
101. ~~（C1-C-A-REV-01）Composer 主动内容检查必须复用与 Story Bible 等价的
     slash 分隔标签、HTML 注释与可空白 `javascript:` 规则。现有弱正则接受
     `<svg/onload=alert(1)>`，不得进入 Runtime / Writer。
     已提取 `packages/workflow/src/novel/active-content.ts`，Story Bible 与
     Composer 共用 `containsUnsafeActiveContent`；Composer 全部输出字符串走
     `containsUnsafePlainText`，新增 5 条回归（30 条测试），已复审通过。~~
102. ~~（C1-C-D-REV-01）Composer 合同持久化必须比较初次装配的七类 source refs
     身份，而不只验证当前 source 仍为 approved。复审实验已证明：同一 Story
     Bible version 中 Concept ref 从 revision 1 改到另一个 approved 当前
     revision 2 时，合同仍会落库。REV-01 保存并逐组比较
     `(artifactId, revisionNo)`；独立复审 19/19 通过，revision 变化时零写入，
     风险关闭。~~
103. ~~（C1-C-E-REV-01）Writer 纯调用前必须校验 fence 对应的 task 当前仍为
     `processing`、`locked_by = fence.workerId` 且未请求取消；只检查 worker
     非空会让伪造 fence 触发模型调用。同时 frozen contract 的人物列表非空时，
     每个姓名都必须命中 approved Story Bible 当前 character 节点；只有空列表
     才能回落全部人物。REV-01 已修复并独立复审 22/22 通过，两条绕过均 Provider
     0 次拒绝。~~
104. ~~（C1-C-G-REV-02）接入 Worker 后，C1 Composer / Writer 每次实际模型调用
     必须写安全的 `llm_call_logs`，且计量边界必须包住 AgentRunner Schema /
     语义校验与 `prepareDraftText`。REV-01 已修复调用缺失与 task_contexts
     来源，但 Provider 层提前写 success；Agent 校验失败仍会记成功。REV-02
     已用调用收集器 + 服务 accepted 边界提交修复，新增 6 条校验失败路径用例；
     修复前不得进入 Runtime / Coordinator 接线。~~
105. ~~（C1-D-A-REV-01）Story Memory 的 accepted facts 不能依赖章节是否已有
     摘要。eligible finalized chapters、current summary projection 与 accepted
     facts 必须是独立集合；facts 仍需 accepted / current-version / succeeded run，
     章节截断使用稳定 eligible set，`truncated` 同时覆盖章节与 facts 上限。
     REV-01 已修复并独立复审 19/19 通过，无新缺陷；现在才允许进入 Continuity
     Agent 契约。~~
106. ~~（C1-D-B-REV-01）`runNovelContinuity` 必须先让 AgentRunner 完成输入
     Schema 校验，再读取 / 映射 Story Memory 构造语义上下文。缺失、
     `null` 或畸形嵌套字段必须统一 `AGENT_INPUT_INVALID` 且 Provider 0 次，
     不得在 Runner 之前因直接解引用而抛 TypeError。REV-01 已修复并独立复审
     25/25 通过，风险关闭。~~
107. ~~（C1-D-C-REV-01）Continuity 候选服务必须把“参数缺省”和“显式非法值”
     分开：只有 `undefined` 使用默认 50；`null`、字符串、`NaN`、`Infinity`、
     0、负数、小数都必须 `VALIDATION_FAILED` 且 Provider 0 次，不能经 `??`
     被当成缺省。REV-01 已修复并独立复审 23/23 通过，风险关闭。~~
108. ~~（C1-D-D-A-REV-01）Continuity review 的 `issue_count` 必须与 issue 明细
     严格一致：即时 INSERT guard 阻止超过声明数量的插入；事务提交时用
     deferred constraint trigger 校验 succeeded+passed=false run 的实际行数
     等于 `issue_count`，不得出现声明 1 条却保存 3 条或声明 2 条只保存 1 条。
     REV-01 已修复并独立复审 28/28 通过，风险关闭。~~
109. （C1-D-D-D-L REV-01 本地复审通过）Continuity review 只读卡已接入
     自动轮询：queued / processing / running 时按 1s→2s→5s 退避读取，
     hidden 暂停，visible / focus 立即刷新；终态、候选切换、手动重读与卸载
     停止旧循环。首次复审发现后台轮询失败会把整块面板替换成空错误态，
     REV-01 已改为保留上一份 task / run / issues，只加局部失败提示与
     「重新读取」，并保持失败后不调度。Codex 独立实跑全仓 2611 与两项
     灵敏度后通过。M 卡已补 browser E2E 并通过；N 已补 HTTP POST / client，
     但生产 UI 仍没有显式入队按钮。问题处置、重试、采纳或写回入口也尚未
     实现。
110. Continuity review 卡只展示候选**最近一次** task / run：重复审阅会覆盖
     旧结论，当前没有审阅历史视图；问题证据是正文原句，沿用只读接口的
     作者隔离（管理员 403），将来开放编辑 / 读者角色时需重新评估暴露边界。
111. ~~（C1-D-D-D-N 已实现）Continuity review 原先只有服务层入队函数、Worker
     和只读结果 UI，生产作者没有 HTTP / UI 入口创建 `continuity.review`
     任务；M 的浏览器 E2E 用 `page.route` 证明生命周期，但没有证明真实
     入队。N 卡已补作者显式 POST 与严格 client，并保持“不自动入队”。
     HTTP / client 风险关闭；UI 按钮与真实入队浏览器 E2E 仍待用户恢复后另卡。~~
112. （C1-D-D-D-R-A 已通过；持久化尚未实现）修订草稿只存在于内存 preview：没有持久化、
     没有 API / UI，作者暂时无法通过产品入口生成；下一次持久化 / commit 卡
     必须自行重做全部门禁与幂等，不能把 preview 当成已保存候选。生成使用的是
     当前 `RepeatableRead` 快照的 Story Memory，版本可能高于目标 run 记录的
     `story_bible_version_no`；后续 commit 卡需要在写入时重新校验快照与版本。
     另外生成后 issue 仍可能被作者处置，提交修订前必须重新检查 disposition。

---

## 8. 决策日志

只追加；如需推翻，必须写明替代决策和原因。

```text
D-001 工作流控制步骤，Agent 只作为语义节点。
D-002 Agent 只产出候选，作者负责正文采纳与定稿。
D-003 A1 使用 Planner + Writer，不让 Agent 自由编排。
D-004 FactExtractor 已在 A2-A/A2-B 提前完成后端，不回退。
D-005 A2-C 优先 Reviewer，事实审阅 UI 后移。
D-006 Reviewer 初期默认只提示问题，不直接替代作者决定。
D-007 正式版本与事实候选均 append-only；旧版本不覆盖。
D-008 事实候选不自动写回实体，写回必须另立阶段并由作者确认。
D-009 RAG、向量库、Neo4j 仅在个人版实际需要时评估。
D-010 deploy --legacy 产物必须独立做版本与许可证扫描。
D-011 Reviewer 是独立任务：候选保存成功后同事务入队，失败不回滚候选、不改变采纳权。
D-012 Reviewer 结论只落 run / issues，不写 audit_logs；成功是终态，问题 append-only。
D-013 A2-D 之前 `priorSummaries` 固定为空，不得用候选正文或正式正文冒充前章摘要。
D-014 Summarizer 只处理正式定稿版本；本卡只交付契约，落库 / 幂等 / 租约属于 A2-D-B。
D-015 摘要是派生数据：按 sourceVersionId 幂等、append-only、不写审计、不改章节与版本。
D-016 摘要调度是 best-effort：模型配置不可用时只跳过摘要任务，绝不阻断定稿；
      配置恢复需作者再次幂等定稿才补任务。
D-017 确定性内部任务按逻辑输入判等，不按 input_hash：配置漂移必须复用既有 task，
      可执行性交给 Worker 预检，不允许 finalize 静默改写任务元数据。
D-018 前章摘要只取「同作品 + 前序 + 已定稿 + 对应当前最新正式版本」的最近 20 章；
      缺失即空，不猜测、不用正文补、不跨作品补全。
D-019 Reviewer 结果是只读资源：接口不触发审阅、不写审计、不改 task / run / issue；
      任务定位必须同时满足 work + chapter + taskType + requestId + 快照 candidateId，
      任一不符统一 404 `REVIEW_NOT_FOUND`（不泄露存在性）。
D-020 只读 GET 不做 Origin 校验（同源 fetch 不带 Origin，写接口仍强制）；
      审阅结果的 run / issues 在 RepeatableRead 同快照内读取，不返回 provider / model。
D-021 Reviewer 结果只做展示：面板不改正文、不写存储、不参与采纳判定；
      high / medium / low 都不禁用采纳，只有读取失败才提供"重新读取"（同一候选的重试）。
D-022 审阅请求身份用单调序号而非候选 id（同一候选重新读取 / 切换后再切回 id 相同）；
      旧请求与旧轮询必须完全静默，不得覆盖新候选的 review / error / loading。
D-023 摘要按 sourceVersionId 定位，不按"当前最新版本"：历史版本必须读到自己的摘要；
      查询必须同时带 chapter_id + work_id，缺失任一条件都可能跨章节 / 跨作品泄漏。
D-024 摘要只读接口只回显 8 个字段（id / chapterId / sourceVersionId / versionNo /
      summary / agentName / agentVersion / createdAt），不返回任务、provider / model、正文。
D-025 摘要卡片按版本读取、只读展示：不轮询、不重试、不回写正文；
      404 一律信息态（三种成因无法区分），读取失败只给局部「重新读取」，不影响编辑器草稿。
D-026 摘要请求以单调序号 + abort 双保险隔离旧请求：序号保证"只有最新请求可落地"，
      abort 只是提前释放连接，不能替代序号判断。
D-027 事实提取入口必须同时满足「章节 finalized + 选中当前最新正式版本 + 空闲」；
      历史版本、未定稿章节都不给入口，只在面板内说明原因，不做隐式回退。
D-028 事实列表的请求身份用单调序号（不用 filter 值）：同一 filter 可能因来回切换
      重复出现，只有序号能识别当前请求；旧响应不写列表 / 错误 / loading。
D-029 事实面板只做只读审阅：不提供接受 / 拒绝 / 批量 / 写回；
      截断必须显式提示完整 total，空态必须区分"没有候选"与"筛选为空"。
D-030 事实决策是**记录**而非写回：accepted 只表示"可作为后续写回输入"，
      A2-F-A 不修改实体 / 属性 / 关系 / 境界 / 物品事件，也不改章节或版本。
D-031 决策 append-only 且不提供改判：同决定幂等（200 deduplicated）、
      不同决定 409；撤销 / 改判若要做，必须新开表或新开阶段，不复用这一行。
D-032 决策只允许「成功 run + 当前定稿 + 该版本仍是最新」的候选，
      过期候选一律 409 STALE，即使此前已有决定也不再接受新的决定请求。
D-033 决策状态通过**单条 SQL LEFT JOIN** 带出，不新增按候选的二次查询：
      列表必须保持一次 `$queryRaw`，`total` 与集合仍在同一快照。
D-034 回显只给 `value + decidedAt`：`decidedBy` 不外露，异常 `value`
      只按"未决定"处理，绝不把数据库里的脏枚举带到界面。
D-035 凭据处理不进入仓库工具：本地 E2E 的共享口令轮换由既有测试流程
      （`admin-flow` / `item-events-flow` + `.e2e-author.json`）处理，
      不新增读取口令文件、改写账号口令的脚本；单文件重跑以干净库为前提。
D-036 用户明确选择单 Coordinator Agent：Coordinator 是唯一决定小说创作下一步的语义调度中心；
      WorkflowKernel 降级为持久化、租约、重试、幂等、工具执行和作者确认门禁。
      旧固定 N1 八步向导方案废弃；动态动作仍受 Runtime 白名单、预算和作者确认约束。
D-037 完整 Agent 全集是能力地图，不是“所有能力都必须独立成 LLM Agent”：
      Composer、Librarian、故事状态投影以确定性服务为主；多稿、质量裁定和高级文风
      属于可选能力。任何专用 Agent 都只作为 Coordinator 的受控工具，不决定下一步。
D-038 C1 采用纵向切片交付：C1-A 起每个阶段同时交付最小 UI、服务、Schema、测试与 E2E，
      不再先堆若干后端表再集中做界面；默认产品路径可展示，但 Runtime 不写死该顺序。
D-039 Agent 与工作流是同一系统的角色层/控制层，不是两张平行清单：
      Coordinator 只负责动态语义路由；每个 tool 内部使用固定 guard → execute → validate
      → commit 工作流；状态迁移、质量门禁、回退、重试、取消、幂等和事务提交由代码决定。
D-040 C1-A 只注册 ask_user / finish，且不产生 waiting_approval；
      Coordinator 输出必须同时通过 JSON Schema 与业务语义校验（ask 必须有 1–6 个不重复选项，
      finish 必须给原因）；Runtime 拒绝未注册工具、非法状态和超预算动作；
      step / call append-only，旧 Worker 的迟到结果整事务丢弃。
D-041 模型调用超时与 lease 丢失必须使用不同信号：超时是有限 attempt 内的可重试失败，
      lease fence 失败才是丢弃提交；任何 Provider 调用都必须有硬超时兜底。
      本条替代 D-040 中“超时/旧 Worker 结果整事务丢弃”的笼统表述。
D-042 `novel_agent_calls` 是实际调用遥测，不是业务状态提交：调用发生后立即脱敏追加；
      旧 Worker 可写其真实 call 遥测，但不得写 step / state / 问题或创作资料。
      本条替代 D-040 中“旧 Worker 一律不能写 call”的表述。
D-043 `ask_user.options` 恢复为 0..6：空数组表示开放式问题，页面始终保留纯文本回答；
      有选项时仍必须非空、去重且最多 6 个。本条替代 D-040 中 1–6 的下限。
D-044 已发生的模型调用必须保留 Provider 返回的 usage；Schema-invalid /
      invalid-JSON 也不得丢 token。租约有效性只由 PostgreSQL `clock_timestamp()` 判断，
      fence 与所有终态条件 UPDATE 都必须再次校验租约。
D-045 artifact 进入 approved / rejected 时，状态必须与当前 revision decision 值完全相同；
      decision 插入必须在事务提交时证明 artifact 已同步为同一状态，不允许
      `pending_approval + decision` 或 `approved + rejected decision`。
D-045 故事候选域按 artifact → revision → decision 三段 append-only：
      artifact 只保存当前指针与状态，revision 不可改不可删，decision 只追加；
      approved 为终态且禁止新 revision；revision / decision 必须通过复合外键
      钉在同一 run + author，`current_revision` 与最大 revision 编号用延迟约束触发器
      在提交时校验；候选生成与决策同时受 run `state_version` 和 artifact
      `current_revision` 双 fence 保护。
D-046 Coordinator 1.1 的 action 与 tool 必须严格一一配对；Runtime 只执行
      allowedTools 中的配对，模型不能借 call_tool 调任意工具；1.0.0 仅保留供历史测试。
D-047 allowedTools 由数据库 artifact 状态计算：approved / pending_approval 后
      不再暴露 concept.generate；模型输出仍要过白名单、状态迁移与预算校验。
D-048 模型调用永远在长事务外：先只读快照与调用，完成后立即落脱敏遥测；
      artifact / revision / step / run 在单步事务内提交，失败整体回滚，不产生半成品。
D-049 decision API 用 expectedVersion + revisionNo 双 fence：同决定幂等 200、
      不同决定 409；畸形 id 与跨作者统一 404，不泄露存在性；
      approved / rejected 与 run → queued 同事务。
D-050 A2 只做后端闭环：作者仍是唯一签发者；approved 后下一步仍由 Coordinator 决定，
      A2 不自动生成下一候选、不接 UI；候选展示与批准拒绝交互属于 C1-B-A3。
D-051 Coordinator 1.2 的 allowedTools 必须同时依据 concept 与 world 两个 artifact
      的数据库状态计算：Concept approved 且 World 不存在才暴露 world.generate；
      Concept 尚未 approved 时任何 world.generate 都是越权，必须在调用前拒绝。
D-052 artifact approval / decision 是类型无关的单一路由：类型只来自数据库
      `novel_artifacts.artifact_type`，请求体与模型输入都不携带 artifactType；
      锁顺序固定为 run → artifact，未知类型与缺失 artifact 统一
      `NOVEL_ARTIFACT_NOT_FOUND`，跨作者 / 跨 run 统一 404。
D-053 历史 Coordinator 1.1 的输出 Schema 冻结为
      `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`（不含 world.generate），不得复用
      全局 `NOVEL_ALLOWED_TOOLS`；新增工具只扩展 1.2 及后续版本。Schema 层必须
      能独立拒绝越界工具，不能只依赖语义 validator。
D-054 Coordinator 1.2 的输入 / 输出 Schema 与语义校验冻结为
      `NOVEL_COORDINATOR_V1_2_TOOL_NAMES`（5 个工具）与
      `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_2`；`characters.generate`
      只进入 1.3 的 `NOVEL_COORDINATOR_V1_3_TOOL_NAMES`，生产 Runtime 固定 1.3。
D-055 `characters.generate` 只在同一 run / author 的 world 已 approved 且
      characters 不存在或 rejected 时暴露；world 未 approved 时任何
      characters.generate 都是越权，必须在调用前拒绝，数据库 revision guard 兜底。
      未 approved world 的依赖、旧 world revision、跨作者均不得写 characters revision。
D-056 characters 的 request approval / decision 走与 concept / world 相同的
      类型无关单一路由；类型只取数据库 `artifact_type`，请求体不接受类型。
      批准 / 退回 characters 只推进 characters artifact 与 run，不修改 concept / world。
D-057 Master Outline 是全书高层结构候选，只依赖同 run / author 的 approved Plot
      当前 revision，并沿依赖链读取 approved Concept / World / Characters；输出不得
      包含正文、逐章场景计划、Volume / Chapter Outline 或 Story Bible。其候选、
      revision、decision 继续复用 append-only artifact 域，作者确认是唯一签发门禁。
D-058 Volume Outline 只依赖同 run / author 的 approved Master Outline 当前 revision，
      并沿依赖链读取 approved Plot / Characters / World / Concept；输出只允许分卷级
      结构，不得包含正文、逐章场景计划或 Chapter Outline。C1-B-C-B 仍只做
      artifact / Agent / Mock / direct service，不接 Coordinator / Runtime /
      generic approval / HTTP / UI。
D-059 Chapter Outline 只依赖同 run / author 的 approved Volume Outline 当前 revision，
      并沿依赖链读取 approved Master Outline / Plot / Characters / World / Concept；
      输出允许分卷内章节节点与高层场景目标，但不得包含正文或 Story Bible。
      C1-B-C-C 仍只做 artifact / Agent / Mock / direct service，不接
      Coordinator / Runtime / generic approval / HTTP / UI。
D-060 三级大纲 Runtime 必须按 Master → Volume → Chapter 的 approved 依赖链动态
      计算 allowedTools：前一阶段 approved 后才能暴露下一阶段生成工具；每个
      outline 工具继续使用“事务外模型调用 + 单步事务提交 + 双 fence”。通用审批 /
      decision 只从数据库 artifact_type 路由 master_outline / volume_outline /
      chapter_outline，不接受请求体自报类型；GET API 仅返回白名单 DTO，不含
      prompt / provider / model / 正文 / stateSummary / 租约。
      本条取代 D-058 / D-059 中“不接通用审批 / Runtime / HTTP”的阶段边界。
D-061 三级大纲 UI 必须以数据库和严格 DTO 为唯一事实源：Master / Volume / Chapter
      各自独立请求序号与 AbortController，依赖必须同时匹配当前 approved 上游
      artifactId + revisionNo；批准 / 退回只在 run waiting_approval 且候选
      pending_approval 时出现；所有候选文本纯文本渲染，不展示 prompt / provider /
      model / stateSummary / 租约或正文。
D-062 C1-B-D 先拆 D-A：只用 append-only `novel_run_work_bindings` 建立一次性的
      run ↔ work 关系，必须绑定 approved Chapter Outline 当前 revision 且 Work
      与 Run 同作者；绑定后不可改绑或删除。D-A 不创建 Work、不投影 Story Bible /
      Entity、不接 Coordinator / HTTP / UI；正式投影、编辑和完整 UI 留给后续卡。
D-063 C1-B-D-A 实现约定：`bindNovelRunToWorkCore` 使用 Work 级 advisory lock + 单事务，
      锁序 run → work → binding，事务内重读 run / Work / artifact / revision /
      既有 binding；approved Chapter Outline 当前 revision 完全由数据库推导，
      客户端只传 `authorId` / `runId` / `workId`；同 run + 同 Work 幂等
      `deduplicated=true`，改绑 / 复用 / 其它约束冲突统一稳定 409；binding
      UPDATE / DELETE 由触发器一律拒绝；只读 reader 只返回 7 字段白名单，
      跨作者 / 不存在统一 404。`works` 表没有软删列，"软删 Work" 场景以
      Work 行不存在覆盖并记录为偏差。
D-064 C1-B-D-B 只做 Story Bible 初始投影：从一次性 Work binding 绑定的 approved
      Chapter Outline 及其 approved 依赖生成规范化 Story Bible v1 与节点；版本和节点
      append-only，初始化同源重试幂等。该卡不编辑旧版本、不写正式 Entity / Work
      settings、不接 Coordinator / HTTP API / UI；编辑 revision 历史留给后续卡。
D-065 C1-B-D-B 实现约定：`projectStoryBibleV1` 在事务外读取不可变 binding 取
      workId，事务内先取 Work 级 advisory lock 再重读 binding / 七类来源，避免
      RepeatableRead 旧快照与并发重复初始化；七类来源必须是绑定 run / author 的
      approved 当前 revision，revision 的 `depends_on_*` 必须逐层指向上一层同一
      revision，binding 的 chapter_outline 必须等于链上当前值；节点 key / ordinal /
      parent / metadata 全部机械生成，relationship → character、chapter → volume、
      scene / 章节伏笔 → chapter；`source_digest` 用规范化 JSON（对象键与节点稳定
      排序）计算，同 binding / 同 digest 返回现有 v1，digest 不同统一
      `NOVEL_STORY_BIBLE_CONFLICT`；`current_version = MAX(version_no)` 由延迟约束
      触发器在提交时兜底；三张表不写 Entity / WorkSetting / 正文，也不修改 binding
      与 `novel_artifacts.work_id`。
D-066 原 C1-B-D-C 因同时包含编辑服务、HTTP API 与作者界面，范围过大，已拆分为
      C1-B-D-C-A revision 服务、后续 API 卡和后续 UI / E2E 卡。D-C-A 只创建新的
      append-only version，不原地修改 v1：作者提交完整节点集与
      `expectedCurrentVersion`，服务校验节点类型 / key / parent / 文本安全并生成
      下一版本和新 digest；`current_version` 用版本 fence 推进。D-C-A 仍不写
      Entity / WorkSetting，不接 HTTP / UI；这些能力不得提前塞回本卡。
D-067 C1-B-D-C-A 的 revision 安全与幂等按实际内容语义验收，不接受“错误码碰巧
      相同”：敏感 metadata 键必须覆盖常见 token / secret / authorization /
      private key 变体；主动内容必须拒绝 slash-delimited HTML 事件属性；digest
      必须对输入节点和数据库当前节点应用同一 canonical text（至少 title trim
      与 CRLF→LF），否则读取后原样重提不得制造伪版本。相关测试必须使用有效
      parent 的根节点并验证零写入。
D-068 Story Bible API 继续拆分：C1-B-D-C-B 只做作者会话下的只读 HTTP API，
      按 Work 读取当前 / 历史 manifest 与 nodes；revision POST 与作者 UI 分属
      后续卡。只读 API 不返回 prompt / provider / model / raw response，
      不信任查询参数中的 owner / author，也不提供跨作者探测。
D-069 Story Bible 写入 API 单独作为 C1-B-D-C-C：只接
      `POST /api/works/:workId/story-bible/revisions`，请求体不接受
      `authorId` / `storyBibleId` / source manifest；首次新版本 201，同内容
      幂等 200，stale / dependency 冲突 409。成功响应只回
      storyBibleId / versionNo / sourceDigest / nodeCount / deduplicated；
      不接 client parser / UI。重复 query 参数统一拒绝，避免代理与应用歧义。
D-070 Story Bible revision 请求必须分开计量字符与 wire bytes：
      `readJsonObject` 限制解码后的 UTF-16 text length；`Content-Length`
      只用于独立 byte 上限预检，不得复用同一常量或互相替代。合法 CJK 大节点集
      不得因 UTF-8 字节更多而被当成“字符超限”；同时仍必须有独立的绝对字节上限。
D-071 Story Bible API 与 UI 之间先补 C1-B-D-C-D client 层：严格解析 manifest /
      version / nodes / revision result，拒绝未知字段、自相矛盾版本与非法 UUID /
      digest / 时间戳；请求只构造 `{ expectedCurrentVersion, nodes }`，不发送
      authorId / storyBibleId / sources。UI / E2E 后置，不得直接把 unknown JSON
      传进页面。
D-072 Story Bible client 必须复用服务端的节点集合与 canonical text 语义：
      nodes / revision nodeCount 均为 1..1000；revision request 在本地校验、
      去重、父链与序列化前先 trim `nodeKey/parentKey`，并按 service 统一
      title/body 换行与 trim。可在本地判定的非法请求不得发送。
D-073 Story Bible UI 继续拆分：C1-B-D-C-E 只做 Work 级当前 / 历史 manifest 与
      nodes 的只读查看、版本切换和纯文本展示；不得包含编辑、保存、撤销或 E2E。
      编辑保存与浏览器 E2E 分属后续卡。
D-074 Story Bible 页面的父级刷新必须原子地失效下游请求并结束其 loading：
      abort / seq 递增后立即将 versions / selected manifest / nodes loading 置
      false；新的下游请求成功启动时再置 true。版本列表状态必须显式包含
      loading，不能把“尚未返回”误判为 empty。
D-075 Story Bible 只读页面禁止用“数据为空”推断 loading 或合法空数据。版本
      详情与 nodes 区必须显式区分 `loading / ready / unavailable`；只有客户端
      从未允许的 0 节点数据不得显示为“没有节点”。取消 / stale / 父级刷新失败
      必须显示 unavailable 与重试，不能显示正在读取。
D-076 Story Bible 编辑 UI 继续拆分：C1-B-D-C-F 只允许编辑当前版本的节点
      title/body，保留 nodeType / nodeKey / parentKey / ordinal / metadata，
      以完整节点集提交 `expectedCurrentVersion`；不提供新增、删除、重排、改父、
      metadata 编辑、撤销/恢复或 E2E。历史版本保持只读。
D-077 Story Bible 文本保存采用“请求快照 + 全局编辑锁”：保存期间禁止任何
      draft 输入、版本切换、刷新或其它会改变查看上下文的操作；handler 与控件
      双层守卫。保存成功只能清理由该请求提交的草稿，不能无提示丢弃请求期间
      产生的新输入。
D-078 Story Bible 结构编辑继续拆分：C1-B-D-C-G 只实现不可变结构草稿、节点
      新增 / 删除 / 同级移动 / 改父 / nodeType / metadata 操作、树与 metadata
      校验、dirty 和现有 revision request 接线；有子节点禁止直接删除，改父
      禁止自指 / 后代 / 环，nodeKey 创建后不可改名。页面拖拽与表单、浏览器
      E2E 留给后续独立卡，保存仍复用 F 的完整节点集、expected version、
      全局保存锁与 409 策略。
D-079 Story Bible 结构 UI 继续拆成小卡：H-A 只接 nodeType 与 metadata JSON
      编辑器，复用 G 的纯策略和 F 的保存锁；新增 / 删除 / 同级移动 / 改父 /
      拖拽留给 H-B，浏览器结构编辑 E2E 单独成卡。任何页面层都不得复制树、
      metadata 或主动内容安全规则。
D-080 Story Bible metadata 编辑的 dirty 必须分成两层：结构 semantic dirty
      继续由 G 的完整草稿比较判断，非法 metadata 文本或 G 拒绝的 metadata 则
      通过 `metadataErrors` 进入 merged dirty，保证取消与离页确认。metadata
      文本集合必须使用 Map（或等价的无原型动态容器），不能以普通对象承载
      作者可控 nodeKey；缺失节点文本必须稳定报错而不是静默跳过。
D-081 Story Bible metadata 编辑的 dirty 与 submit gate 分离：merged dirty 只
      表示有未保存输入；保存按钮准入还必须同时满足未保存锁与
      `metadataErrors.length === 0`。禁止用 `!draftDirty` 单独充当按钮门禁，
      否则非法 metadata 反而会因 dirty=true 启用保存。handler 内复检保留。
D-082 结构 UI 继续拆分：H-B-A 只做新增节点与叶节点删除，新增节点 ordinal
      归入目标父组末尾，删除必须同步 metadata Map、拒绝有子节点和最后一个节点；
      同级移动、改父、拖拽留给 H-B-B，浏览器 E2E 单独成卡。
D-083 新增节点表单的未提交内容使用独立 `newNodeFormDirty`，只参与取消确认与
      `beforeunload` 的 `leaveDirty`；它不得进入保存按钮的 submit gate。新增成功
      后表单复位，新增失败保留表单并由 leaveDirty 保护。
D-084 结构 UI 再拆分：H-B-B-A 只做同级上移 / 下移，必须复用 G 的移动规则，
      只改兄弟组 ordinal；边界按钮禁用，metadata Map、parentKey、数组顺序和
      其它字段不变。改父 / 拖拽留给后续卡，E2E 单独成卡。
D-085 H-B-B-B 只做改父 UI：父节点选择器的展示过滤不得替代 G 的自指 / 后代 /
      环 / parent 存在校验；成功后只替换 draft，metadata Map、数组顺序和其它
      字段不变。拖拽与 E2E 继续后置。
D-086 H-B-B-C-A 只做同 parent 兄弟组拖拽重排，必须通过 G move 逐步调整 ordinal；
      跨父拖拽、触摸手势、E2E 和任何数组下标直接重排均不在本卡。
D-087 结构编辑 UI 完成后进入 C1-B-D-C-H-C-A 浏览器 E2E：以真实 Work / Story
      Bible / 权限链覆盖新增、删除、移动、改父、拖拽、metadata、取消 / 离页、
      submit gate、保存与历史只读；跨父拖拽和触摸手势暂不阻塞，E2E 后重新评估
      C1-B-D 剩余 Work 绑定与正式设定投影边界。
D-088 结构编辑 E2E 的保存闭环必须包含真实结构变化：新增 / 删除 / move /
      reparent 后保存到新版本并从页面重读验证，不能只在草稿态断言；取消保护
      必须硬等待 dialog 并断言文案。只有测试文件可以修改，不开生产测试后门。
D-089 C1-B-D-D-A 只做 binding → Story Bible projection 编排服务：复用现有
      正式服务与错误码，返回安全 dedup DTO；不新增 migration / HTTP / UI。
      binding 为 append-only，projection 失败不得删除 binding，依赖修复后使用
      同 binding 重试；失败不返回部分成功结果。
D-090 D-D-B 只增加作者会话下 `POST /api/novel-runs/:runId/bind-work`：请求体
      严格 `{workId}`，身份只取会话；调用 D-D-A 并返回 6 字段 DTO。首次双非
      dedup 201，任一 dedup 200；错误沿用底层 401/403/400/404/409，不提前接
      client / UI / E2E 或正式设定写回。
D-091 D-D-C 只增加绑定初始化的严格客户端 parser / fetch：本地校验 runId /
      workId，只接受 200 / 201 与恰好 6 字段 DTO；保留 400 / 401 / 403 / 404 /
      409 稳定错误码，畸形成功响应收敛 INTERNAL_ERROR；不含 UI / E2E。
D-092 D-D-D-A 只增加按 run 读取当前作者绑定的 GET API：复用正式
      `readWorkBindingByRun`，只返回 bindingId / runId / workId /
      chapterOutlineArtifactId / chapterOutlineRevisionNo / boundAt 六字段；
      不存在 / 跨作者 / 畸形 runId 统一 404；不含 client / UI / E2E。
D-093 D-D-D-B 只增加绑定状态严格客户端 parser / fetch：本地校验 runId，
      响应只接受恰好 6 字段与 200，畸形响应收敛 INTERNAL_ERROR；
      `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404 原样保留；不含 UI / E2E。
D-094 D-D-D-C 只接 run 页 Work 绑定 UI：完成 run 才读取绑定状态；未绑定时
      从作者 Work 列表选择并调用一次初始化，已绑定时显示只读摘要与 Story Bible
      入口；不在页面自动创建 Work、不回滚 binding；不含新 E2E。
D-095 D-D-D-C-REV-01 只补绑定摘要中的 chapter outline artifact 身份：
      使用 artifact 安全短 id 与现有 revision、时间并列展示；不改初始化流程、
      API / client / DB，不新增 E2E。
D-096 D-D-D-D 只新增 Work 绑定初始化浏览器 E2E：覆盖未绑定成功初始化、
      已绑定摘要、404 / 读取失败、双击单请求和移动端；不新增业务能力。
D-097 C1-C-A 只新增 Composer Agent 契约与纯调用：把 approved Chapter Outline
      与 Story Bible 上下文确定性地转换为章节合同；严格角色 / 地点引用，
      Mock 不读网络 / 时钟 / Key，不接 DB/Runtime/API/UI。
D-098 C1-C-A-REV-01 只修主动内容安全：集中复用 Story Bible active-content
      规则，覆盖 slash 属性、HTML 注释和 javascript 伪协议；不改契约与 Mock
      业务，不新增 UI / API / Runtime。
D-099 C1-C-C 只做 Composer DB 输入装配与纯调用：读取 completed bound run、
      当前 approved 链、匹配的 Story Bible 与前章 finalized 摘要，调用现有
      Composer，返回安全合同与引用；不持久化 ChapterContract、不接 Runtime /
      API / UI，不生成正文。
D-100 C1-C-D 在 Provider 返回后重新执行 task fence、completed bound run、
      Chapter Outline / Story Bible / 七类 source refs 校验，并复用现有
      `freezeChapterContract` 只持久化合同、章节 `planned → outlined` 与审计；
      不生成正文，不接 Writer / Runtime / API / UI。
D-101 C1-C-D 的最终复核必须比较 Composer 初次装配的七类 source refs 精确快照
      `(artifactId, revisionNo)`；“当前仍为 approved 当前 revision”不能替代
      快照相等。内部快照不进入公开 Composer DTO，任一 ref 变化时合同、章节
      状态与审计零写入。
D-102 C1-C-E 只做 Writer DB 输入装配与纯调用：以 frozen chapter contract 为
      正文主约束，读取 approved Story Bible 与前章 finalized 摘要，复用现有
      Writer Agent 并校验正文；不持久化候选、不改章节状态、不创建 Reviewer
      task，不接 Runtime / API / UI。
D-103 C1-C-E Writer 输入服务的 fence 必须与 task 当前 worker / processing /
      取消状态一致。frozen contract 的 characters 非空时，必须全部从 approved
      Story Bible 当前 character 节点精确解析；只有 characters 为空时才允许
      回落全部人物，任何缺失均在 Provider 前拒绝。
D-104 C1-C-F 在 Provider 返回后必须进入 Work 写锁事务重新执行 task fence、
frozen contract、Story Bible current/revision、合同人物和 Provider refs 校验；
随后复用现有候选持久化，在同一事务写 chapter_candidate、章节 `in_review`、
审计与 `chapter.review` task。Provider 前只读 fence 不能替代最终写锁重验。
D-105 C1-C-G 在现有 chapter.draft workflow 内按 Work 正式 binding 路由：已绑定
Work 走 C1 contract + writer candidate，未绑定 Work 保留 A1 legacy；已绑定
路径失败不得静默回退 A1，也不能用 legacy 成功掩盖 C1 数据或门禁错误。
D-106 C1-C-G C1 路由中每次实际 Composer / Writer 调用都必须写安全
      llm_call_logs（success / failure / retry 均按实际调用计量）；C1
      task_contexts 必须记录实际 StoryBible / outline / refs / 摘要来源。
      legacy 未绑定 Work 的 task_contexts 行为保持不变。
D-107 C1 模型调用日志的 success 只能在该次 AgentRunner 输出通过 Schema / 语义
      校验且对应服务的正文 accepted 校验完成后写入；AgentOutputInvalidError /
      AGENT_OUTPUT_INVALID 必须记 failure 并保留 callMetadata。裸 Provider 返回
      不能作为最终成功边界，也不能与服务边界重复计量。
D-108 C1-C-H 只补现有章节工作台的绑定 Work C1 写作浏览器 E2E：以正式服务夹具
      和确定性 Worker 模式覆盖合同 / Writer / candidate / Reviewer 用户路径，
      并回归未绑定 legacy。C1 失败不得回退 legacy；不新增生产 API / 页面 /
      Coordinator / ToolWorkflow。
D-109 C1-D-A 先建立 Story Memory 只读快照：同一 RepeatableRead 快照读取
      Story Bible 当前版本与七类 approved source refs、各 finalized 章节当前
      正式版本摘要、仅 accepted 且 source version 最新的 facts；稳定排序、
      显式截断、零写入。不得提前接 Continuity / Librarian / 写回 / UI。
D-110 C1-D-A 的 accepted facts 与 summary 投影解耦：eligible finalized chapter
      selection 不要求摘要存在，finalizedChapters 只投影有当前版本摘要的章节，
      facts 使用同一 selected eligible set 但独立于 summary join。`truncated`
      必须同时反映 eligible chapter 截断与 fact 上限。
D-111 C1-D-B 先只实现 Continuity Agent 契约与确定性 Mock：Agent 消费目标
      章节候选与安全 Story Memory 投影，输出七类结构化连续性问题；不访问
      数据库、不改写正文、不决定下一步，也不提前接 Runtime / ToolWorkflow /
      Librarian / HTTP / UI。问题引文必须是候选正文的真实连续片段，引用只允许
      来自本次 Story Memory 投影。
D-112 C1-D-B 的运行入口必须先完成 AgentRunner 输入 Schema 校验，再构造
      evidence / 引用白名单等语义上下文；畸形输入不得在前置映射阶段抛原生
      TypeError。语义输出校验仍在真实 Provider 调用之后执行，并保留安全
      callMetadata。
D-113 C1-D-C 先建立 Continuity 候选只读输入装配与纯调用：只接受作者会话、
      同一 Work / Chapter 的 `candidate` 候选 id，并在同一 RepeatableRead
      快照内读取候选正文与 Story Memory；Provider 调用在只读事务之后，
      不持久化问题、不写 task_contexts / audit / Story Bible，不接 Runtime /
      ToolWorkflow / API / UI。
D-114 Continuity 服务的可选 `maxChapters` 只有 `undefined` 表示缺省；
      显式 `null` 与所有非安全正整数都是非法运行时输入，必须交给 Story
      Memory 校验并稳定 `VALIDATION_FAILED`，不得被空值合并运算符吞掉。
D-115 C1-D-D-A 只建立 Continuity 审阅持久化结构：受控 run 记录 candidate /
      Story Bible version / source refs digest，问题 append-only；不保存正文 /
      prompt / 模型原始响应，不接持久化服务 / Worker / API / UI。
D-116 Continuity review 的错误结论与问题明细必须在同一事务最终一致：
      `passed=false` 的 succeeded run 的 `issue_count` 必须等于实际 issue 行数；
      数据库用即时上限 guard 加 deferred exact-count constraint trigger 兜底。
D-117 C1-D-D-B 只实现 Continuity 成功结果原子持久化：复用只读候选 + Story
      Memory 装配和 Agent；成功后单事务写入 succeeded run 与完整 issue 明细，
      同输入幂等、失败零写入。暂不引入 running / failed 生命周期、Worker /
      API / UI。
D-118 C1-D-D-C-A 只扩展 Continuity run 的 attempt / worker / lease /
      heartbeat 数据库结构与状态 guard，为后续 claim / retry / fencing 服务
      提供基础；不接 claim 服务 / Worker / API / UI。
D-119 Continuity review run 的新建行必须显式满足 `attempt_no=1`；`DEFAULT 1`
      不能替代 INSERT 约束。只有 failed→running 可以递增到 N+1，所有
      running / succeeded / failed 初始 INSERT 传入非 1 都必须由 INSERT guard
      拒绝；`attempt_no >= 1` CHECK 只作兜底。
D-120 C1-D-D-C-B 只实现 Continuity review run 的数据库生命周期服务：
      claim / renew / fail / retry / takeover 必须用显式
      `workerId + attemptNo + attemptToken` fence，租约读写统一用数据库时钟；
      过期接管在同一事务内终结旧 attempt 并以 N+1 新 token 重新 claim。
      暂不接 Provider 成功持久化、Worker / API / UI。
D-121 Continuity review renew 必须把数据库 guard 的精确 lease 过期竞态
      （PostgreSQL `23001` + 固定 lease 过期文案）归一化为
      `NOVEL_RUN_LEASE_LOST`；不得泛化捕获其它数据库错误。
D-122 C1-D-D-C-C 只补 Continuity review 的两个数据库服务原语：
      以 C1-D-C 装配和规范 digest 创建 attempt 1 running；按显式
      worker / attempt / token fence 把 running 终结为 succeeded 并同事务
      写入完整 issues。暂不调用 Provider，不接 Worker / API / UI。
D-123 C1-D-D-D-A 只建立 Continuity review Provider 执行编排：同一 prepared
      Continuity snapshot 串联 start → `runNovelContinuity` → success / fail。
      terminal / busy / retry_required 与输入门禁 Provider 0 次；新 running
      attempt 每次主动调用 Provider 1 次，失败先按固定白名单写 failed 再
      原样重抛业务错误；stale fence 统一 `NOVEL_RUN_LEASE_LOST`，不得覆盖
      takeover 新 attempt。暂不接 Worker / HTTP API / UI，不自动 claim /
      Provider 重试 / heartbeat / takeover，无 migration。
D-124 C1-D-D-D-B 只补 Continuity review 的显式 failed retry 执行：默认
      `retryFailed=false` 保持 retry_required、Provider 0 次、零写入；显式
      `retryFailed=true` 才读取同一 failed attempt，经现有 claim 升级为 N+1，
      再用首次 prepared snapshot 执行 Provider / success / fail。不得由
      candidateId 盲 claim 其它 digest，不自动继续 N+2，不接 Worker / API /
      UI，不做 heartbeat / 自动 takeover，无 migration。
D-125 C1-D-D-D-C 只补 Continuity review 执行成功路径的安全调用遥测：新 run
      与显式 retry 均返回本轮真实 `usage / latencyMs`，Provider / model 使用
      实际结果；terminal / busy / retry_required 不伪造遥测；失败路径保留既有
      callMetadata。遥测不进入持久化 DTO、数据库、input digest 或历史结果比较；
      暂不写 `llm_call_logs` / task_contexts，不接 Worker / API / UI，无 migration。
D-126 执行层遥测必须做运行时白名单校验：`promptTokens` / `completionTokens`
      与 `latencyMs` 均为非负整数；成功 DTO 必须重建只含两个 token 字段的
      usage 对象。畸形 Provider 遥测固定按 `MODEL_INVALID_RESPONSE` 终结
      failed，不得 succeeded 返回或携带额外字段。
D-127 C1-D-D-D-D 只实现 Continuity review 任务入队：作者会话、同一
      Work / Chapter 的 `candidate` 校验后，以 `continuity.review` 任务类型和
      仅 `{ candidateId, maxChapters? }` 的安全 snapshot 调既有
      `createGenerationTask`，保持 requestId 幂等 / 冲突语义。暂不注册
      Worker、不调 Provider、不建 review run、不写日志 / task_contexts，
      无 migration。
D-128 Continuity review 入队必须幂等优先且原子：同一 Work 写锁内先按
      `(workId, requestId)` 查既有 task；已有 fingerprint 时由既有相同的
      `createGenerationTask` 语义返回或冲突，不依赖 Candidate 当前状态；
      只有首次创建才要求 Candidate 仍为 `candidate`。Candidate 状态校验与
      task 创建必须在同一 Work 锁事务内。
D-129 事务内复用 `createGenerationTask` 必须走只读幂等分支：PostgreSQL 唯一
      冲突会中止整个事务（25P02），冲突后的复核查询不可用。因此该函数在
      插入前先读 `(workId, requestId)`，命中即比较 `input_hash` 返回
      `created=false` 或 `TASK_REQUEST_CONFLICT`；唯一冲突兜底只用于跨连接
      并发的首次创建。
D-130 C1-D-D-D-E 只实现 continuity task snapshot 的严格 parser 与执行适配器：
      只接受 `{ candidateId, maxChapters? }`，使用服务端 author / work /
      chapter / worker / Provider 配置调用执行服务并透传四态。暂不注册
      Worker、不写 llm_call_logs / task_contexts / audit，无 migration。
D-131 continuity task parser 必须拒绝自定义原型、未知键与 Symbol 键；只有
      `undefined` 表示省略 maxChapters，显式 null / 0 / 负数 / 小数 / NaN /
      Infinity / 字符串 / boolean / 非安全整数一律 `TASK_INPUT_INVALID`，且
      错误文案固定、不回显输入。适配器不得自动 `retryFailed`，failed 只返回
      `retry_required`。
D-132 C1-D-D-D-F 只实现 Continuity review 的 Provider 调用采集与
      `llm_call_logs`：包装 Provider 原样委托调用并捕获安全 metadata；每次
      实际调用至多写一条成功 / 失败日志，Provider 0 次时 0 条。暂不写
      task_contexts、不注册 Worker / API / UI，无 migration。
D-133 调用日志只按“实际发生的 Provider 调用”写：0 次调用（parser 失败 /
      terminal / busy / retry_required / 无 metadata 失败）不得伪造 0 值行；
      非法 metadata 固定 `MODEL_INVALID_RESPONSE` 且不落日志；Provider 已
      成功但 completion / fail 前被 takeover 时必须写 1 条 false
      `NOVEL_RUN_LEASE_LOST`。同一 attempt 第二次 `generateJson` 直接稳定
      失败，不产生第二条日志。
D-134 C1-D-D-D-G 只建立 `continuity.review` 的 WorkflowDefinition：入口
      校验 generation task processing / locked_by / cancel fence，调用 D-E
      adapter + D-F collector，并定义 succeeded / terminal / busy /
      retry_required 的任务级映射。暂不把新 workflow 注册进 Worker 进程、
      不写 task_contexts、不接 API / UI，无 migration。
D-135 `continuity.review` 步骤返回前必须做二次 fence：先调
      `WorkflowStepContext.isCancelled()`，再重读 task status / locked_by /
      cancel，任一丢失抛 `TaskLeaseLostError`，避免 Kernel 把已被取消或
      被接管的任务写成 succeeded。authorId 只能由 task → work 关系读取，
      绝不从 input snapshot 接受。
D-136 C1-D-D-D-H 只把 continuity workflow 接入 generation-task Worker
      runtime：同一 Provider 身份必须同时用于 task 预检、workflow 和
      mock；新增确定性 `novel.continuity` mock 分派，不改变现有 chapter
      draft / review / summary 行为。暂不接 API / UI、不写 task_contexts，
      无 migration。
D-137 generation-task Mock 组合 Provider 的身份必须保持 `mock / mock-model`：
      只按 system prompt 中的 Agent 身份分派（`novel.continuity` →
      `createNovelContinuityMockProvider`，其余 → `createChapterMockProvider`），
      未知身份走章节默认行为，不静默串到别的角色；分派逻辑只放在
      `apps/worker` runtime，不污染章节专用 `createChapterMockProvider` 契约。
D-138 Worker runtime 集成测试必须拥有确定性的可领取任务集合：不得依赖
      其它测试文件的队列清理或文件执行顺序。`continuity-runtime-db` 的
      `runOnce()` 用例必须在隔离数据库或显式清空的测试队列中运行，并在
      finally / afterEach 清理自身任务；连续多轮 worker 与全仓全量均须稳定。
      C1-D-D-D-H-REV-01 采用**专用临时数据库**实现：空库部署全部
      migration，队列级清理前用 `current_database()` 校验库名，结束时
      `DROP DATABASE ... WITH (FORCE)`。
D-139 Continuity review 只读 API 必须保持统一 404 + 安全 DTO：候选必须
      同时属于当前 Work + Chapter 且 Work 属于当前 author；task 必须由
      `taskType='continuity.review'` + `input_snapshot.candidateId` 定位，
      task / run 均取 `created_at DESC, id DESC` 最近一条；候选不存在、
      跨作品 / 章节 / 作者、从未入队、畸形 UUID 统一 404
      `CONTINUITY_REVIEW_NOT_FOUND`。响应只允许 task
      `status / currentStep / errorCode` 与 run 的 id、status、passed、
      issueCount、memoryTruncated、errorCode、attemptNo、三个时间戳和
      ordinal 升序 issues；不得返回正文、prompt、digest、snapshot、
      requestId、租约、attemptToken、provider / model。只读接口不触发任务 /
      Provider、不重试 / 取消 / 采纳 / 写回。
D-140 Continuity review 只读错误码白名单必须覆盖执行与队列实际可产生的稳定
      安全码：至少包含 `PROVIDER_ERROR`、`LEASE_EXHAUSTED` 与
      `LEASE_EXPIRED`；未知 / 内部值仍收敛为 `null`。白名单缺口必须用真实
      PostgreSQL route 正向用例和“未知值仍为 null”反向用例同时锁定。
D-141 Continuity review 的前端只做**严格只读 client**：parser 必须逐层
      exact-key（含 Symbol 键），task / run / issue 只接受契约字段；状态、
      step、severity、category 命中白名单；run 的 passed / finishedAt /
      issueCount / issues 必须自洽（succeeded 要求 passed 与 finishedAt 非空
      且 issueCount 等于 issues 数；running 三者皆空；failed 无 passed / 问题
      但 finishedAt 非空）。fetch 只发 GET、本地 UUID 非法即 400 且零请求、
      只接受 200，形状错误收敛 `INTERNAL_ERROR`，404
      `CONTINUITY_REVIEW_NOT_FOUND` 原样保留。不接页面、不新增 E2E、不触发
      任务或 Provider、无 migration。
D-142 Continuity review 只读 UI 的请求身份必须是**单调序号 + 候选 id**，
      不能只看 candidateId：切换 / 卸载 abort 旧请求，旧序号响应不得写数据 /
      错误 / loading。404 是信息态（固定文案、不显示红色系统错误），其它失败
      只显示稳定码对应中文与「重新读取」，不回显响应正文。展示只读
      task / run / issues，evidence / explanation / suggestion 与引用全部纯文本；
      不得出现处置 / 重试 / 采纳 / 写回入口；自动轮询、可见性刷新与浏览器 E2E
      留给下一张卡。
D-143 Continuity review 自动轮询只由**纯 helper 动作**驱动：只有 task
      queued / processing 或 run running 才轮询，终态 / data=null / 非 ready
      不调度；1s→2s→5s 封顶 5s，非法值回 1s；hidden 必须清 timer 且不发请求，
      visible / focus 立即后台刷新一次并把退避重置为 1s；切换候选、手动重读、
      终态与卸载停止旧循环，继续用 candidate id + AbortController + 单调序号
      防迟到覆盖；后台失败保留最近成功数据、显示局部错误并停止调度，不得
      清空已有数据或切回 loading。轮询不写 URL / storage / 业务状态，也不得
      引入处置、重试、采纳、写回、入队或 browser E2E（E2E 留给 M 卡）。
D-144 后台轮询失败必须**保留并继续渲染上一份成功结果**。展示模型
      `continuityReviewPanelView('error' / 'not_found', data, …)` 在
      `data !== null` 时以 ready 视图为基底，保留 task / run / runMissing /
      issues，只覆盖 text / detail / tone（warn）/ canReload；不得返回
      task=null、run=null、issues=[] 的空错误态。`data=null` 的初次读取失败
      仍保持完整错误 / 信息态。失败态对轮询动作恒为 idle，停止排下一次
      timer；不得用「保留 state 但 UI 清空」冒充保留数据。
D-145 Continuity review 默认由**作者显式请求**，不在候选生成后自动入队：
      POST 只接受 `{ requestId }`，作者、Work、Chapter、Candidate 全部来自
      会话与路径；provider / model 只取服务端配置，客户端不得覆盖。
      首次创建 201，同 requestId / 同 fingerprint 200，异 fingerprint 409；
      安全 404 不泄漏跨作者 / 跨章节存在性。API 只创建 generation task，
      不调用 Provider、不建 review run / issue；UI 按钮与浏览器 E2E 另卡完成。
```

---

## 9. 维护规则

每个阶段完成或冻结一项产品决策后更新本文：

1. 更新“最后已验收产品基线”；
2. 更新完成能力和当前下一步；
3. 只把真正冻结的决策写入决策日志；
4. 更新测试、迁移、表、触发器数量；
5. 不复制详细 API、Schema 或验收表；链接到详细文档；
6. 不把临时失败、聊天猜测或未提交实验写成既定事实。

复审者发现代码、CI 与本文不一致时，以代码和 CI 为准，并先修正本文。
