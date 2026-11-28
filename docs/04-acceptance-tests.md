# 04 验收测试（Acceptance Tests）

- 版本：v1.3（方案稿，退回修订中，待技术负责人第四次定向复审）
- 状态：**未获批准。**

本文定义可执行的验收用例，覆盖：创建作品→导出章节全流程、10 章连续性、七类一致性检查、服务重启/API 失败/重复任务/双 Worker/租约过期/事实回写/stale/隐私授权/会话安全等场景。用例编号供阶段验收引用。

---

## 0. 测试环境与前置

- 前置数据：管理员 1 名、作者 2 名（作者 A、作者 B）、一个已配置的 OpenAI 兼容模型供应商。
- **两类测试环境**：
  - **桩模型自动化测试**：用确定性桩模型（返回预设文本、可注入错误），CI 可重复运行，验证**流程/幂等/一致性框架/故障**，不依赖真实模型。
  - **真实模型质量测试**：用真实模型，人工执行，验证**生成质量与 10 章连续性**，记录成本、耗时、人工改写比例、关键事实符合率（见 §9）。
- 测试数据可重复构建（seed 脚本），测试可重复运行。

---

## 1. 全流程验收（创建作品 → 导出）

### AT-FLOW-1 完整创作闭环（v1.2 修正顺序：最终版本确定后再提取事实）

| 步骤 | 预期 |
| --- | --- |
| 管理员创建作者 A | 成功，初始密码一次性展示，不落库明文 |
| A 首登改密 | 强制改密（must_change_password 布尔）后进入"我的作品" |
| A 新建玄幻作品《测试·寒山》 | 题材仅 1 项；进入向导 |
| A 完成方向/世界/人物/境界体系/势力/物品 | 最小设定集满足（主角 + 境界 ≥3 层）；方向参数存 work_settings |
| A 生成卷纲 | 卷纲落库，可查看上下文来源 |
| A 生成十章阶段目标 | 每章 1—3 条目标 |
| A 生成第 1 章细纲 → 节拍 | 节拍字数预算偏差 ≤20% |
| A 生成第 1 章正文 | 2500—4000 字，进入**候选区** |
| A 采纳候选 → 转正式版本 | 版本号 = 1；候选 status=adopted |
| A 人工编辑 → 保存 | 产生 human 版本（version_no=2） |
| A 一致性检查 | 返回 7 类检查结果 |
| A 局部重写 → 应用 | 未选段落逐字节不变，产生 version_no=3 |
| A 确认正文为**最终版本** → 提取事实 | 候选事实 + 结构化影响落库（基于最终版本） |
| A 接受/拒绝事实 | 接受后回写人物/资源/设定状态 |
| A 导出 | 导出含正文+卷纲+设定附录 |

**失败判据**：任一步骤无法完成，或越权/半写/重复记录等硬性要求被破坏；事实提取发生在最终版本确定之前（顺序错误）即失败。

---

## 2. 数据隔离与权限测试

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-SEC-1 | 作者 B 直接请求作者 A 作品/章节/设定的接口 | `403`，不返回任何 A 数据 |
| AT-SEC-2 | 作者 B 通过"猜测 work_id"访问 A 的章节 | `403` 或 `404`（不可区分是否存在） |
| AT-SEC-3 | 作者请求管理员接口（建号/配置/用量） | `403` |
| AT-SEC-4 | 未登录访问任意业务接口 | `401` |
| AT-SEC-5 | 停用作者 A 后，A 的现有会话请求 | 立即 `403`（不等 token 过期） |
| AT-SEC-6 | 前端隐藏他人作品入口 | 服务端仍拦截（UI 隐藏仅体验） |

**失败判据**：任何一条返回他人数据或越权成功。

---

## 3. 隐私：正文临时查看授权测试（v1.2 强化，对应 F-PRV）

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-PRV-1 | **未授权**：管理员直接请求作者正文接口 | `403`，默认无正文读取权限 |
| AT-PRV-2 | **作者站内批准**：管理员发起授权 → 作者在站内批准 → 管理员查看 | 授权成功，查看成功，落审计（who/when/what/why） |
| AT-PRV-3 | **作者站内拒绝**：作者拒绝授权请求 | 拒绝留痕（审计），管理员查看仍 `403` |
| AT-PRV-4 | **待处理请求提示** | 作者有 pending 请求时，工作台显示"有 N 条请求待处理" |
| AT-PRV-5 | **管理员自批**（若负责人决策为 B） | 自批生效但**必须记录为负责人决策**；审计留痕 |
| AT-PRV-6 | **授权过期**：超过默认 1 小时再访问 | `403`，需重新发起授权 |
| AT-PRV-7 | **越范围读取**：授权章节 A，请求章节 B 正文 | `403`，范围外拒绝 |
| AT-PRV-8 | **审计不可缺失**：任意一次查看后查审计日志 | 必有一条完整记录（who/when/what/why），不可篡改 |
| AT-PRV-9 | **密码重置留审计**：管理员重置某账号密码 | append-only 审计记录，含操作者/目标/时间 |
| AT-PRV-10 | **账号停用留审计**：管理员停用账号 | 审计记录不可缺失 |
| AT-PRV-11 | **密码重置后访问**：被重置账号的旧会话 | 立即失效 `403`；重置事件在审计中可查 |

---

## 4. 候选区与版本可恢复性测试

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-CAND-1 | 生成两稿，均进候选区 | 两个 candidate 并存，status=pending |
| AT-CAND-2 | 采纳候选 A | 产生正式版本 version_no=1；候选 A status=adopted |
| AT-CAND-3 | 再采纳候选 B | 产生 version_no=2；候选 B adopted |
| AT-CAND-4 | 重复采纳候选 A | 幂等，返回已有 version_no=1，不新增版本 |
| AT-CAND-5 | 放弃候选 C | 候选 C status=discarded；不产生正式版本 |
| AT-CAND-6 | 采纳已放弃候选 | `409` 拒绝 |
| AT-CAND-7 | **两个并发请求同时采纳同一候选** | 只产生**一个**正式版本；`source_candidate_id` 唯一约束兜底 |
| AT-CAND-8 | **两个并发请求同时采纳不同候选** | 版本号不冲突（章节行锁串行化分配） |
| AT-VER-1 | 生成失败（模拟模型报错） | 无新候选、无新正式版本，旧版本完好 |
| AT-VER-2 | 人工编辑保存 | 产生 human 版本，父版本可追溯 |
| AT-VER-3 | 局部重写未选段落 | 未选段落逐字节一致 |
| AT-VER-4 | 恢复历史版本 | 恢复写新版本，历史版本只增不减 |
| AT-VER-5 | 任意两版本 diff | 差异正确高亮 |

**失败判据**：任何旧版本被覆盖或丢失；重复/并发采纳产生重复正式版本。

---

## 5. 七类一致性检查测试

> 每类均需**至少 1 条可真实触发的规则**（桩模型注入矛盾数据 + 结构化事实库构造）。

| 编号 | 类别 | 构造的矛盾 | 预期问题证据 |
| --- | --- | --- | --- |
| AT-CHK-1 | 境界 | 人物境界从"筑基"跳"金丹"，无突破事件 | 命中"境界跳跃"，含原文引用+建议位置 |
| AT-CHK-2 | 战力 | 金丹被炼气击败且无解释 | 命中"战力倒挂" |
| AT-CHK-3 | 资源 | 灵石余额 100，花费 500 无补充 | 命中"资源透支" |
| AT-CHK-4 | 物品 | 法宝乙使用但无转手事件 | 命中"物品归属矛盾" |
| AT-CHK-5 | 认知 | 人物甲知道 fact F 但 knowledge_marks 中 known=false | 命中"认知越界" |
| AT-CHK-6 | 时间线 | 因果边"果早于因" | 命中"时序矛盾" |
| AT-CHK-7 | 伏笔 | 伏笔 planted 后到 planned_resolve_chapter 仍未 resolved | 命中"伏笔未回收" |

**证据格式断言**：每条 issue 必须含 `rule_key/category/severity/evidence_quote/evidence_locator/suggestion`（见 `03` §5.3），缺一即失败。

### 5.1 伏笔专项（v1.2 新增，回应审查第 4 条）

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-FORE-1 | 伏笔被 `reinforced`（强化） | **不视为已回收**，status 仍 unresolved |
| AT-FORE-2 | 伏笔被 `resolved` | 视为已回收，status=resolved |
| AT-FORE-3 | 伏笔被**带理由** `abandoned` | 视为结束，status=abandoned；无理由的 abandoned 无效 |
| AT-FORE-4 | **章节插入/重排后**，伏笔 `planned_resolve_chapter_id` 指向的章节 | 仍正确指向原章节（稳定 ID，不随章号变化） |

---

## 6. 10 章连续性测试

### AT-CONT-1 连续生成 10 章（真实模型）

- 步骤：按 AT-FLOW-1 闭环连续完成第 1—10 章（每章至少 1 个 human 版本 + 1 次检查 + 1 次事实确认）。
- 预期：10 章全部 `finalized`；卷纲/阶段目标/细纲/节拍/正文/版本/检查报告/事实链完整。
- 记录指标：见 §10（成本、耗时、人工改写比例、关键事实符合率）。

### AT-CONT-2 跨章实体状态一致

- 步骤：检查 10 章中某人物境界、某资源余额、某物品持有人，按故事顺序回放事件流水。
- 预期：流水回放结果与各章正文陈述一致，无跳变。

### AT-CONT-3 设定变更不污染已生成章节

- 步骤：在第 6 章定稿后修改境界体系，再回看第 6 章。
- 预期：第 6 章历史版本内容不变；"当时设定版本"快照仍可回放。

---

## 7. 故障与持久化测试

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-R1 | 服务重启 | 重启后作品/章节/版本/候选/设定/任务状态全量无损 |
| AT-R2 | 生成中 Worker 崩溃 | 任务状态可恢复（failed 或可重试），无半写章节 |
| AT-F1 | 模型 API 超时/502 | 任务 `failed`，错误记录可查，旧章节不受影响 |
| AT-F2 | 模型返回 <1200 字 | 不写候选表，任务 `failed`，可重试 |
| AT-C2 | 重复点击"生成"（同 request_id） | 仅 1 个 task，仅 0/1 个候选（幂等） |
| AT-C3 | 正文写入与状态更新的原子性 | 模拟写入中途失败 → 无半写态 |
| AT-C4 | 并发编辑同章节 | 一方 `409`，另一方成功，版本号不冲突 |

### 7.1 任务队列与幂等专项（v1.2 修正，回应审查第 1 条）

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-Q1 | **同 request_id 并发提交**（同一作品两个请求同 request_id 同时到达） | 仅产生 1 个 task（`UNIQUE(work_id, request_id)` 阻止并发重复提交） |
| AT-Q2 | **同 request_id、不同 input_hash** | 返回 `409 TASK_REQUEST_CONFLICT`（request_id 被用于不同内容，不覆盖、不新建） |
| AT-Q3 | **不同 request_id、相同 input_hash**（用户明确再次生成） | **允许**创建新任务（input_hash 无唯一约束） |
| AT-Q4 | **任务完成后再生成**（同用户、新 request_id、同输入） | 允许创建新任务，产生新候选，不影响旧版本 |
| AT-Q5 | **Worker 自动重试**（租约过期/崩溃后重抢） | **同一 task**，`attempt_count + 1`，不新建 task |
| AT-Q6 | **双 Worker 抢同一任务** | 仅 1 个 Worker 拿到锁（SKIP LOCKED），不重复执行 |
| AT-Q7 | **租约过期** | 超 lease 的任务可被重新执行，不永久卡死 |
| AT-Q8 | **attempt 超限** | 达上限（默认 3）后标 `failed` |
| AT-Q9 | **用户取消** | `cancel_requested_at` 生效，Worker 停止后续动作 |
| AT-Q10 | **request_id 为空** | 服务端拒绝（`422`） |

---

## 8. 事实提取与状态回写测试（v1.2 强化）

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-FACT-1 | 最终版本确定后提取事实 | 产出候选事实 + 结构化影响（fact_effects），含来源版本与原文证据 |
| AT-FACT-2 | 接受事实 → 回写 | 事实版本/人物状态/资源状态/设定版本同事务提交，无半写 |
| AT-FACT-3 | 正文定稿但回写失败 | 整体回滚，事实保持 candidate，无半写状态 |
| AT-FACT-4 | 重复回写同一事实版本 | 幂等，不重复追加流水 |
| AT-FACT-5 | 回写回滚 | 模拟资源流水写入失败 → 人物状态等一并回滚，库中无残留 |
| AT-FACT-6 | 拒绝事实 | 事实 status=rejected，不回写状态 |
| AT-FACT-7 | 待确认事实不阻塞下一章 | 有 pending 事实时仍可生成下一章，仅顶部提示 |
| AT-FACT-8 | **正文修改导致事实失效** | 新版本取代旧版本 → 旧版本派生的 accepted 事实自动标记 stale |
| AT-FACT-9 | **重新提取 → 确认 → 恢复** | stale 事实经重新提取（新候选）→ 确认后恢复 accepted |
| AT-FACT-10 | **过期事实不进上下文** | 生成下一章时，stale/rejected/candidate 事实**不得**出现在上下文中；仅 accepted 且未 stale 的事实被检索 |
| AT-FACT-11 | **knowledge_marks 指向存在的事实版本** | fact_version 为外键，指向不存在的版本时写入失败 |
| AT-FACT-12 | **删除旧事实影响（冲正）** | 事实 stale 后，其 `applied` 的 fact_effect_applications 自动冲正：资源追加反向流水、物品追加反向事件、人物属性恢复 old_value；application 标记 reversed |
| AT-FACT-13 | **修改资源变化 / 修改人物境界** | 作者修正 fact_effect 的 old/new/delta 后重应用，产生新流水/新快照，不复用已冲正历史 |
| AT-FACT-14 | **两个事实同时修改同一资源** | 先到者应用；后到者 old_value 校验失败 → `409 FACT_STATE_CONFLICT`，不写流水不写 application |
| AT-FACT-15 | **物品转手失效** | 物品转手事实 stale 后冲正，持有人恢复；重新确认后按新 effect 重应用 |
| AT-FACT-16 | **存在 stale 事实时禁止生成下一章** | 返回 `FACT_PENDING_CORRECTION`，处理完（冲正/重确认）后才能继续 |

---

## 9. 上下文与成本可追溯测试

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-CTX-1 | 查看某章生成时用了哪些设定/历史章节/摘要 | 返回上下文来源清单，与生成时一致 |
| AT-CTX-2 | 管理员查看 Token 用量 | 可按作者/时间聚合，与账单误差 ≤10% |
| AT-CTX-3 | API Key 保密 | 前端不可见、Git 无提交、日志无明文、**管理页面无输入/保存入口** |
| AT-CTX-4 | 每日预算硬上限 | 触发上限后任务被拒绝/中止，不静默继续 |
| AT-CTX-5 | 单任务 Token 硬上限 | 单任务预估超限直接拒绝 |

---

## 10. 真实模型 10 章质量测试

> 与桩模型自动化测试分开：此测试**必须用真实模型**，人工执行，产出**质量报告**而非简单通过/失败。

| 指标 | 口径 |
| --- | --- |
| 总成本 | 10 章累计 Token 费用（按模型单价估算） |
| 总耗时 | 10 章生成 + 人工修改的总人时 |
| 单章平均生成耗时 | 每章生成任务 wall time |
| 人工改写比例 | 每章 human 版本相对 AI 初稿的字符差异率 |
| 关键事实符合率 | 随机抽 N 个关键事实（境界/资源/物品/伏笔），人工核对正文陈述一致的比例 |
| 一致性检查误报/漏报 | 人工复核 7 类检查的命中质量 |

**通过线**（建议值，最终由技术负责人定）：关键事实符合率 ≥ 90%；人工改写比例不高于预设阈值；7 类检查无系统性漏报。

---

## 11. 导出测试

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-EXP-1 | 导出 Markdown | 正文 + 卷纲 + 设定附录完整，编码 UTF-8 |
| AT-EXP-2 | 导出纯文本 | 同上，无 Markdown 标记 |
| AT-EXP-3 | 导出 Word（若许可证确认，P1） | 可打开，章节分页正确 |

---

## 12. 认证与会话安全测试（v1.2 强化，回应审查第 8/10 条）

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-AUTH-1 | 账号数上限（含停用）**真实 PostgreSQL 并发创建** | 两个事务并发创建，`pg_advisory_xact_lock` 串行化，总数不突破 10 |
| AT-AUTH-2 | 停用账号会话立即失效 | 逐请求校验，立即 `403` |
| AT-AUTH-3 | 首登强制改密 | 未改密前除改密/退出外的接口一律 `403 PASSWORD_CHANGE_REQUIRED`（前端页面跳转在管理后台阶段实现） |
| AT-AUTH-4 | 登录失败限流 | 第 6 次返回 `429 RATE_LIMITED`；并发 20 次错误登录时最多 5 次进入完整校验 |
| AT-AUTH-5 | **初始密码一次性展示** | 创建后仅展示一次；刷新后不可回看，只能重置；不落日志、不落库明文 |
| AT-AUTH-6 | **argon2id 哈希** | 库中密码字段为 argon2id 哈希，无明文/可逆密文 |
| AT-AUTH-7 | **管理员重置密码** | 重置后旧密码失效，新密码一次性展示，被重置账号会话立即失效 |
| AT-AUTH-8 | **会话轮换** | 登录成功/改密后会话 ID 更换，旧会话失效（防会话固定） |
| AT-AUTH-9 | **绝对有效期** | 超过绝对有效期（默认 12 小时，可经 `AUTH_SESSION_ABSOLUTE_HOURS` 调整）的会话失效 |
| AT-AUTH-10 | **空闲有效期** | 超过空闲有效期（默认 30 分钟）的会话失效；活动后顺延 |
| AT-AUTH-11 | **多设备上限** | 单账号第 6 个会话建立时，最旧会话被踢出（上限 ≤5） |
| AT-AUTH-12 | **Secure Cookie** | 生产环境会话 Cookie 带 Secure 标记 |
| AT-AUTH-13 | **CSRF / Origin 防护** | 修改数据接口：无 Origin 或跨站 Origin → `403` |
| AT-AUTH-14 | **密码策略** | 长度 ≥12 字符即通过（不强制大小写/数字）；<12 字符、与当前密码相同、纯空白 → 拒绝 |
| AT-AUTH-15 | **管理员授权** | 作者 / 已停用管理员 / 不存在的 actor 调用管理员操作 → `403`，且业务数据不变 |
| AT-AUTH-16 | **审计原子性** | 审计写入失败时业务修改回滚（不出现"改了但没审计"） |
| AT-AUTH-17 | **限流抗伪造来源** | 伪造 `X-Forwarded-For` 不影响限流计数；仅信任 Caddy 覆盖的 `X-Real-IP` |
| AT-AUTH-18 | **最后管理员保护** | 停用唯一的 active admin 返回 `403 LAST_ADMIN_PROTECTED`；两个管理员并发互相停用后恰好保留 1 个 active admin |
| AT-AUTH-19 | **管理员治理事务** | 授权在事务内取固定 advisory lock 后重读 actor；首登未改密的管理员执行管理操作被拒，且无业务修改与审计 |
| AT-ADM-1 | **账号列表** | 字段仅 id/email/role/status/mustChangePassword/createdAt/updatedAt；无 passwordHash / 令牌 / 审计详情 |
| AT-ADM-2 | **创建作者** | role 固定 author；未提供口令时服务器生成 ≥20 字符并只返回一次；显式提供时不回显；重复邮箱 `409 EMAIL_TAKEN` |
| AT-ADM-3 | **账号上限** | 总数 ≤10（含 disabled）；并发创建不突破；超限 `409 USER_LIMIT_REACHED`；无删除接口 |
| AT-ADM-4 | **重置密码 / 停用启用** | 重置后旧会话立即失效且必须改密；停用立即失效、启用后可登录；最后管理员保护仍生效 |
| AT-ADM-5 | **管理接口授权** | actor 取自会话；作者 / 停用管理员 / 首登未改密管理员一律 403；写接口校验 Origin |
| AT-UI-1 | **会话失效统一处理** | 管理接口返回 `UNAUTHENTICATED` / `ACCOUNT_DISABLED` / `PASSWORD_CHANGE_REQUIRED` 时页面**立即跳转**（`/login`、`/login?reason=disabled`、`/change-password`），不是只显示错误文本；并发失败只跳一次 |
| AT-UI-2 | **会话自动退出** | 依据 `idleExpiresAt` / `absoluteExpiresAt`（较早者）设置自动退出计时器，到期跳 `/login?reason=expired` |
| AT-UI-3 | **重新可见重校验** | `visibilitychange` / 窗口重新获得焦点时重新调用 `/api/auth/me`；清除 Cookie 后下一次交互即回登录页 |
| AT-UI-4 | **弹窗模态隔离** | 弹窗打开时背景为 `inert`；Tab / Shift+Tab 只在弹窗内循环；关闭后焦点回到触发按钮；一次性口令弹窗不可用 Escape / 遮罩 / 关闭按钮关闭 |
| AT-UI-5 | **手机宽度可用** | 390×844 下登录可提交、表格在 `.table-wrap` 内横向滚动且不撑破 body、一次性口令弹窗完整显示且按钮可点、触控目标 ≥40px |
| AT-UI-6 | **失败产物无明文口令** | 关闭 trace / 截图 / 视频自动产物；上传 artifact 前扫描并删除含明文口令的失败产物 |
| AT-UI-7 | **活跃会话续期** | 管理页的列表加载 / 创建作者 / 重置密码 / 停用启用成功后重新读取会话并用**新的** `idleExpiresAt`/`absoluteExpiresAt` 重置自动退出计时器；到期时间未变化时不重置（不产生重复计时器）；不刷新会话时到期仍跳 `/login?reason=expired`；**不修改服务端任何有效期配置** |
| AT-UI-8 | **改密页会话错误** | `ACCOUNT_DISABLED` → `/login?reason=disabled`；`UNAUTHENTICATED` → `/login`；`PASSWORD_CHANGE_REQUIRED` → 保持改密页并给出提示 |
| AT-UI-9 | **口令清单写入失败必须中止** | 口令清单写入失败时 E2E 直接失败（不得静默 catch）；清单文件既不入仓库也不进镜像上下文 |
| AT-WORK-1 | **作品列表隔离** | `GET /api/works` 只返回当前会话作者的作品，按更新时间倒序；不返回其他作者数据 |
| AT-WORK-2 | **创建作品** | 仅 active、已改密的作者可创建；`authorId`/`role` 只从会话取，客户端提交被拒绝；章数 1—100、字数 1200—10000；题材必须来自**启用中**的规则包 |
| AT-WORK-3 | **标题唯一** | 同一作者下重复标题返回 `409 WORK_TITLE_TAKEN`；不同作者可以有同名作品 |
| AT-WORK-4 | **跨作者访问** | 作者 B 通过 id 访问作者 A 的作品（读或改）一律 404，不泄露作品是否存在 |
| AT-WORK-5 | **审计原子性** | 创建与更新与 `work.created`/`work.updated` 同事务；审计写失败则作品回滚；detail 不含简介与正文 |
| AT-WORK-6 | **不可越权修改** | 更新不允许改 `authorId` 与 `genreRulePackage`；管理员不能通过作品接口读取或修改作者作品 |
| AT-WORK-6b | **PATCH 不可变字段** | `authorId`/`author_id`/`role`/`id`/`genreRulePackage`/`genre_rule_package`/`createdAt`/`created_at`/`updatedAt`/`updated_at` 出现在 PATCH 请求体里一律 `400 VALIDATION_FAILED`，**不静默忽略**；作品不被改动；POST 仍允许 `genreRulePackage` |
| AT-WORK-6c | **E2E 动态口令入清单** | 运行期生成/拼接的口令（作者初始口令、改密后口令、共享管理员口令）在使用前记入口令清单；失败产物扫描能识别并删除含这些口令的文件；共享管理员口令文件在扫描后被删除 |
| AT-WORK-7 | **工作台页面** | `/workspace` 展示账号信息、创建表单与作品列表卡片；题材固定显示「玄幻升级」；不显示管理员入口 |
| AT-WORK-8 | **作品详情页** | `/works/:id` 只显示基础信息与设定占位；明确提示人物/境界/卷纲/章节后续开放；无伪造编辑器或生成入口 |
| AT-SET-1 | **设定访问权限** | 仅 active、已改密的作者可访问设定；管理员 403；作者 B 访问作者 A 的设定 404 |
| AT-SET-2 | **schema 校验** | 作品方向与实体属性按 xuanhuan field_schema 校验：未知字段 / 缺失必填 / 类型错 / 越界一律 400 |
| AT-SET-3 | **实体版本快照** | 创建实体写第一版快照；编辑追加新版本且旧版本保留 |
| AT-SET-4 | **实体命名唯一** | 同作品同类型重名 `409 ENTITY_NAME_TAKEN`；不同作品允许同名；软删除后同名可重建 |
| AT-SET-5 | **排序约束** | 排序只接受完整、无重复、全部属于当前作品的集合；越界一律 400 |
| AT-SET-6 | **软删除与引用保护** | 被同作品内其它实体引用时删除返回 `409 ENTITY_IN_USE` 且不删除；软删除后不再出现在默认列表 |
| AT-SET-7 | **审计原子性** | 设定更新与实体的创建/更新/删除/排序均与审计同事务；审计失败则业务回滚；detail 不含完整设定值 |
| AT-SET-8 | **审计不记录正文** | 审计 detail 只含 workId / entityId / entityType / 字段名，不含设定值或小说正文 |

---

## 13. 备份恢复测试

| 编号 | 用例 | 预期 |
| --- | --- | --- |
| AT-BK-1 | 备份后恢复 | `pg_restore` 到新库，works/chapter_versions/generation_tasks 行数一致，抽样正文逐字节一致 |
| AT-BK-2 | 恢复演练记录 | 演练结果落库可查 |

---

## 14. 设定模块验收（M2-B2 / M2-B3-A / M2-B3-B1 / M2-B3-B2：境界 / 势力 / 人物 / 物品 / 功法 / 物品流水）

M2-B2 交付范围：`realm_level`（境界体系）、`faction`（势力）、`character`（人物）；
M2-B3-A 在此基础上新增 `item`（物品）与 `technique`（功法），规则包升级到 **xuanhuan@4.0.0**；
M2-B3-B1 新增 `item_events` 流水（追加 / 冲正 / 回放，**不改规则包**）；
M2-B3-B2 交付物品持有人 / 事件时间线 UI 与对应 E2E（`AT-SET-21/22`）。
五类实体共用 `entities / entity_attributes / entity_versions` 通用骨架，五类都有
**契约、接口、设定中心 UI 与 E2E**。

**交付状态**：B3-B1 后端交付事件流水、派生持有人与删除保护（`AT-SET-16..20`）；
B3-B2 交付 item 卡片入口、时间线（分页 / 冲正关系）、追加表单（按状态只开放合法操作）、
冲正二次确认、错误映射与移动端布局（`AT-SET-21/22`）。
**未交付**且不得标记完成：
地点、关系图、资源流水（M2-B4）、时间线、伏笔；
`AT-CHK-4`（物品归属矛盾）依赖章节正文与场景节拍（M2-D / M2-E），仍未交付；
`F-WRK-15`（人物「当前知道/不知道」信息清单）仍由 M6 事实版本系统交付
（依赖 `fact_id` + 事实版本），`character.secretKnownBy` 只表示**设定层「谁知道这个秘密」**，
不构成事实级认知模型。

| 用例 | 覆盖内容 | 自动化位置 |
| --- | --- | --- |
| AT-SET-1 | 规则包 v3：三类字段组、`schemaRef` 恒等、enum 选项来自规则包 | `packages/works/test/entities-multitype.test.ts` |
| AT-SET-2 | v2 → v3 升级：只迁 `2.0.0`、`1.0.0` 行数内容不变、作者可见数据逐字段一致、跨版本同键重复不冲突 | `packages/works/test/migration-v3-upgrade.test.ts` |
| AT-SET-3 | 字段契约坏数据（options 空/重复、refType 缺失/未声明、maxItems 非正整数）→ `INVALID_RULE_PACKAGE` | `packages/works/test/schema-contract.test.ts` |
| AT-SET-4 | 引用写校验：存在、未删除、同作品、类型一致、禁自引用、重复 400；同一 UUID 落在两个 `refType` 不同字段必须整体 400 | `entities-multitype.test.ts`、`entities-reference-typing.test.ts` |
| AT-SET-5 | 删除保护：只扫当前契约的引用字段、只计存活引用者、`409 ENTITY_IN_USE` 附安全摘要（≤20 条、仅 id/类型/名称） | `entities-multitype.test.ts`、`apps/web/test/settings-api.test.ts` |
| AT-SET-6 | 多类型 CRUD、每类型独立 `1..N` 排序、reorder 完整集合、`entityType` 出现即必须是字符串 | `packages/works/test/*`、`apps/web/test/settings-api.test.ts` |
| AT-SET-7 | 设定中心 DTO：`entityGroups` 按组级 `order`、组内按 `order_index`、`realms` 已移除 | `apps/web/test/settings-api.test.ts` |
| AT-SET-8 | UI：四分区（方向/境界/势力/人物，顺序来自 `entityGroups.order`）、schema 驱动控件（enum → select、entityRef → 单选、entityRefs → 有序多选）、无候选空态、禁止自引用 | `apps/web/e2e/settings-flow.spec.ts` 用例 10–13、18–20 |
| AT-SET-9 | UI 删除保护：`409` 展示引用总数与引用者「类型 · 名称」、解除引用后可删 | `apps/web/e2e/settings-flow.spec.ts` 用例 14–16 |
| AT-SET-10 | 三类实体排序互不影响；候选不含他人作品数据；移动端 390×844 不撑破视口 | `apps/web/e2e/settings-flow.spec.ts` 用例 17、19、20 |
| AT-SET-11 | 规则包 v4：五类字段组、`schemaRef` 恒等；`item` 字段恰为 category/quality/acquisition/description（**无 holder**） | `packages/works/test/entities-multitype.test.ts` |
| AT-SET-12 | v3 → v4 升级：只迁 `3.0.0`；`1.0.0`/`2.0.0` 行内容逐列不变；三代同键重复不冲突；升级前后 `getSettingsCenter` 语义相等；迁移幂等 | `packages/works/test/migration-v4-upgrade.test.ts` |
| AT-SET-13 | item / technique 契约：enum 必填与取值、`holder` 作为未知字段 400、`technique.realmRequirement` 的存在/未删除/同作品/类型一致/禁自引用 | `entities-item-technique.test.ts`、`apps/web/test/settings-api.test.ts` |
| AT-SET-14 | 删除保护（B3-A 口径）：删除被功法引用的境界 `409` + 引用摘要（含功法名称），解引用后可删；删除物品永远允许 | 同上 |
| AT-SET-15 | UI：物品 / 功法分区自动出现（顺序 4、5）、两个 enum 只有规则包选项、页面无「持有人」控件、删除被引用境界展示「功法 · X」、五分区排序互不影响、移动端不撑破视口 | `apps/web/e2e/settings-flow.spec.ts` 用例 9、10、21–23 |
| AT-SET-16 | `item_events` 迁移：应用到已有 v4 数据的库后既有表**逐字节不变**、规则包仍 4.0.0（无 v5）；CHECK（类型/形态/序号/幂等键/备注）、三个唯一索引、append-only 触发器（直接 SQL 的 UPDATE/DELETE 也失败） | `packages/works/test/migration-item-events.test.ts` |
| AT-SET-17 | 状态机与回放：四类事件的合法/非法转移；冲正行与目标行同时剔除；冲正 obtained/transferred/consumed/lost 均回到冲正前状态；冲正非最新 / 冲正冲正行 / 二次冲正均 409 | `packages/works/test/item-events.test.ts` |
| AT-SET-18 | 事件接口：`fromHolder` 400、幂等（同键同内容 200+deduplicated、同键异内容 409）、`afterSeq` 分页、软删物品 409 `ITEM_EVENTS_CLOSED` 但历史可读、他人作品 404、管理员 403、畸形 UUID 400 | `apps/web/test/item-events-api.test.ts` |
| AT-SET-19 | 事件并发：10 并发转手 seq 连续唯一；同一幂等键并发只 1 行；并发冲正只 1 条冲正行；追加与物品软删并发不产生"已删物品上的事件"；转手与删除该人并发二者只成功一个；物品事件写与实体写受**同一把**作品级锁约束 | `packages/works/test/item-events-concurrency.test.ts` |
| AT-SET-20 | 删除人物：仍是存活物品的当前持有人 → 409 并列出物品；已被转走的历史持有人不阻止删除；事件 DTO 只含 id/name/deleted | `packages/works/test/item-events.test.ts`、`apps/web/test/item-events-api.test.ts` |
| AT-SET-21 | 时间线 UI 规则（单测）：四种状态 → 合法操作集合；冲正按钮只在「最新 + 未冲正 + 非冲正行」；冲正行显示「冲正 #N」、目标行置灰；空状态区分「从未登记」与安全异常；备注 ≤500；幂等键复用 / 更换 / 成功清空；五个事件错误码中文映射且 `CONCURRENT_MODIFICATION` 不跳登录 | `apps/web/test/item-events-ui.test.ts` |
| AT-SET-22 | 时间线 UI（E2E）：item 卡片入口（其它实体没有）、首次打开同时请求 state/events（`limit=50`）、登记获得 → 转手（当前持有人不在候选）→ 消耗 → 冲正（目标行「已冲正」、冲正行不可再冲正）、备注与幂等键不写 URL/storage、删除当前持有人 409 并列出物品、转走后可删（历史显示「已删除角色」）、另一作者 404 / 管理员 403、软删物品后只读、390×844 按钮 ≥40px 且不撑破视口、截图无口令/邮箱/Cookie/令牌 | `apps/web/e2e/item-events-flow.spec.ts` |

**事件时间线与 APIs 的对应关系（B3-B2）**

| 面板区域 | 行为                                                                                                     | 接口                                |
| -------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 状态摘要 | 打开面板时读取；显示状态 / 当前持有人 / 事件总数 / 有效事件数 / 最后 seq                                  | `GET /api/works/:id/items/:itemId/state` |
| 时间线   | 首屏 `limit=50`，按 `seq` 升序；「加载更多」用 `afterSeq` 续读；持有人只渲染 `{id,name,deleted}`          | `GET /api/works/:id/items/:itemId/events` |
| 追加事件 | 按当前状态只提交合法 `eventType`；`toHolder` 仅获得/转手必填；`fromHolder` 永远不由客户端提交             | `POST /api/works/:id/items/:itemId/events` |
| 冲正     | 只对最新、未冲正、非冲正行开放；二次确认后提交可选备注                                                    | `POST /api/works/:id/items/:itemId/events/:eventId/reversal` |
| 删除保护 | 删除当前持有人时展示 `references` 摘要（「物品 · 名称」），不提供强制级联                                 | `DELETE /api/works/:id/entities/:entityId` |

---

## 15. 追踪矩阵（P0 功能 → 用例，v1.3 按实际 ID 更新）

| P0 功能 | 覆盖用例 |
| --- | --- |
| F-AUTH-01 | AT-AUTH-5（初始密码一次性展示）、AT-FLOW-1 |
| F-AUTH-02 | AT-AUTH-3（首登强制改密） |
| F-AUTH-03 | AT-AUTH-7（管理员重置密码）、AT-AUTH-2（停用生效） |
| F-AUTH-04 | AT-AUTH-1（真实 PG 并发创建不突破上限） |
| F-AUTH-05 | AT-AUTH-6（argon2id） |
| F-AUTH-06 | AT-AUTH-8/9/10/11/12（轮换/有效期/多设备/Secure） |
| F-AUTH-11 | AT-AUTH-13（CSRF/Origin） |
| F-WRK-01 | AT-FLOW-1（新建作品） |
| F-WRK-02 | AT-FLOW-1（方向参数存 work_settings） |
| F-WRK-03 | AT-FLOW-1（世界观设定） |
| F-WRK-04 | AT-SET-4/5/8（人物设定，M2-B2 已交付部分）、AT-FLOW-1 |
| F-WRK-05 | AT-SET-4/8（势力设定，M2-B2 已交付部分）、AT-FLOW-1 |
| F-WRK-06 | AT-SET-1/2/6/10（境界体系）、AT-FLOW-1、AT-CONT-3 |
| F-WRK-07 | AT-SET-13/14/15/16/17/19/20/22（**完成**：持有人由事件流回放派生、item 卡片时间线入口、删除当前持有人 409；**AT-CHK-4 待章节**）、AT-FLOW-1 |
| F-WRK-08 | AT-CHK-3（资源）、AT-FACT-2 —— **暂停**（个人可用版优先，A1 工作流内核先行；不删除） |
| F-WRK-09 | AT-SET-11/13/15（**已完成**）、AT-FLOW-1（功法） |
| F-WRK-11 | AT-SET-16/17/18/19/21/22（**完成**：追加 / 冲正 / 回放 / 序号 / append-only + 时间线 UI 与 E2E；**AT-CHK-4 待章节**） |
| F-WRK-15 | AT-CHK-5（认知）——**仍待 M6 事实版本系统交付，M2-B2 未交付** |
| F-WRK-16 | AT-FORE-1/2/3/4（伏笔） |
| F-WRK-17 | AT-CHK-6（时间线） |
| F-OL-01 | AT-FLOW-1（卷纲） |
| F-OL-02 | AT-FLOW-1（阶段目标） |
| F-OL-03 | AT-FLOW-1（细纲） |
| F-OL-04 | AT-FLOW-1（节拍） |
| F-OL-06 | AT-FLOW-1（状态流转） |
| F-DRAFT-01 | AT-FLOW-1（生成正文）、AT-F1/F2 |
| F-DRAFT-02 | AT-VER-1~5（版本不覆盖） |
| F-DRAFT-03 | AT-CAND-1~8（候选区与并发采纳） |
| F-DRAFT-04 | AT-C2、AT-Q1（幂等） |
| F-DRAFT-05 | AT-VER-2（人工编辑） |
| F-DRAFT-06 | AT-VER-3（局部重写） |
| F-DRAFT-08 | AT-VER-4（版本恢复） |
| F-DRAFT-10 | AT-Q4（任务完成后再生成） |
| F-REV-01 | AT-CHK-1~7 |
| F-REV-02 | AT-CHK-* 证据格式断言 |
| F-REV-03 | AT-CHK-*（问题定位） |
| F-REV-06 | AT-CHK-*（规则包驱动） |
| F-CTX-01 | AT-R1/R2、AT-Q1~10 |
| F-CTX-02 | AT-CTX-1 |
| F-CTX-03 | AT-CTX-2 |
| F-CTX-04 | AT-Q9（取消）、AT-Q3/Q4（再次生成）、AT-Q5（Worker 重试） |
| F-FACT-01 | AT-FACT-1 |
| F-FACT-02 | AT-FACT-2/6 |
| F-FACT-03 | AT-FACT-3/4/5（原子/幂等/回滚） |
| F-FACT-04 | AT-FACT-8/9、AT-FACT-12/13/15（stale 冲正/重应用/物品转手失效） |
| F-FACT-05 | AT-FACT-10（过期事实不进上下文）、AT-FACT-11 |
| F-FACT-06 | AT-FACT-14（并发冲突 409） |
| F-FACT-07 | AT-FACT-16（stale 阻塞下一章） |
| F-EXP-01 | AT-EXP-1/2 |
| F-ADM-01 | AT-AUTH-1/7 |
| F-ADM-02 | AT-CTX-3/4/5 |
| F-ADM-03 | AT-CTX-2 |
| F-PRV-01 | AT-PRV-1/2/6/7/8 |
| F-PRV-02 | AT-PRV-5（管理员自批，若决策为 B） |
| F-PRV-03 | AT-PRV-3/4（站内拒绝/待处理提示） |
| F-PRV-04 | AT-PRV-9/10/11（密码重置/停用/重置后访问审计） |

---

## 16. 验收通过口径（呼应 `00` §8）

- P0 用例 100% 通过，P1 ≥90%（桩模型自动化部分）。
- 存在 1 部作品完成 10 章（AT-CONT-1，真实模型），且质量指标达标（§10）。
- 故障无半写、无重复：AT-R1/AT-F1/AT-F2/AT-C2/AT-C3/AT-Q1/AT-Q6/AT-FACT-3/AT-FACT-5/AT-CAND-7 全绿。
- 一致性：AT-CHK-1~7 全绿（7 类检查均可触发且证据完整）。
- 事实闭环：AT-FACT-8/9/10/12/14/16 全绿（stale 冲正/上下文过滤/并发冲突/阻塞）。
- 隐私：AT-PRV-1/2/6/7/8/9 全绿。
- 备份恢复：AT-BK-1 全绿。
- 许可证检查通过（见 `05` §6）。

> 说明：上述用例由实现方在阶段二落地为自动化测试（桩模型优先）；本轮仅定义用例，**不视为已通过**。

---

## 17. 工作流内核验收（A1-1）

> 对应 `docs/07-master-roadmap.md` A1-1、`docs/08-workflow-and-agents.md`。
> A1-1 **不交付** Planner/Writer、生成 API/UI、章节候选/版本；这些属于 A1-2/A1-3。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-1 | Provider 接口与 MockProvider | Mock 不联网、输出确定、深拷贝隔离；同一输入两次结果相等 | `test/mock-provider.test.ts` |
| AT-WF-2 | 非法 JSON 被 Schema 拒绝 | 缺字段/类型错/未声明字段/超长/非法枚举均被拒绝；错误只带路径与原因 | `test/json-schema.test.ts`、`test/agent.test.ts` |
| AT-WF-3 | API Key / prompt 不出现在错误与日志 | Provider 错误只含固定文案与状态码；`llm_call_logs` 无 prompt/正文列；任务错误只存安全文案 | `test/openai-provider.test.ts`、`test/worker.test.ts`、`test/queue.test.ts` |
| AT-WF-4 | 两个 Worker 并发领取同一任务 | 只有一个成功；`attempt_count` 只 +1 | `test/queue.test.ts`、`test/worker.test.ts` |
| AT-WF-5 | 租约过期可恢复 | 过期后 sweep 重新排队；新 Worker 可完成；旧 Worker 写入全部 0 行 | `test/queue.test.ts`、`test/worker.test.ts` |
| AT-WF-6 | heartbeat 延长租约 | `lease_until` 明显后移；执行期间可观察到心跳更新 | `test/queue.test.ts`、`test/worker.test.ts` |
| AT-WF-7 | attempt_count / max_attempts | 未用尽回到 queued；用尽转 failed；不可重试一次即 failed | `test/queue.test.ts`、`test/worker.test.ts` |
| AT-WF-8 | cancel_requested_at 阻止后续步骤，且优先于完成/失败 | 步骤之间检测到取消即停止；queued 取消后不再被领取；processing 中取消后即使步骤成功或抛可重试错误也进入 cancelled，不 requeue、不写 succeeded，且清空锁/租约/错误字段 | `test/kernel.test.ts`、`test/worker.test.ts`、`test/queue.test.ts` |
| AT-WF-9 | 同 work_id + request_id 只创建一个任务（request_id + input_hash） | 同键同指纹（对象 key 顺序不同）返回既有任务；chapterId/taskType/inputSnapshot/provider/model/maxAttempts 任一变化 → `TASK_REQUEST_CONFLICT`；并发同键异内容只有一行 + 一个冲突；`input_hash` 为 64 位摘要，不含正文/prompt | `test/queue.test.ts`、`test/request-hash.test.ts` |
| AT-WF-10 | 非法状态迁移被拒绝 | queued→succeeded 被数据库拒绝；终态不可再修改 | `test/queue.test.ts` |
| AT-WF-11 | chapters 数据隔离 | `UNIQUE(work_id, chapter_no)`；不同作品可同章号；跨作品章节不能建任务 | `test/queue.test.ts` |
| AT-WF-12 | 既有测试不减少 | 既有 390 个测试全绿；A1-1 系列（含 REV-01）新增 118 个 | 全量 `pnpm test` |

**未交付（不得标记完成）**：生成 API、章节 UI、候选采纳、`chapter_versions`、
Reviewer/Continuity/Fact、RAG/图数据库、资源流水（M2-B4 暂停）、多人功能。

---

## 18. 单章候选流水线验收（A1-2）

> 对应 `docs/07-master-roadmap.md` A1-2、`docs/08-workflow-and-agents.md` §12。
> A1-2 **不交付** HTTP API、章节 UI、候选采纳与 `chapter_versions`；这些属于 A1-3。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-13 | MockProvider 跑通 assemble → planner → contract → writer → candidate | 任务 `succeeded`、`current_step = persist_candidate`、章节 `in_review`、候选 ≥1200 字 | `test/chapter-workflow.test.ts` |
| AT-WF-14 | 合同正确落库 | `goal / must_include / must_not_include / scene_beats(characters+scenes) / target_words` 与 Planner 输出一致；`version_no = 1`、`status = frozen` | 同上 |
| AT-WF-15 | task_contexts 真实来源与顺序 | `chapter → character → realm_level → faction → work_direction`，rank `1/100…/200…/300…/400`，snippet ≤500，秘密字段不出现 | 同上 |
| AT-WF-16 | LLM 调用日志 | planner 与 writer 各一条成功记录（stage / provider / token / 延迟）；失败调用也落一条 `success=false` + 稳定错误码 | 同上 |
| AT-WF-17 | Planner 非法输出 | 缺字段 / 空 scenes / targetWords 越界 / 未声明字段 → `failed`，无合同、无候选，章节仍 `planned` | `test/chapter-agents.test.ts`、`test/chapter-workflow.test.ts` |
| AT-WF-18 | Planner 代码校验 | 空白 goal / 空白场景字段 → `failed`，不写合同 | `test/chapter-agents.test.ts`、`test/chapter-workflow.test.ts` |
| AT-WF-19 | Writer 少于 1200 字 | `failed`，无候选，章节停在 `drafting` | `test/chapter-workflow.test.ts` |
| AT-WF-20 | Provider 超时 | 可重试（`MODEL_TIMEOUT`），无合同/候选；重试后成功且只有一份合同/候选 | 同上 |
| AT-WF-21 | 合同复用 | Writer 超时重试不复用 Planner：合同只有 1 份、planner 日志只有 1 条、writer 日志 2 条 | 同上 |
| AT-WF-22 | 候选复用 | 已有候选（模拟写候选后崩溃）重试：不重复插行、不再调用模型、llm 日志为 0 | 同上 |
| AT-WF-23 | 字数由服务端计算 | `word_count = countWords(content)`，与正文空白无关，不读取模型自报字数 | 同上 |
| AT-WF-24 | 失败 / 取消后的章节状态 | Planner 失败 `planned`；Writer 失败/取消 `drafting`；均无候选、无正式正文 | 同上 |
| AT-WF-25 | 审计脱敏 | 合同冻结 / 三次状态迁移 / 候选创建均有审计；detail 不含正文、goal、API Key、邮箱 | 同上 |
| AT-WF-26 | 跨作品隔离 | 模型输入与 task_contexts 只含本作品数据，不含另一作品的名称/方向/账号 | 同上 |
| AT-WF-27 | 数据库归属约束 | 复合外键拒绝"跨作品的合同"与"跨任务引用合同"的候选 | 同上 |
| AT-WF-28 | 既有测试不减少 | 既有 508 个测试全绿；A1-2 + REV-01 共新增 35 个（workflow 153） | 全量 `pnpm test` |
| AT-WF-29 | 模型解析 | 章节 Agent 空模型 → OpenAI 请求体使用 `MODEL_NAME`；显式模型覆盖生效；失败日志记录解析后的模型且不含 Key/prompt | `test/openai-provider.test.ts`、`test/agent.test.ts`、`test/mock-provider.test.ts`、`test/chapter-workflow.test.ts` |
| AT-WF-30 | 合同/候选不可变 | 直接 SQL / Prisma 更新合同 goal/scene_beats、删除合同、更新候选 content/word_count/structured_plan、删除候选全部失败；唯一放行 `candidate → adopted`；正常读取不受影响 | `test/chapter-workflow.test.ts` |
| AT-WF-31 | Planner 语义校验 | 虚构人物、改动 targetWords → `failed`，合同/候选 0；合法人物通过 | `test/chapter-agents.test.ts`、`test/chapter-workflow.test.ts` |
| AT-WF-32 | 上下文 50 条上限 | 60 个人物时 Planner 输入恰好 50 条、Schema 不失败；task_contexts 只含选中实体；`context.truncated`（ref_id=null、rank=500）留痕 | `test/chapter-workflow.test.ts` |

**未交付（不得标记完成）**：生成 API、章节工作台 UI、`source='human'` 的人工修订、
版本恢复与 diff、Reviewer/Continuity/Fact、RAG/图数据库、资源流水（M2-B4 暂停）、多人功能。

---

## 19. 候选采纳与正式版本验收（A1-3A）

> 对应 `docs/07-master-roadmap.md` A1-3A、`docs/08-workflow-and-agents.md` §13。
> A1-3A **只交付数据库与服务层**：没有 HTTP API、没有章节 UI、没有版本恢复 / diff。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-33 | 正常采纳 | 候选 `adopted`、正式版本 `version_no=1`、`source='ai'`、`parent_version_id=NULL`、`created_by=作者`、章节 `in_review` | `test/chapter-adoption.test.ts` |
| AT-WF-34 | 正文与字数 | 正式版本 `content` 与候选逐字节一致（含空白/换行）；`word_count = countWords(content)` 且等于候选字数 | 同上 |
| AT-WF-35 | 版本链 | 第二个候选得到 `version_no=2`，`parent_version_id` 指向版本 1 | 同上 |
| AT-WF-36 | 重复采纳幂等 | `deduplicated=true`、返回同一 `versionId`；版本数不变、采纳审计不增加；章节后来被 `finalized` 也不影响 | 同上 |
| AT-WF-37 | 并发同候选 | 只生成 1 个正式版本；后到请求返回既有版本或 `CHAPTER_VERSION_CONFLICT` | 同上 |
| AT-WF-38 | 并发不同候选 | 同章节两个候选并发采纳得到版本号 1 / 2，`parent_version_id` 正确 | 同上 |
| AT-WF-39 | 状态拒绝 | `finalized` / `abandoned` 章节 → `CHAPTER_STATE_INVALID_FOR_ADOPTION`；候选仍 `candidate`、版本 0、章节状态不变 | 同上 |
| AT-WF-40 | 归属与存在性 | 跨作品 / 跨章节候选 → `CHAPTER_CANDIDATE_NOT_FOUND`（404）；他人作品 → `NOT_FOUND`（404） | 同上 |
| AT-WF-41 | 非 candidate 状态 | 候选被绕过服务层写成 `adopted` 但无版本 → `CHAPTER_VERSION_CONFLICT`，不产生版本 | 同上 |
| AT-WF-42 | 审计与回滚 | 采纳审计 detail 仅 `workId/chapterId/candidateId/versionId/versionNo/wordCount`，不含正文；审计写入失败 → 候选、版本、章节状态全部回滚 | 同上 |
| AT-WF-43 | 正式版本 append-only | 直接 SQL 修改 `version_no` / `content` 或删除版本全部失败 | 同上 |
| AT-WF-44 | adopted 候选不可改 | 修改 adopted 候选正文 / 字数、回退状态、删除全部失败 | 同上 + `test/chapter-workflow.test.ts` |
| AT-WF-45 | 既有测试不减少 | 既有 543 个测试全绿；A1-3A 新增 15 个（workflow 168） | 全量 `pnpm test` |

---

## 20. 章节与生成任务 API 验收（A1-3B）

> 对应 `docs/07-master-roadmap.md` A1-3B、`docs/08-workflow-and-agents.md` §14。
> A1-3B **只有后端接口与前端客户端函数**：没有章节 UI、编辑器、`human` 版本、
> 版本恢复 / diff，也没有启动 `apps/worker` 常驻循环。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-46 | 未登录 | 任意章节接口 → 401 `UNAUTHENTICATED` | `test/chapter-api.test.ts` |
| AT-WF-47 | 创建章节 | 201、`status=planned`、标题 trim；`chapter.created` 审计 detail 仅 `workId/chapterId/chapterNo` | 同上 |
| AT-WF-48 | 章号与参数 | 重复章号 → 409 `CHAPTER_NO_TAKEN`；章号 0 / 负数 / 小数 / 字符串、空标题、超长标题、提交 `status` / `createdAt` → 400 | 同上 |
| AT-WF-49 | 归属与角色 | 他人作品 → 404；管理员 → 403；缺 Origin 的写接口 → 403 | 同上 |
| AT-WF-50 | 创建生成任务 | 201；`taskType=chapter.draft`；`provider` / `model` 等于服务端配置（`openai-compatible` / `MODEL_NAME`）；`input_snapshot` 只含 `targetWords/style` | 同上 |
| AT-WF-51 | 客户端不可覆盖服务端字段 | 提交 `provider` / `model` / `authorId` / `status` / `workId` / `inputSnapshot` → 400，且不建任务 | 同上 |
| AT-WF-52 | requestId 幂等 | 同键同内容 → 200 + 同一任务、库中 1 行；同键异内容 → 409 `TASK_REQUEST_CONFLICT` | 同上 |
| AT-WF-53 | 任务读取与取消 | GET 只返回安全摘要（无 `inputSnapshot`/`requestId`/租约）；取消 queued → `cancelled` 且清空锁；取消 processing → 保留 `processing` + `cancel_requested_at` | 同上 |
| AT-WF-54 | 候选读取隔离 | 作者可读完整正文与 `wordCount`；他人 404；管理员 403；跨章节 → 404 `CHAPTER_CANDIDATE_NOT_FOUND` | 同上 |
| AT-WF-55 | 采纳 | 201 + `versionNo=1` / `chapterStatus=in_review` / `deduplicated=false`，响应不含正文；重复采纳 200 + `deduplicated=true`，版本仍 1 条 | 同上 |
| AT-WF-56 | 采纳边界 | `finalized` 章节 → 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；跨作品候选 → 404；缺 Origin → 403；未知字段 → 400 | 同上 |
| AT-WF-57 | 响应脱敏 | 任务 / 候选 / 采纳响应不含 `inputSnapshot`、`requestId`、API Key 或正文错误细节 | 同上 |
| AT-WF-59 | 生成入口状态闸门（A1-3B-REV-01） | `finalized` / `abandoned` 章节提交生成 → 409 `CHAPTER_STATE_INVALID_FOR_GENERATION`，任务数与审计数均不变；`planned/outlined/drafting/in_review` 均可创建任务 | `test/chapter-api.test.ts` |
| AT-WF-60 | Worker 侧竞态保护（A1-3B-REV-01） | 任务排队后章节被 `finalized` / `abandoned` → Worker `failed`（`TASK_INPUT_INVALID`），合同 / 候选 / 正式版本均 0；合同冻结后、候选写入前被定稿 → 持久化抛错、无候选；`drafting / in_review` 不受影响 | `test/chapter-workflow.test.ts` |
| AT-WF-61 | requestId 幂等优先（A1-3B-REV-02） | 章节定稿后用同 requestId 同内容重试 → 200 返回原任务、任务数不变；同 requestId 不同 `targetWords` → 409 `TASK_REQUEST_CONFLICT`（不是状态错误）；同场景换全新 requestId → 409 `CHAPTER_STATE_INVALID_FOR_GENERATION` | `test/chapter-api.test.ts` |
| AT-WF-62 | 共享章节开放白名单（A1-3B-REV-02） | 生成与采纳共用 `isChapterOpenForGeneration`；采纳关闭态仍报 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；已 adopted 候选在定稿章节重复采纳仍返回既有版本 | `test/chapter-adoption.test.ts`、`test/chapter-workflow.test.ts` |
| AT-WF-58 | 既有测试不减少 | 既有 582 个测试全绿；A1-3B-REV-02 新增 3 个（web 159） | 全量 `pnpm test` |

## 21. 章节工作台验收（A1-4A）

> 对应 `docs/07-master-roadmap.md` A1-4A、`README`「章节工作台」。
> 本轮只开放：章节列表 / 创建、提交生成、轮询、取消、候选预览、采纳、正式正文阅读。
> **不提供**人工编辑、`human` 版本、版本 diff / 恢复、Reviewer / RAG。
> **A1-4A-REV-01** 追加：取消后作废 requestId（AT-WF-68）、目标字数默认值收敛（AT-WF-67A）、
> 终态步骤文案改为「最后步骤：…」（AT-WF-67）。
> **A1-4A-REV-02** 追加：顶部提示随任务状态变化（AT-WF-68A）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-63 | 章节列表 API | `GET /chapters` 按 `chapterNo` 升序；只含 `id/workId/chapterNo/title/status/latestTaskStatus/latestTaskStep/updatedAt`，无正文；未登录 401、他人作品 404、管理员 403 | `test/chapter-read-api.test.ts` |
| AT-WF-64 | 版本摘要 API | `GET /versions` 按 `versionNo` 倒序；只含 `id/versionNo/source/wordCount/createdAt`，无正文；他人 404、管理员 403 | 同上 |
| AT-WF-65 | 版本正文 API | `GET /versions/:versionId` 返回正文与元信息；跨作品 / 跨章节 / 不存在 → 404；管理员 403；响应不含 prompt / 任务快照 / Key | 同上 |
| AT-WF-66 | 页面入口 | 作品详情出现「进入章节创作」；章节列表空态、创建表单、章号冲突稳定中文、状态徽标 | `e2e/chapter-workbench.spec.ts` |
| AT-WF-67 | 生成与轮询 | requestId 仅在组件内存（同内容重复点击复用，终态或取消成功后作废）；1s→5s 轮询；只轮询 queued/processing；六步 `currentStep` 中文（进行中「正在…」、终态「最后步骤：…」）；隐藏页暂停、re-focus 立即刷新；卸载清理 timer | `test/chapter-workbench.test.ts`、`e2e/chapter-workbench.spec.ts` |
| AT-WF-67A | 目标字数默认值 | 作品目标 1200..10000 与表单 2500..4000 不一致时，表单默认值经 `clampChapterTargetWords` 收敛，页面仍显示作品原始值；1200→2500、6000→4000、NaN/3000.5→3000 | `test/chapter-workbench.test.ts`、`e2e/chapter-workbench.spec.ts` |
| AT-WF-68 | 取消与关闭态 | queued/processing 显示取消；取消后刷新章节/任务/候选并作废 requestId（即使接口仍返回 processing + cancelRequestedAt，再次生成必须换新 id）；`finalized/abandoned` 无生成控件并显示稳定提示 | 同上 |
| AT-WF-68A | 生成提示一致性 | 只有 `queued/processing` 显示「正在等待 Worker 领取…」；`succeeded` → 「生成完成，候选已保存」；`cancelled` → 「生成任务已取消」；`failed` → 无顶部提示（只留红色 `task-error`）；`cancelRequestedAt` 非空 → 「已请求取消生成」；采纳成功提示覆盖生成提示；刷新已完成任务不回到等待提示 | `test/chapter-workbench.test.ts`、`e2e/chapter-workbench.spec.ts` |
| AT-WF-69 | 候选预览 | 章节详情只含摘要；点击候选后才 GET 正文；纯文本 `pre-wrap`；显示字数/状态/时间；结构化计划可折叠 | 同上 |
| AT-WF-70 | 采纳 | 仅 `candidate` 显示采纳；二次确认；首次 201、重复 200 `deduplicated`；成功后刷新并自动选中最大版本，显示「已生成正式版本 N」；失败不做乐观更新 | 同上 |
| AT-WF-71 | 正式阅读 | `pre-wrap` 纯文本；显示版本号 / 来源 AI/人工 / 字数 / 时间；刷新后仍在；提示人工编辑下阶段开放 | 同上 |
| AT-WF-72 | 权限与脱敏 | 401 跳登录；404 显示作品/章节不存在；管理员 403；页面与截图不含邮箱、口令、Cookie、令牌 | 同上 |
| AT-WF-73 | 移动端 | 390×844 可创建章节、生成、候选预览与正式阅读，`scrollWidth <= viewport + 1` | 同上 |
| AT-WF-74 | 既有测试不减少 | 全量单测 **685**（A1-3C 651 + A1-4A 21 + REV-01 7 + REV-02 6）；浏览器 E2E 67 + A1-4A 10 + REV-01 2 + REV-02 1 = **80** | 全量 `pnpm test`、`playwright test` |

## 22. 人工章节版本保存验收（A1-4B-A）

> 对应 `docs/07-master-roadmap.md` A1-4B-A、`docs/08` 第 17 节。
> 本轮只开放**服务层与 HTTP API**（以及前端客户端函数）：
> **不提供** Markdown 编辑器 UI、版本 diff / 恢复、局部重写、定稿流程按钮。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-75 | 首版 | 无正式版本时 `baseVersionId=null` → 201，`versionNo=1`、`source=human`、`parentVersionId=null`，章节进入 `in_review` | `test/chapter-human-version.test.ts` |
| AT-WF-76 | 追加版本 | 基于版本 1 保存 → `versionNo=2`、`parentVersionId=版本 1`；版本 1 原样保留 | 同上 |
| AT-WF-77 | 字数服务端计算 | 服务端 `trim` 后写入，`wordCount` 按非空白字符重新计算，忽略客户端任何字数声明 | 同上 |
| AT-WF-78 | 正文校验 | 空白 / <1200 非空白字符 / >200000 字符 → 400 `CHAPTER_CONTENT_INVALID`，文案「章节正文不合法，请检查字数和内容」，不产生版本 | 同上 |
| AT-WF-79 | 基线冲突 | 旧 `baseVersionId`、或已有版本却传 `null` → 409 `CHAPTER_VERSION_CONFLICT`，无新版本 | 同上 |
| AT-WF-80 | 并发同 base | 两个并发请求同一 base → 恰好 201 + 409，只新增一个版本，版本号连续 | 同上 |
| AT-WF-81 | 并发不同 base | 不跳号、不覆盖；旧 base 一方 409 | 同上 |
| AT-WF-82 | 章节状态 | `finalized` 保存后回到 `in_review`；`abandoned` → 409 `CHAPTER_STATE_INVALID_FOR_SAVE`；`planned/outlined/drafting` 保存后进入 `in_review` | 同上 |
| AT-WF-83 | 权限与白名单 | 跨作品 / 跨章节 404；管理员 403；缺 Origin 403；未登录 401；`source` / `versionNo` / `createdBy` / 归属 / 时间戳 → 400；缺 `baseVersionId` → 400 | 同上 |
| AT-WF-84 | 审计与回滚 | 审计 `chapter.version_created` 的 detail 只含 7 个字段、不含正文；审计写入失败 → 版本与章节状态整体回滚 | 同上 |
| AT-WF-85 | 既有测试不减少 | 全量单测 **703**（A1-4A 685 + A1-4B-A 18）；浏览器 E2E 仍 **80** | 全量 `pnpm test`、`playwright test` |

## 23. 章节人工编辑器验收（A1-4B-B）

> 对应 `docs/07-master-roadmap.md` A1-4B-B、`README`「章节人工编辑」。
> 本轮只开放**编辑器与保存 UI**：**不提供**版本 diff、历史版本恢复、局部重写、定稿流程按钮。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-86 | 编辑入口 | 无正式版本时显示「手动创建第一版」（`baseVersionId=null`）；有版本时只在选中**最新**版本时显示「编辑最新版本（版本 N）」；选中旧版本显示「历史版本只读，请先选择最新版本再编辑」且不提供编辑器 | `e2e/chapter-workbench.spec.ts` |
| AT-WF-87 | 编辑器 | textarea 预填最新正式正文；实时显示非空白字符数、距 1200 下限差额、是否 dirty；`Ctrl/Cmd+S` 保存并阻止默认行为；保存中禁用输入与按钮；草稿不写 URL / localStorage / sessionStorage | `test/chapter-editor.test.ts`、`e2e/chapter-workbench.spec.ts` |
| AT-WF-88 | 保存成功 | 关闭编辑器、提示「已保存正式版本 N」、刷新版本列表与章节状态、自动选中最新版本并展示正文；旧版本原样保留；新版本来源显示「人工」，AI 版本仍显示「AI」；刷新后仍在 | 同上 |
| AT-WF-89 | 编辑器内取消保护 | 有修改时点击取消弹二次确认（可继续编辑）；放弃后编辑器关闭、草稿消失且未落 URL / localStorage / sessionStorage（`beforeunload` 单独见 AT-WF-96） | 同上 |
| AT-WF-90 | 失败处理 | 短正文 → `CHAPTER_CONTENT_INVALID` 且草稿保留；`CHAPTER_VERSION_CONFLICT` → 「正文已被其他操作更新，请重新载入最新版本」+「载入最新版本」按钮，草稿保留；`CONCURRENT_MODIFICATION` 可重试；`CHAPTER_STATE_INVALID_FOR_SAVE` 稳定文案；会话错误走统一处理 | 同上 |
| AT-WF-91 | 首版手写 | 无正式版本时手动创建版本 1（`source=human`、`parentVersionId=null`），章节进入 `in_review` | 同上 |
| AT-WF-92 | 移动端 | 390×844 可编辑、保存、刷新阅读，`scrollWidth <= viewport + 1` | 同上 |
| AT-WF-93 | 安全 | Markdown 以纯文本编辑与 `pre-wrap` 阅读，不使用 `dangerouslySetInnerHTML`；页面、DOM 与截图不含口令 / 邮箱 / Cookie / 令牌 / 其它作者数据 | 同上 |
| AT-WF-94 | 既有测试不减少 | 全量单测 **716**（703 + 编辑器纯逻辑 13）；浏览器 E2E 80 + 7 = **87**（REV-01 后见 AT-WF-99） | 全量 `pnpm test`、`playwright test` |

### A1-4B-B-REV-01 追加：草稿丢失保护

> **修正说明**：AT-WF-89 原先写作「`beforeunload` 提示」，但此前只有代码监听、
> 没有自动化断言（浏览器原生 `beforeunload` 弹窗无法脚本断言）。本轮拆分为：
> 编辑器内取消（AT-WF-89）、应用内离开（AT-WF-95）、`beforeunload` 监听（AT-WF-96），
> 三者分别有自动化覆盖。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-95 | 应用内离开保护 | 有未保存修改时，点击「返回章节列表」、浏览器后退、退出登录都会先弹「放弃未保存的修改」；取消后停留原页，正文 / 基线 / 错误提示 / dirty 状态**完全不变**；确认后才执行原离开动作；无修改时直接离开、不弹窗。三个入口分别由用例 **21**（返回链接）、**22**（后退取消）、**28**（退出登录取消 + 确认）覆盖；确认后的落地页与历史由 **27**（返回链接）、**29**（后退）覆盖 | `e2e/chapter-workbench.spec.ts` 用例 21/22/27/28/29、`test/chapter-editor.test.ts` |
| AT-WF-96 | `beforeunload` 监听 | 有未保存修改时派发合成 `BeforeUnloadEvent` → `defaultPrevented === true`；放弃草稿后同一事件 `defaultPrevented === false`（只断言事件被阻止，不断言浏览器原生弹窗） | `e2e/chapter-workbench.spec.ts` 用例 23 |
| AT-WF-97 | 冲突重载确认 | `CHAPTER_VERSION_CONFLICT` 后点「载入最新版本」先弹「载入将替换当前未保存草稿」；取消则草稿、错误、dirty 全保留；确认后草稿替换为最新正文、`baseVersionId` / baseline 更新、dirty 归零；载入期间按钮禁用 | `e2e/chapter-workbench.spec.ts` 用例 24、`test/chapter-editor.test.ts` |
| AT-WF-98 | 离开保护纯逻辑 | `leaveDecision` / `pendingLeaveFor`（只有 navigate 带地址）/ 三个入口的文案与按钮文案 / `needsReloadConfirmation` | `test/chapter-editor.test.ts` |
| AT-WF-99 | 测试数 | 全量单测 **721**（716 + 离开保护 5）；浏览器 E2E **91**（87 + 4） | 全量 `pnpm test`、`playwright test` |

### A1-4B-B-REV-02 追加：后退哨兵生命周期

> **根因**：REV-01 只在「编辑器关闭 / 保存成功 / 放弃草稿」时释放哨兵；
> `draftDirty` 从 true 变 false 但编辑器仍打开（撤销回原文、冲突后载入最新版）时
> 只移除了 popstate 监听，哨兵留在历史里 —— 第一次后退停在同 URL，
> 确认离开后还会在历史中留下重复的章节 URL。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-100 | 哨兵生命周期纯逻辑 | `sentinelTransition`：脏→`arm`、脏且已压→`keep`、**干净且已压→`release`**；`backStepsToLeave(armed)` 为 2/1；`hasEarlierEntry(压哨兵前条目数)`；`isSentinelState` 识别自己的 state | `test/chapter-editor.test.ts` |
| AT-WF-101 | 撤销回干净 | 修改后改回原文 → dirty 显示「无修改」→ 哨兵被释放（`history.state` 不再带标记）→ 后退一次回到章节列表，不停在同 URL | `e2e/chapter-workbench.spec.ts` 用例 25 |
| AT-WF-102 | 冲突重载后 | `CHAPTER_VERSION_CONFLICT` → 确认「载入最新版本」→ dirty 归零（编辑器仍打开）→ 哨兵释放 → 后退一次即离开 | 用例 26 |
| AT-WF-103 | 确认离开后历史干净 | dirty → 确认「返回章节列表」→ 后退 #1 回到章节页、后退 #2 回到更早的列表页；若残留哨兵，后退 #2 会停在同 URL 的章节页 | 用例 27 |
| AT-WF-104 | 退出登录 / 后退确认 | 退出登录：取消后仍登录、停在编辑器、草稿完整；确认后到 `/login`。后退确认：到达真实上一页，且 500ms 观察窗内不出现第二次弹窗 | 用例 28/29 |
| AT-WF-105 | 测试数 | 全量单测 **725**（721 + 哨兵 4）；浏览器 E2E **96**（91 + 5） | 全量 `pnpm test`、`playwright test` |

## 24. 章节版本 diff 验收（A1-4B-C-A）

> 对应 `docs/07-master-roadmap.md` A1-4B-C-A、`docs/08` 第 18 节。
> 本轮只开放**diff 服务与只读 HTTP API**：**不提供** diff UI、历史版本恢复为新版本、
> 定稿流程、局部重写；不改数据库结构（无新迁移）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-106 | diff 契约 | `GET /api/works/:id/chapters/:chapterId/versions/diff?fromVersionId=&toVersionId=` → 200 `{ diff }`；`fromVersion` / `toVersion` 各含 `id` / `versionNo` / `source` / `wordCount`；`lines[]` 每项 `kind`（`equal` / `added` / `removed`）、`oldLineNo` / `newLineNo`（无对应侧为 `null`）、`text`；`stats` 为 `{added,removed,unchanged}` 且与 `lines` 实际条数一致，响应**不含完整正文** | `test/chapter-diff-api.test.ts` |
| AT-WF-107 | 换行归一化 | `\r\n` / `\r` / `\n` 视为同一种换行；末尾换行不再产生额外空行（`'a\n'` 与 `'a'` 无 diff 行）；中间空行保留；空正文得到空行数组 | `test/chapter-diff.test.ts` |
| AT-WF-108 | 行级语义 | 纯新增 / 纯删除 / 单行替换 / 多段修改各自只产生对应 `kind`，未变行保留为 `equal` 上下文；中文与 emoji 按整行比较，不拆分代理对 | 同上 |
| AT-WF-109 | 方向与确定性 | 同一版本对比自己 → 全 `equal`、`stats.added/removed` 为 0，不是错误；交换 `from` / `to` 后 `added` 与 `removed` 互换、行号各自从 1 开始；同一请求重复执行结果完全一致；后加新版本不影响已选两个版本的 diff | `test/chapter-diff.test.ts`、`test/chapter-diff-api.test.ts` |
| AT-WF-110 | 版本归属隔离 | 版本属于同一作者的**其它章节** → 404；属于**其它作品** → 404；随机 / 不存在的版本 id → 404；三种情况文案一致，不泄露 id 是否存在于别处（HTTP 与服务层直调均验证） | `test/chapter-diff-api.test.ts` |
| AT-WF-111 | 权限 | 未登录 401；管理员（非作者）403；他人作品 404；响应体不含作者 id、正文片段与数据库错误 | 同上 |
| AT-WF-112 | query 校验 | 缺 `fromVersionId` / 缺 `toVersionId` / 参数重复 / 空值 / 出现未知参数 → 400 `VALIDATION_FAILED`；非 UUID → 400；GET 不要求 `Origin`，不产生写入 | 同上 |
| AT-WF-113 | 规模保护 | 两侧任一侧字符数 > 200000 或行数超上限 → 400 `CHAPTER_DIFF_TOO_LARGE`（「章节正文规模超出对比上限」）；中间段编辑距离超上限时**退化为整段替换**（仍为确定结果，不报错、不挂起） | `test/chapter-diff.test.ts`；错误码登记见 `packages/auth/src/errors.ts`、`apps/web/src/lib/api.ts` |
| AT-WF-114 | 只读语义 | 单次 `findMany` 读取，不写审计、不新增 / 修改版本行、不改章节状态；调用前后版本行数与 `updatedAt` 不变 | `test/chapter-diff-api.test.ts` |
| AT-WF-115 | 既有测试不减少 | 全量单测 **756**（A1-4B-B 725 + diff 纯函数 17 + diff API 14）；浏览器 E2E 仍 **96**（本轮无 UI 变更） | 全量 `pnpm test`、`playwright test` |

## 25. 版本对比 UI 与历史版本恢复验收（A1-4B-C-B）

> 对应 `docs/07-master-roadmap.md` A1-4B-C-B、`docs/08` 第 19 节、`README`「版本对比与历史恢复」。
> 本轮**不实现**定稿流程（独立为 A1-4B-C-C）、不删除 / 覆盖历史版本、
> 不做 diff 内局部编辑、不修改 `chapter_versions` 表结构、不新增 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-116 | 对比入口与默认选择 | 正式版本区「版本对比」按需展开：折叠态不渲染面板、不请求 diff；展开时默认目标=最新版本、起始=上一版；只有一个版本时自己比自己（起始=目标=该版本） | `e2e/chapter-workbench.spec.ts` 用例 30、`test/chapter-diff-view.test.ts` |
| AT-WF-117 | 对比结果 | 展示两侧版本元信息（版本号 · 来源 · 字数）、`stats` 中文统计、行列表；双列行号（无对应侧 `·` 占位）；`added` / `removed` 有「新增」「删除」中文标签（不只靠颜色）；行文本以 React 纯文本渲染，不使用 `dangerouslySetInnerHTML`；`added===0 && removed===0` 显示「两个版本内容一致。」 | 用例 30/31、`test/chapter-diff-view.test.ts` |
| AT-WF-118 | 切换与竞态 | 切换任一选择器立即清空旧结果并重新请求；响应按最近一次选择校验，被后发请求顶掉的结果不落盘；交换方向后 `added` / `removed` 互换；重复执行同一组合结果一致 | 用例 31、`test/chapter-diff-view.test.ts` |
| AT-WF-119 | 对比错误 | `CHAPTER_DIFF_TOO_LARGE` 显示「章节正文规模超出对比上限」且不渲染结果；404 / 会话错误走既有统一处理；形状不合法的响应按 `INTERNAL_ERROR` 拒绝（缺字段 / 类型错 / 行号与 kind 不自洽 / stats 与行数矛盾） | 用例 32、`test/chapter-diff-view.test.ts` |
| AT-WF-120 | 对比只读 | 对比前后选中版本不变、编辑器状态不变；不写 URL / localStorage / sessionStorage；不触发任何写接口 | 用例 30、`test/chapter-diff-view.test.ts` |
| AT-WF-121 | 对比移动端 | 390×844 下选择器竖排、可完成对比；长行换行、diff 区纵向滚动；`scrollWidth <= viewport + 1` | 用例 36 |
| AT-WF-122 | 恢复语义 | `POST /versions/:versionId/restore`：新版本 `versionNo=latest+1`、`source=human`、`parentVersionId=baseVersionId`、`restoredFromVersionId=来源版本`；正文与字数**原样复制**来源版本；旧版本（来源与中间版本）内容 / 字数完全不变；章节状态进入 `in_review`（`finalized` 也被拉回） | `test/chapter-restore-api.test.ts` |
| AT-WF-123 | 已是最新 | 恢复当前最新版本 → 409 `CHAPTER_VERSION_ALREADY_LATEST`（「该版本已是最新版本，无需恢复」），不新增版本 | 同上 |
| AT-WF-124 | 冲突与并发 | `baseVersionId` 过期 / 章节尚无版本 → 409 `CHAPTER_VERSION_CONFLICT`，不新增版本；同 base 并发恢复恰好 201 + 409，只新增一个版本且版本号连续 | 同上 |
| AT-WF-125 | 归属与权限 | 跨章节 / 跨作品 / 随机版本 id → 404「版本不存在」（HTTP 与服务层直调一致）；未登录 401；管理员 403；他人作品 404 | 同上 |
| AT-WF-126 | 请求校验 | 缺 `baseVersionId` / `null` / 空串 / 非字符串 / 未知字段 / 非法 UUID → 400 `VALIDATION_FAILED`；缺 Origin → 403；响应不含正文与作者 id | 同上 |
| AT-WF-127 | 审计与回滚 | 审计 `chapter.version_restored` 的 detail 只有 `workId / chapterId / versionId / versionNo / sourceVersionId / parentVersionId / wordCount` 7 个字段、不含正文；审计写入失败 → 版本与章节状态整体回滚 | 同上 |
| AT-WF-128 | 恢复 UI | 选中历史版本时出现「恢复此版本为新版本」；点击弹二次确认，明确「创建新版本、不删除历史」；取消不产生版本且保持选中；确认后提示「已从版本 N 恢复为版本 M」、关闭对比、刷新列表并自动选中最新；恢复中按钮禁用；冲突保留页面状态并提供「载入最新版本」；已是最新直接刷新；不提供覆盖 / 删除历史版本的操作 | 用例 33/34/35/36 |
| AT-WF-129 | 测试数 | 全量单测 **789**（756 + 恢复服务/API 18 + diff 视图纯逻辑 15）；浏览器 E2E **103**（96 + 7） | 全量 `pnpm test`、`playwright test` |

### A1-4B-C-B-REV-01 追加：diff 请求身份隔离

> **根因**：原实现只用"选择器组合"判断响应是否过期。但收起后重新展开会产生
> **完全相同**的 `fromVersionId` / `toVersionId`，选择器无法区分"相同组合的旧请求"
> 与"当前请求"：旧请求可能覆盖新结果 / 新错误，并在 `finally` 中无条件关闭
> loading，导致新请求仍在进行时加载态提前消失。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-130 | 请求身份 | 单调递增的请求序号是唯一身份：`openCompare` / `changeCompareFrom` / `changeCompareTo` / `closeCompare` 每次都使之前请求失效；只有当前序号可以写 `compareDiff` / `compareError` / 关闭 `compareLoading`；旧请求（成功或失败）完全静默——不显示旧 diff、不显示旧错误、不提前关闭 loading、不改选择器；旧请求的会话错误也不触发跳转 | `e2e/chapter-workbench.spec.ts` 用例 37–40 |
| AT-WF-131 | 相同选择器旧请求失败 | 请求 A 挂起 → 收起 → 同选择器再展开（请求 B）→ A 返回 `CHAPTER_DIFF_TOO_LARGE`：不显示错误、B 的 loading 不消失 → B 成功后才显示结果 | 用例 37 |
| AT-WF-132 | 旧请求成功 | 请求 A 挂起 → 切换选择器（请求 B）→ A 成功返回：不显示旧 diff、loading 保持 → B 失败后只显示当前错误，旧 diff 不出现 | 用例 38 |
| AT-WF-133 | 收起使请求失效 | 请求挂起时收起再展开：迟到响应不恢复 loading / result / error | 用例 39 |
| AT-WF-134 | loading 生命周期 | 当前请求完成前 loading 持续存在（观察窗内不消失），完成后才关闭并显示结果 | 用例 40 |
| AT-WF-135 | 测试数 | 全量单测仍 **789**（本轮无服务 / 纯逻辑改动）；浏览器 E2E **107**（103 + 4） | 全量 `pnpm test`、`playwright test` |

### A1-4B-C-B-REV-02 追加：E2E 夹具稳定性与全量验收

> **问题**：`installDiffGate` 用 `void target.route(...)` 注册拦截，未等待注册完成；
> 首个 diff 请求可能先打到真实接口，gate 永远收不到请求（`entries` 为空），
> 测试会以超时形式偶发失败。另外测试种入的"已请求取消"任务留在库里，
> 使"测试后无 queued / processing"的门禁失真。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-136 | 夹具注册 | `installDiffGate` 为 async 并 `await target.route(...)`：注册完成后才返回，首个请求必定被拦截；`respond` / `abort` 返回 Promise 并在 handler 内 `await route.fulfill` / `route.abort`；`releaseAll` 等待所有在途 handler 结束后，`finally` 才 `unroute` | `e2e/chapter-workbench.spec.ts` |
| AT-WF-137 | 无残留任务 | `afterAll` 删除本 spec 用 `lockedBy='e2e-seed'` 种入的 `queued` / `processing` 任务；测试结束后 `generation_tasks` 只剩终态 | 同上；验收时直连数据库断言 |
| AT-WF-138 | 全量 E2E | 从**全新数据库**（重建 → 10 迁移 → 初始管理员）一次运行全部 spec：**107 passed / 0 failed / 0 skipped / 0 did not run** | `npx playwright test` |
| AT-WF-139 | 夹具灵敏度 | 临时改为"延迟注册"（`setTimeout` 500ms 后再 `route`）：用例 37 在 `waitFor(1)` 的 poll 断言处失败（`entries` 为空），证明"未等待注册"的竞态真实存在；恢复后 107 全通过 | 同上（临时改动后已还原） |

## 26. 章节定稿验收（A1-4B-C-C）

> 对应 `docs/07-master-roadmap.md` A1-4B-C-C、`docs/08` 第 20 节、`README`「章节定稿」。
> 不新增 `final_version_id`、不新增 migration、不改 `chapter_versions` 触发器；
> 不提供撤销定稿与版本删除。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-140 | 定稿语义 | `in_review` + 当前最新版本 → 200，章节 `status=finalized`；审计 `chapter.finalized` 的 detail **恰为** `workId / chapterId / versionId / versionNo / wordCount` 5 个字段，不含正文 | `test/chapter-finalize-api.test.ts` |
| AT-WF-141 | 幂等 | 对已定稿章节重复提交**同一最新版本** → 200 `deduplicated=true`，不新增审计、不改状态 | 同上 |
| AT-WF-142 | 状态规则 | 旧版本 → 409 `CHAPTER_VERSION_CONFLICT`；无正式版本 / `planned` / `outlined` / `drafting` / `abandoned` / 已定稿但版本不同 → 409 `CHAPTER_STATE_INVALID_FOR_FINALIZE`；每种情况都不写审计、不改状态 | 同上 |
| AT-WF-143 | 定稿后写操作 | 生成候选 → 409 `CHAPTER_STATE_INVALID_FOR_GENERATION` 且不建任务；恢复历史版本 → 409 `CHAPTER_STATE_INVALID_FOR_SAVE` 且不新增版本；采纳候选 → 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`（既有 `chapter-adoption.test.ts`）；人工保存 revision → 201、回到 `in_review`、可再次定稿 | `test/chapter-finalize-api.test.ts`、`packages/workflow/test/chapter-adoption.test.ts` |
| AT-WF-144 | 并发与回滚 | 两次并发定稿同一版本 → 两个 200（一个 `deduplicated=false`、一个 `true`），审计最多一条；审计写入失败 → 500 且章节仍 `in_review`，之后可正常定稿 | `test/chapter-finalize-api.test.ts` |
| AT-WF-145 | API 契约 | `POST /chapters/:chapterId/finalize` 严格白名单 `{ versionId }`；缺字段 / null / 空串 / 非字符串 / 未知字段 / 非法 UUID → 400；缺 Origin 403；未登录 401；管理员 403；他人作品 404；跨章节 / 跨作品 / 随机版本 → 稳定冲突；响应不含正文 | 同上 |
| AT-WF-146 | 定稿 UI | `in_review` 且选中最新版本时显示「定稿最新版本（版本 N）」；选中历史版本显示「定稿仅支持最新版本，请先选择最新版本」；其他状态不显示；二次确认文案明确「锁定当前正文；之后人工修订会重新进入待定稿」；提交中禁用；成功后提示「章节已定稿，版本 N」、刷新并保持最新、状态徽标「已完成」、生成 / 采纳 / 恢复入口关闭；冲突保留状态 + 「载入最新版本」；状态不允许显示稳定文案并刷新章节 | `e2e/chapter-workbench.spec.ts` 用例 41–46 |
| AT-WF-147 | 定稿 E2E | 取消 / 确认两条分支；刷新后仍「已完成」；历史版本不显示定稿；冲突替身；定稿后生成 / 恢复接口 409；人工保存 revision 后回到待定稿并再次定稿；390×844 完成定稿且无横向溢出 | 同上 |
| AT-WF-148 | 测试数 | 全量单测 **805**（789 + 定稿服务/API 16）；浏览器 E2E **113**（107 + 定稿 6） | 全量 `pnpm test`、`playwright test` |

### A1-4B-C-C-REV-01 追加：编辑器 / 版本加载中的定稿入口

> **问题**：定稿接口锁定数据库中的最新正式版本，不包含编辑器里的未保存草稿。
> 原实现只判断「章节 `in_review` + 选中最新版本」，编辑器打开或版本读取中时
> 仍显示「定稿最新版本」，用户会误以为眼前草稿被定稿。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-149 | 入口前置条件 | 必须同时满足：`in_review`、选中最新版本、`editor === null`、`!versionLoading`、`!restoring`、`!savingVersion`、`!finalizing`、详情与版本已加载；`editor` 打开时不渲染按钮并显示「请先保存当前正文或关闭编辑器，再定稿。」；`versionLoading` 时按钮与历史提示都不渲染 | `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`；`e2e/chapter-workbench.spec.ts` 用例 47–51 |
| AT-WF-150 | 函数层防御 | `requestFinalize` 内部重复全部判断（`editor !== null` / `versionLoading` / 非最新 / 恢复 / 保存 / 定稿中一律 return），UI 之外无法发起定稿 | 同上 |
| AT-WF-151 | 编辑器打开（有修改） | `finalize-open` 数量 0、`finalize-editor-hint` 可见、章节仍「待定稿」、版本数不变（未保存不产生版本） | 用例 47 |
| AT-WF-152 | 保存后恢复入口 | 保存 revision → 编辑器关闭、章节「待定稿」、提示消失、新最新版本可定稿并可打开确认弹窗 | 用例 48 |
| AT-WF-153 | 未修改与放弃 | 编辑器打开但不修改也不显示入口；放弃编辑器后入口恢复，可正常进入确认弹窗 | 用例 49 |
| AT-WF-154 | 版本加载竞态 | `page.route` 挂起单版本 GET：读取期间入口与历史提示都不出现；放行后选中的是历史版本 → 只显示提示；切回最新 → 入口出现 | 用例 50 |
| AT-WF-155 | 定稿后仍可修订 | 定稿成功 → 入口关闭、生成入口关闭；编辑器仍可保存 revision → 回到「待定稿」、入口重新出现 | 用例 51 |
| AT-WF-156 | 测试数 | 全量单测仍 **805**（未改服务 / API）；浏览器 E2E **118**（113 + 5） | 全量 `pnpm test`、`playwright test` |

## 27. 连续性事实提取与候选存储验收（A2-A）

> 对应 `docs/07` A2-A、`docs/08` 第 21 节、`README`「连续性事实候选」。
> 本轮**只产生候选**：不提供 HTTP API / UI / Worker 注册 / RAG，
> 不自动修改人物 / 物品 / 势力 / 关系 / 境界，不新增 `final_version_id`。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-157 | 六类事实 Schema | `character_state / relationship_change / item_change / realm_progress / plot_thread / location_change` 都有稳定字段；未知 `factType`、未知字段、超长 summary / reason、超过 50 条一律拒绝；空数组合法 | `packages/workflow/test/chapter-facts.test.ts` |
| AT-WF-158 | 引用语义 | 人物 / 物品必须使用上下文 id；关系双方必须是两个不同人物；`location_change` 允许未登记地点名（≤120）但必须有 `subjectId`；`plot_thread` 必须有 `new/advanced/resolved`；越界字段（如 `character_state.name`）拒绝 | 同上 |
| AT-WF-159 | 文本与编码 | 纯空白 summary / reason 拒绝；emoji / Unicode 原样保留；两端空白规范化；错误只带路径与原因，不回显正文 | 同上 |
| AT-WF-160 | 前置校验 | 非定稿章节 → 409 `CONTINUITY_CHAPTER_NOT_FINALIZED`；指定旧版本 → 409 `CONTINUITY_SOURCE_VERSION_STALE`；他人作品 / 跨作品章节 → 404；均不建 run | `packages/workflow/test/chapter-facts-service.test.ts` |
| AT-WF-161 | 成功与审计 | 生成 1 个 run + N 条候选（`status=candidate`）；审计 `continuity.facts_extracted` 只含 10 个字段（`workId / chapterId / sourceVersionId / runId / agentName / agentVersion / provider / model / factCount / factTypeCounts`）；正文不进入 run / 候选 / 审计 | 同上 |
| AT-WF-162 | 幂等与并发 | 同版本重复提取返回既有 run（`created=false`），不新增候选与审计；并发同版本只产生 1 个 run、候选不重复 | 同上 |
| AT-WF-163 | 失败与重试 | Provider 失败 → run `failed` + `errorCode`，无候选；模型输出不合法 / 未知实体 id → `CONTINUITY_FACTS_INVALID`（不可重试）且无候选；失败 run 可重试并复用同一行 | 同上 |
| AT-WF-164 | 审计回滚 | 审计写入失败 → 候选与 run 终态整体回滚，重试后成功且审计仅一条 | 同上 |
| AT-WF-165 | 数据边界 | `secret` / `secretKnownBy` 不进入模型输入；提取前后实体 / 实体版本 / 物品事件数量不变（不自动写回） | 同上 |
| AT-WF-166 | 数据库约束 | `UNIQUE(source_version_id)`；run 只允许受控状态更新、成功后不可改、不可删除；候选 append-only（UPDATE / DELETE 均被拒绝） | 同上 |
| AT-WF-167 | 迁移 | 空库：**11** 个迁移 / **20** 张表 / **10** 个触发器 | `pnpm db:deploy` + 直连计数 |
| AT-WF-168 | 测试数 | 全量单测 **842**（805 + 事实校验 22 + 事实服务 15）；浏览器 E2E 仍 **118**（本轮无 UI） | 全量 `pnpm test` |

### A2-A-REV-01 追加：提交竞态、复合归属与失败恢复

> **三个缺口**：
> 1. 提交阶段只检查 `run.status === 'running'`。模型调用期间作者保存 revision（章节回到
>    `in_review` + 新最新版本）后，旧版本正文仍会被当成"当前定稿"提交为 succeeded；
> 2. 候选的 run 外键只有 `run_id` 单列，候选可以挂在 run A 上却把 work / chapter / version
>    指向另一个合法组合，数据库无法拒绝；
> 3. 进程崩溃留下的 `running` 没有恢复路径（该版本永远 409）；重试时也没有记录本次
>    attempt 的 provider / model。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-169 | 提交阶段二次校验 | 提交事务内重新读取 chapter 归属 / 状态、当前最大版本、run 归属；版本已变化 → `CONTINUITY_SOURCE_VERSION_STALE`；不再定稿 → `CONTINUITY_CHAPTER_NOT_FINALIZED`；事务内不插入候选、不写成功审计，回滚后 run 标为 `failed` | `packages/workflow/test/chapter-facts-service.test.ts` |
| AT-WF-170 | 模型调用期间的 revision | Provider 受控挂起 → 已创建 running run → 作者保存新 revision（版本 2、章节 `in_review`）→ 放行：抛 `STALE`，候选 0 / 成功 run 0 / 成功审计 0，run 为 failed；新版本重新定稿后再次提取走**新 run**（run 数 2） | 同上 |
| AT-WF-171 | 候选与 run 的复合归属 | `chapter_fact_candidates_run_fkey` 为 `(run_id, source_version_id, chapter_id, work_id) → chapter_fact_runs(id, source_version_id, chapter_id, work_id)`；raw SQL 插入"run 指向 v1、候选写 v2（合法组合）"被数据库以 23503 拒绝；改为与 run 一致时插入成功 | 同上 |
| AT-WF-172 | running 租约 | `started_at` 为本次尝试起点，租约 10 分钟（`FACT_RUN_LEASE_MS`）；未到期 → 409 `IN_PROGRESS` 且不改写 run；已到期 → 一条带 `status/started_at/数据库时钟` 条件的 CAS 接管为 failed 再复用同一行 running，`run` 数不变、`started_at` 刷新 | 同上 |
| AT-WF-173 | 并发接管 | 崩溃留下的过期 running 上并发两次提取：恰好 1 个成功、1 个 `IN_PROGRESS`；run 仍只有 1 条，候选 3 条，审计 1 条 | 同上 |
| AT-WF-174 | 重试元数据 | 第一次 `provider-a / model-a` 失败；第二次 `provider-b / default-b` 成功且 Provider 实际返回 `model-b-actual`：run 与审计均为 `provider-b / model-b-actual`，`started_at` 刷新，`id` 不变（不产生第二条 run） | 同上 |
| AT-WF-175 | 上下文截断 | 420 个人物（orderIndex 小）+ 物品 / 势力（orderIndex 大）：`characters` 恰为 100 条，物品与势力仍完整出现（按类型独立查询，每类 ≤100，顺序 `orderIndex → createdAt → id`） | 同上 |
| AT-WF-176 | 迁移 | 空库仍为 **11** 个迁移 / **20** 张表 / **10** 个触发器（同一未推送迁移内升级，不新增第 12 个迁移） | `pnpm db:deploy` + 直连计数 |
| AT-WF-177 | 测试数 | 全量单测 **849**（842 + 7）；浏览器 E2E 仍 **118**（本轮无 UI / API 变更） | 全量 `pnpm test` |

### A2-A-REV-02 追加：attempt fencing

> **根因**：租约接管复用同一个 run id，commit 阶段只校验 `run.id` + `status = 'running'`。
> 旧 attempt A 的模型调用若在新 attempt B 接管后才返回，A 会看到 B 留下的 running，
> 写入候选、覆盖 provider/model 并把 run 标 succeeded；同理 A 抛错时
> `markRunFailed` 会把正在运行的 B 标成 failed。
> 租约只决定"何时允许接管"，**不保证旧进程立即停止**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-178 | attempt_token | `chapter_fact_runs.attempt_token UUID NOT NULL DEFAULT gen_random_uuid()`；新建由数据库生成；每次 `failed → running` **必须轮换**（沿用旧值被触发器拒绝）；`running → succeeded` 与 `succeeded` 之后不可变 | `packages/workflow/test/chapter-facts-service.test.ts` |
| AT-WF-179 | 提交 CAS | commit 事务内校验 `current.attemptToken === 本次 attemptToken`，不一致 → 409 `CONTINUITY_EXTRACTION_LEASE_LOST`；成功 UPDATE 为 `WHERE id = ? AND status = 'running' AND attempt_token = ?`，更新数必须为 1，否则整个事务回滚（候选一并撤销） | 同上 |
| AT-WF-180 | 旧 attempt 成功返回 | A 进入模型 → 租约推到过期 → B 接管（新 token）→ 放行 A：A 得到 `LEASE_LOST`；候选 0 / 审计 0；run 仍 running 且 token 属于 B；provider/model 未被 A 覆盖；放行 B 后 B 成功，候选与审计只来自 B | 同上 |
| AT-WF-181 | 旧 attempt 抛错 | A 的 Provider 抛错 → `markRunFailed` 因 token 不匹配更新 0 行 → A 返回 `LEASE_LOST`；run 仍 running、token 属于 B、errorCode 为 null；B 后返回成功，审计 1 条、候选 3 条、run 仍只有 1 条 | 同上 |
| AT-WF-182 | 失败标记 CAS | `markRunFailed` 带 attempt_token 且 `WHERE status='running' AND attempt_token = ?`；0 行时不覆盖任何新 attempt，调用方返回 `LEASE_LOST`；写库异常（`unknown`）保留原始错误，run 由租约兜底 | 同上 |
| AT-WF-183 | 回归 | 首次提取成功、同版本幂等命中、普通 `failed → running` 重试均不回归；复合 run 外键在 token 轮换后仍然生效（版本不一致的候选被 23503 拒绝） | 同上（原有 22 个服务用例） |
| AT-WF-184 | 迁移 | 空库仍为 **11** 个迁移 / **20** 张表 / **10** 个触发器；`attempt_token` 为 `NOT NULL DEFAULT gen_random_uuid()` | `pnpm db:deploy` + 直连计数 |
| AT-WF-185 | 测试数 | 全量单测 **852**（849 + 3）；浏览器 E2E 仍 **118**（本轮无 UI / API 变更） | 全量 `pnpm test` |

## 28. 连续性事实 API 验收（A2-B）

> 对应 `docs/07` A2-B、`docs/08` 第 22 节、`README`「连续性事实 API」。
> 本轮**只有只读 API 与读取模型**：不新增 migration、不做 UI / 采纳 / 写回、
> 不注册 Worker、不引入队列。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-186 | 提取响应 | `POST /chapters/:chapterId/facts/extract` 严格白名单 `{ sourceVersionId }`；首次 201 `created=true`；同版本重试 200 `created=false` 且不再调用模型；响应只含 run / 版本 / agent / provider / model / factCount / factTypeCounts | `apps/web/test/chapter-facts-api.test.ts` |
| AT-WF-187 | 提取状态码 | 未定稿 → 409 `CONTINUITY_CHAPTER_NOT_FINALIZED`；旧版本 → 409 `CONTINUITY_SOURCE_VERSION_STALE`；进行中 → 409 `CONTINUITY_EXTRACTION_IN_PROGRESS`；attempt 被接管 → 409 `CONTINUITY_EXTRACTION_LEASE_LOST`；Provider 失败 → 502 `CONTINUITY_EXTRACTION_FAILED`；模型输出不合法 → 422 `CONTINUITY_FACTS_INVALID` | 同上 |
| AT-WF-188 | 提取校验与权限 | 未知字段 / 缺字段 / null / 非法 UUID → 400 `VALIDATION_FAILED`；缺 Origin → 403；未登录 401；管理员 403；他人作品 / 跨作品章节 / 随机章节 → 404（同作品的另一章节属于"未定稿" 409） | 同上 |
| AT-WF-189 | 候选列表 | 只返回成功 run 的候选；默认 `createdAt desc → id desc`；六类 `factType` 均可过滤；未知 `factType` / 重复 `factType` / 其它 query / 空值 → 400；空列表为 `{ facts: [], total: 0, truncated: false }` | 同上 |
| AT-WF-190 | 列表上限 | 超过 200 条时返回 200 条 + `total`（完整数量）+ `truncated: true`，不静默截断 | 同上 |
| AT-WF-191 | 候选详情 / run | 详情返回 `{ fact, run }`，`sourceVersionNo` 关联正确；候选与 run 跨章节 / 跨作品 / 随机 id → 404；非法 UUID → 400；run 的 `errorCode` 只回显稳定码 | 同上 |
| AT-WF-192 | 脱敏 | 提取 / 列表 / 详情 / run 的响应都不含正文、prompt、模型原始响应、`attemptToken`（键与值都不出现） | 同上 |
| AT-WF-193 | 只读 | GET 列表 / 详情 / run 前后：审计条数、run 行、候选行完全一致（不写审计、不改状态） | 同上 |
| AT-WF-194 | 客户端 | `apps/web/src/lib/api.ts` 提供 `extractChapterFactsFromApi` / `fetchChapterFacts` / `fetchChapterFactCandidate` / `fetchChapterFactRun` 与对应类型；CONTINUITY 错误码登记到 `ApiErrorCode` 与文案表 | 同上（类型检查） |
| AT-WF-195 | 迁移 | 本轮**不新增 migration**：空库仍为 11 迁移 / 20 表 / 10 触发器 | `pnpm db:deploy` |
| AT-WF-196 | 测试数 | 全量单测 **865**（852 + A2-B API 13）；浏览器 E2E 仍 **118**（本轮无 UI） | 全量 `pnpm test` |

### A2-B-REV-01 追加：默认 Mock Provider、配置错误映射与列表快照

> **三个缺口**：
> 1. `MODEL_PROVIDER=mock`（默认值）走通用 `MockProvider`，输出 `{ok:true}` 过不了
>    `factOutputSchema` → 默认配置下提取稳定 422，与"本地 / CI 无网络可运行"矛盾；
> 2. Provider 配置非法时 `ModelProviderError` 冒到 `authErrorResponse`，被当成未知异常 → 500；
> 3. 列表用 `count()` + `findMany()` 两条查询，可能落在不同快照 → `total < facts.length`、
>    `truncated` 与集合自相矛盾。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-197 | 默认 Mock | `MODEL_PROVIDER=mock` 使用**事实专用** Mock（`{"facts": []}`，`name=mock / model=mock-model`）：经真实 POST 路由首次 **201**、`factCount=0`、run `succeeded`、0 候选、1 条成功审计；同版本再次 POST **200** `created=false` 且仍只有 1 个 run | `apps/web/test/chapter-facts-api.test.ts` |
| AT-WF-198 | Mock 不读 Key / 不联网 | 即使设置了 `MODEL_API_KEY` 与不可达的 `MODEL_BASE_URL`，mock 仍 201 成功 | 同上 |
| AT-WF-199 | 配置错误映射 | `MODEL_PROVIDER=openai-compatible` 且缺 Base URL / 模型名 → **502 `CONTINUITY_EXTRACTION_FAILED`**；run / 候选 / 成功审计均为 0；响应不含 API Key、`MODEL_` 变量名、URL 或底层异常文案 | 同上 |
| AT-WF-200 | 列表快照 | 列表用**单条 SQL**（`COUNT(*) OVER()` + JOIN 成功 run + LIMIT 200）返回 total 与集合；并发提交新候选期间连续读取 40 次，每次 `total >= facts.length` 且 `truncated === total > facts.length`；205 条时 total 仍在 LIMIT 之前计算为 205 | 同上 |
| AT-WF-201 | 回归 | 201/200 幂等、四种 409、400/401/403/404、六类过滤、跨章节跨作品 404、脱敏、GET 只读、200 条硬上限全部不变 | 同上（既有 13 个用例） |
| AT-WF-202 | 测试数 | 全量单测 **868**（865 + 3）；浏览器 E2E 仍 **118**（本轮无 UI） | 全量 `pnpm test` |

## 29. Coordinator 创意工具与确认 API 验收（C1-B-A2）

> 对应 `docs/07` C1-B-A2、`docs/08` 第 36.10 节、任务卡
> `docs/tasks/C1-B-A2-coordinator-concept-tools.md`。
> 本轮只做后端闭环：Coordinator 1.1、`concept.generate` /
> `artifact.request_approval`、GET concept API 与 decision API；**不含 UI**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-203 | Coordinator 1.1 契约 | 四 action 与四 tool 严格配对；顶层 / `input` 未知字段拒绝；`focus` 1..2000 或 null；`artifactId` UUID、`revisionNo` 正整数；非本 action 字段必须为空；不安全文本拒绝；1.0.0 保持可用 | `packages/workflow/test/novel-coordinator.test.ts` |
| AT-WF-204 | 动态 allowedTools | 无 artifact / rejected → `ask_user` + `concept.generate` + `finish`；draft → `ask_user` + `artifact.request_approval` + `finish`；approved / pending_approval → `ask_user` + `finish`；waiting_approval 不运行 | `packages/workflow/test/novel-concept-runtime.test.ts` |
| AT-WF-205 | concept.generate 同事务 | 模型调用在事务外，完成后立即写 `call_kind='tool'` 遥测；artifact / revision 1 / step / run 同事务提交；下次读取 allowedTools 变为 approval 视图 | 同上 |
| AT-WF-206 | request approval | draft → `pending_approval`、run → `waiting_approval`；不调用模型；重复请求幂等，不新增 step 之外的副作用 | 同上 |
| AT-WF-207 | approved / rejected | approved 后 allowedTools 不含 `concept.generate`，继续生成被拒；rejected 后允许 revision N+1 并回到 draft；approved 为终态 | `packages/workflow/test/novel-concept-service.test.ts`、`novel-concept-runtime.test.ts` |
| AT-WF-208 | 回滚与旧请求隔离 | 模型失败不写 artifact / revision / step / 状态；旧 Worker 晚返回只保留遥测，不覆盖 artifact / step / run；跨作者无法生成 | `novel-concept-runtime.test.ts` |
| AT-WF-209 | GET concept API | 作者会话返回 artifact / 当前 revision / decision；不含 prompt / provider / 租约 / stateSummary；`no-store`；未登录 401、管理员 403、跨作者 / 不存在 / 畸形 id 404 | `apps/web/test/novel-concept-api.test.ts` |
| AT-WF-210 | decision API | 白名单 `{expectedVersion, revisionNo, decision}`；首次 201 且 run → queued 同事务；同决定重试 200 `deduplicated=true`；不同决定 409；未知字段 400；缺 Origin 403；401 / 403 / 404 | 同上 |
| AT-WF-211 | 版本 / 并发 | 旧 `expectedVersion` → 409 `NOVEL_ARTIFACT_VERSION_CONFLICT`；非当前 revision → 409 `NOVEL_ARTIFACT_DECISION_STALE`；并发同决定只产生 1 条 decision，返回 [200, 201] | `novel-concept-service.test.ts`、`novel-concept-api.test.ts` |
| AT-WF-212 | 幂等重试 | 同内容同步重试不新增 artifact revision / step；决策重复提交不重复更新 run 版本 | `novel-concept-runtime.test.ts`、`novel-concept-api.test.ts` |
| AT-WF-213 | 迁移与测试数 | **不新增 migration**：空库 16 migrations / 29 表 / 27 触发器 / 86 CHECK；全量单测 **1246**；浏览器 E2E **160**（本轮无 UI） | 全量 `pnpm test` + 空库迁移检查 |

---

## 30. Concept 候选 UI 与浏览器 E2E 验收（C1-B-A3）

> 对应 `docs/07` C1-B-A3、`docs/08` 第 36.11 节、任务卡
> `docs/tasks/C1-B-A3-concept-ui.md`。
> 本轮只做前端、Worker Mock 配置和 E2E；不改 Agent 契约、不改数据表。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-214 | Worker Mock 配置 | `NOVEL_COORDINATOR_MODE` 缺省 `mock-questions`；`mock-concept` 使 Coordinator 走 `concept.generate`；非法值在构造 Provider 前抛 `WorkerConfigError` 且不回显原值；production Provider 不受影响 | `apps/worker/test/config.test.ts`、`runtime.test.ts` |
| AT-WF-215 | 前端严格解析 | 合法 DTO 字段与 A2 GET 完全一致；未知顶层 / content 字段、非法 status / decision / revision、空 / 超长字段、数组数量越界全部拒绝；畸形成功响应映射 `INTERNAL_ERROR`；404 保留 `NOVEL_ARTIFACT_NOT_FOUND`；decision 请求只含三字段且 409 冲突码保留 | `apps/web/test/novel-concept-client.test.ts` |
| AT-WF-216 | 状态 / 门禁 / 版本 / 安全 | 四种候选状态都有稳定中文标签与说明；按钮只在 run `waiting_approval` + 候选 `pending_approval` 时可见；版本与 revision 直接来自服务端；old seq 判定；页面源码无 `dangerouslySetInnerHTML` | `apps/web/test/novel-concept-view.test.ts` |
| AT-WF-217 | 生成 / 批准 / 退回闭环 | 新小说 → Coordinator 生成候选 → 卡片显示 → 批准 → run 恢复 queued → completed；退回 → 提示等待重新生成 → revision 2 → 再批准 → completed；双击 / 同时点两个按钮只发一个 decision 请求 | `apps/web/e2e/novel-concept-flow.spec.ts` |
| AT-WF-218 | 冲突与信息态 | 409 / stale 提示并重新读取 run + artifact，再次批准成功；无候选 404 显示「还没有故事创意候选」；读取失败保留已有候选并显示局部「重新读取」 | 同上 |
| AT-WF-219 | 安全 / 生命周期 / 移动端 | `<script>` / `<img onerror>` 只显示原文且不生成元素 / 不执行；hidden 暂停轮询、visible 立即刷新 run + artifact；旧 run / artifact 迟到响应不覆盖新状态；375 宽不产生横向溢出 | 同上 |
| AT-WF-220 | 迁移与测试数 | **不新增 migration**：空库 16 migrations / 29 表 / 27 触发器 / 86 CHECK；全量单测 **1273**；浏览器 E2E **170** = 既有 160（`mock-questions`）+ 新增 10 条 Concept 用例（`mock-concept`） | 全量 `pnpm test` + 两段 Playwright + 空库迁移检查 |

## 31. Worldbuilding artifact 与 Agent 验收（C1-B-B1-A）

> 对应 `docs/07` C1-B-B1-A、`docs/08` 第 36.12 节、任务卡
> `docs/tasks/C1-B-B1-A-worldbuilding-artifact-agent.md`。
> 本轮只做 world artifact 类型、`novel.world@1.0.0`、Mock 与服务层；
> **不接 Coordinator / API / UI / E2E**（由 C1-B-B1-B 承接）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-221 | artifact type / schema CHECK 与交叉绑定 | `artifact_type` 只允许 `concept` / `world`；`schema_version` 只允许 `concept@1.0.0` / `world@1.0.0`；且必须一一对应：world artifact + `concept@1.0.0`（即使依赖是合法 approved concept）与 concept artifact + `world@1.0.0` 的 revision INSERT / current_revision 推进必须失败，事务回滚后 revision 与 `current_revision` 不变；正确配对（concept+concept、world+合法依赖+world）继续成功；未知值被数据库拒绝 | `packages/workflow/test/novel-world-service.test.ts`「world artifact 数据约束」 |
| AT-WF-222 | 依赖约束 | world revision 必须记录 `depends_on_artifact_id` / `depends_on_revision_no`；概念 revision 不允许携带依赖；自引用复合外键与触发器拒绝缺失 / 跨 run / 未批准 / 非当前 revision 的依赖 | 同上 |
| AT-WF-223 | World Agent 契约 | 严格输入 / 输出 Schema；`coreRules` 3..8、`locations` 3..10、`factions` 2..8、`constraints` 3..8、`openQuestions` 0..5；trim 非空、元素去重、长度受限；拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 / 写库意图 / 正文与人物档案类输出；失败统一 `AGENT_OUTPUT_INVALID` 且不回显内容 | `packages/workflow/test/novel-world-agent.test.ts` |
| AT-WF-224 | Mock 确定性 / 原文隔离 | `createNovelWorldMockProvider()` 不联网、不读时钟 / Key；两次输出一致；作者原文、knownFacts、focus、approvedConcept 的标记都不出现在输出中；输出通过同一严格校验 | 同上 |
| AT-WF-225 | 依赖门禁 | 无 approved concept / draft concept / rejected concept → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不调用模型、不写 artifact；模型输入只含 approved concept 当前 revision，rejected revision 内容不进入 | `novel-world-service.test.ts` |
| AT-WF-226 | revision / 幂等 / 终态 | 首个 world revision 1 并记录依赖；同内容同步重试 `deduplicated=true` 且不新增 revision；rejected 后 revision 2；approved 后 `NOVEL_ARTIFACT_ALREADY_APPROVED` 且不能继续生成 | 同上 |
| AT-WF-227 | 作者隔离 / 旧 Worker / 遥测 | 跨作者读取 / 决策统一 404；旧 Worker 晚返回只保留真实调用遥测，不写 world / step / run state；每次实际调用写 `call_kind='tool'` 脱敏遥测，成功 / 失败均保留 provider 已返回的安全元数据，不含 prompt / 原始输出 / Key | 同上 |
| AT-WF-228 | 迁移与测试数 | 新增 1 份 migration：空库 **17 migrations / 29 表 / 27 触发器 / 87 CHECK**；全量单测在既有 1273 基础上新增 world 用例；浏览器 E2E 仍 **170**（本轮无 UI） | 全量 `pnpm test` + 空库迁移检查 |

## 32. Worldbuilding Coordinator 与确认 API 验收（C1-B-B1-B1）

> 对应 `docs/07` C1-B-B1-B1、`docs/08` 第 36.13 节、任务卡
> `docs/tasks/C1-B-B1-B1-worldbuilding-runtime-api.md`。
> 本轮只做后端纵向切片：approved Concept → `world.generate` → World draft →
> 通用送审 → 作者批准 / 拒绝 → run queued；**不含 World UI / 新 E2E**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-229 | Coordinator 1.2 契约 | 四 action 与工具集合严格配对：`call_tool → concept.generate \| world.generate`；其余三组保持单工具；未知 action / tool / 字段、`input` 内额外工具名、`artifactType` 与危险文本全部拒绝；1.1 契约保留给历史测试，生产 Runtime 固定 1.2 | `packages/workflow/test/novel-world-coordinator.test.ts` |
| AT-WF-230 | 动态 allowedTools | 未 approved Concept 时 `world.generate` 不在 allowedTools；Runtime 在调用任何工具前以 `NOVEL_RUN_TOOL_NOT_ALLOWED` 拒绝模型伪造；Concept approved 且无 World 时才开放 `world.generate` | `packages/workflow/test/novel-world-runtime.test.ts` |
| AT-WF-231 | world.generate 事务 | approved Concept + 无 World → World Agent 调用在长事务外，artifact / revision / step / run 在同一事务提交；revision 记录 `world@1.0.0`、`novel.world` 与 concept 依赖；run 回到 queued、租约释放、step 与遥测同事务可见 | 同上 |
| AT-WF-232 | draft → 送审 → 终态 | World draft 下一轮只允许 `artifact.request_approval`；通用审批按数据库类型送审 world，不改动已 approved 的 Concept；作者批准后 run queued，再次运行可 `finish`；世界候选 approved 后不再开放生成 | 同上 |
| AT-WF-233 | 退回重做 | World rejected → 只重新生成 World revision N+1；Concept revision / 状态不变；同内容 `world.generate` 提交幂等且不新增 revision | 同上 |
| AT-WF-234 | 通用审批隔离 | 通用 decision 按数据库 `artifact_type` 分派；跨 run / 跨作者 / 随机 artifactId / 单类型审批入口伪造型统一 404；旧 Worker 晚返回只留真实调用遥测，不写 artifact / step / run | 同上 |
| AT-WF-235 | World GET API | `GET /api/novel-runs/:runId/artifacts/world` 只返回 12 个白名单字段，`Cache-Control: no-store`；不返回 stateSummary / prompt / provider / model / 租约 / step decision；未登录 401、管理员 403、跨作者 / 无候选 / 畸形 id 404 | `apps/web/test/novel-world-api.test.ts` |
| AT-WF-236 | 通用 decision API | 请求体只允许 `{expectedVersion, revisionNo, decision}`；`artifactType` / 未知字段 400；首次 201、同决定幂等 200、不同决定 409、旧 revision 409；并发同决定只产生一条 decision 且 run 只推进一次；Concept 走同一路由不回归；decision、artifact 状态与 run queued 同事务 | 同上 |
| AT-WF-237 | Mock 与配置 | `NOVEL_COORDINATOR_MODE=mock-world` 确定性顺序：无 Concept → concept.generate；draft → 送审；approved 无 World → world.generate；World draft → 送审；approved → finish；rejected 只重做对应类型；组合 Provider 按 system prompt 分派 Coordinator / Concept / World，未知 Agent 直接失败；非法值在构造 Provider 前安全失败 | `novel-world-coordinator.test.ts`、`apps/worker/test/config.test.ts`、`apps/worker/test/runtime.test.ts` |
| AT-WF-238 | 迁移与测试数 | 不新增 migration：空库 **17 migrations / 29 表 / 27 触发器 / 87 CHECK**；全量单测 **1343**；浏览器 E2E 回归 **170**（本卡不新增 UI 用例） | 全量 `pnpm test` + 两段 Playwright + 空库迁移检查 |

## 33. Worldbuilding 候选 UI 与浏览器 E2E 验收（C1-B-B1-B2）

> 对应 `docs/07` C1-B-B1-B2、`docs/08` 第 36.14 节、任务卡
> `docs/tasks/C1-B-B1-B2-worldbuilding-ui-e2e.md`。
> 本轮只做作者可见的 World 候选纵向切片；不改数据库、World Agent、
> Coordinator action 契约或正式设定写回。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-239 | World 内容严格解析 | 只接受 `overview` 1..600、`coreRules` 3..8×1..200、`locations` 3..10×1..120、`factions` 2..8×1..120、`history` 1..600、`constraints` 3..8×1..200、`openQuestions` 0..5×1..200；未知顶层 / content 字段、空串、超长、数量越界全部拒绝；`openQuestions` 空数组合法 | `apps/web/test/novel-world-client.test.ts` |
| AT-WF-240 | World Artifact DTO 严格性 | 状态枚举、`currentRevision === revisionNo`、`world@1.0.0`、`novel.world`、approved / rejected 与 decision 自洽、artifactId / runId / conceptArtifactId 为 UUID、conceptRevisionNo 正整数、decidedAt 可解析；未知字段（stateSummary / prompt / provider / 租约）全部拒绝；畸形成功响应收敛 `INTERNAL_ERROR` 且不回显原文；404 保留 `NOVEL_ARTIFACT_NOT_FOUND` | 同上 |
| AT-WF-241 | decision 请求与响应 | 只发送 `{expectedVersion, revisionNo, decision}`，不发送 `artifactType`；409 冲突码（version / stale / already decided / already approved / run version）原样保留；decision 响应复用通用严格解析 | 同上 |
| AT-WF-242 | 纯展示策略 | 四种 World 状态都有固定中文标签与说明；未到阶段使用固定等待文案；按钮门禁只在 run `waiting_approval` + World `pending_approval`；版本文字 `版本 vN · revision N`；404 归类信息态、冲突码触发重读、旧序号判定；页面源码无 `dangerouslySetInnerHTML` | `apps/web/test/novel-world-view.test.ts` |
| AT-WF-243 | 真实闭环 | 新小说 → Concept pending → 批准 → World pending（七个字段全部展示）→ 批准 → run completed；World 退回 → revision 2 → 再批准 → completed；同一候选双击 / 两按钮并发只发一次 decision | `apps/web/e2e/novel-world-flow.spec.ts` |
| AT-WF-244 | 冲突与信息态 | 409 / stale 提示后重新读取 run + concept + world，再次批准成功；无 World 404 显示「还没有世界观候选」；读取失败保留已加载候选并显示局部「重新读取」 | 同上 |
| AT-WF-245 | 安全 / 生命周期 / 移动端 | `<script>` / `<img onerror>` 在 World 字段只显示原文，不生成元素、不执行；hidden 暂停 run / concept / world 轮询，visible 立即刷新；旧 run / World 迟到响应不覆盖新状态；375 宽无横向溢出 | 同上 |
| AT-WF-246 | 阶段与门禁 | 未批准 Concept 时不读取、不展示可决定的 World，只显示固定等待态；World 按钮只在 run `waiting_approval` + World `pending_approval` 出现，run 或候选状态变化后消失 | 同上 |
| AT-WF-247 | 迁移与测试数 | **不新增 migration**：空库保持 **17 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；全量单测新增 27 条 World / UI 用例（web 523）；浏览器 E2E 新增 12 条 `@world` 用例，三段共 **182** | 全量 `pnpm test` + 三段 Playwright + 空库迁移检查 |

## 34. Characters artifact 与 Agent 验收（C1-B-B2-A）

> 对应 `docs/07` C1-B-B2-A、`docs/08` 第 36.15 节、任务卡
> `docs/tasks/C1-B-B2-A-characters-artifact-agent.md`。
> 本轮只做 characters artifact 类型、`novel.characters@1.0.0`、Mock 与服务层；
> **不接 Coordinator / API / UI / E2E**（由 C1-B-B2-B / B2-C 承接）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-248 | artifact type / schema CHECK 与交叉绑定 | `artifact_type` 只允许 `concept` / `world` / `characters`；`schema_version` 只允许 `concept@1.0.0` / `world@1.0.0` / `characters@1.0.0` 且与 artifact type 一一对应；characters artifact 不接受 concept / world schema，事务回滚后 revision 与 `current_revision` 不变；未知 type / schema 继续被数据库拒绝 | `packages/workflow/test/novel-characters-service.test.ts` |
| AT-WF-249 | 依赖约束 | characters revision 必须记录 `depends_on_artifact_id` / `depends_on_revision_no`，且依赖必须是同一 run / author、已 approved、current_revision 匹配的 **world**；characters 不允许直接依赖 concept；concept revision 不允许携带依赖；缺失 / 跨 run / draft / rejected / pending_approval world 一律拒绝并回滚 | 同上 |
| AT-WF-250 | Characters Agent 契约 | 严格输入 `requestText` / `knownFacts[]` / `authorFocus` / `approvedConcept` / `approvedWorld`；输出 `characters` 2..12、protagonist 1..3、`characterKey` 唯一 ASCII slug 2..32、`name` 唯一、personality 2..6 去重、relationships 0..12 且 targetKey 必须指向同一候选中的另一人物、不能自指 / 重复；未知字段、trim 空、越界与危险文本（HTML / Markdown / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 / 写库意图 / 正文类）统一 `AGENT_OUTPUT_INVALID`，不回显原文 | `packages/workflow/test/novel-characters-agent.test.ts` |
| AT-WF-251 | Mock 确定性与原文隔离 | `createNovelCharactersMockProvider()` 不联网、不读时钟 / Key；两次输出一致；至少包含 protagonist / antagonist / supporting 与相互引用关系；作者原文、knownFacts、focus、approvedConcept、approvedWorld 的标记都不出现在输出中；输出通过同一严格 Schema + 语义校验 | 同上 |
| AT-WF-252 | 依赖门禁与输入装配 | 无 approved world / draft world / rejected world / world 依赖的 concept 非 approved 当前 revision → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不调用模型、不写 artifact；模型输入只含 approved world 当前 revision 及其 pinned approved concept，rejected world / concept revision 内容不进入；pending world 由 run 状态先拦截 | `novel-characters-service.test.ts` |
| AT-WF-253 | revision / 幂等 / 终态 | 首个 characters revision 1 并记录 world 依赖；同内容同步重试 `deduplicated=true` 且不新增 revision；rejected 后 revision 2；approved 后 `NOVEL_ARTIFACT_ALREADY_APPROVED` 且不能继续生成；`requestCharactersApproval` 推进 draft → pending_approval / run → waiting_approval | 同上 |
| AT-WF-254 | 作者隔离 / 旧 Worker / 遥测 | 跨作者读取 / 决策统一 404；旧 Worker 晚返回只保留真实 `call_kind='tool'` 调用遥测，不写 characters / step / run state；成功 / 失败调用均保留 provider 已返回的安全元数据，不含 prompt / 原始输出 / Key | 同上 |
| AT-WF-255 | 不写回正式实体 | 角色候选提交 / 批准 / 拒绝均不创建 Work、Entity 或人物资料；正式写回留给后续阶段 | 同上 |
| AT-WF-256 | 迁移与测试数 | 新增 1 份 migration：空库 **18 migrations / 29 表 / 27 触发器 / 87 CHECK**；全量单测新增 46 条 characters 用例（25 Agent + 21 Service）；浏览器 E2E 回归 **182**（本卡无 UI） | 全量 `pnpm test` + 三段 Playwright + 空库迁移检查 |

## 35. Characters Coordinator 与 API 验收（C1-B-B2-B）

> 对应 `docs/07` C1-B-B2-B、`docs/08` 第 36.14 节、任务卡
> `docs/tasks/C1-B-B2-B-characters-runtime-api.md`。
> 本轮做 Coordinator 1.3、`characters.generate`、三链 allowedTools、通用审批扩展与
> GET API；**不含 UI / 浏览器 E2E**（由 C1-B-B2-C 承接）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-257 | Coordinator 1.2 冻结 | 1.2 输入 / 输出 Schema 的 tool 枚举固定为 5 个；`validateNovelCoordinatorActionV1_2` 拒绝 `characters.generate`；`AgentRunner` 在 1.2 Schema 层拒绝越界工具 | `packages/workflow/test/novel-characters-coordinator.test.ts` |
| AT-WF-258 | Coordinator 1.3 扩展 | 1.3 输入 / 输出 Schema 与语义校验接受 `characters.generate`；仍拒绝 action / tool 错配、未注册工具与非法 `input`；`promptVersion = 1.3.0` 且 Runtime 固定使用 | 同上 |
| AT-WF-259 | Characters Mock 与 Worker 配置 | `characters` 模式确定性驱动 concept → world → characters；characters rejected 只重做 characters；组合 Provider 按 `你是 novel.characters` 分派；`NOVEL_COORDINATOR_MODE=mock-characters` 被接受，非法值仍在构造 Provider 前失败 | 同上 + `apps/worker/test/runtime.test.ts` |
| AT-WF-260 | allowedTools 门禁 | 无 Concept / rejected → `concept.generate`；Concept draft → 送审；Concept approved + World 不存在 / rejected → `world.generate`；World approved + Characters 不存在 / rejected → `characters.generate`；Characters draft → 送审；pending / approved 不开放生成；**World 未 approved 时伪造 `characters.generate` 被 `NOVEL_RUN_TOOL_NOT_ALLOWED` 在调用前拒绝** | `packages/workflow/test/novel-characters-runtime.test.ts` |
| AT-WF-261 | characters.generate 落库 | 事务外 prepare、事务内 commit；artifact / revision / step / run 同事务；revision 记录 world 依赖 id / revision、schema `characters@1.0.0`、source `novel.characters`；run 回 queued、step / stateVersion 递增；`call_kind='tool'` 遥测一条 | 同上 |
| AT-WF-262 | 送审路由 | Characters draft 下一轮只允许 `artifact.request_approval`；送审后 characters → pending_approval、run → waiting_approval；Concept / World 状态不变；审批工具不调用模型 | 同上 |
| AT-WF-263 | 批准 / 退回路由 | 通用 decision 按数据库 `artifact_type` 路由 characters；批准后候选 approved、run queued；再次运行只允许 `ask_user` / `finish` 并 finish completed；退回后 only characters revision N+1，Concept / World 均保持 approved 且 revision 数不变 | 同上 |
| AT-WF-264 | 审批边界 | 跨 run、跨作者、随机 artifactId 不能决定 characters；状态与 run version 不变；错误码分别为 404 / `NOVEL_RUN_NOT_FOUND` / 404 | 同上 |
| AT-WF-265 | fence / 幂等 | Characters 模型调用期间被其它 Worker 抢占：旧 Worker 返回 lease-lost，只写调用遥测，不写 artifact / step / run；同内容 characters.generate `deduplicated=true` 且不新增 revision | 同上 |
| AT-WF-266 | GET Characters API | `GET /api/novel-runs/:runId/artifacts/characters` 只返回 12 个白名单字段与 `Cache-Control: no-store`；带 `worldArtifactId` / `worldRevisionNo`；不返回 prompt / provider / model / stateSummary / 租约；未登录 401、管理员 403、跨作者 / 畸形 id / 无候选 404 | `apps/web/test/novel-characters-api.test.ts` |
| AT-WF-267 | decision HTTP | 批准 characters 201 且 run queued 与 decision 同事务；重复同决定 200 幂等；不同决定 409；旧 revision 409；伪造型 / 未知字段 400；401 / 403 / 404；并发同决定只产生一个 decision、run 只推进一次 | 同上 |
| AT-WF-268 | web DTO | `parseChapterCharactersArtifact` / `parseChapterCharactersContent` 拒绝未知字段、空 / 超长、数量越界、非法 role / key、revision 不一致、schema / source agent 固定值、decision 与状态不自洽、非法 UUID / 时间戳；`fetchCharactersArtifact` 保留 404 错误码，畸形响应映射 `INTERNAL_ERROR` | `apps/web/test/novel-characters-client.test.ts` |
| AT-WF-269 | 无 UI | 本卡不修改页面，不新增浏览器 E2E；E2E 回归保持 **182** | 三段 Playwright |
| AT-WF-270 | 迁移与测试数 | **不新增 migration**：空库保持 **18 migrations / 29 表 / 27 触发器 / 87 CHECK**；workflow 601、web 538、全量 **1457**；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 三段 Playwright + 空库迁移检查 |

## 36. Characters 候选 UI 验收（C1-B-B2-C）

> 对应 `docs/07` C1-B-B2-C、`docs/08` 第 36.16 节、任务卡
> `docs/tasks/C1-B-B2-C-characters-ui-e2e.md`。
> 本轮只做作者可见的 Characters 纵向切片：**不新增 migration、不改后端契约**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-271 | decision client | `decideCharactersArtifact` POST 到通用 decision 路由，请求体只有 `expectedVersion` / `revisionNo` / `decision`；响应要求 `status === decision`、两个 UUID、正 revision / runVersion、合法时间戳、boolean `deduplicated`；未知字段与畸形响应收敛 `INTERNAL_ERROR`，409 稳定码原样保留 | `apps/web/test/novel-characters-client.test.ts` |
| AT-WF-272 | 状态 / 角色 / 版本文案 | 四状态标签与说明、protagonist / antagonist / supporting → 主角 / 反派 / 配角、`版本 vN · revision N`、`基于世界观版本 vN`、secret 为 null 显示「未填写故事内秘密」 | `apps/web/test/novel-characters-view.test.ts` |
| AT-WF-273 | 按钮双门禁 | 只有 run `waiting_approval` + artifact `pending_approval` 才显示批准 / 退回；run 未到确认点显示等待说明；draft / approved / rejected 均不显示按钮 | 同上 + `@characters` E2E「按钮只在正确…」 |
| AT-WF-274 | World 门禁 | World 未 approved 时只显示固定等待态，**不发起 Characters 请求**；World approved 后才读取 Characters | 同上 + `@characters` E2E「World 未批准…」 |
| AT-WF-275 | 角色卡展示 | 2..12 张按服务端顺序；role 徽章、name / characterKey、identity、appearance、personality、coreGoal、motivation、innerConflict、secret、growthArc、relationships 全部可见；`targetKey` 解析成同候选 name，未知显示「未知角色」；不显示 prompt / provider / model / stateSummary / step decision / 租约 / Key | `@characters` E2E + view 单测 |
| AT-WF-276 | 批准 / 退回 / 冲突 | 批准后 run 结束；退回后 revision + 1 并再次待确认；双击 / 同时点两个按钮只发一个 POST；409 / stale 提示后重新读取 run + Concept + World + Characters，不清空已有候选 | `@characters` E2E |
| AT-WF-277 | 请求隔离与生命周期 | run / Concept / World / Characters 各自独立单调序号 + AbortController；Characters 响应须同时通过四路序号与当前 approved World `artifactId + revisionNo` 校验；迟到旧响应不覆盖新状态；hidden 暂停、visible 立即刷新四处；卸载 abort 并清 timer / listener | `@characters` E2E「旧 run / World / Characters…」「页面隐藏…」 |
| AT-WF-278 | 信息态 / 安全 / 窄屏 | Characters 404 显示「还没有人物候选」而非错误；读取失败保留已有候选并提供局部重试；所有字段按纯文本渲染（script / img onerror 只显示原文，无 `dangerouslySetInnerHTML`）；375 宽无横向溢出 | view 单测 + `@characters` E2E |
| AT-WF-279 | 迁移与测试数 | **不新增 migration**：空库保持 **18 / 29 / 27 / 87**；web **559**、workflow 601、全量 **1478**；四段 E2E **196**（160 + 10 + 12 + 14）；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 四段 Playwright + 空库迁移检查 |

## 37. Plot artifact、Agent 与服务层验收（C1-B-B3-A）

> 对应 `docs/07` C1-B-B3-A、`docs/08` 第 36.17 节、任务卡
> `docs/tasks/C1-B-B3-A-plot-artifact-agent.md`。
> 本轮只做 Plot 候选域、`novel.plot`、Mock 与服务层；
> **不接 Coordinator / HTTP / UI / 新 E2E，不新增表。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-280 | 数据库约束 | `novel_artifacts_type_check` 只允许 `concept / world / characters / plot`；schema CHECK 只允许四个 `@1.0.0`；plot artifact 写入非 `plot@1.0.0` revision 整体回滚；`UNIQUE(run_id, artifact_type)`、append-only、decision 一致性、`current_revision = MAX`、approved 终态、复合外键均未放宽 | `packages/workflow/test/novel-plot-service.test.ts` |
| AT-WF-281 | plot 依赖 | plot revision 必须记录依赖；依赖只能是同一 run / author 的 approved characters 当前 revision；依赖 concept / world、缺失依赖、依赖 draft / rejected / pending characters 均被拒绝；characters 自身 world → concept 链失效时服务层返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` | 同上 |
| AT-WF-282 | 依赖门禁 | 无 / draft / rejected Characters 时 prepare 拒绝且不调用模型、不写 plot；pending_approval 时 run 已进入 `waiting_approval`，返回 `NOVEL_RUN_INVALID_STATE`；只读 approved 当前 revision，draft / rejected 内容不进入模型输入 | 同上 |
| AT-WF-283 | 输入投影 | 模型输入只含 `requestText` / `knownFacts` / `authorFocus` / 三类 approved 前置；`approvedCharacters` 只投影 characterKey / name / role / coreGoal / innerConflict，不包含 secret / relationships / prompt / provider / Key | 同上 + `novel-plot-agent.test.ts` |
| AT-WF-284 | Agent / Mock 契约 | 合法输出通过同一 Schema + 语义校验；拒绝未知字段、trim 空、ordinal 不从 1 连续、turningPoints 3..10 越界、subplots 0..6 / foreshadowing 0..10 / openQuestions 0..6 越界、characterKeys 悬空 / 重复 / 超量/ 为空、重复 title / label / question、HTML / Markdown / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 / 写库意图 / 正文 / 章节或分卷大纲 / Story Bible；错误不回显内容；Mock 确定性、至少 3 转折 + 1 支线 + 1 伏笔、key 命中 approved Characters、不复制作者原文 / 事实 / focus / 前置内容；语义失败保留安全 usage | `packages/workflow/test/novel-plot-agent.test.ts` |
| AT-WF-285 | revision / 幂等 / 终态 | 首次生成 revision 1 且记录 characters 依赖；同内容 `deduplicated=true` 不新增 revision；rejected 后可生成 revision 2 且旧 decision 保留；approved 后禁止继续生成（`NOVEL_ARTIFACT_ALREADY_APPROVED`） | `novel-plot-service.test.ts` |
| AT-WF-286 | 审批 / 隔离 / reader | 申请确认 `draft → pending_approval` + run `waiting_approval`；决定 `pending_approval → approved / rejected` 与 run `queued` 同事务；同决定幂等、不同决定 `NOVEL_ARTIFACT_ALREADY_DECIDED`；跨作者读取 / 申请 / 决定统一 404；typed reader 只接受 `artifact_type='plot'` 且校验 `plot@1.0.0` / `novel.plot`，同 run 的 concept / world / characters id、随机 id、跨 run、跨作者均 404 | 同上 |
| AT-WF-287 | 旧 Worker / 遥测 / 不写实体 | 模型调用期间角色候选被退回：旧 Worker commit 返回 `NOVEL_ARTIFACT_VERSION_CONFLICT`，不写 plot / step / run，只保留 `call_kind='tool'` 脱敏遥测；成功与非法输出各写一条遥测（失败保留 provider / model / usage / `AGENT_OUTPUT_INVALID`），不存 prompt / 原始输出 / Key；不创建 Work、不写正式 Entity、既有 Concept / World / Characters 候选与 revision 不被改写 | 同上 |
| AT-WF-288 | 迁移与测试数 | 新增 `20261108091000_c1b_b3a_plot_artifact`：空库 **19 migrations / 29 表 / 27 触发器 / 87 CHECK**；workflow **651**、db 10、web 559、全量 **1528**；四段浏览器 E2E 回归 **196** 不变；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 四段 Playwright + 空库迁移检查 |
| AT-WF-289 | 边界 | 不接 Coordinator / ToolWorkflow / HTTP / UI / 新 E2E；不创建 Work；不写回正式 Entity / Story Bible；不生成全书 / 分卷 / 章节大纲；不引入 RAG / 图谱 | 代码审查 |

## 38. Plot Coordinator 与确认 API 验收（C1-B-B3-B）

> 对应 `docs/07` C1-B-B3-B、`docs/08` 第 36.18 节、任务卡
> `docs/tasks/C1-B-B3-B-plot-runtime-api.md`。
> 本轮做 Coordinator 1.4、`plot.generate`、四链 allowedTools、通用审批扩展与
> Plot GET API；**不含 UI / 浏览器 E2E**（由 C1-B-B3-C 承接）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-290 | Coordinator 1.3 冻结 | `NOVEL_COORDINATOR_V1_3_TOOL_NAMES` / `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_3` 固定为 6 项且不含 `plot.generate`；1.3 输入 / 输出 Schema 与 `validateNovelCoordinatorActionV1_3` 只引用冻结集合；`promptVersion = 1.3.0` | `packages/workflow/test/novel-plot-coordinator.test.ts` |
| AT-WF-291 | Coordinator 1.4 扩展 | 1.4 输入 / 输出 Schema 与语义校验接受 `plot.generate`；工具集合只新增这一项；仍拒绝 action / tool 错配、未知工具 / 字段、危险文本与 `artifactType`；Runtime 固定使用 1.4；Prompt 明确 approved Characters 后才 Plot、draft 先送审、approved 终态、Plot 不是章节大纲 / Story Bible | 同上 |
| AT-WF-292 | mock-plot | `mock-plot` 确定性顺序：Concept → approve → World → approve → Characters → approve → `plot.generate` → 送审 → 批准后 finish；任一 rejected 只重做对应阶段；组合 Provider 按 `你是 novel.plot` 分派且未知 Agent 失败；`NOVEL_COORDINATOR_MODE=mock-plot` 被接受，非法值构造前失败 | 同上 + `apps/worker/test/runtime.test.ts` + `apps/worker/test/config.test.ts` |
| AT-WF-293 | allowedTools 门禁 | Concept 缺失 / rejected → `concept.generate`；Concept draft → 送审；Concept approved + World 缺失 / rejected → `world.generate`；World approved + Characters 缺失 / rejected → `characters.generate`；Characters approved + Plot 缺失 / rejected → `plot.generate`；Plot draft → 送审；Plot approved / 任一 pending_approval → 只允许 `ask_user` / `finish`；**Characters 未 approved 时伪造 `plot.generate` 被 `NOVEL_RUN_TOOL_NOT_ALLOWED` 在调用前拒绝；Plot draft 时再次 `plot.generate` 同样被拒绝** | `packages/workflow/test/novel-plot-runtime.test.ts` |
| AT-WF-294 | plot.generate 落库 | 事务外 prepare、事务内 commit；artifact / revision / step / run 同事务；revision 记录 characters 依赖 id / revision、schema `plot@1.0.0`、source `novel.plot`；run 回 queued、step / stateVersion 递增；`call_kind='tool'` 遥测一条；stateSummary 写 `plotArtifact` 与 `artifactVersions.plot` | 同上 |
| AT-WF-295 | 送审 / 批准 / 退回路由 | Plot draft 下一轮只允许 `artifact.request_approval`；通用 decision 按数据库 `artifact_type` 路由 plot；批准后 approved、run queued，再次运行只允许 `ask_user` / `finish` 并 completed；退回后 only Plot revision N+1，Concept / World / Characters 均保持 approved 且 revision 数不变 | 同上 |
| AT-WF-296 | 审批边界 | 跨 run、跨作者、随机 artifactId 不能决定 Plot；状态与 run version 不变；错误码分别为 404 / `NOVEL_RUN_NOT_FOUND` / 404 | 同上 |
| AT-WF-297 | fence / 幂等 / 依赖 | Plot 模型调用期间被其它 Worker 抢占：旧 Worker 返回 lease-lost，只写调用遥测，不写 Plot artifact / step / run；同内容 `plot.generate` `deduplicated=true` 且不新增 revision；Characters 缺失时 `preparePlotCandidate` 返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` | 同上 |
| AT-WF-298 | GET Plot API | `GET /api/novel-runs/:runId/artifacts/plot` 只返回 12 个白名单字段（含 `charactersArtifactId` / `charactersRevisionNo`）与 `Cache-Control: no-store`；不返回 prompt / provider / model / stateSummary / step decision / 租约 / 正文；未登录 401、管理员 403、跨作者 / 畸形 id / 无候选 404 | `apps/web/test/novel-plot-api.test.ts` |
| AT-WF-299 | decision HTTP | 批准 / 退回 Plot 201 且 run queued 与 decision 同事务；重复同决定 200 幂等；不同决定 / 旧 revision / 旧 expectedVersion 409；伪造型 / 未知字段 / 缺 decision 400；401 / 403 / 404 / 错误 Origin 403；并发同决定只产生一个 decision、run 只推进一次 | 同上 |
| AT-WF-300 | 不回归 | Concept / World / Characters 既有链路、审批与 UI 语义不变；Characters approved 后 allowedTools 从旧的 `ask_user` / `finish` 变为 `ask_user` / `plot.generate` / `finish`（1.4 契约变化，已同步用例） | `packages/workflow/test/novel-characters-runtime.test.ts` + 全量 |
| AT-WF-301 | 迁移与测试数 | **不新增 migration**：空库保持 **19 migrations / 29 表 / 27 触发器 / 87 CHECK**；workflow **670**、web **566**、worker 66、全量 **1554**（db 10）；四段浏览器 E2E 回归 **196** 不变；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 四段 Playwright + 空库迁移检查 |

## 39. Plot 候选 UI 与浏览器 E2E 验收（C1-B-B3-C）

> 对应 `docs/07` C1-B-B3-C、`docs/08` 第 36.19 节、任务卡
> `docs/tasks/C1-B-B3-C-plot-ui-e2e.md`。
> 本轮只做前端 Plot 候选卡与浏览器 E2E；**不改 Server / Runtime / API / 表结构**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-302 | content 严格解析 | 只接受 `premise / centralConflict / stakes / turningPoints / climax / resolution / subplots / foreshadowing / openQuestions`；未知字段、空白、超长（前提 300、转折描述 400 等）拒绝；转折 3..10、支线 ≤6、伏笔 ≤10、问题 ≤6；ordinal 为整数且从 1 连续递增；characterKeys 1..6、去重、引用当前 approved Characters | `apps/web/test/novel-plot-client.test.ts` |
| AT-WF-303 | DTO / decision 解析 | 只接受 12 个白名单字段；`currentRevision === revisionNo`、`plot@1.0.0`、`novel.plot`、UUID / 时间戳合法；approved / rejected 必须与 decision 值自洽，draft / pending 必须无 decision；畸形响应映射 `INTERNAL_ERROR` 500；decision 成功响应 status 必须等于 decision | 同上 |
| AT-WF-304 | decision client | `decidePlotArtifact` 只发送 `expectedVersion / revisionNo / decision` 三个字段；404 保留 `NOVEL_ARTIFACT_NOT_FOUND`；409 保留冲突码；畸形成功响应收敛 `INTERNAL_ERROR`；`fetchPlotArtifact` 校验 characterKeys 并带 `no-store` 读取 | 同上 |
| AT-WF-305 | 状态 / 版本 / 来源文案 | 四状态标签与说明固定；`版本 vN · revision N` 直接取服务端值；来源为 `基于人物候选版本 vN`；批准 / 退回提示区分；等待态文案不虚构候选 | `apps/web/test/novel-plot-view.test.ts` |
| AT-WF-306 | 门禁与按键 | 只有 Characters approved 才请求 Plot；按钮必须同时满足 run `waiting_approval` 与 Plot `pending_approval`；run 未到确认点显示等待说明；Plot 非 pending 时按钮消失 | 同上 + `e2e/novel-plot-flow.spec.ts` |
| AT-WF-307 | 五路请求隔离 | Plot 与 run / Concept / World / Characters 各自独立序号 + AbortController；旧 Plot / 旧 run 响应晚返回被抛弃；Plot 必须匹配当前 approved Characters 的 artifactId + revisionNo；依赖不匹配不展示 | `e2e/novel-plot-flow.spec.ts` |
| AT-WF-308 | 可见性生命周期 | 页面隐藏时五路全部暂停；恢复可见立即补一次并重置退避；隐藏期间请求数不增长 | 同上 |
| AT-WF-309 | 信息态 / 局部错误 | 404 显示「还没有 Plot 候选」而非错误；读取失败保留已有候选并显示局部错误；重新读取后恢复且不清空内容 | 同上 |
| AT-WF-310 | 纯文本与窄屏 | `<script>` / `<img onerror>` 只作为文本显示，不注入节点、不执行；375 × 800 无横向溢出 | 同上 + `novel-plot-view.test.ts` |
| AT-WF-311 | 真实闭环 | 真实 web + `mock-plot` Worker：Concept → World → Characters → Plot 全字段展示（前提 / 冲突 / 赌注 / 转折 / 高潮 / 收束 / 支线 / 伏笔 / 问题 / 版本 / 来源），批准后 run 结束 | `e2e/novel-plot-flow.spec.ts` |
| AT-WF-312 | 退回与并发 | 退回后新 revision v2 再确认与批准；双击 / 同时点批准退回只发一个 decision；409 / stale 提示后重读五路再批准成功 | 同上 |
| AT-WF-313 | parser 拒绝与名称解析 | ordinal 非连续、第 11 个转折、悬空 characterKey 均显示局部错误且不回显原始内容；合法 characterKey 解析为人物名，界面不回显原始 key（未知 key 回退「未知角色」由单测覆盖） | 同上 |
| AT-WF-314 | 迁移与测试数 | **不新增 migration**：空库保持 **19 migrations / 29 表 / 27 触发器 / 87 CHECK**；workflow **670**、web **597**（新增 31）、worker 66、全量 **1585**；五段浏览器 E2E **210**（196 + 14 `@plot`）；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 五段 Playwright + 空库迁移检查 |
| AT-WF-315 | 边界 | 不改 Server / Coordinator / Runtime / API / 表结构；不生成 Work、章节 / 分卷 / 全书大纲、Story Bible 或正式 Entity；不引入新依赖；不推送远端 | 代码审查 + `git diff` |

## 40. Master Outline artifact、Agent 与服务层验收（C1-B-C-A）

> 对应 `docs/07` C1-B-C-A、`docs/08` 第 36.20 节、任务卡
> `docs/tasks/C1-B-C-A-master-outline-artifact-agent.md`。
> 本轮只做 Master Outline 候选域、`novel.outline.master`、Mock 与服务层；
> **不接 Coordinator / Runtime / HTTP / UI / 新 E2E，不新增表。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-316 | 数据库约束 | `novel_artifacts_type_check` 只允许 `concept / world / characters / plot / master_outline`；schema CHECK 只允许五个 `@1.0.0`；master_outline artifact 写入非 `master_outline@1.0.0` revision 整体回滚；`UNIQUE(run_id, artifact_type)`、append-only、decision 一致性、`current_revision = MAX`、approved 终态、复合外键均未放宽 | `packages/workflow/test/novel-master-outline-service.test.ts` |
| AT-WF-317 | master_outline 依赖 | master_outline revision 必须记录依赖；依赖只能是同一 run / author 的 approved plot 当前 revision；依赖 draft / rejected / 旧 plot revision、concept / world / characters 等异类型 artifact 均被数据库拒绝并整体回滚 | 同上 |
| AT-WF-318 | 依赖门禁 | 无 / draft / rejected / pending_approval Plot 时 prepare 拒绝且不调用模型、不写 master_outline；approved Plot 的 characters → world → concept 间接依赖链在 prepare 阶段重新校验，断点返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` | 同上 |
| AT-WF-319 | 输入投影 | 模型输入只含 `requestText` / `authorFocus` / 四类 approved 当前 revision（concept / world / characters / plot）；只读 approved 当前 revision，draft / rejected / 旧 revision 不进入模型；不含 prompt / provider / model / Key / 数据层字段 | 同上 + `novel-master-outline-agent.test.ts` |
| AT-WF-320 | Agent / Mock 契约 | 合法输出通过同一 Schema + 语义校验；拒绝未知字段、trim 空、ordinal 不从 1 连续、acts 3..7 / characterArcs 1..8 / themes 1..6 / openQuestions 0..6 越界、悬空 / 重复 characterKey、重复 act title / theme / question、HTML / Markdown / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 / 写库意图 / 正文片段 / 章节场景表 / 逐章计划 / Volume / Chapter Outline / Story Bible；错误不回显内容；Mock 确定性、固定 3 幕、只引用 approved characterKey、不复制上游正文 / requestText / focus；组合 Mock Provider 按 `你是 novel.outline.master` 分派 | `packages/workflow/test/novel-master-outline-agent.test.ts` |
| AT-WF-321 | revision / 幂等 / 终态 | 首次生成 revision 1 且记录 approved plot 依赖；同内容 `deduplicated=true` 不新增 revision；rejected 后可生成 revision 2 且仍依赖同一 plot；approved 后禁止继续生成（`NOVEL_ARTIFACT_ALREADY_APPROVED`） | `novel-master-outline-service.test.ts` |
| AT-WF-322 | 审批 / 隔离 / reader | 申请确认 `draft → pending_approval` + run `waiting_approval`；决定 `pending_approval → approved / rejected` 与 run `queued` 同事务；同决定幂等、不同决定 `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 revision / 非 waiting 状态 stale、`expectedVersion` 冲突；typed reader 只接受 `artifact_type='master_outline'` 且校验 `master_outline@1.0.0` / `novel.outline.master`，同 run 的 plot id、随机 id、跨 run、跨作者均 404；by-run 只返回 master_outline | 同上 |
| AT-WF-323 | 旧 Worker / 遥测 / 不写实体 | 模型调用期间 run 状态或 plot 当前 revision 变化：旧 Worker commit 返回 `NOVEL_ARTIFACT_VERSION_CONFLICT` / `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不写 master_outline / step / run，只保留 `call_kind='tool'` 脱敏遥测；成功与非法输出各写一条遥测（失败保留 provider / model / usage / 错误码），不存 prompt / 原始输出 / Key；不创建 Work、不写正式 Entity / Story Bible / Volume / Chapter Outline | 同上 |
| AT-WF-324 | 迁移与测试数 | 新增 `20261109091000_c1b_c_a_master_outline_artifact`：空库 **20 migrations / 29 表 / 27 触发器 / 87 CHECK**；workflow **716**（新增 44 + REV-01 2）、db 10、web 597、worker 66、全量 **1631**；五段浏览器 E2E 回归 **210** 不变；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 五段 Playwright + 空库迁移检查 |
| AT-WF-325 | 边界 | 不接 Coordinator / ToolWorkflow / HTTP / UI / 新 E2E；不创建 Work；不写回正式 Entity / Story Bible；不生成全书 / 分卷 / 章节大纲 / 逐章计划；不引入 RAG / 图谱；不新增表 / 列；不推送远端 | 代码审查 |
| AT-WF-326 | REV-01：通用审批不支持 master_outline | 对 master_outline draft 直接调用 `commitArtifactApprovalInTx` 返回 `NOVEL_ARTIFACT_NOT_FOUND`；artifact 仍 `draft`，run 状态与 `state_version` 不变 | `novel-master-outline-service.test.ts` |
| AT-WF-327 | REV-01：通用 decision 不支持 master_outline | 对 master_outline `pending_approval` 直接调用 `decideArtifact` 返回 `NOVEL_ARTIFACT_NOT_FOUND`；不新增 decision，artifact 仍 `pending_approval`，run 仍 `waiting_approval` 且版本不变 | 同上 |
| AT-WF-328 | REV-01：边界证据 | `artifact-approval.ts` 不含 `master_outline` / `MASTER_OUTLINE` / `commitMasterOutline` / `decideMasterOutline`；`ArtifactApprovalResult.artifactType` 与两个分派函数只支持 concept / world / characters / plot；既有 HTTP decision route 与 web client / UI 未修改；direct service 四个函数保留 | `git grep` + 代码审查 |

## 41. Volume Outline artifact、Agent 与服务层验收（C1-B-C-B）

> 对应 `docs/07` C1-B-C-B、`docs/08` 第 36.21 节、任务卡
> `docs/tasks/C1-B-C-B-volume-outline-artifact-agent.md`。
> 本轮只做 Volume Outline 候选域、`novel.outline.volume`、Mock 与服务层；
> **不接 Coordinator / Runtime / HTTP / UI / 新 E2E，不新增表。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-329 | 数据库约束 | `novel_artifacts_type_check` 只允许 `concept / world / characters / plot / master_outline / volume_outline`；schema CHECK 只允许六个 `@1.0.0`；volume_outline artifact 写入非 `volume_outline@1.0.0` revision 整体回滚；`UNIQUE(run_id, artifact_type)`、append-only、decision 一致性、`current_revision = MAX`、approved 终态、复合外键均未放宽 | `packages/workflow/test/novel-volume-outline-service.test.ts` |
| AT-WF-330 | volume_outline 依赖 | volume_outline revision 必须记录依赖；依赖只能是同一 run / author 的 approved master_outline 当前 revision；依赖 draft / rejected / 旧 master_outline revision、plot 等异类型 artifact 均被数据库拒绝并整体回滚 | 同上 |
| AT-WF-331 | 依赖门禁 | 无 / draft / rejected / pending_approval Master Outline 时 prepare 拒绝且不调用模型、不写 volume_outline；approved Master Outline 的 plot → characters → world → concept 间接依赖链在 prepare 阶段重新校验，断点返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` | 同上 |
| AT-WF-332 | 输入投影 | 模型输入只含 `requestText` / `authorFocus` / 五类 approved 当前 revision（concept / world / characters / plot / master_outline）；只读 approved 当前 revision，draft / rejected / 旧 revision 不进入模型；不含 prompt / provider / model / Key / 数据层字段 | 同上 + `novel-volume-outline-agent.test.ts` |
| AT-WF-333 | Agent / Mock 契约 | 合法输出通过同一 Schema + 语义校验；拒绝未知字段、trim 空、volumes 1..12、ordinal 不从 1 连续、title / openQuestions / 卷内 characterKey 重复、悬空 characterKey、HTML / Markdown / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 / 写库意图 / 正文片段 / 章节场景表 / 逐章计划 / Chapter Outline / Story Bible；错误不回显内容；Mock 确定性、固定 3 个连续卷、只引用 approved characterKey、不复制上游正文 / requestText / focus；组合 Mock Provider 按 `你是 novel.outline.volume` 分派 | `packages/workflow/test/novel-volume-outline-agent.test.ts` |
| AT-WF-334 | revision / 幂等 / 终态 | 首次生成 revision 1 且记录 approved master_outline 依赖；同内容 `deduplicated=true` 不新增 revision；rejected 后可生成 revision 2 且仍依赖同一 master_outline；approved 后禁止继续生成（`NOVEL_ARTIFACT_ALREADY_APPROVED`） | `novel-volume-outline-service.test.ts` |
| AT-WF-335 | 审批 / 隔离 / reader | 申请确认 `draft → pending_approval` + run `waiting_approval`；决定 `pending_approval → approved / rejected` 与 run `queued` 同事务；同决定幂等、不同决定 `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 revision / 非 waiting 状态 stale、`expectedVersion` 冲突；typed reader 只接受 `artifact_type='volume_outline'` 且校验 `volume_outline@1.0.0` / `novel.outline.volume`，同 run 的 master_outline id、随机 id、跨 run、跨作者均 404；by-run 只返回 volume_outline | 同上 |
| AT-WF-336 | 旧 Worker / 遥测 / 不写实体 | 模型调用期间 run 状态或 master_outline 当前 revision 变化：旧 Worker commit 返回 `NOVEL_ARTIFACT_VERSION_CONFLICT` / `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不写 volume_outline / step / run，只保留 `call_kind='tool'` 脱敏遥测；成功与非法输出各写一条遥测（失败保留 provider / model / usage / 错误码），不存 prompt / 原始输出 / Key；不创建 Work、不写正式 Entity / Story Bible / Chapter Outline | 同上 |
| AT-WF-337 | 迁移与测试数 | 新增 `20261109093000_c1b_c_b_volume_outline_artifact`：空库 **21 migrations / 29 表 / 27 触发器 / 87 CHECK**；五段浏览器 E2E 回归 **210** 不变；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 五段 Playwright + 空库迁移检查 |
| AT-WF-338 | 边界 | 不接 Coordinator / allowedTools / ToolWorkflow / Runtime / generic artifact approval / HTTP / UI / 新 E2E；不创建 Work；不写回正式 Entity / Story Bible；不生成 Chapter Outline / 逐章场景表；不引入 RAG / 图谱；不新增表 / 列；不推送远端 | 代码审查 + `git grep` |
| AT-WF-339 | 通用审批不支持 volume_outline | 对 volume_outline draft 调用 `commitArtifactApprovalInTx`、对 `pending_approval` 调用 `decideArtifact` 均返回 `NOVEL_ARTIFACT_NOT_FOUND`，且 artifact / run 状态与 `state_version` 不变、不新增 decision；`packages/workflow/src/novel/artifact-approval.ts` 不含 `volume_outline` / `VOLUME_OUTLINE` | 同上 |

## 42. Chapter Outline artifact、Agent 与服务层验收（C1-B-C-C）

> 对应 `docs/07` C1-B-C-C、`docs/08` 第 36.22 节、任务卡
> `docs/tasks/C1-B-C-C-chapter-outline-artifact-agent.md`。
> 本轮只做 Chapter Outline 候选域、`novel.outline.chapter`、Mock 与服务层；
> **不接 Coordinator / Runtime / HTTP / UI / 新 E2E，不新增表。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-340 | 数据库约束 | `novel_artifacts_type_check` 只允许 `concept / world / characters / plot / master_outline / volume_outline / chapter_outline`；schema CHECK 只允许七个 `@1.0.0`；chapter_outline artifact 写入非 `chapter_outline@1.0.0` revision 整体回滚；`UNIQUE(run_id, artifact_type)`、append-only、decision 一致性、`current_revision = MAX`、approved 终态、复合外键均未放宽 | `packages/workflow/test/novel-chapter-outline-service.test.ts` |
| AT-WF-341 | chapter_outline 依赖 | chapter_outline revision 必须记录依赖；依赖只能是同一 run / author 的 approved volume_outline 当前 revision；依赖 draft / rejected / 旧 volume_outline revision、master_outline 等异类型 artifact 均被数据库拒绝并整体回滚 | 同上 |
| AT-WF-342 | 依赖门禁 | 无 / draft / rejected / pending_approval Volume Outline 时 prepare 拒绝且不调用模型、不写 chapter_outline；approved Volume Outline 的 master_outline → plot → characters → world → concept 间接依赖链在 prepare 阶段重新校验，断点返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED` | 同上 |
| AT-WF-343 | 输入投影 | 模型输入只含 `requestText` / `authorFocus` / 六类 approved 当前 revision（concept / world / characters / plot / master_outline / volume_outline）；只读 approved 当前 revision，draft / rejected / 旧 revision 不进入模型；不含 prompt / provider / model / Key / 数据层字段 | 同上 + `novel-chapter-outline-agent.test.ts` |
| AT-WF-344 | Agent / Mock 契约 | 合法输出通过同一 Schema + 语义校验；拒绝未知字段、trim 空、volumes 与 approved Volume Outline 卷数 / ordinal / 顺序不一致、chapterNo 不按全书连续递增、title 全书重复、scenes.ordinal 不连续、悬空 / 重复 characterKey、foreshadowing / openQuestions 重复、HTML / Markdown / 代码围栏 / SQL / Prisma / 路径 / shell / 工具名 / 写库意图 / 正文片段 / 完整对白稿 / Story Bible / 分卷大纲替代稿；错误不回显内容；Mock 确定性、严格跟随 approved 分卷、每卷固定 3 章、chapterNo 全书连续、scene ordinal 连续、只引用 approved characterKey、不复制上游正文 / requestText / focus；组合 Mock Provider 按 `你是 novel.outline.chapter` 分派 | `packages/workflow/test/novel-chapter-outline-agent.test.ts` |
| AT-WF-345 | revision / 幂等 / 终态 | 首次生成 revision 1 且记录 approved volume_outline 依赖；同内容 `deduplicated=true` 不新增 revision；rejected 后可生成 revision 2 且仍依赖同一 volume_outline；approved 后禁止继续生成（`NOVEL_ARTIFACT_ALREADY_APPROVED`） | `novel-chapter-outline-service.test.ts` |
| AT-WF-346 | 审批 / 隔离 / reader | 申请确认 `draft → pending_approval` + run `waiting_approval`；决定 `pending_approval → approved / rejected` 与 run `queued` 同事务；同决定幂等、不同决定 `NOVEL_ARTIFACT_ALREADY_DECIDED`、旧 revision / 非 waiting 状态 stale、`expectedVersion` 冲突；typed reader 只接受 `artifact_type='chapter_outline'` 且校验 `chapter_outline@1.0.0` / `novel.outline.chapter`，同 run 的 volume_outline id、随机 id、跨 run、跨作者均 404；by-run 只返回 chapter_outline | 同上 |
| AT-WF-347 | 旧 Worker / 遥测 / 不写实体 | 模型调用期间 run 状态或 volume_outline 当前 revision 变化：旧 Worker commit 返回 `NOVEL_ARTIFACT_VERSION_CONFLICT` / `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不写 chapter_outline / step / run，只保留 `call_kind='tool'` 脱敏遥测；成功与非法输出各写一条遥测（失败保留 provider / model / usage / 错误码），不存 prompt / 原始输出 / Key；不创建 Work、不写正式 Entity / Story Bible / 正式 Chapter / 正文 | 同上 |
| AT-WF-348 | 迁移与测试数 | 新增 `20261109100000_c1b_c_c_chapter_outline_artifact`：空库 **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；五段浏览器 E2E 回归 **210** 不变；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 五段 Playwright + 空库迁移检查 |
| AT-WF-349 | 边界 | 不接 Coordinator / allowedTools / ToolWorkflow / Runtime / generic artifact approval / HTTP / UI / 新 E2E；不创建 Work；不写回正式 Entity / Story Bible / 正式 Chapter / 正文；不生成逐章场景表渲染或章节正文任务；不引入 RAG / 图谱；不新增表 / 列；不推送远端 | 代码审查 + `git grep` |
| AT-WF-350 | 通用审批对 chapter_outline 的阶段边界（已由 C1-B-C-D 取代） | C1-B-C-C 当时要求 `commitArtifactApprovalInTx` / `decideArtifact` 返回 `NOVEL_ARTIFACT_NOT_FOUND`；C1-B-C-D 起改为按数据库 `artifact_type` 正常分派，见第 43 节 AT-WF-355 / AT-WF-359 | `packages/workflow/test/novel-chapter-outline-service.test.ts`（已更新为接入语义） |

## 43. 三级大纲 Runtime 与 API 验收（C1-B-C-D）

> 对应 `docs/07` C1-B-C-D、`docs/08` 第 36.23 节、任务卡
> `docs/tasks/C1-B-C-D-outline-runtime-api.md`。
> 本轮只做 Coordinator 1.5、三个 outline ToolWorkflow、七层动态 allowedTools、
> 七类通用审批 / decision 与三个只读 GET API；**不做大纲 UI / 决策按钮 /
> 浏览器 E2E，不绑定 Work，不新增 migration。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-351 | Coordinator 1.5 契约 | 1.5 接受三个 outline 工具与 `focus`；1.4 拒绝 outline 工具；错误 action / tool 配对、多余 input 字段、未知工具一律 rejected；`NOVEL_COORDINATOR_V1_4_TOOL_NAMES` 与 `NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_4` 仍是 7 工具冻结集合 | `packages/workflow/test/novel-outline-coordinator.test.ts` |
| AT-WF-352 | 七层动态 allowedTools | Plot approved + Master 缺失 / rejected → `outline.master.generate`；Master draft → `artifact.request_approval`；pending / approved 不开放生成；Master approved → Volume 生成；Volume approved → Chapter 生成；Chapter draft → 送审；Chapter approved → 仅 `ask_user` / `finish`；前置未 approved 时下一层生成工具不在白名单 | 同上 |
| AT-WF-353 | Master 生成事务 | artifact / revision / step / run 同事务；stateSummary 写 `masterOutlineArtifact` 与 `artifactVersions.master_outline`；成功写 `call_kind='tool'` 脱敏遥测；step inputHash 不含 requestText | 同上 |
| AT-WF-354 | Volume / Chapter 生成门禁 | 缺少 approved master_outline / volume_outline 当前 revision 时返回 `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`，不写 artifact / revision / step / run | 同上 |
| AT-WF-355 | 通用审批七类 | `commitArtifactApprovalInTx` / `decideArtifact` 按数据库 `artifact_type` 接受 concept / world / characters / plot / master_outline / volume_outline / chapter_outline；跨作者 `NOVEL_RUN_NOT_FOUND`、错 run / 随机 id 404 | 同上 + `apps/web/test/novel-outline-artifacts-api.test.ts` |
| AT-WF-356 | 审批幂等 / 冲突 / fence | 同内容幂等不新增 revision；rejected 后 revision N+1；approved 拒绝继续生成；旧 revision `NOVEL_ARTIFACT_DECISION_STALE`；旧 run version `NOVEL_ARTIFACT_VERSION_CONFLICT`；非 waiting 409 | `novel-outline-coordinator.test.ts` |
| AT-WF-357 | request_approval 分派 | 只更新对应 outline 的 stateSummary 引用，不串改其它已批准层 | 同上 |
| AT-WF-358 | 三个只读 GET API | 作者会话 200 + `Cache-Control: no-store`；只返回 direct reader view 白名单（含该层已批准上游依赖 id / revision）；未登录 401、管理员 403；跨作者 / 错 run / 畸形 id / 不存在候选 404；响应不含 stateSummary / prompt / provider / model / step / 租约 / requestText / rawResponse | `apps/web/test/novel-outline-artifacts-api.test.ts` |
| AT-WF-359 | decision 请求体白名单 | 通用 decision POST 接受 chapter_outline 等大纲候选；请求体携带 `artifactType` 返回 400；批准后 artifact / decision / run 状态一致 | 同上 |
| AT-WF-360 | Mock outlines 全链 | `mock-outlines` 按 Concept → World → Characters → Plot → Master → Volume → Chapter 顺序推进，各自 approve 后 `finish`；rejected 只重做对应层；不联网、不读时钟、不回显原文 | `novel-outline-coordinator.test.ts` |
| AT-WF-361 | 迁移与测试数 | 无新增 migration；空库保持 **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；五段浏览器 E2E 回归 **210** 不变；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 五段 Playwright + 空库迁移检查 |
| AT-WF-362 | 边界 | 不新增大纲 UI / 决策按钮 / 浏览器 E2E；不绑定 Work；不写 Story Bible / Entity / 正文；不新增表 / 列 / migration；不引入 RAG / 图谱；不推送远端 | 代码审查 + `git grep` |

## 44. 三级大纲候选 UI 与浏览器 E2E 验收（C1-B-C-E）

> 对应 `docs/07` C1-B-C-E、`docs/08` 第 36.24 节、任务卡
> `docs/tasks/C1-B-C-E-outline-ui-e2e.md`。
> 本轮只做大纲候选卡片、决策按钮、八路请求隔离与浏览器 E2E；**不做 Work 绑定、
> Story Bible / 正式 Entity、正文 / 逐章场景表，不新增 migration / API。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-363 | 三类 DTO 严格解析 | Master / Volume / Chapter 领取 12 字段白名单；未知字段、错误 schema / source、`revisionNo !== currentRevision`、状态与 decision 不自洽一律 `INTERNAL_ERROR` 500；404 保留 `NOVEL_ARTIFACT_NOT_FOUND` | `apps/web/test/novel-outline-client.test.ts` |
| AT-WF-364 | Master 内容校验 | title ≤100、logline / centralQuestion ≤300、themes 1..6 且去重、ending ≤600、openQuestions 0..6；characterArcs 1..8 且 characterKey 去重并命中 approved Characters；acts 3..7 且 ordinal 从 1 连续 | 同上 |
| AT-WF-365 | Volume 内容校验 | overview ≤600、volumes 1..12 且 ordinal 连续、title ≤80、purpose ≤300、coreConflict / escalation / climax / outcome ≤400；characterKeys 1..6 去重且命中 approved Characters；openQuestions 0..6 | 同上 |
| AT-WF-366 | Chapter 内容校验 | volumes 必须与 approved Volume 的卷数 / ordinal / 顺序完全一致；每卷 chapters 1..20；chapterNo 全书连续且 ≤240；title 全书唯一；scenes 1..5 且 ordinal 连续；foreshadowing 0..4；characterKeys 1..6 命中 approved Characters | 同上 |
| AT-WF-367 | decision 契约 | 只发送 `expectedVersion` / `revisionNo` / `decision` 三字段；409 稳定错误码原样保留；畸形成功响应收敛 `INTERNAL_ERROR` | 同上 |
| AT-WF-368 | 三卡字段与展示 | Master 展示书名 / 简介 / 主题 / 核心问题 / 人物弧光 / 幕结构 / 结局 / 问题 / 版本 / 决定时间；Volume 展示概览 / 分卷 / 问题；Chapter 展示概览 / 卷 / 章 / 场景 / 伏笔 / 人物；characterKey 解析为当前 Characters 名称，未知 key 显示固定安全文案；acts / volumes / chapters / scenes 按 ordinal 稳定排序 | `apps/web/test/novel-outline-view.test.ts` + `apps/web/e2e/novel-outline-flow.spec.ts` |
| AT-WF-369 | 依赖与来源 | Master 仅在 Plot approved 后加载，展示 `基于剧情版本 vN`；Volume 仅在 Master approved 后加载，展示 `基于全书结构版本 vN`；Chapter 仅在 Volume approved 后加载，展示 `基于分卷结构版本 vN`；依赖 artifactId + revisionNo 任一不匹配时不展示候选 | 同上 |
| AT-WF-370 | 按钮双门禁 | 批准 / 退回按钮只在 run `waiting_approval` + 候选 `pending_approval` 时出现；run 为非 waiting_approval 时显示“等待创作流程进入确认阶段”；同一候选双击 / 同时点两个按钮只发一个 decision | `apps/web/e2e/novel-outline-flow.spec.ts` |
| AT-WF-371 | 状态与决策结果 | 四状态中文标签 / 说明完整；批准提示下一层生成中，退回明确提示等待重新生成；批准 / 退回成功后更新本地状态并重读；409 / stale 提示并重读，不清空已有候选 | 同上 |
| AT-WF-372 | 八路请求隔离 | run / Concept / World / Characters / Plot / Master / Volume / Chapter 各自独立单调序号 + AbortController；旧 run / 旧 revision / 旧候选晚返回不覆盖新状态；页面隐藏暂停八路，恢复可见立即刷新并重置退避 | 同上（迟到 Master / run 用例） |
| AT-WF-373 | 缺失与局部错误 | 上游未 approved、候选 404 时下游不请求、不展示；404 显示“还没有候选”信息态；读取失败保留上一次成功候选并显示局部错误与重试 | 同上 |
| AT-WF-374 | 纯文本与安全 | 标题 / 主题 / 幕 / 场景等全部按纯文本渲染，`<script>` / `<img onerror>` 只显示原文；页面不使用 `dangerouslySetInnerHTML`；响应与页面不出现口令、邮箱、Cookie、token、prompt、provider / model | `novel-outline-view.test.ts` + `novel-outline-flow.spec.ts` |
| AT-WF-375 | Mock outlines 闭环 | `mock-outlines` 下 Concept → World → Characters → Plot → Master → Volume → Chapter 逐层批准后 run 结束；退回 Master / Volume / Chapter 分别产生 revision 2，下一层来源版本指向 v2；日期与 `revisionNo` 来自服务端 | `novel-outline-flow.spec.ts`（真实 Worker 用例） |
| AT-WF-376 | 迁移与测试数 | 无新增 migration；空库保持 **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；全量单测 **1775**（web 638 / workflow 819 / works 132 / auth 95 / worker 66 / shared 15 / db 10）；六段浏览器 E2E **227**；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-377 | 边界 | 不绑定 Work；不写 Story Bible / Entity / 正文 / 逐章场景表；不新增表 / 列 / migration；不引入 RAG / 图谱；不推送远端 | 代码审查 + `git grep` |

---

## 45. 一次性 Work 绑定核心验收（C1-B-D-A）

> 对应 `docs/07` C1-B-D-A、`docs/08` 第 36.25 节、任务卡
> `docs/tasks/C1-B-D-A-work-binding-core.md`。
> 本卡只建立 completed run + approved Chapter Outline 当前 revision + 同作者
> 既有 Work 的 append-only 绑定；**不创建 Work、不投影 Story Bible / Entity、
> 不写正文、不接 Coordinator / HTTP API / UI。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-378 | 成功绑定 | run `completed` + chapter_outline `approved` 当前 revision + 同作者 Work → 新增一行 binding，返回 `deduplicated=false`；binding 字段与 artifact / revision 一致，`boundAt` 为 Date | `packages/workflow/test/novel-work-binding-service.test.ts` |
| AT-WF-379 | 零副作用 | 成功绑定前后 run（status / updatedAt / stateVersion / stepCount）、Work（title / updatedAt）、artifact（`work_id=null` / status / currentRevision）完全一致；Chapter / ChapterVersion / Entity 计数为 0 | 同上 |
| AT-WF-380 | 幂等 | 同 run + 同 Work 再次调用返回同一 `bindingId`、`deduplicated=true`，数据库只有一行 | 同上 |
| AT-WF-381 | 改绑与复用 | 同 run + 不同 Work → `NOVEL_RUN_ALREADY_BOUND`；不同 run + 已绑定 Work → `WORK_ALREADY_BOUND`；均不新增行 | 同上 |
| AT-WF-382 | run 未完成 | run 非 `completed` → `NOVEL_RUN_NOT_COMPLETED`，零写入 | 同上 |
| AT-WF-383 | Chapter Outline 门禁 | 缺失 chapter_outline 或仅 `pending_approval` → `NOVEL_ARTIFACT_DEPENDENCY_REQUIRED`；只有 approved volume_outline 也拒绝 | 同上 |
| AT-WF-384 | 旧 revision | chapter_outline 推进到 revision 2（当前 draft）时服务层拒绝；绕过服务层直插 revision 1 被 INSERT guard 拒绝 | 同上 |
| AT-WF-385 | Work 归属 | Work 属于其他作者 / 行不存在 / 畸形 UUID → 统一 `WORK_NOT_FOUND` 404，不产生行 | 同上 |
| AT-WF-386 | 并发 | 两个 run 并发抢同一 Work 只有一个成功、另一个 `WORK_ALREADY_BOUND`；并发同请求只产生一行且一次 `deduplicated=true`；绕过服务层直插第二行被 `UNIQUE(work_id)` 拒绝 | 同上 |
| AT-WF-387 | append-only | binding UPDATE / DELETE 被数据库触发器拒绝，原行不变 | 同上 |
| AT-WF-388 | 只读与鉴权 | `readNovelRunWorkBinding` / `readWorkBindingByRun` 只返回 7 字段白名单；跨作者 / 不存在 / 畸形 UUID 统一 `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404 | 同上 |
| AT-WF-389 | 事实偏差 | `works` 表没有软删列，"软删 Work" 无法按字面实现；本卡以「Work 行不存在 → `WORK_NOT_FOUND`」覆盖该场景并记录为偏差 | 同上（用例注释） |
| AT-WF-390 | 迁移与测试数 | 新 migration `20261110100000_c1b_d_a_work_binding_core`；空库 **23 migrations / 30 表 / 29 触发器 / 88 CHECK**；全量单测 **1791**（workflow 835）；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-391 | 边界 | 不创建 Work、不写 `novel_artifacts.work_id`、不投影 Story Bible / Entity、不写正文、不接 Coordinator / HTTP API / UI、不推送远端 | 代码审查 + `git grep` |

## 46. C1-B-D-B Story Bible 初始投影核心

> 对应 `docs/07` C1-B-D-B、`docs/08` 第 36.26 节、任务卡
> `docs/tasks/C1-B-D-B-story-bible-projection-core.md`。
> 本卡只把一次性绑定 run 的七类 approved 当前 revision 投影为 Story Bible
> v1 manifest + 规范化 nodes；**不编辑、不生成 v2、不写 Entity / 正文，
> 不接 Coordinator / HTTP API / UI。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-392 | 成功投影 | 七类 approved 当前 revision + 一次性 binding → 一个 `story_bibles` / v1 / nodes；manifest 七个来源别名与 artifact / currentRevision 完全一致；`source_digest` 为 64 位 hex，`deduplicated=false` | `packages/workflow/test/novel-story-bible-service.test.ts` |
| AT-WF-393 | 零业务副作用 | 投影前后 Work（title / updatedAt）一致；Chapter / ChapterVersion / Entity / EntityAttribute / WorkSetting 计数为 0；`novel_artifacts.work_id` 仍为 null | 同上 |
| AT-WF-394 | 节点确定性 | `node_key` 全局唯一；16 类 `node_type` 均出现；title / body 非空；所有非空 `parent_key` 均指向同一 Story Bible / version 的节点；relationship → character、chapter → volume、scene / 章节伏笔 → chapter；question 的 `metadata.source` 属于七类来源 | 同上 |
| AT-WF-395 | 读取排序 | `readStoryBibleNodes` 按 `nodeType / ordinal / nodeKey` 稳定升序；`readStoryBible` / `readStoryBibleVersion` 返回同一 digest 与 v1 来源 | 同上 |
| AT-WF-396 | 幂等 | 同 binding 第二次调用返回同一 `storyBibleId` / digest / nodeCount，`deduplicated=true`；三张表行数不变 | 同上 |
| AT-WF-397 | 并发 | 两个并发 `projectStoryBibleV1` 只产生一个 Story Bible / 一个 v1，另一次 `deduplicated=true`；node 数不翻倍 | 同上 |
| AT-WF-398 | 来源缺失 | concept artifact 不再是 approved → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，三张表零行 | 同上（测试内临时关触发器造不一致） |
| AT-WF-399 | 依赖链断点 | world revision 的 `depends_on_*` 未指向 concept → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，三张表零行 | 同上 |
| AT-WF-400 | binding 鉴权 | 不存在 / 畸形 / 他人 binding → 统一 `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 404，零写入 | 同上 |
| AT-WF-401 | reader 鉴权 | 跨作者 / 不存在 storyBible / 不存在 version / 畸形 id / versionNo≤0 统一 `NOVEL_STORY_BIBLE_NOT_FOUND` 404 | 同上 |
| AT-WF-402 | 头不可修改 | 修改 `story_bibles.work_id` / `binding_id` / `author_id` 被触发器拒绝 | 同上 |
| AT-WF-403 | append-only | version / node 的 UPDATE / DELETE 被数据库拒绝 | 同上 |
| AT-WF-404 | 延迟一致性 | 直接插入 v2 但不更新 `current_version` → 提交失败；v1 与头版本保持不变 | 同上 |
| AT-WF-405 | 数据库兜底 | 悬空 `parent_key` 被自引用复合外键拒绝；非法 `node_type`、空 title 被 CHECK 拒绝 | 同上 |
| AT-WF-406 | 迁移与测试数 | 新 migration `20261110110000_c1b_d_b_story_bible_projection_core`；空库 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；全量单测 **1804**（workflow 848）；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-407 | 边界 | 不编辑 Story Bible、不生成 v2、不写 `work_settings` / `entities` / `entity_attributes`、不创建 Chapter / 正文、不接 Coordinator / HTTP API / UI、不推送远端 | 代码审查 + `git grep` |
| AT-WF-408 | revision 生成 | v1 基础上改标题 / 正文、删叶子、加根节点、改 ordinal → `versionNo=2`、`deduplicated=false`、`nodeCount` 正确、digest 为 64 位 hex；header `currentVersion=2`；v2 是完整节点副本 | `packages/workflow/test/novel-story-bible-service.test.ts` |
| AT-WF-409 | 旧版本不可变 | 创建 v2 后 v1 manifest 与 v1 nodes 完全不变 | 同上 |
| AT-WF-410 | 版本列表 | `listStoryBibleVersions` 严格返回 `[2, 1]`，只含 `storyBibleId / versionNo / sourceDigest / sources / createdAt`，不出现 node 正文 | 同上 |
| AT-WF-411 | 幂等 | 同内容（含节点数组倒序）再次提交 → `deduplicated=true`、版本号 / digest / 行数不变。**首次复审不通过：已存在 v1 正文含 CRLF 时，读取后原样重提会生成伪 v2；REV-01 已验收通过（见 AT-WF-428 / 429）** | 同上 |
| AT-WF-412 | 旧 expected | `expectedCurrentVersion=1` 而当前为 2 → `NOVEL_STORY_BIBLE_CONFLICT`，header / version / node 零写入 | 同上 |
| AT-WF-413 | 输入校验 | 空 nodes、未知顶层字段、未知 node 字段 / type、重复 key、空 / 超长 key / title / body、非法 ordinal、非整数 expected → 统一 `VALIDATION_FAILED`，零写入 | 同上 |
| AT-WF-414 | parent 语义 | 悬空 parent、自指、parent 环 → 统一 `VALIDATION_FAILED` | 同上 |
| AT-WF-415 | metadata 安全 | 非 object、>4096 bytes、prompt / api_key / model / constructor 等键、含 script 的字符串 → 统一 `VALIDATION_FAILED`。**首次复审不通过：`accessToken` / `clientSecret` / `authorization` 等变体被接受；REV-01 已验收通过（见 AT-WF-423 / 424）** | 同上 |
| AT-WF-416 | XSS 不回显 | title / body 中的 `<script>`、`<img onerror>`、`<svg/onload=...>`、`javascript:` 被拒绝，错误消息只含路径与固定原因，不回显原文。**首次复审不通过：`<svg/onload=...>` 被接受；且原测试使用悬空 parent，无法证明是内容检查拦截；REV-01 已验收通过（见 AT-WF-425 / 426）** | 同上 |
| AT-WF-417 | source 不可改 | 入参出现 `sources` 或 node `prompt` → `VALIDATION_FAILED`；成功 v2 的七类 sources 与 v1 完全一致 | 同上 |
| AT-WF-418 | 鉴权 / 404 | 跨作者、不存在、畸形 storyBibleId（含 list）→ 统一 `NOVEL_STORY_BIBLE_NOT_FOUND` | 同上 |
| AT-WF-419 | 并发 | 两个同 expected 并发 revision 只成功一个，另一个 `NOVEL_STORY_BIBLE_CONFLICT`；只新增一套 v2 节点 | 同上 |
| AT-WF-420 | append-only | v2 version / node 的 UPDATE / DELETE 被数据库拒绝 | 同上 |
| AT-WF-421 | 失败零副作用 | 来源不再 approved → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID` 且零写入；成功 revision 不修改 binding / artifacts / Work / Entity / WorkSetting / Chapter / ChapterVersion | 同上 |
| AT-WF-422 | 迁移与测试数 | 本卡**无 migration**，空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；workflow **863**（新增 15 条 revision 测试）、全量 **1819**；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-423 | metadata 敏感族 | `accessToken` / `refreshToken` / `clientSecret` / `authorization` / `privateKey` / `access_key` / `modelName` / `providerName` / `systemPrompt` 递归出现在 object / array 中 → 统一 `VALIDATION_FAILED`，零写入 | `packages/workflow/test/novel-story-bible-service.test.ts` |
| AT-WF-424 | 创作 metadata 正例 | `source` / `ordinal` / `targetKey` / `characterKeys` 等普通创作元数据不被误判，可正常创建 v2 | 同上 |
| AT-WF-425 | slash 分隔主动内容 | 在 `parentKey=null` 的唯一有效根节点上，`<svg/onload=...>` / `<a/href=...>` / `<SCRIPT>...</SCRIPT>` 均被拒绝且零写入 | 同上 |
| AT-WF-426 | XSS 测试有效性 | XSS 用例改用 `parentKey=null` 唯一有效根节点，不再依赖 parent 校验产生假阳性；错误消息只含路径与固定原因 | 同上 |
| AT-WF-427 | metadata 主动内容 | metadata 字符串中的 `<svg/onload=...>` / `<a/href=javascript:...>` / HTML 注释同样被拒绝，零写入 | 同上 |
| AT-WF-428 | CRLF 幂等 | 已存在 v1 body 含 `CRLF` / 单独 `CR`，作者读取 current nodes 后原样重提 → `deduplicated=true`、version / node 行数不变 | 同上 |
| AT-WF-429 | canonical 不吞变更 | 真正修改 CRLF body 的文本 → 正常创建 v2，且 v2 body 已统一为 LF | 同上 |
| AT-WF-430 | REV-01 回归 | 无 migration，空库仍 **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；workflow **868**（新增 5 条）、全量 **1824**；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过。**Codex 独立复审通过：33 条 Story Bible 用例与 workflow typecheck 实跑通过，同内容替换不会在 metadata / 主动内容 / parent 等旁路错误上假阳性** | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-431 | 当前 manifest | `GET /api/works/:id/story-bible` → 200，body 只含 `storyBibleId / authorId / workId / bindingId / currentVersion / createdAt / updatedAt / version`；version 只含 `storyBibleId / versionNo / sourceDigest / sources / createdAt`，sources 恰为七类；值与数据库一致；`Cache-Control: no-store` | `apps/web/test/story-bible-read-api.test.ts` |
| AT-WF-432 | 版本列表与历史 manifest | `versions` 按 versionNo 倒序返回 `[2,1]` 且逐项白名单、sourceDigest 与数据库一致；`versions/1` 与 `versions/2` 各自 200，sourceDigest 不同；合法但不存在的版本 404 | 同上 |
| AT-WF-433 | nodes 当前 / 历史 | 省略 `versionNo` 读当前 v2；`versionNo=1` 返回 v1 内容，v2 修改过的节点标题不串到 v1；node 只含 `nodeId / nodeType / nodeKey / parentKey / ordinal / title / body / metadata / createdAt`，数量与数据库一致 | 同上 |
| AT-WF-434 | 鉴权与统一 404 | 未登录 401，管理员 403；跨作者、Work 不存在、Work 无 Story Bible、畸形 `workId` 统一 `NOVEL_STORY_BIBLE_NOT_FOUND` 404，错误体逐字节一致；四个路由跨作者均 404 | 同上 |
| AT-WF-435 | 参数与惰性 | `versionNo` 为 `abc` / `0` / `-1` / `1.5` → `VALIDATION_FAILED` 400；未知 query key → 400；没有任何请求返回 500；响应递归不含 prompt / provider / model / 原始响应 / 租约 / run 内部字段 | 同上 |
| AT-WF-436 | 只读与回归 | 连续读取当前 / 历史 manifest 与 nodes 后 header、version、node、artifact、run 的计数与状态完全不变；本卡**无 migration**，空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；web **647**（新增 9 条 route handler 测试）、全量 **1833**、workflow 仍 **868**；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过。**Codex 独立复审通过：9 条 route handler 用例与 web typecheck 实跑通过；归属、历史读取、DTO 白名单、401/403/404 与零写入成立** | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-437 | revision POST 201 | `POST /api/works/:id/story-bible/revisions` 提交完整节点集 → 201，响应恰为 `storyBibleId / versionNo / sourceDigest / nodeCount / deduplicated` 五字段，`versionNo=2`、`deduplicated=false`；header `currentVersion` 推进到 2；v1 节点行与 `sourceDigest` 原样保留；`Cache-Control: no-store` | `apps/web/test/story-bible-revision-post-api.test.ts` |
| AT-WF-438 | revision POST 200 幂等 | 同内容以 `expectedCurrentVersion=2` 重试 → 200、`deduplicated=true`、`versionNo=2`；version 仍 `[1,2]`，node 行数不变，header `updatedAt` 不变 | 同上 |
| AT-WF-439 | stale 与并发 409 | v1 上 `expectedCurrentVersion=2` → 409 `NOVEL_STORY_BIBLE_CONFLICT`，header / version / node 零写入；两个并发请求同 expected=1 → 恰好一个 201、一个 409，只新增一套 v2 | 同上 |
| AT-WF-440 | 请求体与节点校验 | 顶层 `authorId` / `storyBibleId` / `sources` / `versionNo` → 400 `VALIDATION_FAILED` 零写入；node 未知字段 / 重复 `nodeKey` / 悬空 `parentKey` / 危险文本 → 400 零写入；畸形 JSON / 非 object / 非 JSON Content-Type / 真实文本超限 → 400，不进入事务。**首次复审不通过：Content-Length 是字节，却被直接与 32MB 字符阈值比较；合法 CJK 节点集可被提前 400。REV-01 已分离为 `MAX_REVISION_TEXT_CHARS=32MiB` 与 `MAX_REVISION_WIRE_BYTES=96MiB`，Content-Length 严格按非负十进制整数解析** | 同上 |
| AT-WF-441 | POST 鉴权与 Origin | 未登录 401；管理员 403；不可信 Origin 与缺失 Origin 均 403 `INVALID_ORIGIN`；Origin 校验先于会话 | 同上 |
| AT-WF-442 | POST 统一 404 | 跨作者、畸形 `workId`、Work 不存在、Work 无 Story Bible 均 `NOVEL_STORY_BIBLE_NOT_FOUND` 404，错误体逐字节一致 | 同上 |
| AT-WF-443 | source manifest 不可改 | 成功创建 v2 后，七类 sources 的 artifact id / revision 共 14 列与 v1 完全一致且非空；请求体不能提交或覆盖 sources | 同上 |
| AT-WF-444 | 重复 query 与回归 | `nodes?versionNo=1&versionNo=2` / `versionNo=2&versionNo=2` → 400 `VALIDATION_FAILED`，不再静默取首个；单一 `versionNo=1` 仍 200。本卡**无 migration**，空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；web **661**（新增 11 + REV-01 3 条 route handler 测试）、全量 **1847**、workflow 仍 **868**；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过 | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-445 | 字符与 wire-byte 单位分离 | 620 个合法根节点、每 node body 18,000 个中文字符：raw JSON 约 11.2M 字符（`< 32MiB`）、约 34MB UTF-8（`> 32MiB` 且 `<= 96MiB`），带精确 `Content-Length` → 201 v3、620 节点，新版本可读；`Content-Length = 96MiB + 1` → 400 且合法 body 零事务；`Content-Length` 为 `abc` / `-1` / `1.5` → 400，不退化为“未提供”。**Codex 独立复审通过：14 条定点测试与 web typecheck 实跑通过，两套阈值和 CJK 整链均成立** | `apps/web/test/story-bible-revision-post-api.test.ts` |
| AT-WF-446 | Story Bible client 严格 parser | 合法 manifest / version / versions / nodes / revision result 全部通过；manifest 的 `version.storyBibleId` / `version.versionNo` 与 header 不一致 → 拒绝；`sources` 缺失或增加 → 拒绝；artifact / 节点 UUID、64 位小写 digest、可解析时间戳非法 → 拒绝；版本列表乱序或重复 → 拒绝；`nodeType` 越界、重复 `nodeKey`、悬空 / 自指 parent、父子环 → 拒绝；node 严格 9 字段、title / body trim 非空且 1..200 / 1..20,000、metadata 必须 JSON object；revision result 严格 5 字段；任一畸形成功响应收敛 `ApiError('INTERNAL_ERROR', status)`，不回显正文。**首次复审不通过（`nodeCount=0/1001` 与空 nodes 被接受）；REV-01 已按 1..1000 修复并复审通过** | `apps/web/test/novel-story-bible-client.test.ts` |
| AT-WF-447 | Story Bible client fetch / request 与回归 | GET 使用 `credentials: 'same-origin'`、正确 URL 与可选 `AbortSignal`；POST `/revisions` 只发送 `expectedCurrentVersion` 与 7 字段 node，不带 `authorId` / `storyBibleId` / `sources` / `versionNo` / prompt / provider；只接受 200 / 201；404 `NOVEL_STORY_BIBLE_NOT_FOUND`、409 `NOVEL_STORY_BIBLE_CONFLICT`、400 `VALIDATION_FAILED` 原样保留；非法 workId / versionNo / request 抛 `VALIDATION_FAILED` 且不调用 fetch；不写 storage、正文不进 URL。本卡**无 migration**，空库仍 **24 migrations / 33 表 / 35 触发器 / 101 CHECK**；web **688**、全量 **1874**、workflow 仍 **868**；六段浏览器 E2E **227** 回归；`format:check` / `lint` / `typecheck` / `build` / whitespace check 通过。**首次复审不通过（request builder 未按 service trim nodeKey/parentKey）；REV-01 已按 canonical key/text 修复并复审通过** | 全量 `pnpm test` + 六段 Playwright + 空库迁移检查 |
| AT-WF-448 | Story Bible client 数量边界与 canonical key/text | revision result `nodeCount` / nodes response `nodes` 严格 1..1000：`[]` 与 1001 个节点拒绝，1000 接受；revision result `0` / `1001` 拒绝，`1` / `1000` 接受；request `nodeKey=" premise "` + child parent `"premise"` 视为同一节点且请求体 key 为 `"premise"`；trim 后重复 key、悬空 / 自指 / 环 → 本地 400 且 fetch 0 次；title/body 的 CRLF / CR 与外层空白发送前 canonical 化。REV-01 新增 6 条用例（21 → 27）；两项灵敏度（放宽数量上限、跳过 key trim）均被捕获；空库 24 / 33 / 35 / 101 不变；web 688、全量 1874、六段 E2E 227。**Codex 独立复审通过：27 条定点测试与 web typecheck 实跑通过** | `apps/web/test/novel-story-bible-client.test.ts` |
| AT-WF-449 | Story Bible 只读 UI | Work 页入口进入 `/works/[id]/story-bible`；只调用 4 个严格 DTO fetch，不直接消费 `unknown`；manifest / versions / selected manifest / nodes 四路序号 + `AbortController`，快速切换版本与刷新时旧响应不得覆盖新选择；404 显示“尚未生成故事设定集”信息态而不是 500；版本列表失败保留当前版本并局部禁用历史选择；节点严格按服务端顺序展示（不按 ordinal / 分组重排），parent 缺失显示“无父节点”，正文 / metadata 纯文本 `<pre>` / `pre-wrap` 且不使用 `dangerouslySetInnerHTML`，metadata 不出现 `[object Object]`；source 只显示 artifactId 前 8 位 + revisionNo，digest 默认前缀并可展开完整值；无编辑 / 保存 / 撤销 / 恢复 / diff / 自动 revision，不写 URL / localStorage / 日志。14 条纯单测；两项灵敏度（stale 判定恒 false、移除 404 判定）均被捕获；web 702、全量 1888、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过。**首次复审不通过：刷新 abort 下游请求但未结束 loading，manifest 失败后可永久停在“正在读取”；版本列表 loading 与“暂无历史版本”同时显示；由 REV-01 修复**。REV-01 新增下游失效 helper（三路 loading 归零并清局部错误、abort 不显示为失败）与显式 `loading` 版本列表状态（`loading → unavailable → empty → ready`），用例 14 → 19；两项灵敏度（保留原 loading、忽略 loading 参数）均被捕获；web 707、全量 1893、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过 | `apps/web/test/novel-story-bible-view.test.ts` + 六段 Playwright 回归 |
| AT-WF-450 | 下游不可用态 | 刷新取消历史版本 / 节点请求后，不得仅因数据为空渲染“正在读取”或“该版本没有节点”；版本详情与 nodes 必须区分 loading、ready、error / unavailable；纯状态 helper 与页面渲染单一口径；REV-02 覆盖 stale abort 后 `loading=false`、数据为空的 unavailable 分支。无 migration / API / UI 新增。新增 `storyBibleVersionDetailState` / `storyBibleNodesDisplayState` 三态 helper，页面不再用数据为空推断 loading / empty；取消或失败显示“版本信息暂不可用”“节点暂不可用”并可重试，0 节点不再渲染“该版本没有节点”；测试 19 → 25；web 713、全量 1899、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过。**Codex 独立复审通过：25 条定点测试与 web typecheck 实跑通过** | `apps/web/test/novel-story-bible-view.test.ts` + 页面代码复审 |
| AT-WF-451 | Story Bible 当前版本文本编辑 | 仅当前版本且 nodes ready 显示“编辑文本”，历史版本与不可用态不渲染编辑入口；进入编辑构建完整 7 字段草稿并保持服务端顺序，草稿以 nodeKey 对齐、不携带 nodeId / storyBibleId / sources / versionNo / createdAt；title trim 后 1..200、body trim 后 1..20,000，空白 / 超长阻止提交并显示逐字段提示；title / body 不可变更新，dirty 只比较二者且与顺序无关；取消 dirty 草稿二次确认，未保存修改触发 `beforeunload`；保存只提交 `expectedCurrentVersion` + 完整节点集，成功 201/200 后退出编辑、清草稿并重载 manifest / nodes；400 保留草稿并显示固定文案与字段提示，409 显示“内容已被其他操作更新”并提供显式“载入最新版本”（确认后丢弃草稿），404 固定“故事设定集暂不可用，请稍后重试。”，其它失败固定“保存失败，请稍后重试。”；保存中按钮禁用且同一时间最多一个请求，旧响应不落到新编辑会话；切换历史版本 / 刷新 / 资源 404 自动退出编辑并清草稿；纯文本渲染、不使用 `dangerouslySetInnerHTML`。14 条纯单测；两项灵敏度（编辑门禁恒 true、dirty 恒 false）均被捕获；web 727、全量 1913、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过；无 migration。**首次复审不通过：保存在途时 title/body、版本选择与刷新仍可变更，保存成功后会静默丢弃期间新输入；由 REV-01 修复**。REV-01 新增 `isStoryBibleEditorLocked` 单一真值源（派生 `canMutateStoryBibleDraft` / `canChangeStoryBibleViewContext`）与 `StoryBibleEditorAction` 动作白名单：保存中 title/body、版本选择、刷新、返回作品、退出登录与编辑 / 保存 / 取消全部锁定，六个 handler 用 `savingRef.current` 同步守卫，返回链接 click + `preventDefault` 不依赖 `aria-disabled`；成功响应校验 save seq + edit session 后只清理提交快照，新草稿保留。用例 14 → 18；两项灵敏度（锁恒 false、action guard 恒 true）均被捕获；web 731、全量 1917、六段 E2E 227、空库 24 / 33 / 35 / 101、静态检查与 build 通过 | `apps/web/test/novel-story-bible-editor.test.ts` + 页面代码复审 |
| AT-WF-451-REV-01 | 保存中编辑锁复审 | title / body、版本选择、刷新、返回作品、退出登录、编辑 / 保存 / 取消全部由同一 `savingRef` 同步锁保护；控件层与 handler 层同时拒绝，正常点击、键盘触发及双击均不能创建第二个保存请求或切换草稿上下文；成功响应必须同时通过 save seq 与 edit session 校验。**Codex 独立复跑 18 条定点测试与 web typecheck 通过**；页面代码复审未发现漏锁入口。实现方报告 web 731 / 全量 1917 / 六段 E2E 227、空库 24 / 33 / 35 / 101、format / lint / typecheck / build 通过；无 migration | `apps/web/test/novel-story-bible-editor.test.ts` + 页面代码复审 |

## 47. C1-B-D-C-G Story Bible 结构编辑草稿模型

> 对应 `docs/07` C1-B-D-C-G、`docs/08`「C1-B-D-C-G 结构编辑草稿模型」与任务卡
> `docs/tasks/C1-B-D-C-G-structure-draft-core.md`。
> 本卡只做不可变结构草稿、六类操作、树 / metadata 统一校验、dirty 与现有
> revision request 接线；**不接页面按钮 / 弹窗 / 拖拽 / 表单，不新增 E2E，
> 无 migration、无 API / service / DB 改动。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-452 | 7 字段草稿模型 | 从服务端 current nodes 构建的草稿只含 nodeType / nodeKey / parentKey / ordinal / title / body / metadata，顺序与服务端一致；不携带 nodeId / storyBibleId / sources / versionNo / createdAt；操作只返回新数组 / 新节点，不修改输入数组或对象 | `apps/web/test/novel-story-bible-structure.test.ts` |
| AT-WF-453 | add / delete | add：key trim 后 1..120 且唯一、parent 为 null 或命中已有节点，字段原样保存、数组末尾追加；重复 / 空 / 超长 key、悬空 parent 拒绝。delete：有子节点拒绝且返回 `NODE_HAS_CHILDREN`；叶节点删除后无节点指向被删 key，草稿仍可校验通过 | 同上 |
| AT-WF-454 | move | 只允许同一 parentKey 的兄弟前移 / 后移；首尾边界为无操作并返回原草稿引用；交换后只把该父组 ordinal 连续规范化为 0..n-1，其它父组 ordinal 与所有 parentKey 不变，数组顺序不变 | 同上 |
| AT-WF-455 | reparent | 新父为 null 或命中已有节点；禁止自身（`PARENT_IS_SELF`）、后代与既有环（`PARENT_WOULD_CYCLE`）、不存在的新父（`PARENT_KEY`）；成功时新父组追加到末尾，原组与新组都连续规范化，其它组不变，相同父为无操作 | 同上 |
| AT-WF-456 | nodeType / metadata | changeNodeType 只接受 16 类白名单，越界返回 `NODE_TYPE`，成功只改类型。metadata 必须为 JSON object：拒绝非 object、递归敏感键族（`api_key` / `accessToken` / `providerName` / `__proto__`）与 stable JSON 超过 4096 bytes；成功更新不修改原草稿 | 同上 |
| AT-WF-457 | 统一校验与 request 接线 | 节点数 1..1000；严格 7 字段（多 / 少字段 `NODE_SHAPE`）；16 类 nodeType；key trim 后唯一；parent 必须命中且禁止自指 / 环；ordinal 0..1,000,000 整数；title / body canonical trim 后 1..200 / 1..20,000；主动内容在 title / body / metadata 字符串中一律 `ACTIVE_CONTENT`；错误结构固定 `{ code, nodeKey?, field? }` 且不回显 title / body / metadata 原文；校验通过的完整草稿可直接交给 `buildStoryBibleRevisionRequest`，请求仍只有 `expectedCurrentVersion` 与 7 字段 node | 同上 |
| AT-WF-458 | dirty | nodeType / parentKey / ordinal / metadata / title / body / 增删节点任一变化都 dirty；按 nodeKey 对齐，仅数组乱序、或仅 CRLF / 首尾空白差异不产生伪 dirty；草稿与 current nodes 数量、key 集合不一致时 dirty | 同上 |
| AT-WF-459 | 回归与灵敏度 | web **759**（新增 28 条结构草稿纯单测）→ 全量 **1945**（15 / 10 / 95 / 132 / 868 / 759 / 66）；六段生产模式 E2E **227**（160 / 10 / 12 / 14 / 14 / 17，均 exit=0）；空库 24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；`typecheck` / `lint` / `format:check` / `build` / whitespace check 通过；无 migration。灵敏度：① 去掉 reparent 后代 / 环检测 → 1 failed / 28；② 清空 metadata 敏感键子串 / 后缀族 → 2 failed / 28；两处均已还原，28/28 恢复全绿 | 同上 + 全量 / E2E 日志 |
| AT-WF-460 | 结构编辑草稿模型复审 | 7 字段完整草稿只来自服务端 current nodes；add / delete / move / reparent / nodeType / metadata 均为不可变操作；有子节点删除、自指 / 后代 / 环、重复 / 悬空 key、超量节点、非法 ordinal、主动内容、敏感 metadata 与超 4096 bytes 均由 G 拒绝；错误只含 `{ code, nodeKey?, field? }`，不含原文；dirty 按 nodeKey 对齐并对结构 / 类型 / parent / ordinal / metadata / canonical 文本变化敏感，仅数组乱序或 canonical 等值不 dirty。**Codex 独立复跑 28 条定点与四文件 98 条回归，web typecheck / lint / format / production build 通过，代码复审未发现服务端规则放宽**；实现方报告全量 1945 / 六段 E2E 227、空库 24 / 33 / 35 / 101；无 migration | `apps/web/test/novel-story-bible-structure.test.ts` + `novel-story-bible-editor/client/view` 回归 |

## 48. C1-B-D-C-H-A nodeType 与 metadata 编辑 UI

> 对应 `docs/07` C1-B-D-C-H-A、`docs/08`「C1-B-D-C-H-A nodeType 与 metadata 编辑 UI」与任务卡
> `docs/tasks/C1-B-D-C-H-A-node-type-metadata-ui.md`。
> 本卡只把每节点 nodeType 选择器与 metadata JSON 文本接入当前版本编辑态；
> **不做新增 / 删除 / 移动 / 改父 / 拖拽，不新增 E2E / API / service / DB / migration。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-461 | nodeType 选项与草稿更新 | 16 类 value / label 一一对应且顺序稳定，label 与只读 UI 同一套；合法类型只更新目标节点并返回新草稿，越界值由 G 返回 `NODE_TYPE { nodeKey, field: 'nodeType' }`、原草稿引用不变；同值变更返回原引用 | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-462 | metadata JSON 文本 | metadata object → 2 空格缩进 JSON，空 / 嵌套 object / array 值可 round-trip；空文本与纯空白显式 `METADATA_TEXT_EMPTY`，不静默当 `{}`；JSON 语法错误 `METADATA_TEXT_SYNTAX`；数组 / null / 数字 / 字符串 / boolean `METADATA_TEXT_NOT_OBJECT`；解析成功后交 G 复核敏感键、4096 bytes 与主动内容，失败返回原草稿引用 | 同上 |
| AT-WF-463 | 页面接线与保存锁 | 仅当前版本 + nodes ready 的编辑态显示类型选择器与 metadata 编辑器；非法文本保留作者输入、逐节点固定错误并禁用保存；dirty 使用 `isStoryBibleStructureDraftDirty`，仅 JSON 空白差异不产生伪 dirty；nodeType / metadata handler 复用 `savingRef.current` + `canRunStoryBibleEditorAction('draft-change')`，不另造锁；保存仍提交 `expectedCurrentVersion` + 完整 7 字段，400 / 409 / 404、成功重载与 `beforeunload` 不变；纯文本渲染，不使用 `dangerouslySetInnerHTML` | 页面代码复审 |
| AT-WF-464 | 错误文案 | 结构错误码与文本解析错误码各自映射固定中文；同一错误码不因原文变化，错误对象只含 `{ code, nodeKey, field?, message }`，不回显 title / body / metadata 原文 | 同上 |
| AT-WF-465 | 回归与灵敏度 | 新增 **18** 条纯单测；web **777**（759 + 18）→ 全量 **1963**（15 / 10 / 95 / 132 / 868 / 777 / 66）；六段生产模式 E2E **227** 回归、空库 24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK；`typecheck` / `lint` / `format:check` / `build` / whitespace check 通过；无 migration。灵敏度：① 空 metadata 文本静默当 `{}` → 3 failed / 18；② 移除两个新 handler 的保存锁守卫 → 页面静态断言失败；两处均已还原，18/18 恢复全绿 | 同上 + 全量 / E2E 日志 |
| AT-WF-466 | H-A 复审失败：非法 metadata dirty | 原本合法 metadata 改成空文本 / 语法错误 / 敏感键等 G 拒绝内容后，draft 保持旧对象但 metadata 文本与错误已变化；页面不得因结构 dirty=false 而跳过取消确认或 `beforeunload`。REV-01 必须提供 merged dirty（structure semantic dirty 或 metadata 文本错误），仅在 JSON 重新格式化且对象相同、无错误时保持 false | `apps/web/test/novel-story-bible-structure-editor.test.ts` + 页面代码复审 |
| AT-WF-467 | H-A 复审失败：nodeKey 原型安全 | 合法 nodeKey `__proto__` / `constructor` / `toString` / `hasOwnProperty` 必须能建立 metadata 文本映射、读取、更新与保存前复检；不得使用普通 `Record` 承载动态 key。REV-01 改为 `ReadonlyMap<string, string>`，map 缺项返回稳定 `METADATA_TEXT_MISSING`，不得静默跳过 | 同上 |

## 49. C1-B-D-C-H-A-REV-01 metadata dirty 与 Map 安全

> 对应 `docs/07` C1-B-D-C-H-A-REV-01、`docs/08`「C1-B-D-C-H-A-REV-01 本地实现」与任务卡
> `docs/tasks/C1-B-D-C-H-A-REV-01-metadata-dirty-and-key-safety.md`。
> 只修 merged dirty、metadata 文本 Map 原型安全与缺项错误；
> **不做浏览器结构编辑 E2E、版本 diff、撤销 / 恢复、H-B、API / service / DB / migration。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-468 | merged dirty | `isStoryBibleStructureEditorDirty(structureDirty, metadataErrors)` 在结构 dirty 或任一 metadata 错误时为 true；空文本 / 语法错误 / G 拒绝均进入取消确认、beforeunload 与保存按钮；仅 JSON 空白变化且对象相同、无错误时为 false | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-469 | Map 原型安全 | `buildStoryBibleMetadataTexts` 返回 `ReadonlyMap`；`__proto__` / `constructor` / `toString` / `hasOwnProperty` 均可 build、更新、复检；页面状态用 `new Map(previous)` + `set`、读取用 `get`，不写 URL / storage / 日志 | 同上 + 页面代码复审 |
| AT-WF-470 | map 缺项 | draft 节点在 map 中缺失时返回 `METADATA_TEXT_MISSING`（固定文案），不静默跳过；空 map 对每个 draft 节点各报一条 | 同上 |
| AT-WF-471 | 回归与灵敏度 | 新增 5 条（23 条）；web 782（777 + 5）→ 全量 1968；六段生产模式 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration。灵敏度：① merged dirty 忽略错误 → 2 条失败；② 删除缺项错误 → map 缺项用例失败；均还原后 23/23 | 全量 / E2E 日志 |

- **AT-WF-472（复审记录）**：H-A REV-01 保存按钮门禁不成立。merged dirty 用于取消 / beforeunload，不能直接充当 submit gate；非法 metadata 文本会让 `draftDirty=true`，但保存按钮仍必须因 `metadataErrors` 非空而禁用。REV-02 新增 `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`：仅 `dirty && !locked && errors.length === 0` 可提交，并补 clean / dirty / error / locked 四种准入测试。

## 50. C1-B-D-C-H-A-REV-02 保存按钮 metadata 错误门禁

> 对应 `docs/07` C1-B-D-C-H-A-REV-02、`docs/08`「C1-B-D-C-H-A-REV-02 本地实现」与任务卡
> `docs/tasks/C1-B-D-C-H-A-REV-02-save-button-gate.md`。
> 只把 merged dirty 与提交准入分离；不改 Map、保存请求、服务端规则，
> **不做 H-B、浏览器结构编辑 E2E、版本 diff、撤销 / 恢复、API / service / DB / migration。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-473 | clean draft | `canSubmitStoryBibleStructureEditor(false, false, [])` 为 false，保存按钮禁用 | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-474 | 可提交 | dirty、无 metadata 错误、未锁 → true，保存按钮可点击 | 同上 |
| AT-WF-475 | metadata 错误门禁 | dirty + 空文本 / 语法错误 / G 拒绝 → false；非法文本保留输入并参与取消 / 离页 merged dirty，但保存按钮禁用；`handleSave` 仍二次复检 | 同上 + 页面代码复审 |
| AT-WF-476 | 保存锁与回归 | `editLocked=true` 时即使 dirty 且无错误也 false；新增 4 条（27 条）；web 786（782 + 4）→ 全量 1972；六段 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration。灵敏度：① helper 忽略 metadata 错误 → 门禁用例失败；② 保存按钮忽略 helper → 页面静态断言失败；均还原后 27/27 | 全量 / E2E 日志 |
| AT-WF-477 | REV-02 独立复审 | `canSubmitStoryBibleStructureEditor` 固定为 dirty && !locked && metadataErrors 为空；页面保存按钮只消费该 helper，取消 / beforeunload 继续使用 merged dirty。27 条结构编辑器测试与三文件 73 条回归通过；web typecheck / lint / format / production build 独立通过；实现方报告 web 786 / 全量 1972 / E2E 227 / 空库 24-33-35-101，无 migration | `apps/web/test/novel-story-bible-structure-editor.test.ts` + 页面代码复审 |

## 51. C1-B-D-C-H-B-A 新增与删除节点 UI

> 对应 `docs/07` C1-B-D-C-H-B-A、`docs/08`「C1-B-D-C-H-B-A 本地实现」与任务卡
> `docs/tasks/C1-B-D-C-H-B-A-add-delete-ui.md`。
> 只做当前版本编辑态的新增表单与叶节点删除；**不做同级移动 / 重排 / 改父 /
> 拖拽、历史版本结构编辑、浏览器结构编辑 E2E、API / service / DB / migration、
> 版本 diff、撤销 / 恢复。**

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-478 | 同级 ordinal | `nextStoryBibleSiblingOrdinal(draft, parentKey)` 只读同一 parent 组，取最大 ordinal + 1（空组为 0），不依赖数组顺序；超过 1,000,000 返回固定 `ORDINAL_EXHAUSTED`，不返回可提交值 | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-479 | 新增节点 | 表单 5 字段 → `createStoryBibleNodeInput` 生成完整 7 字段、metadata 固定 `{}`、父 / 类型 / 标题 / body 原样；`addStoryBibleStructureNodeWithMeta` 成功后草稿追加、metadata Map 同步新 key、立即 dirty；重复 key / 悬空 parent / 空白标题 / 非法类型由 G 拒绝，草稿与 Map 保持原引用 | 同上 + 页面代码复审 |
| AT-WF-480 | 删除节点 | `deleteStoryBibleStructureNodeWithMeta` 在只剩一个节点时返回固定 `DRAFT_LAST_NODE`；有子节点返回 `NODE_HAS_CHILDREN`（固定「请先处理子节点」文案）；叶节点删除后单次返回新草稿与新 Map（移除被删 key），失败时两者都是原引用；不重排其它兄弟 ordinal | 同上 |
| AT-WF-481 | 保存锁与回归 | 新增 / 删除 handler 复用 `savingRef.current` 与 `canRunStoryBibleEditorAction('draft-change')`；保存按钮继续只消费 `canSubmitStoryBibleStructureEditor`，保存仍提交 `expectedCurrentVersion + 7 字段 nodes`；`__proto__` / `constructor` / `toString` 等原型同名 key 的新增、删除与 Map 同步安全；错误只含固定文案，不回显标题 / 正文 / metadata。新增 14 条（41 条）；web 800（786 + 14）→ 全量 1986；六段 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration。灵敏度：① 删除最后节点门禁移除 → 2 条用例失败；② 新增节点未写入 metadata Map → 2 条用例失败；均还原后 41/41 | 全量 / E2E 日志 |

## 52. C1-B-D-C-H-B-A-REV-01 新增表单离页保护

> 对应 `docs/07` C1-B-D-C-H-B-A-REV-01、`docs/08`「REV-01 本地实现」与任务卡
> `docs/tasks/C1-B-D-C-H-B-A-REV-01-new-form-dirty.md`。
> 只补新增表单的取消 / 离页确认；不改新增 / 删除、submit gate、保存请求、
> 服务端规则或 H-B-B。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-482 | 表单 dirty 基线 | `isStoryBibleNewNodeFormDirty(form)` 以 `concept / '' / null / '' / ''` 为基线：baseline → false；nodeType / nodeKey / parentKey / title / body 任一变化 → true；改值后恢复 baseline → false；纯空白 key / title / body 仍算输入 → true | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-483 | leaveDirty 与 submit gate 分离 | 页面计算 `newNodeFormDirty`、`leaveDirty = draftDirty || newNodeFormDirty`；取消确认与 `beforeunload` 只消费 `leaveDirty`；保存按钮继续只消费 `canSubmitStoryBibleStructureEditor(draftDirty, editLocked, metadataErrors)`——只有表单内容时不开启保存，避免保存尚未加入草稿的输入 | 页面代码复审 + 静态断言 |
| AT-WF-484 | 回归 | 新增 7 条（48 条）；web **807**（800 + 7）→ 全量 **1993**；六段 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration。灵敏度：① helper 恒 false → 4 条 dirty 用例失败；② 取消 / beforeunload 退回只看 `draftDirty` → 页面静态断言 FAIL；均还原后 48/48 | 全量 / E2E 日志 |
| AT-WF-485 | REV-01 独立复审 | 48 条结构编辑器测试、web typecheck / lint / format / production build 与 whitespace check 独立通过；`leaveDirty` 覆盖新增表单但 submit gate 不消费表单；实现方报告 web 807 / 全量 1993 / E2E 227 / 空库 24-33-35-101，无 migration | `apps/web/test/novel-story-bible-structure-editor.test.ts` + 页面代码复审 |
- **H-B-A 复审失败记录**：`newNodeForm` 输入尚未提交时，草稿 semantic dirty 仍可能为 false；
  但取消编辑与 `beforeunload` 必须覆盖未提交表单内容，不能无提示清空。REV-01 新增
  `isStoryBibleNewNodeFormDirty`，页面使用 `leaveDirty = draftDirty || newNodeFormDirty`；
  保存按钮仍只使用 submit gate，表单单独 dirty 时不得启用保存。

## 53. C1-B-D-C-H-B-B-A 同级前移 / 后移 UI

> 对应 `docs/07` C1-B-D-C-H-B-B-A 与任务卡
> `docs/tasks/C1-B-D-C-H-B-B-A-sibling-move-ui.md`。
> 只做当前版本编辑态的兄弟组前移 / 后移；**不做改父、拖拽、历史版本结构编辑、
> 浏览器结构编辑 E2E、API / service / DB / migration**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-486 | 同级移动 helper | `moveStoryBibleNodeWithDirection` 只调用 G 的 `moveStoryBibleStructureNode`：中间节点上移 / 下移只交换兄弟 ordinal；首节点上移、末节点下移返回 `ok=true` 且原草稿引用；数组顺序与所有 `parentKey` 不变；nodeKey 不存在返回固定 `NODE_NOT_FOUND` 与原草稿；`canMoveStoryBibleNodeInDirection` 与 handler 共用同一判断，边界与不存在都 false | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-487 | 页面接线 | 编辑态每个节点提供上移 / 下移按钮，边界与保存锁时禁用；handler 复用 `savingRef.current` 与 `canRunStoryBibleEditorAction('draft-change')`，成功后 `setDraft` 立即 dirty，metadata Map 保持原引用；移动不改 title / body / type / parent / metadata；失败只显示固定文案；保存仍提交 `expectedCurrentVersion + 7 字段 nodes`，保存按钮仍只消费 `canSubmitStoryBibleStructureEditor`；无 drag / drop | 页面代码复审 + 静态断言 |
| AT-WF-488 | 回归 | 新增 9 条（57 条）；web **816**（807 + 9）→ 全量 **2002**；六段 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration；不使用 `dangerouslySetInnerHTML`。灵敏度：① 边界判断改成按数组相邻（跨兄弟组）→ 2 条跨组 / 原型用例失败；② 移动 handler 去掉保存锁 → 页面静态断言 FAIL；均还原后 57/57 | 全量 / E2E 日志 |
| AT-WF-489 | H-B-B-A 本地复审通过（复审记录） | 同级移动 helper 薄适配 G，首尾边界、跨父组、NODE_NOT_FOUND、dirty、metadata Map / parentKey 不变与原型同名 key 均成立；57 条结构编辑器测试、web typecheck / lint / format / production build 独立通过；实现方报告 web 816 / 全量 2002 / E2E 227 / 空库 24-33-35-101，无 migration | `apps/web/test/novel-story-bible-structure-editor.test.ts` + 页面代码复审 |

## 54. C1-B-D-C-H-B-B-B 改父 UI

> 对应 `docs/07` C1-B-D-C-H-B-B-B 与任务卡
> `docs/tasks/C1-B-D-C-H-B-B-B-reparent-ui.md`。
> 只做当前版本编辑态的父节点选择；**不做拖拽、历史版本结构编辑、浏览器结构
> 编辑 E2E、API / service / DB / migration**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-490 | 改父 helper | `reparentStoryBibleNode` 只调用 G 的 `reparentStoryBibleStructureNode`：改到新父 / 根成功并追加到新组末尾；同父无操作返回原引用；自身 `PARENT_IS_SELF`、后代 / 既有环 `PARENT_WOULD_CYCLE`、不存在父 `PARENT_KEY` 均返回原草稿与固定文案；原组 / 新组 ordinal 规范化且其它组不变；metadata Map 与 title / body / type / metadata 不变；原型同名 key 安全 | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-491 | 页面接线 | 编辑态「父节点」改为选择器（根节点 + 草稿内其它节点，仅过滤自身，最终合法性由 G 判断）；handler 复用 `savingRef.current` 与 `canRunStoryBibleEditorAction('draft-change')`，受 `canMutateStoryBibleDraft(saving)` 禁用；成功后 `setDraft` 立即 dirty，metadata Map 原引用；失败保留原草稿并显示固定文案；保存仍提交 `expectedCurrentVersion + 7 字段 nodes`，保存按钮仍只消费 `canSubmitStoryBibleStructureEditor`；无拖拽依赖 | 页面代码复审 + 静态断言 |
| AT-WF-492 | 回归 | 新增 11 条（68 条）；web **827**（816 + 11）→ 全量 **2013**；六段 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration；不使用 `dangerouslySetInnerHTML`。灵敏度：① helper 绕过 G 的自身 / 后代 / 环 / 不存在父判断 → 6 条用例失败；② 改父 handler 去掉保存锁 → 页面静态断言 FAIL；均还原后 68/68 | 全量 / E2E 日志 |
| AT-WF-493 | H-B-B-B 本地复审通过 | `reparentStoryBibleNode` 薄适配 G；父节点选择器仅过滤自身，后代 / 环 / parent 不存在由 G 拒绝；68 条结构编辑器测试、web typecheck / lint / format / production build 独立通过；实现方报告 web 827 / 全量 2013 / E2E 227 / 空库 24-33-35-101，无 migration | `apps/web/test/novel-story-bible-structure-editor.test.ts` + 页面代码复审 |

## 55. C1-B-D-C-H-B-B-C-A 同级拖拽重排 UI

> 对应 `docs/07` C1-B-D-C-H-B-B-C-A 与任务卡
> `docs/tasks/C1-B-D-C-H-B-B-C-A-sibling-drag-ui.md`。
> 只做当前版本编辑态同一 `parentKey` 兄弟组内的拖拽重排；**不做跨父拖拽、
> 触摸手势、历史版本结构编辑、浏览器结构编辑 E2E、API / service / DB /
> migration**。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-494 | 拖拽 helper | `canDropStoryBibleNode` 只在源 / 目标都存在、属于同一父组且不是同一节点时返回 true；`moveStoryBibleNodeToSiblingIndex` 先按 G 维护的 `ordinal` 计算兄弟索引差，再逐步调用 `moveStoryBibleStructureNode` 前进 / 后退，不自行重排数组；中间拖前 / 拖后、拖到首 / 尾均得到目标顺序；同节点拖放返回 `ok=true` 与原草稿；跨父组返回原草稿与固定 `MOVE_CROSS_GROUP`（“只能在同级节点间拖拽。”）；源 / 目标不存在返回原草稿与 `NODE_NOT_FOUND`；其它组 `ordinal` 不变；`parentKey` / title / body / type / metadata 不变且 metadata 文本 Map 校验仍通过；成功后 `isStoryBibleStructureDraftDirty` 立即为 true；原型同名 nodeKey 安全；错误对象不含标题 / 正文 / metadata 原文 | `apps/web/test/novel-story-bible-structure-editor.test.ts` |
| AT-WF-495 | 页面接线 | 编辑态每个节点显示拖拽把手，受 `canMutateStoryBibleDraft(saving)` 控制；native drag 只允许同父组释放，`onDragOver` / `onDragLeave` / `onDrop` 只做手势与提示；`handleDragStartNode` / `handleDropNode` 复用 `savingRef.current` 与 `canRunStoryBibleEditorAction('draft-change')`，拖拽中与保存中不产生并发移动；跨父组释放只显示固定提示、不修改草稿；成功 `setDraft` 立即 dirty，metadata Map 保持原引用；保存仍提交 `expectedCurrentVersion + 7 字段 nodes`，保存按钮继续只消费 `canSubmitStoryBibleStructureEditor`；不使用 `dangerouslySetInnerHTML` | 页面代码复审 + 静态断言 |
| AT-WF-496 | 回归 | 新增 11 条（79 条）；web **838**（827 + 11）→ 全量 **2024**；六段 E2E 227；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过；无 migration；不使用 `dangerouslySetInnerHTML`。灵敏度：① 去掉 parent 组一致检查 → 2 条跨组 / 原文用例失败；② helper 用数组 splice 直接重排、绕过 G 的 `ordinal` → 6 条用例失败；均还原后 79/79 | 全量 / E2E 日志 |
| AT-WF-497 | H-B-B-C-A 本地复审通过 | 拖拽 helper 只放行同父组且非自身，按 G ordinal 逐步 move；跨组 / 不存在 / 原文不回显、其它组 ordinal、字段 / metadata Map、dirty 与原型同名 key 均成立；79 条结构编辑器测试、web typecheck / lint / format / production build 独立通过；实现方报告 web 838 / 全量 2024 / E2E 227 / 空库 24-33-35-101，无 migration | `apps/web/test/novel-story-bible-structure-editor.test.ts` + 页面代码复审 |

## 56. C1-B-D-C-H-C-A 结构编辑 E2E

> 对应 `docs/07` C1-B-D-C-H-C-A 与任务卡
> `docs/tasks/C1-B-D-C-H-C-A-structure-e2e.md`。
> 只新增浏览器 E2E 与测试夹具；**不改**页面交互、helper 语义、API / service /
> DB / migration，不新增生产测试后门，不写正文 / Entity / WorkSetting。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-498 | 故事圣经 E2E 夹具 | 复用 `admin-flow` 已创建并改密的共享作者（不新增账号、不触碰管理员名额）；作品走正式 `POST /api/works`；七类 approved 链、一次性绑定与 v1 投影全部调用 `@novel/workflow` 正式服务，不直接伪造约束；投影后在同一事务内为 v1 追加 XSS fixture 节点、写入固定 5 节点 v2 并推进 `current_version`，满足延迟约束；`@story-bible-structure` 段在 Worker 停止后运行，避免后台抢占种子 run | `apps/web/e2e/story-bible-fixture.ts` |
| AT-WF-499 | 结构编辑 UI 场景 | 13 条：编辑 title / body / nodeType / metadata 并保存；新增根 / 子节点；删除叶节点成功、有子节点与最后一个节点被拒绝；同级上移 / 下移与边界禁用；改父成功与环拒绝；同 parent 拖拽改 ordinal 且 metadata 不变；跨 parent 拖拽只显示固定错误且草稿不变；metadata 非法 JSON 禁用保存并可拒绝 / 接受取消确认；只填新增表单的 leave-dirty 确认；保存后重新读取与草稿一致；历史版本只读且无结构控件；XSS fixture 纯文本渲染且 `window.__xss` 未赋值；390×844 无横向溢出 | `apps/web/e2e/novel-story-bible-structure.spec.ts` |
| AT-WF-500 | 回归与灵敏度 | 六段既有 E2E **227** 保持通过，新增 `@story-bible-structure` 段 **13** 条 → 合计 **240**；web 单测 **838** / 全量 **2024** 不变；空库 24 migrations / 33 表 / 35 触发器 / 101 CHECK；typecheck / lint / format / build / whitespace check 通过。灵敏度：① `moveStoryBibleNodeToSiblingIndex` 去掉 parent 组一致检查 → 跨组拖拽用例失败 1 条；② `canSubmitStoryBibleStructureEditor` 忽略 metadata 错误 → metadata 非法 JSON 用例失败 1 条；均还原后 13/13 | 全量 / E2E 日志 |
| AT-WF-501 | H-C-A 复审失败：结构持久化与 dialog 强度 | 当前保存闭环只保存文本 / 类型 / metadata，新增 / 删除 / move / reparent 均在草稿后被取消；无法证明结构变化真正落库。REV-01 必须新增从 v3 修改结构并保存到 v4 的 E2E，重读断言新增 / 删除 / ordinal / parentKey 与历史 v3 不覆盖。leave-dirty 用例必须硬等待并断言 dialog；dialog 未出现即失败，不能只注册一次性 listener。 | `apps/web/e2e/novel-story-bible-structure.spec.ts` |
| AT-WF-502 | H-C-A REV-01 本地复审通过 | 14 条 `@story-bible-structure` 真实运行全绿：v3 新增 / 删除 / move / reparent 后保存 v4，并重读断言节点集合、parentKey、ordinal、字段与 metadata，v3 历史不覆盖；leave-dirty 使用 `waitForEvent('dialog')` 硬断言文案，dismiss 保持编辑、accept 退出。七段 E2E 总量 **241**，单测 2024、workflow 868、空库 24-33-35-101；完整 E2E、单测、typecheck / lint / format / build 与灵敏度均 exit 0 | `apps/web/e2e/novel-story-bible-structure.spec.ts` |

## 57. C1-B-D-C-H-C-A-REV-01 结构持久化 E2E

> 对应 `docs/07` C1-B-D-C-H-C-A-REV-01 与任务卡
> `docs/tasks/C1-B-D-C-H-C-A-REV-01-structure-persistence-e2e.md`。
> 只修 E2E 覆盖强度；不改页面 / helper / API / service / DB / migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-502 | 结构变更保存持久化 | 从 v3 进入编辑：新增根 `persist_root` 与子 `persist_child`、`char_a` 下移（ordinal 0→1）、删除叶节点 `char_b`、`plot_child` 改父到 `persist_root`；保存后版本推进到 **v4**。重新从页面读取 v4：新增节点 / 子节点存在且父为 `persist_root`；`char_b` 不存在；`char_a` 排序为 1；`plot_child` 父节点为 `persist_root`；title / body / nodeType / metadata 保持。历史 **v3** 仍含 `char_b`、无 `persist_root`、`plot_child` 父为 `plot_root` | `apps/web/e2e/novel-story-bible-structure.spec.ts` |
| AT-WF-503 | dialog 硬断言 | `expectNextDialog` 先订阅 `waitForEvent('dialog')` 再触发动作（不 await action，避免 confirm 阻塞死锁）；dialog 未出现即超时失败，文案必须等于“有未保存的修改，确定放弃？”。dismiss 后仍处于编辑态且表单输入保持；第二次 accept 才退出编辑。新增元数据非法 JSON 与仅填新增表单两条路径均使用该 helper | `apps/web/e2e/novel-story-bible-structure.spec.ts` |
| AT-WF-504 | 回归与灵敏度 | `@story-bible-structure` 由 **13** 增至 **14**，六段既有 E2E **227** 回归 → 合计 **241**；web 单测 838 / 全量 2024 不变；空库 24 / 33 / 35 / 101；typecheck / lint / format / build / whitespace check 通过。灵敏度：① 保存时丢弃 `persist_*` 新增节点 → 持久化用例失败 1 条；② 取消跳过 `window.confirm` → 取消确认用例失败 1 条；均还原后 14/14 | 全量 / E2E 日志 |

## 58. C1-B-D-D-A Work 绑定与 Story Bible 投影编排

> 对应 `docs/07` C1-B-D-D-A 与任务卡
> `docs/tasks/C1-B-D-D-A-binding-projection-service.md`。
> 只新增编排入口；**不改**底层 binding / projection 服务、锁序或数据库约束，
> 不新增 migration / HTTP / UI，不写正式 Entity / WorkSetting / Chapter / 正文。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-505 | 首次绑定 + 投影 | completed run + approved Chapter Outline + 同作者 Work：`initializeStoryBibleForRun` 首次返回 `bindingDeduplicated=false`、`versionDeduplicated=false`、`versionNo=1`、`nodeCount>20`；binding 1 行，Story Bible / v1 / 节点行数与 `nodeCount` 一致 | `packages/workflow/test/novel-binding-projection-service.test.ts` |
| AT-WF-506 | DTO 白名单与幂等 | DTO 仅 6 字段，不含 prompt / provider / model / lease / stateSummary / rawResponse / 正文；`nodeCount` 与 v1 nodes 数一致；同 run + 同 Work 重试 binding dedup、同 digest 投影 dedup，v1 `createdAt` 不变；binding 已存在但未投影时复用 binding 完成 v1 | 同上 |
| AT-WF-507 | 失败与重试 | run / Work 不存在、跨作者、畸形 UUID 沿用 404；run 未完成、缺 approved chapter_outline、改绑、Work 复用沿用 409，均零写入；投影依赖损坏时错误原样传播、binding 保留、Story Bible 三表零行；修复依赖后同 binding retry 成功（`bindingDeduplicated=true`、`versionDeduplicated=false`）；不写 Entity / WorkSetting / Chapter / 正文 | 同上 |
| AT-WF-508 | 回归与灵敏度 | workflow 868 → **882**、全量 2024 → **2038**、七段 E2E **241**、空库 **24 / 33 / 35 / 101**；typecheck / lint / format / build / whitespace check 通过。灵敏度：① 跳过正式 binding 直接投影 → 14 条全部失败（`NOVEL_RUN_WORK_BINDING_NOT_FOUND`）；② 吞掉投影异常并返回伪成功 → 依赖损坏 / 修复重试用例失败 2 条；均还原后 14/14 | 全量 / E2E 日志 |
| AT-WF-509 | D-D-A 本地复审通过 | `initializeStoryBibleForRun` 只串联正式 binding / projection 服务，返回 6 字段 DTO；首次双 false、重试 binding + version dedup、binding 复用、404 / 409、投影失败保留 binding、修复后 retry 均成立；14 条真实 PostgreSQL 测试、workflow 882 / 全量 2038、七段 E2E 241、空库 24-33-35-101 与静态检查 / build exit 0 | `packages/workflow/test/novel-binding-projection-service.test.ts` |

## 59. C1-B-D-D-B Work 绑定与 Story Bible 初始化 API

> 对应 `docs/07` C1-B-D-D-B 与任务卡
> `docs/tasks/C1-B-D-D-B-binding-projection-api.md`。
> 只新增 `POST /api/novel-runs/:runId/bind-work`；**不改**编排服务、binding /
> projection 核心、数据库或正式设定写回，不新增 UI / client / E2E。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-510 | 首次 201 与 DTO | completed run + approved Chapter Outline + 同作者 Work：首次初始化 **201**、`Cache-Control: no-store`，响应仅 6 字段且双 dedup=false、`versionNo=1`、`nodeCount>20`；binding 1 行，Story Bible / v1 / 节点行数与 `nodeCount` 一致；run.workId 仍为 null，不写 Chapter / ChapterVersion / Entity / WorkSetting | `apps/web/test/novel-bind-work-api.test.ts` |
| AT-WF-511 | 幂等 200 | 完全相同重试 **200** 且 `bindingDeduplicated=true` / `versionDeduplicated=true`，行数不变；binding 已存在但未投影 → **200**、binding dedup=true / version dedup=false 并完成 v1；投影依赖损坏 → **409**、binding 保留、响应只有 `error`、零 Story Bible 行，修复依赖后同 binding retry → **200** | 同上 |
| AT-WF-512 | 权限与错误映射 | 未登录 401；管理员 403；不可信 / 缺 Origin 403；runId / workId 非 UUID、缺失、非字符串、未知字段、非对象、非法 JSON、非 JSON Content-Type 均 400；run / Work 不存在或跨作者统一 404；run 未完成 / 缺 approved chapter_outline / 改绑 / Work 复用 409；所有失败零 Story Bible 半成品且不含 DTO | 同上 |
| AT-WF-513 | 回归与灵敏度 | web 838 → **852**、全量 2038 → **2052**、workflow **882** 不变、七段 E2E **241**、空库 **24 / 33 / 35 / 101**；format / lint / typecheck / build / whitespace check 通过。灵敏度：① 忽略会话改用请求体 authorId → 10 条失败；② 仅在 binding + version 同时 dedup 时返回 200 → binding 复用与修复重试 2 条失败；均还原后 14/14 | 全量 / E2E 日志 |
| AT-WF-514 | D-D-B 本地复审通过 | Codex 独立重跑定点 14/14、全量 **2052**（15 / 10 / 95 / 132 / 882 / 852 / 66）、七段 E2E **241**（160 / 10 / 12 / 14 / 14 / 17 / 14）、空库 **24 / 33 / 35 / 101**、format / lint / typecheck / build / whitespace check 全部 exit 0。状态码灵敏度：把“任一 dedup → 200”改为“双 dedup → 200”后，binding 复用与依赖修复重试 2 条用例真实失败；恢复后 14/14。未发现实现缺陷 | 同上 |

## 60. C1-B-D-D-C 绑定初始化严格客户端

> 对应 `docs/07` C1-B-D-D-C 与任务卡
> `docs/tasks/C1-B-D-D-C-bind-work-client.md`。
> 只新增 web client 的类型、严格 parser 与 fetch 函数；**不改** API、workflow
> 服务、数据库或正式设定写回，不新增 UI / 页面 / 浏览器 E2E。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-515 | 请求构造与本地校验 | `initializeNovelRunWork` 只 POST `/api/novel-runs/:runId/bind-work`，同源凭据、`Content-Type: application/json`、body 恰好 `{workId}`，可选 `AbortSignal` 原样透传；runId / workId 缺失、非字符串、非 UUID 时本地 `VALIDATION_FAILED` 400 且 fetch 0 次 | `apps/web/test/novel-bind-work-client.test.ts` |
| AT-WF-516 | 成功解析与幂等 | 201 与 200 都返回恰好 6 字段 DTO；未知 / 缺失字段、数组 / null / 非 object、非 UUID、非 boolean、`versionNo≠1`、`nodeCount` 非正整数一律 `INTERNAL_ERROR` 且保留 HTTP 状态；200 / 201 之外的 2xx 不按成功解析；畸形成功响应不回显正文 | 同上 |
| AT-WF-517 | 错误映射与回归 | 401 / 403 / 404（run / Work）/ 409（未完成、缺依赖、改绑、Work 复用、并发、投影来源非法）稳定码原样保留；未知错误码与畸形错误体收敛 `INTERNAL_ERROR`；web 852 → **868**、全量 2052 → **2068**、workflow **882** 不变、七段 E2E **241**、空库 **24 / 33 / 35 / 101**，静态检查与 build 全部 exit 0。灵敏度：① parser 忽略未知字段 → 2 条失败；② 临时只接受 201 → 幂等 200 1 条失败；均还原后 16/16 | 全量 / E2E 日志 |
| AT-WF-518 | D-D-C 本地复审通过 | Codex 独立重跑定点 16/16、全量 **2068**（15 / 10 / 95 / 132 / 882 / 868 / 66）、七段 E2E **241**（160 / 10 / 12 / 14 / 14 / 17 / 14）、空库 **24 / 33 / 35 / 101**、format / lint / typecheck / build / whitespace check 全部 exit 0。灵敏度复测：忽略未知字段 → 2 条失败；只接受 201 → 幂等 200 1 条失败，恢复后 16/16。全量首跑命中既有 World runtime 夹具的旧数据库状态，重建空库与迁移后 2068 全绿；未发现本次客户端实现缺陷 | 同上 |

## 61. C1-B-D-D-D-A 绑定状态只读 API

> 对应 `docs/07` C1-B-D-D-D-A 与任务卡
> `docs/tasks/C1-B-D-D-D-A-binding-read-api.md`。
> 只新增 `GET /api/novel-runs/:runId/binding`；**不改** workflow 服务、数据库或
> 正式设定写回，不新增 client / UI / 浏览器 E2E。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-519 | 6 字段只读 DTO | 200 只返回 `bindingId` / `runId` / `workId` / `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `boundAt`，值与库一致；`boundAt` 为可解析时间戳、revision 为正整数；不出现 authorId / deduplicated / prompt / provider / model / 租约 / 正文；`Cache-Control: no-store` | `apps/web/test/novel-binding-read-api.test.ts` |
| AT-WF-520 | 权限与统一 404 | 未登录 401；管理员 403；随机 runId、畸形 runId、跨作者 run、合法 run 无 binding 一律 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`，错误体只有 `error` | 同上 |
| AT-WF-521 | 零写入与回归 | 读取前后 binding / artifact / revision / decision / run / Story Bible / audit 计数与状态不变；web 868 → **878**、全量 2068 → **2078**、workflow **882** 不变、七段 E2E **241**、空库 **24 / 33 / 35 / 101**，静态检查与 build 全部 exit 0。灵敏度：① 去掉按 run 读取的 `authorId` 过滤（重建 workflow 后生效）→ 跨作者用例 1 条失败；② 响应临时加 `authorId` → 6 字段与白名单 2 条失败；均还原后 10/10 | 全量 / E2E 日志 |
| AT-WF-522 | D-D-D-A 本地复审通过 | Codex 独立重跑定点 10/10、全量 **2078**（15 / 10 / 95 / 132 / 882 / 878 / 66）、七段 E2E **241**（160 / 10 / 12 / 14 / 14 / 17 / 14）、空库 **24 / 33 / 35 / 101**、format / lint / typecheck / build / whitespace check 全部 exit 0。会话作者隔离、6 字段 DTO、401 / 403、统一 404、no-store 与零写入均成立；两项灵敏度分别准确失败 1 条和 2 条，恢复后 10/10。未发现实现缺陷 | 同上 |

## 62. C1-B-D-D-D-B 绑定状态严格客户端

> 对应 `docs/07` C1-B-D-D-D-B 与任务卡
> `docs/tasks/C1-B-D-D-D-B-binding-read-client.md`。
> 只新增 web client 的类型、严格 parser 与 GET fetch；**不改** API、workflow
> 服务、数据库或正式设定写回，不新增 UI / 页面 / 浏览器 E2E。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-523 | 请求构造与本地校验 | `fetchNovelRunWorkBinding` 只 GET `/api/novel-runs/:runId/binding`，同源、`Accept: application/json`、no-store、无 body / query / content-type，可选 `AbortSignal` 原样透传；runId 缺失、非字符串、非 UUID 时本地 `VALIDATION_FAILED` 400 且 fetch 0 次 | `apps/web/test/novel-binding-read-client.test.ts` |
| AT-WF-524 | 严格 6 字段与错误映射 | 200 只回 `bindingId` / `runId` / `workId` / `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `boundAt`；未知 / 缺失 / 数组 / null / 非 object、非 UUID、revision 非正整数、时间戳不可解析一律 `INTERNAL_ERROR` 且保留状态；401 / 403 / 404 `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 原样保留，未知错误码收敛；畸形响应不回显正文 | 同上 |
| AT-WF-525 | 状态边界与回归 | 成功只接受 200，201 / 202 / 204 / 206 一律不按成功解析；web 878 → **892**、全量 2078 → **2092**、workflow **882** 不变、七段 E2E **241**、空库 **24 / 33 / 35 / 101**，静态检查与 build 全部 exit 0。灵敏度：① parser 忽略未知字段 → 2 条失败；② 临时接受任意 2xx → 非 200 的 2xx 1 条失败；均还原后 14/14 | 全量 / E2E 日志 |
| AT-WF-526 | D-D-D-B 本地复审通过 | Codex 独立重跑定点 14/14、全量 **2092**（15 / 10 / 95 / 132 / 882 / 892 / 66）、七段 E2E **241**（160 / 10 / 12 / 14 / 14 / 17 / 14）、空库 **24 / 33 / 35 / 101**、format / lint / typecheck / build / whitespace check 全部 exit 0。GET 形态、本地 UUID 零请求、严格 6 字段、200-only、401 / 403 / 404 稳定码与安全错误均成立；两项灵敏度分别准确失败 2 条和 1 条，恢复后 14/14。未发现实现缺陷 | 同上 |

## 63. C1-B-D-D-D-C Work 绑定初始化 UI

> 对应 `docs/07` C1-B-D-D-D-C 与任务卡
> `docs/tasks/C1-B-D-D-D-C-binding-ui.md`。
> 只接 run 页的绑定状态、Work 选择与一次初始化；**不改** API、workflow
> 服务、DB / migration，不新增浏览器 E2E，不创建 Work、不改绑 / 删除 binding。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-527 | 绑定区状态与权限 | 未完成 run 显示固定等待文案且不请求 binding / Work；已完成并行读取 binding + Work；binding 200 显示 Work、章节结构版本、绑定时间与「打开故事圣经」；404 仅在 `NOVEL_RUN_WORK_BINDING_NOT_FOUND` 时视为未绑定，其它读取失败只影响本区并给「重新读取」；Work 列表失败 / 为空分别给局部错误与创建提示，不伪造空列表 | `apps/web/test/novel-binding-view.test.ts` |
| AT-WF-528 | 初始化门禁与隔离 | 只能选 `fetchWorks()` 返回的 Work；门禁同时要求 completed + 未绑定 + 列表已加载 + 选中合法 Work + loading / in-flight 均为空；请求中禁用选择器与按钮，重复点击只发一次；201 / 200 后重读 binding；409 等稳定错误固定文案并保留选择与已有摘要；binding 用独立 AbortController + 单调序号，卸载后不写状态 | 同上 + `apps/web/app/novel-runs/[runId]/page.tsx` |
| AT-WF-529 | 回归与安全 | 页面使用三个现有 client、AbortController、in-flight ref，无 `dangerouslySetInnerHTML`、不写 localStorage，Story Bible 链接只使用 `binding.workId`；web 892 → **905**、全量 2092 → **2105**、workflow **882** 不变、七段 E2E **241**、空库 **24 / 33 / 35 / 101**，静态检查与 build 全部 exit 0。灵敏度：① 门禁忽略 in-flight → 1 条失败；② 404 误判为普通错误 → 2 条失败；均还原后 13/13 | 全量 / E2E 日志 |
| AT-WF-530 | D-D-D-C 首次本地复审不通过 | 初始化主流程、404 未绑定态、单请求锁、请求隔离与 Story Bible 链接成立；但任务卡要求 binding 200 摘要展示 **chapter outline artifact / revision**，页面只显示 revision 文案，未展示 `chapterOutlineArtifactId`；现有测试也将验收口径弱化为“章节结构版本”，无法发现缺失。发 REV-01 补 artifact 身份展示与测试 | `apps/web/app/novel-runs/[runId]/page.tsx` + `apps/web/test/novel-binding-view.test.ts` |
| AT-WF-531 | REV-01 artifact 身份 | `novelBindingArtifactText(binding)` 只读 `chapterOutlineArtifactId`，输出固定中文安全短 id「章节结构候选：abcd1234…」，不复用 Work / run id、不含 prompt / provider / model / 正文；绑定摘要新增 `data-testid="novel-binding-artifact"` 行，与 revision、绑定时间并列；新增 2 条测试（helper 短 id + 页面静态接线），原 13 条保留，共 **15** 条；web 905 → **907**、全量 2105 → **2107**、workflow **882** 不变、七段 E2E **241**、空库 **24 / 33 / 35 / 101**，静态检查与 build 全部 exit 0。灵敏度：① 删除页面 artifact 摘要行 → 1 条失败；② helper 改输出 revision → 1 条失败；均还原后 15/15 | 同上 |
| AT-WF-532 | REV-01 本地复审通过 | Codex 独立重跑定点 15/15、全量 **2107**（15 / 10 / 95 / 132 / 882 / 907 / 66）、七段 E2E **241**（160 / 10 / 12 / 14 / 14 / 17 / 14）、空库 **24 / 33 / 35 / 101**、lint / typecheck / build / whitespace check 全部通过；artifact helper 只取 `chapterOutlineArtifactId` 的 8 位短 id，页面与 revision、时间并列展示。两项灵敏度分别准确失败 1 条，恢复后 15/15。format 首次命中 PG WAL 瞬时 `ENOENT`，原样重跑通过；未发现实现缺陷 | 同上 |
| AT-WF-533 | D-D-D-D `@binding` 夹具与场景 | 新增 `apps/web/e2e/novel-binding-fixture.ts`：Work 由作者经正式 `POST /api/works` 创建，七类 approved 当前 revision 走 `@novel/workflow` 正式服务，run 全程持锁，可选一次性绑定 + Story Bible v1 投影；不新增生产测试后门、不写 Entity / WorkSetting / 正文。新增 `novel-binding-flow.spec.ts` **10 条** `@binding`：① completed 未绑定显示选择器且不出现红色 404；② 真实初始化后显示 Work / artifact 短 id / revision / 时间 / Story Bible 入口且入口可打开 v1；③ 同一 tick 双击只发 1 次真实 POST；④ 预绑定 run 直接显示摘要、无选择器；⑤ 未完成只显示等待文案且 binding / Work 请求 0 次；⑥ Work 列表空显示创建提示、读取失败显示局部错误并可重试；⑦ binding 500 显示局部错误、不显示未绑定选择器、重试恢复；⑧ 初始化 409 固定文案并保留选择、无伪成功；⑨ 390×844 选择 / 初始化 / 摘要 / 入口均不撑破；⑩ 页面 / URL / storage 不含 prompt、正文、artifact 全 id 与 `requestText` / `stateSummary`，绑定 DTO 恰好 6 字段 | `apps/web/e2e/novel-binding-flow.spec.ts` + `apps/web/e2e/novel-binding-fixture.ts` |
| AT-WF-534 | D-D-D-D 回归与灵敏度 | 八段 E2E 241 → **251**（160 / 10 / 12 / 14 / 14 / 17 / 14 / 10），`@binding` 在 Worker 停止后执行；web **907**、全量 **2107**、workflow **882** 不变；无 migration，空库 **24 / 33 / 35 / 101**；format / lint / typecheck / build / whitespace 全部 exit 0。灵敏度：① 临时不渲染 artifact 摘要行 → 仅第 2 条失败；② 临时移除初始化 in-flight 守卫 → 仅第 3 条失败（POST 计数 2）；均还原后 10/10。未发现真实实现缺陷 | E2E / 全量 / 静态日志 |
| AT-WF-535 | D-D-D-D 本地复审通过 | Codex 独立在 fresh DB 下复跑 admin-flow 19 与 `@binding` 10/10，并完成八段生产 E2E **251**（160 / 10 / 12 / 14 / 14 / 17 / 14 / 10）、全量 **2107**、空库 **24 / 33 / 35 / 101**、lint / typecheck / build / whitespace check；format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。fresh DB 灵敏度：隐藏 artifact 摘要 → 第 2 条失败；移除 in-flight 守卫 → 第 3 条 POST 计数 2；恢复后 `@binding` 10/10。未发现真实实现缺陷 | E2E / 全量 / 静态日志 |

## 64. C1-C-A Composer Agent 契约与确定性 Mock

> 对应 `docs/07` C1-C-A 与任务卡
> `docs/tasks/C1-C-A-composer-contract.md`。
> 只新增 Composer Agent 定义、严格语义校验、确定性 Mock 与纯内存运行入口；
> **不接** DB / Runtime / ToolWorkflow / HTTP API / UI，不生成正文，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-536 | Composer 契约与输入白名单 | `novel.composer` / `promptVersion 1.0.0` / `chapter_composer@1.0.0`；输入恰好 8 个顶层字段（`requestText` / `authorFocus` / `chapterNo` / `chapterOutline` / `storyBible` / `priorChapterSummaries` / `style` / `targetWords`），逐层 `additionalProperties: false`；`chapterOutline` 必须带 UUID artifactId、revisionNo ≥ 1 与 approved chapter_outline 内容；Story Bible 节点恰好 5 字段（1..10000 节点，body ≤ 20000）；前章摘要 0..20 条、每条 ≤ 1000；prompt / provider / model / apiKey / cookie / lease 作为未知字段拒绝 | `packages/workflow/test/chapter-composer-agent.test.ts` |
| AT-WF-537 | Composer 语义边界 | `chapterNo` 在 approved Chapter Outline 中唯一命中（0 / 重复均 `AGENT_INPUT_INVALID` 且不调用 Provider）；目标章节 characterKey 必须解析自 Story Bible `character:<key>` 节点标题；至少一个 location 节点；输出角色名只能来自已解析角色，characterKey 不能冒充姓名；场景 1..12、字段 trim 非空、location 必须等于 location 节点标题；mustInclude 逐条覆盖目标章节 foreshadowing；targetWords 必须等于请求值；HTML / SQL / Prisma / 路径 / shell / tool / prompt / model / 密钥 / 正文 / 对白稿 / Story Bible / 大纲替代稿全部拒绝；错误只含路径与固定原因，不回显原文 | 同上 |
| AT-WF-538 | Composer Mock 与组合分派 | Mock 按 `你是 novel.composer` 分派，只读取 chapterNo / approved Chapter Outline / Story Bible 节点 / targetWords；≥ 2 场景、≥ 1 mustInclude、真实 character / location 节点标题、覆盖全部 foreshadowing；不复制 requestText / authorFocus；不读网络 / 时钟 / 随机数 / Key；同一输入 JSON byte-equivalent；artifact + revision + versionNo 原样保留；语义失败仍带 provider / model / usage 元数据 | 同上 |
| AT-WF-539 | Composer 回归与灵敏度 | workflow 882 → **907**、全量 2107 → **2132**、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 不变；format / lint / typecheck / build / whitespace 全部 exit 0；无 migration、无新 API / UI / Runtime / DB。灵敏度：① 允许悬空 characterKey 直接当角色名 → 「自造角色名与 dangling characterKey」失败；② Mock 把 requestText 拼进 goal → 「不复制 requestText / authorFocus」失败；均还原后 25/25 | 全量 / 静态日志 + 同上 |
| AT-WF-540 | C1-C-A 首次本地复审不通过 | 25 条现有测试通过，输入/输出白名单、角色 / 地点、foreshadowing、Mock 与作者原文隔离成立；但 `goal="<svg/onload=alert(1)>"` 被 validator 实际接受。根因是 Composer 自建 HTML 正则只覆盖标签名后空白或 `/?>`，未复用 Story Bible 已修复的 slash 分隔属性、HTML 注释与可空白 `javascript:` 规则。发 REV-01，只修主动内容 helper 与回归测试 | `packages/workflow/src/novel/chapter-composer-agent.ts` + `packages/workflow/test/chapter-composer-agent.test.ts` |

## 65. C1-C-A-REV-01 Composer 主动内容绕过

> 对应 `docs/tasks/C1-C-A-REV-01-active-content-bypass.md`。
> 只修 Composer 主动内容安全绕过：提取共享纯文本 helper，不改 Agent 语义、
> Mock 业务逻辑、DB / Runtime / API / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-541 | 共享主动内容 helper 与规则覆盖 | 新增 `active-content.ts`，`UNSAFE_ACTIVE_CONTENT_PATTERNS` 与 Story Bible 原 4 条逐条等价（HTML 注释、标准标签、slash 属性 `<svg/onload=...>` / `<a/href=...>`、允许字符间空白的 `javascript:`）；`UNSAFE_PLAIN_TEXT_PATTERNS` 保留 Markdown / SQL / Prisma / path / shell / tool / 下一步 / 密钥 / 正文 / Story Bible / 大纲替代稿 / prompt / provider / model；Story Bible `assertSafeActiveContent` 改为复用同一函数，业务判定不变；Composer 删除自建弱正则 | `packages/workflow/src/novel/active-content.ts`、`story-bible-service.ts`、`chapter-composer-agent.ts`、`packages/workflow/test/chapter-composer-agent.test.ts` |
| AT-WF-542 | Composer 全输出字段与回归 | `goal` / `mustInclude` / `mustNotInclude` / `characters` / `scenes` 四字段全部经过同一 helper；`<svg/onload=alert(1)>`、`<a/href=javascript:alert(1)>`、`<!-- comment -->`、`java script : alert(1)` 均 `AGENT_OUTPUT_INVALID`；标准 `<script>` 与正常中文策划文本保持原行为；错误只含路径与固定原因、不回显危险原文。workflow 907 → **912**、全量 2132 → **2137**、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 不变；静态全 0；灵敏度：① 回退旧弱 HTML 正则 → slash / 伪协议 / 覆盖 / 不回显 4 条失败；② 移除 `javascript:` → 伪协议 1 条失败；均还原后 30/30 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-543 | REV-01 本地复审通过 | Codex 实测此前 `goal="<svg/onload=alert(1)>"` 最小复现现在返回 `AgentOutputInvalidError($.goal)`；共享 helper 与 Story Bible 原 4 条规则逐条等价，Composer 全部输出字段走同一入口。独立重跑定点 30/30、全量 **2137**（15 / 10 / 95 / 132 / 912 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**、lint / typecheck / build / whitespace check 全部通过；format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。灵敏度：移除 slash 规则失败 3 条；移除 `javascript:` 规则失败 1 条；恢复后 30/30。未发现实现缺陷 | `packages/workflow/test/chapter-composer-agent.test.ts` + 全量 / E2E 日志 |

## 66. C1-C-B Story Bible 可读地点标题

> 对应 `docs/tasks/C1-C-B-readable-location-titles.md`。
> 只改新投影的 location `title` / `body`，不改既有 append-only 节点、
> 不改 Story Bible revision / API / UI、无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-544 | location 标题 / body / 身份字段 | 新投影 location 节点 `title` 与 `body` 都等于 approved World `locations[]` 对应实际文本；`title` 不再是「地点 N」；`nodeKey` 仍为 `world:location:<n>`，`ordinal` / `parentKey` / `metadata` 不变；`sourceDigest` 随可读标题稳定计算 | `packages/workflow/test/novel-story-bible-service.test.ts` |
| AT-WF-545 | dedup / append-only / reader / source 校验 | 同一 binding 重投影 dedup：不新增 v1 / 节点，既有节点逐字段不变；`readStoryBibleNodes` 返回可读标题，装配 Composer context 的 `allowedLocations` 等于 World 实际地点且无「地点 N」；空 / 超长地点在 source 校验阶段 `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，Story Bible / version / node 零写入。workflow 912 → **916**、全量 2137 → **2141**、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；灵敏度：① 恢复「地点 N」标题 → 标题 / context 失败；② body 退化为序号 → body 断言失败；均还原后 37/37 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-546 | C1-C-B 本地复审通过 | Codex 独立重跑 Story Bible 真实 PostgreSQL 37/37、全量 **2141**（15 / 10 / 95 / 132 / 916 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check；format 首次命中 PG WAL 瞬时 ENOENT，原样重跑通过。新投影 location title/body 使用实际地点文本，reader 与 Composer context 均得到可读地点；dedup 与 append-only 未回归。灵敏度：恢复「地点 N」失败 2 条，body 改序号失败 1 条，恢复后 37/37 | 同上 + 全量 / E2E 日志 |

## 67. C1-C-C Composer DB 输入装配与纯调用

> 对应 `docs/tasks/C1-C-C-composer-input-service.md`。
> 只新增 `composeNovelChapterContract`：从 completed bound run、当前 approved 链、
> Story Bible 与前章 finalized 摘要装配输入，调用现有 Composer 并返回安全 DTO；
> 不持久化 ChapterContract，不接 Runtime / API / UI，不生成正文，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-547 | DB 装配门禁 | run 属于作者且 `completed`；存在正式一次性 Work binding；binding 的 Chapter Outline artifact / revision 仍是 approved 当前 revision，schema = `chapter_outline@1.0.0`、sourceAgent = `novel.outline.chapter`；Story Bible header 的 work / binding / author 与 run 一致，`current_version` 是该 Story Bible 最新版本，七类 source refs 仍指向同一 run / author 的 approved 当前 revision；nodes 按 `nodeType / ordinal / nodeKey` 服务端顺序映射为 Composer 五字段；失败稳定 `NOVEL_RUN_NOT_FOUND` / `NOVEL_RUN_INVALID_STATE` / `NOVEL_RUN_WORK_BINDING_NOT_FOUND` / `NOVEL_ARTIFACT_NOT_FOUND` / `NOVEL_ARTIFACT_DECISION_STALE` / `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`，且 Provider 0 次 | `packages/workflow/test/novel-composer-service.test.ts` |
| AT-WF-548 | 前章摘要 / 纯调用 / 安全 DTO | 前章摘要只取同一 Work、`chapter_no` 更小、`status='finalized'` 且 `source_version_id` 等于该章最新 `chapter_versions.version_no` 的摘要，按 chapter_no 倒序取最多 20 条后反转为时间线升序；未来章 / 未定稿 / 旧 formal revision / 跨 Work 摘要不进入。成功 DTO 恰为 `contract` / `runId` / `chapterNo` / `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `storyBibleId` / `storyBibleVersionNo` / `provider` / `model` / `usage`，不含 requestText / prompt / raw response / Key / Cookie / lease / 正文；输入引用与 DB 当前 revision 完全一致；Provider 失败 / 超时原样传播；成功与失败均不写 ChapterContract / Chapter / ChapterVersion / Entity / WorkSetting，也不改 run | 同上 |
| AT-WF-549 | 回归与灵敏度 | workflow 916 → **933**、全量 2141 → **2158**（15 / 10 / 95 / 132 / 933 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration、无新 API / UI / Runtime / 持久化合同；format / lint / typecheck / build / whitespace exit 0。灵敏度：① 去掉 Story Bible current version / source refs 校验 → source mismatch 与 current version 2 条失败；② 放宽前章摘要为同 Work 全部章节 → 摘要过滤 1 条失败；均还原后 17/17 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-550 | C1-C-C 本地复审通过 | Codex 独立复跑 17 条真实 PostgreSQL、全量 **2158**（15 / 10 / 95 / 132 / 933 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check；format 首次命中运行中 PostgreSQL 数据目录瞬时 ENOENT，原样重跑通过。独立灵敏度：移除七类 source refs 的 run / author / type / status / current revision 校验 → source mismatch 用例失败；前章摘要仅按 `work_id` → 摘要过滤用例混入未来章、未定稿与旧 revision 并失败；恢复后 17/17。下一步只拆出 C1-C-D Composer 合同持久化 | 同上 + 全量 / E2E 日志 |

## 68. C1-C-D Composer 合同持久化

> 对应 `docs/tasks/C1-C-D-composer-contract-persistence.md`。
> 只把 C1-C-C 生成的 Composer 合同写入现有 `chapter_contracts`：Provider 返回后
> 在 Work 写锁事务内重验 task fence、completed bound run、Chapter Outline /
> Story Bible 引用与七类 approved 当前 revision，再复用现有
> `freezeChapterContract` 等价逻辑落库；不生成正文、不接 HTTP / UI / Writer /
> Runtime，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-551 | fence / 引用复议 | `fence` 必须来自现有 `chapter.draft` task；写锁事务内 `assertTaskFence` 验证 task / work / chapter / worker，另验 author、chapterNo、task 类型；Composer 返回后重新读取 completed bound run、binding、Chapter Outline、Story Bible header / `current_version` / nodes 与七类 approved 当前 revision，并与 Composer 返回引用逐项比较；work / chapter / author / chapterNo 不一致、非 `chapter.draft`、引用变化均拒绝且零写入 | `packages/workflow/test/novel-composer-persistence.test.ts` |
| AT-WF-552 | 合同版本 / 审计 / 回滚 | 首次写入 `version_no = max + 1`、章节 `planned → outlined`、同事务 `chapter.contract_frozen` 审计；同 task 重试复用合同（不新增行 / 不重复审计）；不同 task 同 chapter 版本 +1；Provider 失败、章节被并发定稿或写合同失败整体回滚，不写合同 / 不写候选 / 不写正式版本 / 不改章节状态 | 同上 |
| AT-WF-553 | DTO / 回归 / 灵敏度 | DTO 恰为 `contractId` / `chapterId` / `taskId` / `contractVersionNo` / `goal` / `targetWords` / `sceneCount` / `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `storyBibleId` / `storyBibleVersionNo`，不含 prompt / raw / Key / Cookie / lease / 正文；成功不写 ChapterCandidate / ChapterVersion / Entity / WorkSetting。workflow 933 → **947**、全量 2158 → **2172**（15 / 10 / 95 / 132 / 947 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration、无新 API / UI / Runtime。灵敏度：① 移除持久化前 source refs 复核 → current version / source refs 2 条失败；② 去掉 Work / task fence 校验 → 错 fence 与非 `chapter.draft` 2 条失败；均还原后 14/14 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-554 | C1-C-D 首次本地复审不通过 | 现有 14 条真实 PostgreSQL 全绿，fence、合同版本、章节状态、审计、回滚与 DTO 白名单成立；但写锁事务只精确比较 Chapter Outline 和 Story Bible version，没有比较初次 Composer 装配的七组 `(artifactId, revisionNo)`。复审实验在 Provider 返回前把 Concept revision 1 改为 approved 当前 revision 2，并同步修改同一 Story Bible version 的 `conceptRevisionNo`；`currentVersion` 不变时合同仍成功写入。现有 source refs 用例只把 artifact 改为 rejected，未覆盖“仍 approved 但 revision 已变”。发 REV-01，内部保留七类 refs 快照并在落库前逐组比较；公开 DTO 不变 | `packages/workflow/src/novel/chapter-composer-service.ts`、`chapter-contract-persistence-service.ts`、`novel-composer-persistence.test.ts` |

## 69. C1-C-D-REV-01 精确复核七类 source refs

> 对应 `docs/tasks/C1-C-D-REV-01-source-ref-snapshot.md`。
> 只修复合同持久化前的 source refs 精确复核；不改合同持久化业务、公开 DTO、
> Runtime / Writer / API / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-555 | 内部 refs 快照与逐组比较 | `ComposerSources` 内部保留 `concept / world / characters / plot / master_outline / volume_outline / chapter_outline` 七组 `{artifactId, revisionNo}`；公开 `composeNovelChapterContract` 仍只返回既有 10 字段 DTO。持久化改用内部 `composeNovelChapterContractWithSnapshot`；Provider 返回后在 Work 写锁事务内重新读取七类 refs，并逐组比较 `artifactId + revisionNo`，任一变化抛 `TASK_INPUT_INVALID`，消息为「Composer source refs 精确不匹配」而不是「artifact 非 approved」 | `packages/workflow/test/novel-composer-persistence.test.ts` |
| AT-WF-556 | revision 变化零写入 / 正常路径 | Provider 返回前禁用触发器把 Concept revision 1 改为 2，并让同一 Story Bible version 的 `conceptRevisionNo` 指向 2（`currentVersion` 不变、两边仍 approved 当前 revision）→ 拒绝、Provider 1 次、合同 / 章节状态 / 审计零变化；World / Characters / Plot 参数化验证非硬编码 Concept；七个 refs 均不变时正常写入且七组引用等于当前 revision。原有 14 条全部保留 | 同上 |
| AT-WF-557 | 回归 / 灵敏度 | workflow 947 → **952**、全量 2172 → **2177**（15 / 10 / 95 / 132 / 952 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；公开 Composer DTO 仍 10 字段；无 migration / API / UI / Runtime / Writer / 正文。灵敏度：① 移除七组逐项比较 → 4 条 revision 变化用例失败；② 只比较 `artifactId`、忽略 `revisionNo` → 同样 4 条失败；均还原后 19/19 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-558 | C1-C-D-REV-01 本地复审通过 | Codex 独立复跑 Composer 持久化 19/19、全量 **2177**（15 / 10 / 95 / 132 / 952 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check；format 首次命中运行中 PostgreSQL 数据目录瞬时 ENOENT，原样重跑通过。上一轮绕过已关闭：Concept revision 1→2、同一 Story Bible version 指向 2、两边仍 approved 当前 revision 时返回 `TASK_INPUT_INVALID`，合同 / 章节 / 审计零写入。独立灵敏度只比较 `artifactId` 时 Concept / World / Characters / Plot 4 条失败，恢复后 19/19。下一步 C1-C-E Writer DB 输入装配与纯调用 | `packages/workflow/src/novel/chapter-composer-service.ts`、`chapter-contract-persistence-service.ts`、全量 / E2E 日志 |

## 70. C1-C-E Writer DB 输入装配与纯调用

> 对应 `docs/tasks/C1-C-E-writer-input-service.md`。
> 只做 frozen 合同 / Story Bible / 前章摘要的只读装配、现有 `writer.chapter`
> 纯调用与正文校验；不写候选、不改章节状态、不建 Reviewer task，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-559 | DB 门禁与只读装配 | RepeatableRead 只读事务内依次校验：`generation_tasks` 存在且为 `chapter.draft`；task / Work / Chapter 与 fence 一致且 Work 属于当前 author；`chapter_contracts.generationTaskId` 恰有一行、`status = frozen`、work / chapter / task 归属一致；章节状态至少 `outlined`（`finalized / abandoned` 拒绝）；Work 有一次 binding 且绑定 run 属于同一 author；Story Bible header / `currentVersion` / 七类 approved 当前 revision / 前章摘要全部复用 `loadComposerSources`。任一失败抛稳定 `TASK_INPUT_INVALID`（binding 缺失沿用 `NOVEL_RUN_WORK_BINDING_NOT_FOUND`），Provider 0 次 | `packages/workflow/test/novel-writer-input-service.test.ts` |
| AT-WF-560 | Writer 输入映射 | 合同 `goal / mustInclude / mustNotInclude / characters / scenes / targetWords` 原样取自 frozen 行，调用方与模型都不能改写；`characters` 由 Story Bible `character` 节点确定性映射（`nodeKey ≤ 64`、`title 1..60`、`summary` 截断 500）；合同人物非空时逐个精确命中、仅命中节点进入 Writer，只有合同人物为空才回落全部人物；`realms` 先放前章摘要（`prior-summary:N`）再放非 character 节点，合计 ≤ 30；`targetWords` 始终等于合同值 | 同上 |
| AT-WF-561 | 纯调用与正文校验 | 复用现有 `WRITER_CHAPTER_AGENT` + `AgentRunner`，`temperature: 0`；Provider 在只读事务之外调用；正文走现有 `prepareDraftText`（trim、≤ 200000 字符、非空白字符数 ≥ 1200）；Provider 失败 / 超时 / Schema 或长度失败原样传播，输出过短或超长统一 `AGENT_OUTPUT_INVALID` | 同上 |
| AT-WF-562 | DTO 白名单与零副作用 | 返回恰为 `runId` / `chapterNo` / `contractId` / `contractVersionNo` / `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `storyBibleId` / `storyBibleVersionNo` / `text` / `wordCount` / `provider` / `model` / `usage`，不含 prompt / raw / Key / Cookie / lease / requestText；成功与失败均不写 ChapterCandidate / ChapterVersion / Chapter / Entity / WorkSetting、不创建 `chapter.review` task、不改 run / task / chapter 状态 | 同上 |
| AT-WF-563 | 回归 / 灵敏度 | workflow 952 → **968**、全量 2177 → **2193**（15 / 10 / 95 / 132 / 968 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Runtime / Coordinator / ToolWorkflow。灵敏度：① 去掉 frozen 合同 work / chapter / task 归属校验 → 错合同用例失败；② 放宽前章摘要为同 Work 全部章节 → 摘要过滤用例失败；均还原后 16/16 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-564 | C1-C-E 首次本地复审不通过 | 现有 16 条真实 PostgreSQL 全绿，合同 / Story Bible / 摘要 / DTO / 零副作用主链成立；但两项门禁缺口可复现：① fence 的 `workerId` 只检查非空，未验证 task `processing`、`locked_by` 与取消标记，伪造 worker 仍调用 Writer；② `contract.characters` 非空但 Story Bible 当前人物全不匹配时，Writer 仍回落到“全部人物”，把冻结人物白名单静默放宽。发 REV-01：只读校验 task 状态 / worker / 取消标记；合同点名人物必须全部命中，只有空人物合同才允许回落 | `packages/workflow/src/novel/writer-input-service.ts`、`packages/workflow/test/novel-writer-input-service.test.ts` |

## 71. C1-C-E-REV-01 Writer fence 与人物白名单收紧

> 对应 `docs/tasks/C1-C-E-REV-01-writer-fence-and-character-gates.md`。
> 只修 Writer 纯调用前的 task fence 与合同人物白名单；不写候选、不改章节状态、
> 不接 Runtime / HTTP / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-565 | 只读 task fence | RepeatableRead 只读事务内读取 `generation_tasks.status / locked_by / cancel_requested_at`（不取 `FOR UPDATE`），必须同时满足 `status = 'processing'`、`locked_by = fence.workerId`、`cancel_requested_at IS NULL`；任一不满足在 Provider 前抛稳定 `TASK_INPUT_INVALID`。三条门禁分别有独立用例：伪造 `forged-writer-worker`、task 改为 `succeeded`、写入取消时间戳，互不依赖同一个错误通过 | `packages/workflow/test/novel-writer-input-service.test.ts` |
| AT-WF-566 | 合同人物精确白名单 | `contract.characters` 非空时，每个名称都必须命中 approved Story Bible 当前版本的 `character` 节点标题；任一缺失即 `TASK_INPUT_INVALID`、Provider 0 次、零业务写入；命中节点按 Story Bible 稳定服务端顺序进入 Writer，不再“匹配为空就回落”。只有 `contract.characters.length === 0` 才回落全部人物 | 同上 |
| AT-WF-567 | 回归 / 灵敏度 | workflow 968 → **974**、全量 2193 → **2199**（15 / 10 / 95 / 132 / 974 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Runtime / ToolWorkflow。灵敏度：① 删除 `locked_by = fence.workerId` 校验 → worker mismatch 用例失败；② 恢复“匹配为空就回落全部人物” → 全不匹配 / 部分匹配两条用例失败；均还原后 22/22 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-568 | C1-C-E-REV-01 本地复审通过 | Codex 独立复跑 22/22、全量 **2199**（15 / 10 / 95 / 132 / 974 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check。上一轮两处绕过均关闭：伪造 worker 在 Provider 前以 `TASK_INPUT_INVALID` 拒绝；合同人物全缺失或部分缺失均拒绝，仅空人物合同回落全部人物。独立灵敏度删除 worker 比对仅 1 条失败；恢复旧回落同时 2 条失败，源码还原后 22/22。Provider 调用期间状态变化不在本只读卡兜底，C1-C-F 必须在候选写锁事务内重验 | 同上 + 全量 / E2E 日志 |

## 72. C1-C-F Writer 候选持久化与 Reviewer 入队

> 对应 `docs/tasks/C1-C-F-writer-candidate-persistence.md`。
> 只把 `composeNovelChapterDraft` 的结果安全落为 `chapter_candidates`，同事务推进
> 章节 `in_review`、写审计并幂等创建 `chapter.review` task；不接 Runtime / HTTP /
> UI，不写 ChapterVersion / Entity / WorkSetting / Story Bible，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-569 | 服务入口与 Provider 后写锁重验 | `persistNovelChapterCandidate(db, { authorId, fence, style, provider, reviewTaskSpec })`；`reviewTaskSpec` 只接受服务端 `{ provider, model }`，额外字段（如 prompt）即 `TASK_INPUT_INVALID`。Provider 前复用 `markChapterDrafting`（`planned / outlined → drafting`）；模型调用走 C1-C-E `composeNovelChapterDraft` 且不在长事务内。Provider 返回后重新进入 Work 写锁事务并**不复用 Provider 前只读快照**：`assertTaskFence`（`FOR UPDATE`，processing / locked_by / 未取消）、task 为 `chapter.draft`、Work 属当前 author、章节仍开放（`finalized / abandoned` 拒绝）、frozen 合同 work / chapter / task 归属一致、completed bound run、Story Bible 当前版本、七类 approved 当前 revision、合同人物全部命中；Provider 调用时的合同 / outline / Story Bible / 七类 source refs 与事务内重读逐项一致。任一失败 `TASK_INPUT_INVALID` / 租约错误，候选 / 章节 / 审计 / Reviewer task 全部零写入 | `packages/workflow/test/novel-writer-candidate-persistence.test.ts` |
| AT-WF-570 | 候选写入、章节状态、审计与 Reviewer task | 复核通过后只调用抽取的 `persistChapterCandidateInTransaction`（`persistChapterCandidate` 保留原签名委托），不复制版本分配 / fence / 章节状态 / Reviewer task 规则：新增 `chapter_candidates`、章节 `in_review`、`chapter.candidate_created` 审计、`chapter.review` 任务在同一事务提交。同 task 已有候选 → 复用既有 candidate、Provider 0 次、不新增行 / 审计；既有候选缺 Reviewer task → 同事务补齐；不同 task 同 chapter → 各自独立，不覆盖旧候选 | 同上 |
| AT-WF-571 | 失败语义与 DTO 白名单 | Provider 失败 → 不写 candidate、不推进 `in_review`、不建 Reviewer task，章节保留 `drafting`（A1 语义）；Provider 后 worker / cancel / 引用 / 人物 / 章节状态变化 → 拒绝且零写入；候选或 Reviewer task 写入失败 → candidate、章节状态、审计整体回滚。返回恰为 `candidateId` / `chapterId` / `taskId` / `contractId` / `contractVersionNo` / `wordCount` / `reviewTaskId` / `chapterOutlineArtifactId` / `chapterOutlineRevisionNo` / `storyBibleId` / `storyBibleVersionNo`，不含 prompt / raw / Key / Cookie / lease / requestText / authorFocus；不写 ChapterVersion / Entity / WorkSetting / Story Bible，不改 run / task | 同上 |
| AT-WF-572 | 回归 / 灵敏度 | workflow 974 → **990**、全量 2199 → **2215**（15 / 10 / 95 / 132 / 990 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Runtime / ToolWorkflow。灵敏度：① 删除写锁内 `assertTaskFence` → stale worker / cancel 两条用例失败；② 删除 Provider 返回 refs / Story Bible version 复核 → 版本变化 / refs 漂移两条用例失败；③ 删除"既有候选缺 Reviewer task 补齐" → 幂等复用 / 补齐两条用例失败；均还原后 16/16 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-573 | C1-C-F 本地复审通过 | Codex 独立复跑 16/16、全量 **2215**（15 / 10 / 95 / 132 / 990 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 与 lint / typecheck / build / whitespace check。Provider 后写锁重验、candidate / `in_review` / 审计 / `chapter.review` task 同事务、同 task 幂等与缺 Reviewer task 补齐成立。独立灵敏度删除写锁内 `assertTaskFence` 同时命中 stale worker / cancel 2 条；删除七类 refs 快照比较命中 refs 漂移 1 条，Story Bible version 仍由 version 比较兜底；源码还原后 16/16。下一步 C1-C-G 接入现有 chapter.draft workflow | 同上 + 全量 / E2E 日志 |

## 73. C1-C-G 接入 chapter.draft 的 C1 合同与候选链

> 对应 `docs/tasks/C1-C-G-c1-chapter-draft-workflow.md`。
> 只把已验收的 C1 Composer 合同与 Writer candidate 服务接进现有 `chapter.draft`
> Worker 流程；未绑定正式 Work / Story Bible 的作品继续走原 A1 Planner → Writer
> 路径。不接 Coordinator / ToolWorkflow / HTTP / UI，不写 ChapterVersion /
> Entity / WorkSetting，不自动采纳候选，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-574 | 路由条件与 C1 / legacy 边界 | `assemble_context` 按 `fence.workId` 读取 `novel_run_work_bindings`，并校验 binding `authorId` 与 Work 作者一致；只有存在正式 binding 才走 C1。缺 binding 保持 A1 上下文、Planner、Writer、`persistChapterCandidate`。已绑定 Work 的 C1 错误（合同 / 引用 / Story Bible / 人物 / Provider / 写锁）稳定抛错，**不得 catch 后回退 legacy** 再生成第二份合同。路由按 Work 隔离：同一作者下已绑定作品走 C1、未绑定作品仍走 legacy | `packages/workflow/test/chapter-workflow-c1.test.ts` |
| AT-WF-575 | C1 路径只复用现有服务 | 合同步骤仅在 `loadExistingContract` 为空时调用 `persistComposedChapterContract`（`runId` 取 binding、`chapterNo` 取已校验 Chapter、style / targetWords 取任务输入经服务端默认值收敛、Provider 为当前 Worker 配置）；候选步骤调用 `persistNovelChapterCandidate`（同 fence / style / Provider，`reviewTaskSpec` 为服务端 `{ provider, model }`）。两者都成功才返回成功，由既有 Worker 终态逻辑标 `succeeded`；不新增 Coordinator / Runtime / tool 循环，不重复 Planner / Writer | 同上 |
| AT-WF-576 | 幂等、迟到 Worker 与终态 | 同 task 已有合同 → 合同步骤跳过 Composer Provider；已有 candidate → 候选步骤 Provider 0 次且不新增行 / 审计；缺 Reviewer task → 同事务补齐；迟到旧 Worker 在合同 / 候选写锁处被 `assertTaskFence` 拒绝（`lease-lost`，零写入）。成功终态 `succeeded` / `current_step=persist_candidate` / `attemptCount=1` / `lockedBy=null`；失败按现有 Worker 失败 / 重试语义，不写半成品 | 同上 |
| AT-WF-577 | 失败语义、零副作用与回归 / 灵敏度 | 已绑定 Work：Composer 失败 → 无合同 / candidate；Writer 失败 → 合同保留、章节 `drafting`、无 candidate / review；Provider 后 Story Bible 人物漂移 → 零候选。legacy 失败行为不变。成功不写 ChapterVersion / Entity / WorkSetting / Story Bible，reviewTask 只含服务端 provider / model 与 candidateId。workflow 990 → **1006**、全量 2215 → **2231**（15 / 10 / 95 / 132 / 1006 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / HTTP / UI / Coordinator / ToolWorkflow。灵敏度：① 强制已绑定 Work 走 legacy → C1 路由用例失败；② C1 失败自动回退 legacy → "不得回退"用例失败；③ 删除已有 candidate 的 Provider 0 次复用 → 幂等用例失败；均还原后 16/16 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-578 | C1-C-G 首次本地复审不通过 | 现有 16/16 路由、幂等、失败、迟到 Worker 与终态用例通过，绑定路由和 C1 / legacy 互斥成立；但接入 Worker 后有两项既有契约回归：① C1 成功路径实际发生 Composer + Writer 两次模型调用，`llm_call_logs` 实测 **0 条**，因为 C1 服务绕过 `callAgent` 且自身未计量；② `assemble_context` 在路由前写入 legacy Work / Entity `task_contexts`，而 C1 实际读取 StoryBible / outline / refs / 摘要，上下文追溯失真。发 REV-01，只修 C1 调用计量与 task_contexts 来源准确性 | `packages/workflow/src/chapter/workflow.ts`、`chapter-workflow-c1.test.ts` |

## 74. C1-C-G-REV-01 C1 Worker 模型计量与上下文追溯

> 对应 `docs/tasks/C1-C-G-REV-01-c1-worker-telemetry-context.md`。
> 只修 C1 路由接入 Worker 后的 `llm_call_logs` 计量与 `task_contexts` 来源追溯；
> 路由、合同、候选、Reviewer 入队业务不变，不接 Coordinator / HTTP / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-579 | C1 每次实际模型调用安全计量 | Worker 在把 Provider 交给 `persistComposedChapterContract` / `persistNovelChapterCandidate` 前套透明记录包装（`withLlmCallTelemetry`），不复制 Composer / Writer 校验流程。每次实际 `generateJson` 写一条 `llm_call_logs`：stage `agent:novel.composer@1.0.0` / `agent:writer.chapter@1.0.0`，success / failure 都写；失败优先保留 `ModelProviderError.callMetadata` 的 provider / model / usage / latency，否则 usage 0、latency 为本地测量；`errorCode` 只用稳定错误码（非模型错误统一 `MODEL_PROVIDER_ERROR`），不写 prompt / 正文 / Key / 原始异常。已有合同跳过 Composer、已有候选跳过 Writer 时不新增日志；Provider 重试的每次实际调用各一条 | `packages/workflow/src/chapter/c1-telemetry.ts`、`packages/workflow/test/chapter-workflow-c1.test.ts` |
| AT-WF-580 | C1 `task_contexts` 记录实际来源 | `assemble_context` 先读 binding 再写上下文：未绑定 Work 保持 legacy `assembled.sources`；C1 路由改用 `buildC1TaskContextSources`（内部复用 `loadComposerSources`，不扩公开 `composeNovelChapterDraft` DTO）写实际来源：chapter（rank 1）、story_bible（id + version + nodes / 摘要计数）、chapter_outline（artifact + revision）、七类 `source_ref:<key>`（artifact + revision）、prior_chapter_summary（序号）。snippet ≤ 500，不写 prompt / 正文 / Key / Cookie；重试仍先删后插、rank 稳定，不残留旧来源；legacy 未绑定路径的 task_contexts 与 A1 原行为逐行一致 | `packages/workflow/src/chapter/c1-task-context.ts`、`packages/workflow/src/chapter/workflow.ts` |
| AT-WF-581 | 测试、回归与灵敏度 | 原 16 条全部保留并新增 8 条真实 PostgreSQL / workflow 用例：成功恰好 2 条日志且 usage 非零；Composer 失败 1 条失败日志并保留 provider usage；Writer 失败 2 条日志、合同保留、无候选 / review；Writer 超时重试 Composer 1 + Writer 2；已有合同 / 候选 Provider 0 次且 0 条新日志；C1 上下文含 StoryBible / outline / 七类 refs / 前章摘要；C1 不含 legacy Entity / direction；legacy task_contexts 不变。workflow 1006 → **1014**、全量 2231 → **2239**（15 / 10 / 95 / 132 / 1014 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Coordinator / ToolWorkflow。灵敏度：① 删除 telemetry 日志写入 → 计量 4 条失败；② C1 保留 legacy task_contexts → C1 上下文 2 条失败；③ legacy 路径删除 work_direction → legacy 上下文用例失败；均还原后 24/24 | 同上 + 全量 / 静态 / E2E 日志 |
| AT-WF-582 | C1-C-G-REV-01 本地复审不通过 | task_contexts 实际来源修复与正常 Provider success / failure / retry 计量成立；但 `withLlmCallTelemetry` 包在裸 Provider 层，Provider 返回后、AgentRunner Schema / 语义校验与 `prepareDraftText` 之前就写 `success=true`。复审实验 Composer 返回 `{invalid:true}`，任务实际以 `AGENT_OUTPUT_INVALID` 失败，日志却为 `success=true / errorCode=null`。发 REV-02：把计量边界移到完整 Agent + 业务校验之后，失败保留 callMetadata，确保每次实际调用仍恰好一条日志 | `packages/workflow/src/chapter/c1-telemetry.ts`、Composer / Writer service、workflow C1 tests |
| AT-WF-583 | C1-C-G-REV-02 本地复审通过 | 计量改为调用收集器 + 服务 accepted 边界提交：Composer 在 JSON / Schema / 语义校验后，Writer 在 AgentRunner 与 `prepareDraftText` 后提交 success；非法 JSON、语义失败、正文过短 / 超长都写 failure 并保留 callMetadata；输入在 Provider 前失败为 0 条日志；Provider 正常 / 超时 / 重试日志仍唯一。Codex 独立复跑 30/30、全量 **2245**、八段 E2E **251**、空库 **24 / 33 / 35 / 101** 与静态检查 / build。上一轮 `{invalid:true}` 实验现为 `AGENT_OUTPUT_INVALID` failure。下一步 C1-C-H 浏览器用户路径 E2E | `chapter-workflow-c1.test.ts` + 全量 / E2E 日志 |

## 75. C1-C-G-REV-02 模型计量移到完整 Agent 校验边界

> 对应 `docs/tasks/C1-C-G-REV-02-agent-boundary-telemetry.md`。
> 只改 C1 `llm_call_logs` 的 success / failure 判定边界；task_contexts、路由、
> 合同、candidate、Reviewer 入队业务不变，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-583 | 计量边界 = AgentRunner + 业务 accepted 校验 | `createAgentCallTelemetry` 的包装 Provider 只**收集**每次实际调用的安全元数据，不写日志；Composer 在 `runNovelChapterComposer`（AgentRunner JSON / Schema + Composer 语义校验）通过后调用 `commitSuccess()`，Writer 在 `AgentRunner` + `prepareDraftText` 都通过后调用 `commitSuccess()`；任一校验失败调用 `commitFailure(error)`。`AgentOutputInvalidError`、业务 `AGENT_OUTPUT_INVALID`、Provider error 统一 `success=false` + 稳定 errorCode；失败保留 `callMetadata` 的 provider / model / usage / latency，Provider 未返回时 usage 0、latency 本地测量；每次实际 Provider 调用恰好一条日志，Provider 层与服务回调不重复写；输入校验在 Provider 前失败时收集为空，不写日志；stage / 安全字段保持 REV-01 契约 | `packages/workflow/src/chapter/c1-telemetry.ts`、`novel/chapter-composer-service.ts`、`novel/writer-input-service.ts`、两个持久化服务、`chapter/workflow.ts` |
| AT-WF-584 | 校验失败路径与 metadata | 新增 6 条真实 PostgreSQL / workflow：Composer 返回 `{invalid:true}` → 1 条 failure `AGENT_OUTPUT_INVALID`（metadata 保留、非 0 token）；Composer Schema 通过但语义无效（targetWords 不等）→ 1 条 failure；Writer 正文过短 / 超长 → Composer success + Writer failure `AGENT_OUTPUT_INVALID`，无 candidate / review；Story Bible 链在 Provider 前损坏 → Provider 0 次且 0 条日志；Writer Provider 超时带 `callMetadata` → 1 条 failure 且 usage / latency 原样保留。原 24 条全部保留，共 30 条 | `packages/workflow/test/chapter-workflow-c1.test.ts` |
| AT-WF-585 | C1-C-H 本地复审通过 | `CHAPTER_MOCK_MODE` 默认 `a1-legacy` 保持 A1；独立 `mock-c1-chapters` Worker 只按 Agent 身份分派。Codex 独立复跑全量 **2249**、九段 E2E **261**（第九段 `@c1-writing` 10/10）、空库 **24 / 33 / 35 / 101** 与静态检查 / build；绑定 Work 的合同 / 候选 / 计划 / 字数 / Reviewer UI、同 task 复用、Composer / Writer / Story Bible 漂移失败无 legacy 回退、未绑定 legacy、无泄漏与移动端均成立。C1-C 完成，下一步 C1-D-A Story Memory 快照 | 九段 E2E + 全量 / 静态日志 |
| AT-WF-585 | 回归与灵敏度 | workflow 1014 → **1020**、全量 2239 → **2245**（15 / 10 / 95 / 132 / 1020 / 907 / 66）、八段 E2E **251**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Coordinator / ToolWorkflow。灵敏度：① 恢复 Provider 层提前 success → 新增边界用例 5 条失败；② 删除 `AGENT_OUTPUT_INVALID` 的 failure 日志 → 4 条失败；③ Provider 与服务边界同时写 → 日志数量唯一性用例 3 条失败；均还原后 30/30 | 同上 + 全量 / 静态 / E2E 日志 |

## 76. C1-C-H 绑定作品章节写作浏览器 E2E

> 对应 `docs/tasks/C1-C-H-bound-work-chapter-e2e.md`。
> 只补浏览器 E2E 与测试夹具 / mock 模式；不新增生产 API / 页面 / Coordinator /
> ToolWorkflow，不生成正式 ChapterVersion，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-586 | 已绑定 Work 的浏览器用户路径 | completed planning run + 正式 binding + Story Bible v1 + approved Chapter Outline 造数后，作者在 Work 中按现有章节表单创建同号 Chapter，在工作台提交生成；Worker 把 `chapter.draft` 路由到 C1：合同 frozen（targetWords = 表单值）、候选内容 / 字数落库、任务 succeeded、章节进入 `待定稿`；`llm_call_logs` 恰好 2 条（`agent:novel.composer@1.0.0`、`agent:writer.chapter@1.0.0`）。页面候选展示 C1 正文、字数（与 DB 一致）与结构化计划（goal / mustInclude / 场景地点来自 approved outline + Story Bible）；Reviewer `chapter.review` 任务在同一事务入队、Worker 消费为 succeeded，审阅区显示「未发现结构性问题」。既有采纳 / 编辑 / 定稿入口不新增业务 | `apps/web/e2e/chapter-workbench-c1.spec.ts`（1–3） |
| AT-WF-587 | 重试复用与失败不回退 | 同一 task 重新入队（仅测试侧模拟既有重试）后 Worker 复用冻结合同与既有候选：合同 / 候选各 1、ID 不变、`llm_call_logs` 不新增（Composer / Writer 0 次）。C1 Composer 在 Provider 前失败 → 页面稳定 `AGENT_INPUT_INVALID`、无合同 / 候选、0 条日志；C1 Writer 失败 → `AGENT_OUTPUT_INVALID：步骤 persist_candidate 执行失败`、合同保留、无候选、章节仍 `drafting`，清空失败开关后可用新任务重试成功；Story Bible 当前版本漂移 → 页面稳定 `WORKFLOW_INTERNAL_ERROR`、无候选、0 条日志；三种失败都不得显示成功绿条，也不得自动回退 legacy。未绑定 Work 继续走 A1 legacy（`planner.chapter` + `writer.chapter`，无 `novel.composer`）并成功 | `apps/web/e2e/chapter-workbench-c1.spec.ts`（4–8）、`apps/web/e2e/novel-c1-chapter-fixture.ts` |
| AT-WF-588 | Mock 分派、回归、泄漏与移动端 | Worker 新增 `CHAPTER_MOCK_MODE`：默认 `a1-legacy` 行为不变，`mock-c1-chapters` 按 Agent 身份分派（`novel.composer` 复用正式 Composer Mock，`writer.chapter` 正常正文），不看调用次数 / 时间 / 随机；Writer 失败开关只对带 C1 合同目标标记 + 固定 `style.tone` 生效。成功页 URL / body / localStorage / sessionStorage 不含规划请求文本、prompt / Key 字样或正文副本；390×844 下生成、候选阅读与审阅区不横向撑破。workflow 1020 → **1023**（新增 3 条 Mock 模式单测）、worker 66 → **67**（`CHAPTER_MOCK_MODE` 校验）、全量 2245 → **2249**（15 / 10 / 95 / 132 / 1023 / 907 / 67）、E2E 八段 **251** → 九段 **261**、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Runtime / ToolWorkflow。灵敏度：① 强制已绑定 Work 走 legacy → 第 1 条失败（2–10 因 serial 跳过）；② C1 失败自动回退 legacy → 第 5 条失败（回退后页面显示成功、无 task-error），第 6 条保持通过（回退仍复用已冻结 C1 合同，确定性 Writer 失败在 legacy Writer 上同样触发，无可观察的假成功）；③ 删除 Reviewer task 自动入队 → 第 3 条失败；均还原后 10/10 | `packages/workflow/test/chapter-mock.test.ts`、`apps/worker/test/config.test.ts`、九段 E2E 日志 |

## 77. C1-D-A Work 级 Story Memory 只读快照

> 对应 `docs/tasks/C1-D-A-story-memory-snapshot.md`。
> 只新增 `packages/workflow/src/novel/story-memory-snapshot.ts` 只读快照服务；
> 不开 Agent、不写 Story Bible / Entity / WorkSetting、不接 Coordinator / HTTP /
> UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-589 | 白名单 DTO 与同一 RepeatableRead 快照 | `buildStoryMemorySnapshot(db, { authorId, workId, maxChapters })` 的 Work / Story Bible header / 当前版本 / binding / 七类 source refs / nodes / summaries / facts 全部在**同一个** `RepeatableRead` 事务内读取；返回恰好 8 字段 `workId / storyBibleId / storyBibleVersionNo / storyBibleNodes / sourceRevisions / finalizedChapters / acceptedFacts / truncated`；header 与版本 / 节点 / 七类 `(artifactId, revisionNo)` 与 DB 当前版本一致，节点按 `nodeType / ordinal / nodeKey` 升序；非法 UUID / 跨作者 / Work 不存在 / 无 Story Bible 统一 `NOVEL_STORY_BIBLE_NOT_FOUND` | `packages/workflow/test/story-memory-snapshot.test.ts`（1、11） |
| AT-WF-590 | summaries / facts 过滤链与稳定排序 | `finalizedChapters` 只取同一 Work 且 `status='finalized'` 的章节，`chapterNo` 升序；INNER JOIN 该章**当前最新正式版本**的摘要，旧版本摘要 / 仅旧版本有摘要的章节 / 未定稿章节 / 候选正文都不进入。`acceptedFacts` 只取 `decision='accepted'`（rejected / undecided 不进）、候选与决定 source version 一致、fact 来源版本等于该章当前最新正式版本（stale 不进）、run succeeded 且同 Work / 章节已定稿，按 `chapterNo / createdAt / candidateId` 升序；跨 Work / 跨作者事实不泄漏；fact payload 只映射 `summary / reason / subjectId / objectId / name / threadStatus` 白名单字段 | `packages/workflow/test/story-memory-snapshot.test.ts`（2–7） |
| AT-WF-591 | 截断、错误语义、零写入与回归 | `maxChapters` 非安全正整数 → `VALIDATION_FAILED`，超过 `MAX_STORY_MEMORY_CHAPTERS = 100` 时 clamp；章节 / facts 超限按同一稳定顺序截断并显式 `truncated=true`，被截断章节的 fact 不出现，重复调用结果一致且无重复。Story Bible `currentVersion` 不是最大版本、七类 source ref 漂移 / 非 approved / 非当前 revision、当前版本无节点 → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；成功与失败路径都不写 `task_contexts` / audit / 任何数据库行，DTO 不含 prompt / 模型原始响应 / Key / Cookie / 正文全文 / 租约。workflow 1023 → **1036**（13 条真实 PostgreSQL）、全量 2249 → **2262**（15 / 10 / 95 / 132 / 1036 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Agent / Runtime / ToolWorkflow。灵敏度：① 删除 `decision='accepted'` 过滤 → 第 2 条失败；② 去掉"当前最新正式版本" → 第 3 / 5 条失败；③ 颠倒稳定排序 → 第 7 / 8 条失败；均还原后 13/13 | `packages/workflow/test/story-memory-snapshot.test.ts`（8–13）、workflow / 全量 / 九段 E2E 日志 |
| AT-WF-592 | C1-D-A 首次本地复审不通过 | 现有 13/13、同 RepeatableRead 快照、Story Bible / nodes / source refs、summaries 与 accepted fact 主链成立；但 `loadAcceptedFacts` 复用了带 `JOIN chapter_summaries` 的 `included` CTE，导致“finalized 章节 + accepted current-version fact + 暂无摘要”时 fact 被静默丢弃。卡面 facts 过滤不要求摘要。复审实验实际 `finalizedChapters=[]` 且 `acceptedFacts=[]`，预期后者包含 fact。发 REV-01：eligible finalized chapters、summary projection、accepted facts 三者解耦，并让 truncated 同时反映章节与 facts 上限 | `story-memory-snapshot.ts`、`story-memory-snapshot.test.ts` |

## 78. C1-D-A-REV-01 解耦 accepted facts 与摘要存在性

> 对应 `docs/tasks/C1-D-A-REV-01-facts-independent-of-summary.md`。
> 只修 facts 对摘要的错误依赖；不新增 Agent / 写回 / API / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-593 | eligible finalized 章节集合与两个独立子集 | `countEligibleChapters` 只按同 Work + `status='finalized'` 统计，**不 JOIN 摘要**；`finalizedChapters` 与 `acceptedFacts` 各自用同一个 eligible 前 `maxChapters` 章（`chapterNo asc, id asc`）。摘要子集继续 INNER JOIN 当前最新正式版本的 `chapter_summaries`；facts 子集只要求 finalized、source version = 当前最新正式版本、decision accepted、run succeeded 且同 Work。finalized + accepted fact + 无摘要时 `finalizedChapters=[]` 而 `acceptedFacts` 含该 fact；后续补当前版本摘要后章节进入摘要子集、fact 仍恰好一条；部分章节无摘要时摘要子集只含有摘要的章，facts 覆盖全部选中章 | `packages/workflow/test/story-memory-snapshot.test.ts`（14–16） |
| AT-WF-594 | 截断顺序与合成 `truncated` | 章节截断与 facts 选择共用 eligible 顺序，被截断章节的 fact 不出现；`truncated = eligible finalized 总数 > min(总数, maxChapters) 或 accepted facts 总数 > fact 上限`。4 章（第 4 章无摘要但有 accepted fact）+ `maxChapters=3` → facts 只来自第 1/3 章、`truncated=true`；3 章 + `maxChapters=2` 且被截断章节无摘要时仍 `truncated=true`，放宽到 3 时该 fact 出现且 `truncated=false` | `packages/workflow/test/story-memory-snapshot.test.ts`（17–18） |
| AT-WF-595 | 防放宽过头、零写入与回归 | 解耦后 rejected / undecided / stale（旧版本 source version）fact 仍排除，只保留 accepted current-version 一条；成功与失败路径仍不写任何数据库行，DTO 字段不变。workflow 1036 → **1042**（13 条保留 + 新增 6 条真实 PostgreSQL）、全量 2262 → **2268**（15 / 10 / 95 / 132 / 1042 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Agent / Runtime / ToolWorkflow。灵敏度：① facts CTE 恢复 summary JOIN → 第 14 / 16 / 18 条失败；② facts 忽略 selected set（去掉 LIMIT）→ 第 8 / 17 / 18 条失败；③ `finalizedChapters` 改 LEFT JOIN 伪造空摘要 → 第 5 / 14 / 15 / 16 / 18 条失败；均还原后 19/19 | `packages/workflow/test/story-memory-snapshot.test.ts`（19）、workflow / 全量 / 九段 E2E 日志 |
| AT-WF-596 | C1-D-A-REV-01 本地复审通过 | Codex 独立确认 eligible finalized 集合不依赖摘要、`finalizedChapters` 仍必须有当前最新正式版本摘要、`acceptedFacts` 与摘要子集独立且仍排除 rejected / undecided / stale fact；`truncated` 同时覆盖 eligible 章节截断与事实上限。独立复跑 Story Memory **19/19**、全量 **2268**（15 / 10 / 95 / 132 / 1042 / 907 / 67）、九段 E2E **261**、空库 **24 / 33 / 35 / 101**，`format:check` / lint / typecheck / build / whitespace check 全部通过；未发现新缺陷。下一步 C1-D-B Continuity Agent 契约与确定性 Mock | `packages/workflow/test/story-memory-snapshot.test.ts`、全量 / 九段 E2E / 静态日志 |

## 79. C1-D-B Continuity Agent 契约与确定性 Mock

> 对应 `docs/tasks/C1-D-B-continuity-agent.md`。
> 只新增纯内存 Agent 契约、代码侧语义校验与确定性 Mock；不读数据库、
> 不写正文 / Story Bible / Entity / WorkSetting、不注册 Worker / Coordinator /
> Runtime / ToolWorkflow，不新增 API / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-597 | 身份、输入白名单与七类输出 | `novel.continuity@1.0.0`；`continuity.review` 只是常量（不在 `NOVEL_ALLOWED_TOOLS`、不出现在 Agent 定义里、无 `allowedTools` 字段）。输入顶层恰好 `chapter{id, chapterNo, title}` / `draft(1..200000)` / `storyMemory{storyBibleVersionNo, storyBibleNodes(1..10000), finalizedChapters(0..100), acceptedFacts(0..500), truncated}`，节点 / 摘要 / fact 字段严格等于 Story Memory 安全投影；顶层或嵌套未知字段、prompt / provider / model / Key / DB 行 / 租约一律 `AGENT_INPUT_INVALID`，Provider 0 次调用。输出恰好 `passed` / `memoryTruncated` / `issues(0..20)`，`severity` 三档、`category` 七类（realm / power / resource / item / knowledge / timeline / foreshadow），`evidence 1..300` / `explanation 1..500` / `suggestion 1..500`，三类引用各 0..20 | `packages/workflow/test/novel-continuity-agent.test.ts`（1–7、22） |
| AT-WF-598 | 十条代码侧语义门禁 | evidence trim 后非空且是本次 draft 真实连续子串；explanation / suggestion trim 后非空且拒绝 HTML / Markdown / SQL / Prisma / 路径 / shell / 工具名 / prompt / provider / model / 正式写入意图；`passed === (issues.length === 0)`；`memoryTruncated === storyMemory.truncated`；相同 `category + evidence.trim()` 不重复；三类引用逐个命中本次投影、各自去重，重复引用直接拒绝；任一失败统一 `AGENT_OUTPUT_INVALID`，错误只含路径与固定原因，不回显正文 / 引文 / 建议 / 事实内容；语义失败仍保留 provider / model / usage / latency 安全元数据 | `packages/workflow/test/novel-continuity-agent.test.ts`（8–17、21、23） |
| AT-WF-599 | 确定性 Mock 与回归 | `createNovelContinuityMockProvider()` 不联网、不读 Key / 时钟 / 随机数，同一输入 byte-equivalent；evidence 取 draft 第一段非空白连续文本（≤120 字）；按 `chapterNo % 7` 七类全覆盖；引用只取投影首项、无则空数组；`memoryTruncated` 原样跟随；输出走同一 Schema 与语义校验；不进入生产 Provider 身份分派、不新增 Worker 环境变量。workflow 1042 → **1065**（新增 23 条纯内存）、全量 2268 → **2291**（15 / 10 / 95 / 132 / 1065 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow / DB 服务。灵敏度：① 去掉 evidence 子串校验 → 第 10（及依赖伪造引文的 21）条失败；② 去掉三类引用白名单 → 第 14 / 15 / 16 条失败；③ 去掉 `memoryTruncated` 一致性校验 → 第 12 条失败；均还原后 23/23 | `packages/workflow/test/novel-continuity-agent.test.ts`（18–20）、workflow / 全量 / 九段 E2E 日志 |
| AT-WF-600 | C1-D-B 首次本地复审不通过 | 合法输入、七类输出、证据 / 引用门禁、Mock 与既有 23 条测试成立；但 `runNovelContinuity` 在 AgentRunner 校验输入前调用 `resolveNovelContinuityContext(input)`，会先解引用 `input.storyMemory.acceptedFacts` 等深层字段。复审实验传入 `{}` 实际得到 `TypeError: Cannot read properties of undefined (reading 'acceptedFacts')`，不是卡面要求的 `AGENT_INPUT_INVALID`；`storyMemory=null`、数组为 `null` 或缺少字段同样会绕过稳定输入错误。发 REV-01，只修校验顺序并补缺失 / `null` / 畸形嵌套结构与 Provider 0 次回归 | `continuity-agent.ts`、`novel-continuity-agent.test.ts` |

## 80. C1-D-B-REV-01 输入校验顺序

> 对应 `docs/tasks/C1-D-B-REV-01-input-validation-order.md`。
> 只修运行入口顺序并补畸形输入回归；不改输入 / 输出 Schema、七类、Mock、
> 工具名常量或 allowedTools，不新增 API / UI / Worker 模式 / Runtime，
> 无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-601 | 畸形结构统一稳定输入错误且 Provider 0 次 | `runNovelContinuity` **先** `runner.run`：输入 Schema 失败由 AgentRunner 原生抛 `AGENT_INPUT_INVALID`，Provider `generateJson` 0 次；只有输入通过且输出符合 Schema 后才 `resolveNovelContinuityContext` / 语义校验。表驱动覆盖 `{}`、缺少 `storyMemory`、`storyMemory=null`、`acceptedFacts=null`、`storyBibleNodes=null`、缺少 `storyBibleNodes`、`finalizedChapters=null`、`acceptedFacts` 成员为 `null`、`storyBibleNodes` 成员为 `null`；每例断言错误码恰为 `AGENT_INPUT_INVALID`、`error.name !== 'TypeError'`、Provider 0 次，且错误信息不回显注入的哨兵字段值 | `packages/workflow/test/novel-continuity-agent.test.ts`（24） |
| AT-WF-602 | 合法输入后的语义失败与回归 | 合法输入 + 伪造 evidence 仍为 `AGENT_OUTPUT_INVALID`，只报告 `$.issues[0].evidence`，保留 provider / model / usage / latency 元数据；原 23 条契约 / 七类 / 引用门禁 / Mock 用例全部保留并通过。workflow 1065 → **1067**、全量 2291 → **2293**（15 / 10 / 95 / 132 / 1067 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow / DB 服务。灵敏度：把 `resolveNovelContinuityContext` 挪回 `runner.run` 之前 → 第 24 条退回 TypeError 失败；恢复后 25/25 | `packages/workflow/test/novel-continuity-agent.test.ts`（25） |
| AT-WF-603 | C1-D-B-REV-01 本地复审通过 | Codex 独立确认运行入口先执行 AgentRunner 输入 Schema 校验，再构造语义上下文；`{}`、`storyMemory=null`、节点数组含 `null` 实测均为 `AGENT_INPUT_INVALID` 且 Provider 0 次，不再出现 TypeError。独立复跑 C1-D-B 测试 **25/25**、全量 **2293**（15 / 10 / 95 / 132 / 1067 / 907 / 67）、九段 E2E **261**、空库 **24 / 33 / 35 / 101**，lint / typecheck / build / format / whitespace check 全部通过；未发现新缺陷。下一步 C1-D-C Continuity 候选只读输入装配与纯调用服务 | `packages/workflow/test/novel-continuity-agent.test.ts`、全量 / 九段 E2E / 静态日志 |

## 81. C1-D-C Continuity 候选输入装配与纯调用

> 对应 `docs/tasks/C1-D-C-continuity-candidate-service.md`。
> 只新增候选的只读输入装配与纯调用；不持久化问题结果，不写
> `task_contexts` / audit / Story Bible / Entity / WorkSetting，不接
> Coordinator / Runtime / ToolWorkflow / HTTP / UI，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-604 | 同一 RepeatableRead 快照与 12 字段 DTO | `reviewNovelChapterCandidateContinuity(db, { authorId, workId, chapterId, candidateId, maxChapters?, provider })` 在**同一个** `RepeatableRead` 事务内完成 Work 属 author、Chapter 属该 Work、Candidate 同时属 Work + Chapter 且 `status='candidate'`、Story Memory 快照（当前 Story Bible version / 七类 approved current refs）与严格 `NovelContinuityInput` 组装；`buildStoryMemorySnapshot` 的公开入口行为 / 错误码 / 19 条测试不变，事务内复用 `buildStoryMemorySnapshotInTransaction`。返回 12 字段：`workId / chapterId / candidateId / chapterNo / storyBibleId / storyBibleVersionNo / passed / memoryTruncated / issues / provider / model / usage`，不含正文全文、prompt、原始响应、Key / Cookie / 租约、任务行；`draft` 只来自候选正文 | `packages/workflow/test/novel-continuity-service.test.ts`（1–3、19） |
| AT-WF-605 | 身份门禁、错误语义与 Provider 0 次 | 畸形 / 跨作者 Work、Work 不存在、无 Story Bible → `NOVEL_STORY_BIBLE_NOT_FOUND`；Chapter 不属于 Work、Candidate 不属于该 Chapter、随机 id、已 adopted 候选、畸形 chapterId / candidateId → `CHAPTER_CANDIDATE_NOT_FOUND`；Story Bible `currentVersion` 漂移 / source refs 类型漂移 → `NOVEL_STORY_BIBLE_DEPENDENCY_INVALID`；`maxChapters` 非安全正整数 → `VALIDATION_FAILED`。所有 DB 门禁在 Provider 之前，失败 Provider 0 次；Provider error / `AGENT_INPUT_INVALID` / `AGENT_OUTPUT_INVALID` 原样传播，不自动采纳 / 改写 / 重试 / 取消 | `packages/workflow/test/novel-continuity-service.test.ts`（4–18） |
| AT-WF-606 | 零写入与回归 | 成功与失败（依赖损坏）前后 Story Bible 三表、候选行（含正文与状态）、`task_contexts`、`audit_logs`、`llm_call_logs` 计数与行快照完全一致。workflow 1067 → **1087**（新增 20 条真实 PostgreSQL）、全量 2293 → **2313**（15 / 10 / 95 / 132 / 1087 / 907 / 67）、九段 E2E **261** 回归、空库 **24 / 33 / 35 / 101**；无 migration / API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow / 持久化服务 / 新错误码。灵敏度：① Candidate 查询去掉 `chapterId` → 第 12 条失败；② 状态过滤接受 adopted → 第 14 条失败；③ DTO 临时加入候选正文 → 第 1 / 2 / 19 条失败；均还原后 20/20 | `packages/workflow/test/novel-continuity-service.test.ts`（20）、workflow / 全量 / 九段 E2E 日志 |
| AT-WF-607 | C1-D-C 首次本地复审不通过 | 合法候选、同事务候选 + Story Memory 装配、12 字段 DTO、跨章节 / 跨作者门禁、Provider 0 次与 20 条既有测试成立；但服务使用 `input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS`，显式 `null` 被当成“未提供”并使用默认 50。复审实验 `maxChapters: null` 实际成功调用 Agent，违反卡面“非安全正整数统一 `VALIDATION_FAILED`”。现有用例只覆盖 `0`，未覆盖 `null` / 字符串 / `NaN` / `Infinity` / 小数。发 REV-01，只修显式缺失与非法值区分并补表驱动回归 | `continuity-service.ts`、`novel-continuity-service.test.ts` |

## 82. C1-D-C-REV-01 `maxChapters` 缺省与非法值分流

> 对应 `docs/tasks/C1-D-C-REV-01-max-chapters-runtime-validation.md`。
> 只修可选 `maxChapters` 的“缺省”与“显式非法值”分流；不改同事务装配、
> 12 字段 DTO、身份门禁、Agent / Mock、调用边界、Runtime / API / UI，无 migration。

失败根因：`input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS` 把显式
`null` 当成“未提供”，静默使用默认 50；复审实验 `maxChapters: null` 返回
`{"outcome":"accepted","memoryTruncated":false}`，Provider 被真实调用。

分流规则：只有 `undefined`（省略或显式 undefined）表示未提供并使用
`DEFAULT_CONTINUITY_MAX_CHAPTERS = 50`；其余值原样交给 Story Memory 既有
`normalizeMaxChapters`，`null` / 非 number / `NaN` / `±Infinity` / 0 / 负数 /
小数统一 `VALIDATION_FAILED`，大于 100 的安全正整数按 100 clamp。
服务层不复制长度校验、不把非法值 catch 成默认 50。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-608 | 缺省 / 非法值分流与 Provider 0 次 | 省略与显式 `undefined` 使用默认 50、Provider 1 次、`memoryTruncated=false`；`null` / `'50'` / `true` / `{}` / `NaN` / `Infinity` / `-Infinity` / 0 / -1 / 1.5 逐例 `VALIDATION_FAILED`、Provider **0 次**，且每例前后 Story Bible 三表、候选行、`task_contexts`、`audit_logs`、`llm_call_logs` 快照不变 | `packages/workflow/test/novel-continuity-service.test.ts`（21、22） |
| AT-WF-609 | 合法边界与 clamp / 截断 | 1 / 50 / 101 / `Number.MAX_SAFE_INTEGER` 均可调用且 Provider 1 次；3 个已定稿章节下 1 → `memoryTruncated=true`，50 / 101 / MAX 安全整数 → false（>100 按既有规则 clamp，不报错）；`DEFAULT_CONTINUITY_MAX_CHAPTERS === 50` | `packages/workflow/test/novel-continuity-service.test.ts`（21、23） |
| AT-WF-610 | C1-D-C-REV-01 本地复审通过 | Codex 独立确认只有 `undefined` 使用默认 50；`null`、`'50'`、布尔、对象、`NaN`、`±Infinity`、0、负数和 1.5 全部 `VALIDATION_FAILED` 且 Provider 0 次；合法值 1 / 50 / 101 / MAX_SAFE_INTEGER 的 clamp / truncated 行为正确。独立复跑三组定向 **67/67**、全量 **2316**（15 / 10 / 95 / 132 / 1090 / 907 / 67）、九段 E2E **261**、空库 **24 / 33 / 35 / 101**，lint / typecheck / build / format / whitespace check 全部通过；未发现新缺陷。下一步 C1-D-D-A Continuity 审阅持久化表结构与约束 | `packages/workflow/test/novel-continuity-service.test.ts`、全量 / 九段 E2E / 静态日志 |

回归数字：`novel-continuity-service` 20 → **23** 条（原 20 条全部保留）；
workflow 1087 → **1090**、全量 2313 → **2316**
（15 / 10 / 95 / 132 / 1090 / 907 / 67）、九段 E2E **261** 回归、空库
**24 / 33 / 35 / 101**，静态与 build 全 0。无 migration / API / UI /
Worker 模式 / Coordinator / Runtime / ToolWorkflow / 持久化服务 / 新错误码。

灵敏度：把分流恢复为 `input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS`
→ 第 22 条 `null` 用例失败（`expected VALIDATION_FAILED, but the call resolved`）；
恢复正确分流后 23/23。

## 83. C1-D-D-A Continuity 审阅持久化表结构与约束

> 对应 `docs/tasks/C1-D-D-A-continuity-review-persistence-schema.md`。
> 只新增 migration 与真实 PostgreSQL 约束测试；不加持久化服务、Provider 接线、
> API / UI / Worker / Coordinator / Runtime / ToolWorkflow，无新错误码。

迁移 `20261116100000_c1d_d_a_continuity_review_persistence` 新增：

- `novel_continuity_review_runs`：一次候选 Continuity 审阅运行；
- `novel_continuity_review_issues`：结构化问题，append-only；
- 复合唯一 `story_bibles(id, work_id)`，让 Story Bible 版本同时锁定 Work，
  不放宽既有约束。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-610 | run 结论自洽与幂等 | `succeeded` ⇔ `passed` / `finished_at` 非空、`error_code` 为空；`passed=true` ⇔ `issue_count=0`，`passed=false` ⇔ 1..20；`running / failed` ⇒ `passed IS NULL` 且 `issue_count=0`；`failed` 必须有 `error_code`；`UNIQUE(candidate_id, input_digest)` 拒绝同输入重复 | `packages/workflow/test/novel-continuity-review-persistence.test.ts`（1–10） |
| AT-WF-611 | 归属复合外键与 Story Bible 同源 | candidate / chapter / work 不一致被复合外键拒绝；Story Bible 跨 Work、版本不存在被复合外键拒绝；Story Bible author 由既有绑定外键钉死；`source_revisions` 非数组 / 额外键 / 缺键 / 非七类 / 非 UUID / 非正整数 / 类型重复被 INSERT guard 拒绝 | `novel-continuity-review-persistence.test.ts`（11–14） |
| AT-WF-612 | 受控更新与 append-only | run 归属 / 摘要 / digest / Agent / `created_at` 不可变；仅 `running → succeeded / failed`、`failed → running`；成功后不可改、不可删；issue 只能插入 `succeeded + passed=false` 的 run，`(run_id, ordinal)` 唯一且从 0 连续，severity / category / 长度 / 数组上限与重复被拒，UPDATE / DELETE 一律拒绝 | `novel-continuity-review-persistence.test.ts`（15–23） |
| AT-WF-613 | C1-D-D-A 首次本地复审不通过 | 23/23 定点、状态自洽、复合外键、Story Bible 同源、ordinal 连续、append-only 与数组约束成立；但 issue INSERT guard 只校验 `ordinal = count(*)`，没有限制 `count(*) < issue_count`，也没有事务提交时的实际问题数校验。复审实验 run 声明 `passed=false / issue_count=1` 后连续插入 ordinal 0、1、2，三条全部成功，最终 `issue_count=1 / actualCount=3`。发 REV-01：即时 guard 封住超量插入，deferred constraint trigger 在事务提交时校验 succeeded+passed=false 的实际 issue 行数严格等于 `issue_count` | `migration.sql`、`novel-continuity-review-persistence.test.ts` |

回归数字：新增 23 条真实 PostgreSQL；workflow 1090 → **1113**、
全量 2316 → **2339**（15 / 10 / 95 / 132 / 1113 / 907 / 67）、九段 E2E
**261** 回归、空库 **25 / 35 / 39 / 116**（migrations / tables / triggers /
checks），静态与 build 全 0。

灵敏度（执行后还原）：

1. 删除 `novel_continuity_review_runs_candidate_fkey` → 第 11 条失败；
2. 删除 `novel_continuity_review_issues_insert_guard_trigger` → 第 18 条失败；
3. 删除 `novel_continuity_review_issues_immutable_trigger` → 第 22 条失败；
   三项恢复后 23/23。

## 84. C1-D-D-A-REV-01 issue_count 与明细一致性

> 对应 `docs/tasks/C1-D-D-A-REV-01-issue-count-consistency.md`。
> 只改尚未推送的 migration `20261116100000_c1d_d_a_continuity_review_persistence`，
> 不新增 migration、不改服务 / Provider / Worker / API / UI。

失败根因：issue INSERT guard 只校验 `ordinal = 现有行数`，没有上界，也没有
提交时总量核对；复审用 `issue_count=1` 依次写入 ordinal 0 / 1 / 2 全部成功，
最终声明 1 条、实际 3 行。

修复：

- 即时 upper-bound：guard 读出 run 的 `issue_count`，要求
  `ordinal < issue_count`，超量第二条立即拒绝；
- 事务提交 exact-count：新增
  `CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`，在提交时对
  `succeeded + passed=false` 的 run 校验 `COUNT(issues) = issue_count`；
  少插整事务回滚，多插由即时 guard 先拒；`passed=true / running / failed`
  不参与该分支；issue 仍 append-only，`succeeded` run 仍不可更新。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-613 | 即时 upper-bound 与提交时 exact-count | `issue_count=1` 同事务 1 条成功；第 2 条被即时 guard 拒绝且实际仍 1 行；`issue_count=2` 只写 1 条 → 提交失败、run / issue 全回滚 0；写 2 条成功且 `actualCount = issue_count` | `packages/workflow/test/novel-continuity-review-persistence.test.ts`（24–27） |
| AT-WF-614 | 非 false 分支与既有边界回归 | `passed=true / running / failed` 的 run 不受 exact-count 检查；原有 23 条（结论自洽 / 复合外键 / `source_revisions` / 受控更新 / append-only / ordinal 连续 / 数组边界）全部保留 | `novel-continuity-review-persistence.test.ts`（1–23、28） |
| AT-WF-615 | C1-D-D-A-REV-01 本地复审通过 | Codex 独立确认 `issue_count=1` 时第二条被即时 upper-bound 拒绝，数据库保持 `issueCount=1 / actualCount=1`；少插由 deferred exact-count 在提交时整体回滚；精确 1 / 2 条成功。独立复跑数据库 **28/28**、全量 **2344**（15 / 10 / 95 / 132 / 1118 / 907 / 67）、九段 E2E **261**、空库 **25 / 35 / 40 / 116**，lint / typecheck / build / format / whitespace check 全部通过；未发现新缺陷。下一步 C1-D-D-B 成功结果原子持久化服务 | `packages/workflow/test/novel-continuity-review-persistence.test.ts`、全量 / 九段 E2E / 静态日志 |

回归数字：测试 23 → **28** 条真实 PostgreSQL；workflow 1113 → **1118**、
全量 2339 → **2344**（15 / 10 / 95 / 132 / 1118 / 907 / 67）、九段 E2E
**261** 回归、空库 **25 / 35 / 40 / 116**，静态与 build 全 0。

灵敏度（执行后还原，重建测试库）：

1. 删除 deferred exact-count 约束触发器 → 第 26 条少插用例失败；
2. 去掉即时 upper-bound → 第 25 条超量用例失败；
   两项恢复后 28/28。

## 85. C1-D-D-B Continuity 成功结果原子持久化服务

> 对应 `docs/tasks/C1-D-D-B-continuity-success-persistence-service.md`。
> 只实现成功结果的持久化服务，复用 C1-D-C 的同一快照装配与现有
> `runNovelContinuity`；不接 Worker / Coordinator / Runtime / ToolWorkflow /
> API / UI，无 migration、无新错误码。

服务入口 `persistNovelChapterCandidateContinuityReview(db, input)`：

- `input` 为 `{ authorId, workId, chapterId, candidateId, maxChapters?, provider }`；
- 复用 `prepareNovelChapterCandidateContinuityInput`（C1-D-C 公开入口同步改为
  调用它，避免复制身份 / Story Bible / 候选校验）；
- Provider 前先按 `(candidate_id, input_digest)` 找 `succeeded` run，命中则
  `deduplicated=true`、`usage=null`、Provider **0 次**；非 `succeeded` 同 digest
  行视为状态损坏，稳定 `WORKFLOW_INTERNAL_ERROR`，不覆盖；
- 未命中才 `runNovelContinuity(..., { temperature: 0 })`；失败原样传播且零写入；
- 成功后进入 `runWorkWrite`（作品级 advisory lock）单事务：事务内再查同 digest
  （并发唯一键竞争），没有才 INSERT 一条 `succeeded` run + 按 ordinal 0..N-1
  的全部 issue，同事务提交由 deferred exact-count 校验；任一行失败整体回滚；
- DTO 白名单：`runId / deduplicated / workId / chapterId / candidateId /
  chapterNo / storyBibleId / storyBibleVersionNo / passed / memoryTruncated /
  issueCount / issues / provider / model / usage`；不含正文、prompt、原始响应、
  Key / Cookie、source refs 原始 JSON、`input_digest`、租约或数据库内部行。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-616 | 成功落库与 passed 二态 | `passed=false` → 1 run + N issues、`actualCount=issue_count`、usage 非空；`passed=true` → 1 run + 0 issue | `packages/workflow/test/novel-continuity-review-store.test.ts`（1、6） |
| AT-WF-617 | 摘要与来源 | `source_revisions` 与 Story Memory 七类完全一致；`source_revisions_digest` / `input_digest` 均为 64 位小写 hex 且互不相同；`input_digest` 对对象键顺序稳定；正文只进摘要与 Provider draft | 同上（3、4、5） |
| AT-WF-618 | 同输入幂等与并发 | 第二次调用 `deduplicated=true`、同 `runId`、Provider **1 次**、不覆盖；两个并发同输入最终 1 条 run + 1 套 issues、`runId` 一致、Provider 2 次（本卡不消除并发重复调用） | 同上（2、12） |
| AT-WF-619 | 失败零写入与稳定错误 | Provider error 原样传播、0 run / 0 issue；`AGENT_OUTPUT_INVALID` 保留安全 callMetadata 且零写入；非法 `maxChapters` 沿用 `VALIDATION_FAILED`、Provider 0 次；跨作者 / 跨章节 / adopted 候选 Provider 0 次、零写入 | 同上（8、9、10、11） |
| AT-WF-620 | 零副作用与不可改 | 成功持久化不改候选 / 章节 / 任务 / Story Bible / audit / `task_contexts` / `llm_call_logs`；非 `succeeded` 同 digest 行报 `WORKFLOW_INTERNAL_ERROR` 且原行不变；成功后 UPDATE run / issue 被数据库拒绝；追加 issue 被即时 upper-bound 拒绝 | 同上（13、14、15、17） |
| AT-WF-621 | 有效 maxChapters 与重试 | 默认 50 与显式 101（clamp 100）digest 不同、各自落一条；Provider 失败后重试成功只留一条 run + issue | 同上（16、18） |
| AT-WF-622 | C1-D-D-B 本地复审通过 | Codex 独立确认成功结果与完整 issues 同事务落库，同输入第二次 Provider 0 次、并发同输入只落一套 run/issues 且两个调用返回同一 runId；Provider / Agent 失败零写入，DTO 与数据库均不含正文全文 / prompt / 原始响应 / digest / source JSON / 租约。独立复跑定向 **60/60**、全量 **2362**（15 / 10 / 95 / 132 / 1136 / 907 / 67）、九段 E2E **261**、空库 **25 / 35 / 40 / 116**，lint / typecheck / build / format / whitespace check 全部通过；未发现新缺陷。下一步 C1-D-D-C-A Continuity run 生命周期字段与数据库 guard | `packages/workflow/test/novel-continuity-review-store.test.ts`、全量 / 九段 E2E / 静态日志 |

回归数字：新增 **18** 条真实 PostgreSQL；workflow 1118 → **1136**、
全量 2344 → **2362**（15 / 10 / 95 / 132 / 1136 / 907 / 67）、九段 E2E
**261** 回归、空库 **25 / 35 / 40 / 116**（无 migration），静态与 build 全 0。

灵敏度（执行后还原）：

1. 移除 Provider 前的幂等前置读取 → 第 2 条 Provider 次数用例失败；
2. 临时把候选正文放进公开 DTO → 第 3 条泄漏用例失败；
3. 临时少插最后一条 issue → deferred exact-count 在提交时报
   `RestrictViolation`，第 1 条成功落库用例整体失败；
   三项恢复后 18/18。

## 86. C1-D-D-C-A Continuity 审阅生命周期表结构

> 对应 `docs/tasks/C1-D-D-C-A-continuity-review-lifecycle-schema.md`。
> 修改**尚未推送**的 `20261116100000_c1d_d_a_continuity_review_persistence`
> （不新增 migration，避免同一批表在本地出现两份权威定义）；不实现
> claim / renew / fail / retry / takeover 服务。

结构变更（`novel_continuity_review_runs`）：

| 变更 | 内容 |
| --- | --- |
| 新增列 | `attempt_no int NOT NULL DEFAULT 1`、`attempt_token uuid NOT NULL DEFAULT gen_random_uuid()`、`locked_by text`、`lease_until timestamptz(3)`、`heartbeat_at timestamptz(3)` |
| 新增 CHECK | `attempt_no >= 1`；`locked_by IS NULL OR btrim(locked_by) <> ''`；`lock_presence`（running 三件套非空）；`lock_absent`（succeeded / failed 三件套为空）；`lease_order`（running 时 `lease_until > heartbeat_at >= started_at` 且 `lease_until >= started_at`） |
| 修改 trigger | `attempt_no / attempt_token` 除 `failed → running` 外不可变；重试必须精确 +1 且轮换 token；`running` 期间 `locked_by` 不可变，`lease / heartbeat` 只能未过期续租且不得缩短；`running → succeeded / failed` 必须清空三件套 |
| 保持不变 | `outcome_check`；状态迁移白名单；`succeeded` 终态不可更新；DELETE 拒绝；issue 的即时 `ordinal < issue_count` 与 deferred exact-count；issue append-only |

时钟口径：租约的写入与过期判断统一用数据库 `clock_timestamp()`。测试 fixture
用 SQL 时间表达式写 `started_at / heartbeat_at / lease_until`，因为 Prisma 以
JS `Date` 参数写 `timestamptz` 时会按本地时间产生小时级偏移（本轮实测 +8h）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-623 | running 合法租约 | 三件套齐全可写入，`attempt_no` 默认 1、token 为 UUID、`lease > heartbeat` | `packages/workflow/test/novel-continuity-review-persistence.test.ts`（29） |
| AT-WF-624 | running 锁缺失 | 缺 `locked_by / lease_until / heartbeat_at` 任一被 CHECK 拒绝 | 同上（30） |
| AT-WF-625 | locked_by 空白 | 纯空白被 CHECK 拒绝 | 同上（31） |
| AT-WF-626 | 租约次序 | `lease_until <= heartbeat_at`、`heartbeat < started_at`、`lease < started_at` 均被拒绝 | 同上（32、33） |
| AT-WF-627 | attempt 计数下限 | `attempt_no = 0` 被拒绝 | 同上（34） |
| AT-WF-628 | 终态清锁 | `succeeded / failed` 带任一租约字段被拒绝 | 同上（35） |
| AT-WF-629 | 正常终结 | `running → failed / succeeded` 设置结论、清空锁、attempt 身份不变 | 同上（36、37） |
| AT-WF-630 | 重试身份 | `failed → running` 必须 `attempt_no + 1` 且换 token；复用 token 或计数不 +1 被拒 | 同上（38、39） |
| AT-WF-631 | running 续租边界 | 可续租并更新 provider/model；改 attempt 身份 / locked_by / digest / 缩短 lease 被拒；过期 lease 不能续租 | 同上（40） |
| AT-WF-632 | 原有不变量回归 | exact-count、issue append-only、succeeded 终态、DELETE 拒绝仍成立 | 同上（41） |
| AT-WF-633 | C1-D-D-C-A 首次本地复审不通过 | 41 条既有测试与租约 / token / exact-count / append-only 主链成立；但 INSERT 只设置 `attempt_no DEFAULT 1`，未强制新 run 必须为首次尝试。复审直接 SQL 新建 running 并显式写 `attempt_no=2` 实际成功，保存为 `status=running / attemptNo=2`；新建 succeeded / failed 同样可伪造非 1。另本卡新增验收行错误复用了已有 `AT-WF-622`。发 REV-01：所有 INSERT 必须强制 `attempt_no=1`，并把本卡验收行顺延为 623..632 | `migration.sql`、`novel-continuity-review-persistence.test.ts`、`docs/04` |

回归数字：新增 **13** 条真实 PostgreSQL（41 条中 28 条既有用例调整 fixture 后保留）；
workflow 1136 → **1149**、全量 2362 → **2375**（15 / 10 / 95 / 132 / 1149 / 907 / 67）、
九段 E2E **261** 回归、空库 **25 / 35 / 40 / 121**（同 migration 增加 5 个 CHECK）；
静态与 build 全 0。

灵敏度（执行后还原）：

1. 删除 `failed → running` 的 token 轮换检查 → 第 39 条复用 token 用例失败；
2. 删除 `lock_presence_check` → 第 30 条缺锁用例失败；
3. 删除 `lock_absent_check` → 第 35 条终态带锁用例失败；
   三项恢复后 41/41。

### 86a. C1-D-D-C-A-REV-01 新 run 首尝试强制

> 复审事实：`DEFAULT 1` 只是默认值，直接 SQL 新建 running / succeeded / failed
> run 并显式写 `attempt_no=2` 均成功，可绕过“新 run 从第 1 次尝试开始”。

修复：在 `novel_continuity_review_runs_insert_guard` 最前面增加
`IF NEW.attempt_no <> 1 THEN RAISE EXCEPTION '新 continuity review run 的
attempt_no 必须为 1'`；省略列仍走 `DEFAULT 1`；不改 CHECK、token 轮换、
lease guard、终态清锁、exact-count / append-only，不新增 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-634 | 新 run 首尝试强制 | 省略 `attempt_no` → 默认 1；显式 1 → 成功；2 / 0 / -1 → INSERT guard 拒绝且 0 行；succeeded / failed 伪造 2 被拒且原 failed 行不变；错误信息不回显 Work / candidate / digest；`failed(1) → running(2)` 仍成功（既有第 38 条） | `packages/workflow/test/novel-continuity-review-persistence.test.ts`（42–45，38） |
| AT-WF-635 | C1-D-D-C-A-REV-01 本地复审通过 | 独立复跑 persistence **45/45**；直接 SQL 新建 running + `attempt_no=2` 现在由 PostgreSQL `23001` 拒绝，固定文案不含业务标识，run 行数为 0；显式 / 默认 1 与 `failed(1) → running(2)` 保持通过。全量 **2379**、九段 E2E **261**、空库 **25 / 35 / 40 / 121** 与 lint / typecheck / build / 格式 / whitespace 均通过；未发现剩余缺陷。下一步 C1-D-D-C-B 纯服务生命周期 | `novel-continuity-review-persistence.test.ts`、全量 / 九段 E2E / 静态日志 |

回归数字：persistence 41 → **45**（新增 4 条真实 PostgreSQL）；workflow
1149 → **1153**、全量 2375 → **2379**（15 / 10 / 95 / 132 / 1153 / 907 / 67）、
九段 E2E **261** 回归、空库 **25 / 35 / 40 / 121** 不变；静态与 build 全 0。

灵敏度（执行后还原）：临时把 INSERT `attempt_no=1` 判断改成 `IF false` →
第 44 条 `attempt_no=2` 绕过用例失败；恢复后 45/45。

复审说明：首次全量运行时，既有 `novel-continuity-review-store` 的并发同输入
Provider 调用计数曾出现 `2 → 1` 的调度型波动；该用例单独连续复跑 5 次均通过，
第二轮未修改代码的完整全量 **2379** 全绿。服务契约只要求唯一 run / issues，
不要求两个并发调用都必须实际调用 Provider，因此不作为本次 REV-01 的阻断项。

## 87. C1-D-D-C-B Continuity review 生命周期纯服务

> 对应 `docs/tasks/C1-D-D-C-B-continuity-review-lifecycle-service.md`。
> 只管理已存在 run 的 claim / renew / fail / retry / takeover / read；
> 不调用 Provider，不改 C1-D-D-B 成功持久化，不接 Worker / API / UI /
> Coordinator / Runtime / ToolWorkflow，无 migration、无新表 / 列 / 错误码。

服务位置 `packages/workflow/src/novel/continuity-review-lifecycle.ts`，从
`src/index.ts` 导出：

- `claimNovelContinuityReviewRetry`：只 claim `failed`，四项 fence
  （旧 `workerId` / `attemptNo` / `attemptToken`）一致才在同一事务
  `attempt_no + 1`、`attempt_token = gen_random_uuid()`、刷新 `started_at`、
  写 `locked_by / lease_until / heartbeat_at`、清空失败结论；
- `renewNovelContinuityReviewLease`：run + worker + attemptNo + attemptToken
  全匹配且旧 lease 未过期；`GREATEST` 保证 lease 只延不缩，heartbeat 取数据库
  当前时间；
- `failNovelContinuityReviewAttempt`：同一四项 fence，只允许 `running →
  failed`；错误码来自固定安全白名单，写入 `finished_at`、保持 attempt 身份、
  清空锁字段；旧 token 不能覆盖重试后的新 attempt；
- `takeoverExpiredNovelContinuityReviewAttempt`：以旧 worker + attemptNumber +
  token 锁定，确认 `lease_until <= clock_timestamp()` 后，同一事务先终结为
  `failed`（`LEASE_EXPIRED`、清锁），再 `failed → running`（attempt +1、新
  token、新 worker、新租约）；未过期 / succeeded / 编号不符一律拒绝；
- `readNovelContinuityReviewLifecycle`：白名单 DTO（14 字段），时间一律由
  PostgreSQL 生成 UTC ISO 字符串。

所有写操作顺序固定：只读取 `workId` → `runWorkWrite` 取 Work 级 advisory
lock → 事务内 `SELECT ... FOR UPDATE` → 重验归属 / 状态 / fence → 写；
条件不满足零副作用。租约与过期只用 `clock_timestamp()`，不传 JS `Date`。

错误语义：非法 UUID / 空白 workerId / 非法 attempt 或 lease → `TASK_INPUT_INVALID`；
旧 worker / token / attempt、未过期接管、不存在或越权 → `NOVEL_RUN_LEASE_LOST`；
事务内行缺失等不可恢复状态 → `WORKFLOW_INTERNAL_ERROR`。文案固定，不回显
runId 以外的业务内容，不拼接原始异常。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-636 | claim / retry | `failed` + 四项 fence 才成功；attempt +1、token 轮换、锁字段合法；错误 token、旧 attempt、running / succeeded / 不存在 / 跨作者均 `NOVEL_RUN_LEASE_LOST` 且零写入；并发 claim 只一个成功、attempt 只 +1 | `packages/workflow/test/novel-continuity-review-lifecycle.test.ts`（1–5） |
| AT-WF-637 | renew | 成功延长 lease / heartbeat；token / worker / attempt 任一不符或 lease 已过期均拒绝且逐字段不变；缩短请求不会让 lease / heartbeat 变小 | 同上（6–9） |
| AT-WF-638 | fail | 成功清锁、保持 attempt 身份、写固定 errorCode / `finished_at`；旧 token 不覆盖新 attempt；非法或原始错误文本 `TASK_INPUT_INVALID` 且零写入 | 同上（10–12） |
| AT-WF-639 | expired takeover | 未过期不可接管；过期后同一事务 `failed → running`、attempt 精确 +1、新 token / 新 worker；并发只一个成功；接管后旧 worker renew / fail / takeover 全 `LEASE_LOST`；succeeded 不可接管 | 同上（13–17） |
| AT-WF-640 | reader / 零副作用 | DTO 仅 14 字段、时间为 UTC ISO、无正文 / digest / source JSON / prompt；claim / renew / fail / takeover 不改 candidate / chapter / Story Bible / audit / task_contexts / llm_call_logs | 同上（18、19、20） |

回归数字：新增 **20** 条真实 PostgreSQL；workflow 1153 → **1173**、全量
2379 → **2399**（15 / 10 / 95 / 132 / 1173 / 907 / 67）、九段 E2E **261** 回归、
空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 删除 claim 的 `attemptToken` 比对 → 第 2 条错误 token claim 失败；
2. 删除 takeover 的 lease 过期判断 → 第 13 条未过期接管失败；
3. 删除 renew 的 attempt 身份 fence → 第 7 条旧 attempt 续租失败；
   三项恢复后 20/20。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-641 | C1-D-D-C-B 首次本地复审不通过 | 20 条既有 PostgreSQL 测试通过，claim / renew / fail / takeover 主链成立；但 `renew` 在服务内先读到 lease 未过期、随后数据库 guard 再次取时钟时可能已经过期。用名为 `aaa_*` 的临时 BEFORE UPDATE trigger 延迟 1.5 秒稳定复现后，调用方收到 Prisma `P2010 / PostgreSQL 23001`，而不是约定的 `NOVEL_RUN_LEASE_LOST`。发 REV-01：只对这一精确数据库竞态做稳定错误归一化，并加入确定性真实 PostgreSQL 回归 | `novel-continuity-review-lifecycle.test.ts`、一次性并发探针、`docs/04` |

### 87a. C1-D-D-C-B-REV-01 renew 过期竞态错误归一化

> 只修 `renewNovelContinuityReviewLease` 的数据库竞态错误收敛；claim / fail /
> takeover / read、状态机、租约规则、既有错误码与 migration 全部不动。

修复：续租 UPDATE 外层只在 **Prisma `P2010` + PostgreSQL `23001` + 固定数据库
文案 `continuity review run 的 lease 已过期，不能续租`** 三项同时匹配时转换为
`WorkflowError('NOVEL_RUN_LEASE_LOST', 'Continuity 审阅租约已失效')`；P2010 的
实际结构是 `meta.driverAdapterError.cause.originalCode / originalMessage`，
同时兼容旧 `meta.code`。其它 `23001`、其它 Prisma 错误、网络与未知异常原样
传播；事务完整回滚，run 逐字段不变。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-642 | 确定性续租竞态 | 临时 `aaa_*` BEFORE UPDATE trigger（`pg_sleep(1.5)`、`WHEN OLD.id = 本 run`）使首读未过期、UPDATE guard 时过期；调用方收到 `NOVEL_RUN_LEASE_LOST` 固定文案而非 P2010；status / attempt / token / lease / heartbeat 逐字段不变；`finally` 删除 trigger / function 后 `pg_trigger` / `pg_proc` 均为 0 | `packages/workflow/test/novel-continuity-review-lifecycle.test.ts`（21） |
| AT-WF-643 | 错误映射不误吞 | 临时 `aab_*` trigger 抛不同文案的 `23001`；错误原样传播、不是 `NOVEL_RUN_LEASE_LOST`，run 不变；临时对象在 `finally` 清理并断言为 0 | 同上（22） |
| AT-WF-644 | C1-D-D-C-B-REV-01 本地复审通过 | 独立复跑 lifecycle **22/22**；确定性竞态返回固定 `NOVEL_RUN_LEASE_LOST`，不同文案 `23001` 不被误吞，事务回滚且临时对象为 0；persistence + store **63/63**、全量 **2401**、九段 E2E **261**、空库 **25 / 35 / 40 / 121** 与 lint / typecheck / build / 格式 / whitespace 全通过。灵敏度临时破坏 P2010 判定后第 21 条失败，恢复后 22/22。未发现剩余缺陷 | `novel-continuity-review-lifecycle.test.ts`、全量 / 九段 E2E / 静态日志 |

回归数字：lifecycle 20 → **22** 条真实 PostgreSQL；workflow 1173 → **1175**、
全量 2399 → **2401**（15 / 10 / 95 / 132 / 1175 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。
既有 `novel-continuity-review-store` 第 12 条断言按既有复审说明收敛为
“Provider 调用 1 或 2 次”，唯一 run / issues 契约不变。

灵敏度（执行后还原）：临时去掉 `23001` 与固定文案判定 → 第 21 条确定性竞态
用例收到原始 P2010 而失败；恢复后 22/22。

复审说明：全量首轮在既有 `secret-ledger` 两条测试因 PowerShell PATH 中缺少
Git Bash 失败，加入项目既有 Git Bash 路径后原样重跑 **2401** 全绿；typecheck
首轮与 Next build 并行时读到 `.next/types` 重建窗口，build 完成后单独重跑通过。
两者均为验证环境时序，不是本提交缺陷。

## 88. C1-D-D-C-C Continuity review running start / success completion

> 对应 `docs/tasks/C1-D-D-C-C-running-start-success-completion.md`。
> 只补两个内部服务原语：首次 running attempt 与按显式 fence 原子终结为
> succeeded 并写完整 issues；不调用 Provider，不接 Worker / API / UI，不改
> claim / renew / fail / takeover / read，无 migration。

共享：`continuity-review-store.ts` 内部导出
`buildSourceRevisionsDigest` / `buildInputDigest` /
`readNovelContinuityReviewIssues`；D-B 成功持久化继续使用同一实现，三者不进入
`src/index.ts`。`continuity-service.ts` 抽出不含 Provider 的
`PrepareNovelContinuityCandidateInput`。

start：`(candidate_id, input_digest)` 锁读后返回 `running` / `terminal` /
`busy` / `retry_required` 四态；新建 run 的 `attempt_no` / `attempt_token`
交给数据库默认值，`locked_by` 与 SQL 时钟租约显式写入；并发 start 只有一条
run。

completion：只读 workId → `runWorkWrite` → `FOR UPDATE` 四项 fence；
`passed=true` 0 条、`passed=false` 1..20 条且与 `issue_count` 严格一致；
同事务按 ordinal 写 issues；fence 不符 / 不存在 / 跨作者
`NOVEL_RUN_LEASE_LOST`，零写入；issue 异常或少写整体回滚，run 保持 running。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-645 | start 状态 / 幂等 / 并发 | 首次 start：`running`、`attempt_no=1`、token UUID、`locked_by / lease_until / heartbeat_at` 三件套、时间 UTC ISO；failed → `retry_required` 且不自动 +1，claim 后 → `busy` attempt 2；succeeded → `terminal` 返回现有 issues 且零写入；running → `busy` 不覆盖 owner / token / lease；并发 start 只一条 run、同一 runId、attempt 1 | `packages/workflow/test/novel-continuity-review-start-completion.test.ts`（1–5） |
| AT-WF-646 | start 门禁与共享 digest | 跨作者 / 跨章节 / 跨候选 / 非 candidate / 非法 `maxChapters` / 非法 provider / model 返回既有稳定错误且零写入；正文、Story Memory、source refs 变化生成不同 digest；对象键序不影响 input digest；不同候选（不同 digest）各自可 start，同输入仍复用同一 run | 同上（6–8） |
| AT-WF-647 | completion fence 与 issue 原子性 | `passed=true` → succeeded、0 issue、清锁；`passed=false` N 条按 ordinal 读回且 `issue_count` 一致；worker / attemptNo / attemptToken / 跨作者 / 不存在任一不符 `NOVEL_RUN_LEASE_LOST` 且逐字段不变，非法结论 `TASK_INPUT_INVALID`；stale attempt 不覆盖 takeover 后的新 attempt；issue 写入异常整事务回滚、run 仍 running、无残留 issue；exact-count / append-only / succeeded 终态仍成立 | 同上（9–13、16） |
| AT-WF-648 | 零副作用与安全 DTO | start / completion 不改 candidate / chapter / task / Story Bible / audit / task_contexts / llm_call_logs；start handle 与 completion DTO 不含正文 / Story Memory / source refs JSON / digest / prompt / raw，completion DTO 不含租约；数据库行不含候选正文 | 同上（14–15） |

回归数字：新增 **16** 条真实 PostgreSQL；workflow 1175 → **1191**、全量
2401 → **2417**（15 / 10 / 95 / 132 / 1191 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 去掉 start 的 `locked_by / lease_until / heartbeat_at` 写入 → 第 1 条触发
   `novel_continuity_review_runs_lock_presence_check` 失败；
2. 同时去掉 completion 的 JS 与 SQL attempt token fence → 第 11 条错误 token
   的 completion 被接受而失败；
3. 少写最后一条 issue → 第 10 条由 deferred exact-count 回滚而失败。

恢复后 16/16。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-649 | C1-D-D-C-C 本地复审通过 | 独立复跑定向 **16/16**、workflow **1191/1191**、全量 **2417**；start 四态、共享 digest、数据库默认 attempt/token、completion 四项 fence、exact-count 回滚、stale takeover 隔离与安全 DTO 均成立。workflow typecheck、涉及文件 ESLint / Prettier、`git diff --check` 与 `git show --check` 通过；工作区仅 `.tmp/`。全量首轮因当前 PATH 缺 Git Bash 有 2 条既有 secret-ledger 失败，恢复 Git Bash 后原样 2417 全绿。未发现阻断项 | `novel-continuity-review-start-completion.test.ts`、workflow / 全量日志 |

## 89. C1-D-D-D-A Continuity review Provider 执行编排

> 对应 `docs/tasks/C1-D-D-D-A-continuity-review-execution-service.md`。
> 只把已验收的输入装配、running start、Provider 调用与 success / fail 终结
> 串成内部执行服务；不接 Worker / HTTP API / UI / Coordinator / Runtime /
> ToolWorkflow，不自动重试，无 migration。

单一 prepared：从 `continuity-review-attempts.ts` 抽出内部
`startNovelContinuityReviewAttemptFromPrepared`；原 start 仍先 prepare 再委托，
行为与 16 条既有测试不变。执行服务只 prepare 一次，用同一
`prepared.continuityInput` 调 `runNovelContinuity`，并用同一 prepared 创建 /
复用 run；helper 与 digest 均不进入公开 `src/index.ts`。

Provider 身份：初始 running 的 `provider = provider.name`、`model =
resolveModel(NOVEL_CONTINUITY_AGENT)`；成功后 completion 使用实际
`result.provider / result.model`。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-650 | 四态与 Provider 0/1 次 | 新 run passed=true → Provider 1 次、succeeded、0 issue、清锁、实际身份落库；passed=false → N 条 issue 与 issue_count / ordinal 一致；已有 succeeded → terminal、Provider 0 次、逐字段不变；已有 running → busy、Provider 0 次、owner / token / lease 不变；已有 failed → retry_required、attempt 不自动 +1 | `packages/workflow/test/novel-continuity-review-execution.test.ts`（1–5） |
| AT-WF-651 | 单一 prepared / 并发 / 不同候选 | 同 candidate + digest 并发 execute 只一条 run、Provider 最多 1 次、另一路 busy；不同候选各自 start / execute、不同 runId 与 digest、互不覆盖；跨作者 / 跨章节 / 跨候选 / 非 candidate / 非法 maxChapters 稳定错误、Provider 0 次、零 run | 同上（6–8） |
| AT-WF-652 | 失败终结与 takeover 隔离 | MODEL_TIMEOUT / MODEL_NETWORK_ERROR / MODEL_HTTP_ERROR / MODEL_INVALID_RESPONSE 保留安全码并原样重抛；Agent 输出失败 → AGENT_OUTPUT_INVALID；未知异常 → WORKFLOW_STEP_FAILED 且 DB 无原文；run 均 failed、无 issue、清锁；Provider 成功后 completion 前 takeover → `NOVEL_RUN_LEASE_LOST` 且新 attempt 不被旧结果覆盖；Provider 失败后 fail 前 takeover → `NOVEL_RUN_LEASE_LOST` 且新 attempt 保持；失败后再次 execute → retry_required、Provider 0 次 | 同上（9–14） |
| AT-WF-653 | 安全 DTO / 数据库行 / 零副作用 | 成功与 terminal DTO 不含正文 / Story Memory / source refs JSON / digest / prompt / raw / 租约；运行行只保留既定 digest / source refs 元数据，不保存候选正文、prompt 或模型原始响应；candidate / chapter / Story Bible / generation_tasks / audit / task_contexts / llm_call_logs / Entity / WorkSetting 零副作用 | 同上（15） |

回归数字：新增 **15** 条真实 PostgreSQL；workflow 1191 → **1206**、全量
2417 → **2432**（15 / 10 / 95 / 132 / 1206 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 让 terminal 仍调用 Provider → 第 3 条 Provider 计数断言失败；
2. Provider 失败后跳过 fail 写入 → 第 9 条 run 仍为 running、error_code 为空；
3. completion 忽略 `NOVEL_RUN_LEASE_LOST` 并返回成功 → 第 12 条 takeover
   隔离用例被错误判定为成功。

恢复后 15/15。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-654 | C1-D-D-D-A 本地复审通过 | 独立复跑 execution **15/15**、workflow **1206/1206**、全量 **2432**；单一 prepared、Provider 0/1 次、success / fail 终结、固定错误码、completion / fail takeover 隔离与安全 DTO 均成立。typecheck、ESLint、Prettier、`git diff --check`、`git show --check` 与 build（Next 安全 nudge 后原样重试）通过；专用测试库全量稳定通过。未发现阻断项 | `novel-continuity-review-execution.test.ts`、workflow / 全量 / build 日志 |

## 90. C1-D-D-D-B Continuity review 显式 retry 执行

> 对应 `docs/tasks/C1-D-D-D-B-continuity-review-explicit-retry.md`。
> 默认 failed 仍返回 `retry_required`；只有显式 `retryFailed=true` 才读取
> 同一 failed attempt fence、调用既有 claim 升级到 N+1，并用首次 prepared
> snapshot 执行 Provider / success / fail。不接 Worker / API / UI，不自动
> claim，无 migration。

单一 prepared：整次调用只 prepare 一次；start、retry claim 与 Provider 共用
同一 `prepared`；claim 前确认 start 返回的 run 与 prepared 的
work / chapter / candidate 一致，不按 candidateId 盲目 claim。

执行阶段抽取：新 run 与显式 retry 共用
`executeRunningNovelContinuityReviewAttempt`，只有一套 Provider 调用、固定
错误映射与 success / fail 逻辑。

claim 身份：`ClaimNovelContinuityReviewRetryInput` 新增可选
`provider / model`；claim 成功时在同一事务写入当前服务端 Provider 身份，
未提供时保持原值（既有 22 条 lifecycle 行为不变）。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-655 | 默认关闭与显式 retry | 默认 `retryFailed=false`：failed → retry_required、Provider 0 次、attempt 不变、provider / model 不变；`retryFailed=true`：attempt1 failed → claim attempt2、Provider 1 次、succeeded、0 issue、清锁；无现有 run 时 `retryFailed=true` 正常创建 attempt1 | `packages/workflow/test/novel-continuity-review-execution.test.ts`（16、17、24） |
| AT-WF-656 | retry 失败 / stale fence / 并发 | retry attempt2 Provider 失败 → attempt2 failed、固定安全码、无 issue、provider / model 为当前 claim 身份；read 后 claim 前 token 变化 → `NOVEL_RUN_LEASE_LOST`、Provider 0 次；并发 retryFailed=true 只一个 claim 成功、Provider 最多 1 次 | 同上（18、21、22） |
| AT-WF-657 | takeover 隔离 | retry 成功后 completion 前 takeover → `NOVEL_RUN_LEASE_LOST`，attempt3 不被旧结果覆盖、无 issue；retry Provider 失败后 fail 前 takeover → `NOVEL_RUN_LEASE_LOST`，新 attempt 保持且 error_code 为空 | 同上（19、20） |
| AT-WF-658 | 非 retry 状态 / 安全与零副作用 | terminal / busy 即使 `retryFailed=true` 也 Provider 0 次、零覆盖；retry 成功 DTO 与数据库行不含正文 / Story Memory / source JSON / digest / prompt / raw / 租约；retry 成功与失败均不改 candidate / chapter / Story Bible / generation_tasks / audit / task_contexts / llm_call_logs | 同上（23、25） |

回归数字：execution 15 → **25** 条真实 PostgreSQL（新增 **10** 条）；
workflow 1206 → **1216**、全量 2432 → **2442**
（15 / 10 / 95 / 132 / 1216 / 907 / 67）、九段 E2E **261** 回归、空库
**25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 默认 `retryFailed=false` 仍自动 claim → 第 16 条被执行为 succeeded 而失败；
2. claim 去掉 expected attempt token 校验 → 第 22 条 stale token 被接受而失败；
3. retry 路径另起一套 Provider / completion 且漏掉 fail → 第 18 条 run 仍为
   running、error_code 为空。

恢复后 25/25。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-659 | C1-D-D-D-B 本地复审通过 | 独立复跑 execution **25/25**、workflow **1216/1216**、全量 **2442**；默认 false / 显式 true retry 分流、单一 prepared、claim token fence、Provider 0/1 次、并发与 completion / fail takeover 隔离均成立。typecheck、ESLint、Prettier、`git diff --check`、`git show --check` 与 build 通过；专用测试库全量稳定通过。未发现阻断项 | `novel-continuity-review-execution.test.ts`、workflow / 全量 / build 日志 |

## 91. C1-D-D-D-C Continuity review 执行遥测

> 对应 `docs/tasks/C1-D-D-D-C-continuity-review-execution-telemetry.md`。
> 只在执行层成功结果附加本轮真实 `usage / latencyMs`，供未来 Worker 记录
> `llm_call_logs`；不接 Worker / API / UI，不写日志或 task_contexts，
> 不改数据库，无 migration。

成功 DTO：`NovelContinuityReviewExecutionSuccessRecord =`
completion 安全 DTO + `usage: ModelUsage` + `latencyMs: number`，值直接取本轮
`runNovelContinuity` 的 `result.usage / result.latencyMs`；`provider / model`
仍取 `result.provider / result.model`。新 run 与显式 retry 成功都返回本次真实
计量；terminal / busy / retry_required 不包含这两个字段、Provider 0 次，也不
读取历史行伪造。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-660 | 新 run 成功遥测 | passed=true 成功结果 `usage / latencyMs` 与 Provider 返回完全一致，`provider / model` 为实际结果身份；Provider 1 次 | `packages/workflow/test/novel-continuity-review-execution.test.ts`（26） |
| AT-WF-661 | passed=false / retry 遥测 | passed=false 时 issue 落库同时返回同一 `usage / latencyMs`；retry attempt2 成功返回本次 retry Provider 的 `usage / latencyMs`，不复用第一次调用数据 | 同上（27、28） |
| AT-WF-662 | 非执行状态 / failure metadata | terminal / busy / retry_required 均 Provider 0 次、结果不含 `usage` / `latencyMs`；Agent 输出校验失败时错误 `callMetadata` 保留，failed 行安全且无原文 | 同上（29、30） |
| AT-WF-663 | 安全 DTO 边界 | 成功 DTO 只新增安全 `usage / latencyMs`，不含正文 / Story Memory / source JSON / digest / 真实 prompt 键 / messages / 租约；数据库行与 issue 不保存候选正文、prompt 或模型原始响应；completion DTO 与数据库列不变 | 同上（31） |

回归数字：execution 25 → **31** 条真实 PostgreSQL（新增 **6** 条）；
workflow 1216 → **1222**、全量 2442 → **2448**
（15 / 10 / 95 / 132 / 1222 / 907 / 67）、九段 E2E **261** 回归、空库
**25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 成功路径返回硬编码 0 usage / latency → 第 26 条失败；
2. retry 路径覆盖为第一次调用的固定计量 → 第 28 条失败；
3. terminal 等复用返回伪造 usage / latency → 第 29 条 `'usage' in result` 失败。

恢复后 31/31。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-664 | C1-D-D-D-C 首次本地复审不通过 | 既有 execution **31/31** 通过；但成功 DTO 直接展开 Provider 返回的原始 `usage` / `latencyMs`，没有校验非负整数，也没有重建白名单对象。复审探针返回 `promptTokens=-1`、`completionTokens=1.5`、`latencyMs=NaN`，并附带 `prompt: "must-not-leak"`；当前实现仍以 succeeded 返回，畸形值进入结果，额外字段也随 usage 展开进入 DTO。发 REV-01：在 completion 前校验并创建只含两个 token 字段的安全对象，畸形遥测走固定失败路径 | `novel-continuity-review-execution.test.ts`、一次性 malformed Provider 探针 |

## 92. C1-D-D-D-C-REV-01 执行遥测运行时校验

> 对应 `docs/tasks/C1-D-D-D-C-REV-01-telemetry-runtime-validation.md`。
> 只修成功遥测的运行时校验与安全对象重建；不改 Provider / Agent 调用、
> 生命周期、completion / fail、retry 策略、公开类型、数据库或 Worker / API /
> UI，无 migration。

校验：`runNovelContinuity` 成功后、completion 前调用内部纯函数
`sanitizeNovelContinuityExecutionTelemetry`。`usage` 必须是非 null 对象；
`promptTokens / completionTokens / latencyMs` 必须是非负安全整数（0 合法，
拒绝 NaN / Infinity / 小数 / 负数 / 缺失 / 错误类型）。校验后重建
`{ usage: { promptTokens, completionTokens }, latencyMs }`，丢弃 Provider 原始
usage 上的额外字段。非法遥测在现有 Provider try / catch 内抛固定
`ModelProviderError('MODEL_INVALID_RESPONSE', '模型调用遥测不合法')`，走既有
失败路径：running → failed、`error_code=MODEL_INVALID_RESPONSE`、无 issue、
清锁，再原样重抛；new run 与显式 retry 共用。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-665 | token 校验 | 负 `promptTokens / completionTokens`、小数、NaN、Infinity → failed `MODEL_INVALID_RESPONSE`、无 issue、清锁；错误为固定安全文案且无 callMetadata | `packages/workflow/test/novel-continuity-review-execution.test.ts`（32–34） |
| AT-WF-666 | latency 校验 | 负 / 小数 / NaN / Infinity `latencyMs` → 同上固定失败路径 | 同上（35） |
| AT-WF-667 | usage 形状 | `usage=null` / 非对象 / 缺字段 / 数组 → 固定安全错误而非原生 TypeError；failed 行只含固定错误码 | 同上（36） |
| AT-WF-668 | 安全重建与边界 | usage 额外 `prompt` / messages 字段被丢弃，成功 DTO 的 usage 恰好两个 token 字段且不含额外值；0 值合法 succeeded；显式 retry attempt N+1 同样校验并在非法时 failed、无 issue；非法遥测 DB 行不含原始 usage / 额外字段 | 同上（37–40） |

回归数字：execution 31 → **40** 条真实 PostgreSQL（新增 **9** 条）；
workflow 1222 → **1231**、全量 2448 → **2457**
（15 / 10 / 95 / 132 / 1231 / 907 / 67）、九段 E2E **261** 回归、空库
**25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 删除 token 非负整数校验 → 第 32 条负 token 用例被执行为 succeeded；
2. 删除 latency 校验 → 第 35 条 NaN latency 用例被执行为 succeeded；
3. 返回 Provider 原始 usage 对象 → 第 37 条额外字段泄漏用例失败。

恢复后 40/40。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-669 | C1-D-D-D-C-REV-01 本地复审通过 | 独立复跑 execution **40/40**、workflow **1231/1231**、全仓 **2457**；负 / 小数 / NaN / Infinity token 与 latency 均 fixed `MODEL_INVALID_RESPONSE`，null / 错型 / 缺字段无原生 TypeError，额外 usage 字段被剥离，0 值合法，new / retry 一致。workflow typecheck/build、相关 ESLint / Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace 通过；灵敏度删除非负整数校验后第 32 条如预期失败，恢复后 40/40。未发现剩余缺陷 | `novel-continuity-review-execution.test.ts`、workflow / 全仓 / 静态日志 |

## 93. C1-D-D-D-D Continuity review 任务幂等入队

> 对应 `docs/tasks/C1-D-D-D-D-continuity-review-task-enqueue.md`。
> 只做作者授权、Candidate 归属 / 状态校验与 generation task 幂等入队；
> 不注册 Worker、不调 Provider、不创建 review run、不写 task_contexts /
> llm_call_logs / audit，不接 API / UI，无 migration。

任务类型固定 `continuity.review`，安全 snapshot 只允许
`{ candidateId, maxChapters? }`。顺序：规范化 UUID / `maxChapters` →
`requireOwnedWork` → Candidate 同时属于 Work + Chapter 且 `status='candidate'`
→ 复用 `createGenerationTask`。不调用
`prepareNovelChapterCandidateContinuityInput`，入队阶段不读 Story Memory /
正文；返回既有 `GenerationTaskView` 与 `created`。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-670 | 合法入队与安全 snapshot | created=true；taskType=`continuity.review`、chapterId / provider / model 正确、status=queued、maxAttempts 默认；`inputSnapshot` 只含 candidateId（提供 maxChapters 时再多一个字段）；DTO 不含正文 / Story Memory / source refs / digest / prompt / messages | `packages/workflow/test/novel-continuity-review-enqueue.test.ts`（1、2、12） |
| AT-WF-671 | requestId 幂等 / 冲突 | 同 requestId 同 snapshot → 同一 taskId、created=false、无新行、inputHash 不变；不同 maxChapters / 不同 candidate → `TASK_REQUEST_CONFLICT`，原任务不被覆盖、无第二行 | 同上（3、4） |
| AT-WF-672 | 作者与 Candidate 边界 | Work 跨作者 → 安全 `NOT_FOUND`；Chapter 不属于 Work、Candidate 不属于 Chapter / Work、Candidate 非 candidate（adopted）→ `CHAPTER_CANDIDATE_NOT_FOUND`；均无任务 | 同上（5–8） |
| AT-WF-673 | 输入校验与零副作用 | 非法 maxChapters / maxAttempts / UUID / requestId / provider / model → `VALIDATION_FAILED`、无任务；入队不创建 review run / issue / task_contexts / llm_call_logs / audit，candidate / chapter / Story Bible 不变，Provider 0 次 | 同上（9–11） |

回归数字：workflow 1231 → **1243**（新增 **12** 条真实 PostgreSQL）、全量
2457 → **2469**（15 / 10 / 95 / 132 / 1243 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 去掉 Candidate 的 Work / Chapter 边界 → 第 6 条跨章节用例被错误接受；
2. 去掉 `status='candidate'` → 第 8 条 adopted 用例被错误接受；
3. inputSnapshot 多放 `requestText` → 第 12 条泄漏用例失败。

恢复后 12/12。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-674 | C1-D-D-D-D 首次本地复审不通过 | 既有 12/12 通过，但服务先校验 Candidate 当前必须为 `candidate`，之后才调用 `createGenerationTask`。第一次入队成功后把同一 Candidate 改为 adopted，再用完全相同 requestId / snapshot 重试时，实际返回 `CHAPTER_CANDIDATE_NOT_FOUND`，无法拿回既有 task，违反同 requestId + 同 snapshot 幂等契约；Candidate 校验与任务创建也未置于同一 Work 锁事务，存在状态变化竞争窗口。发 REV-01：同 requestId 既有任务必须优先于当前状态门禁，并把既有查询 / Candidate 校验 / 创建放进同一 Work 写锁事务 | `novel-continuity-review-enqueue.test.ts`、一次性 adopted-after-enqueue 探针 |

## 94. C1-D-D-D-D-REV-01 入队幂等优先与原子边界

> 对应 `docs/tasks/C1-D-D-D-D-REV-01-enqueue-idempotency-precedence.md`。
> 整个入队决策位于同一个 `runWorkWrite`；锁内先查 `(work_id, request_id)`
> 既有 task，命中时不读取 Candidate 当前状态；只有首次创建才要求
> `status='candidate'`。不注册 Worker、不调 Provider、不建 run、无 migration。

实现要点：既有 task 路径直接复用 `createGenerationTask` 复核 fingerprint
（同 → `created=false`；异 → `TASK_REQUEST_CONFLICT`）。由于 PostgreSQL
唯一冲突会中止事务（25P02），`createGenerationTask` 插入前先做一次只读
`(work_id, request_id)` 命中，唯一冲突兜底保留给跨连接并发首次创建。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-675 | 入队后 adopted 仍幂等 | 首次入队成功后把 Candidate 采纳为 adopted，同 requestId / 同 snapshot 重试 → 同一 taskId、`created=false`、review task 仍 1 条、`inputHash` 不变 | `packages/workflow/test/novel-continuity-review-enqueue.test.ts`（13） |
| AT-WF-676 | Candidate 事后删除仍幂等 | 入队后删除 Candidate（测试库临时关闭触发器构造），同 requestId / 同 snapshot → 仍返回既有任务、`created=false`、不新建 | 同上（14） |
| AT-WF-677 | adopted 后异 fingerprint 冲突 | Candidate 已 adopted，同 requestId 但不同 candidate / maxChapters / provider / model → 均 `TASK_REQUEST_CONFLICT`，原任务不覆盖、无第二行 | 同上（15） |
| AT-WF-678 | 无既有 requestId + adopted → 404 | 从未入队、Candidate 已 adopted 时以新 requestId 入队 → `CHAPTER_CANDIDATE_NOT_FOUND`、无任务 | 同上（16） |
| AT-WF-679 | 并发首次创建与 adoption 串行化 | 并发 enqueue 与 `adoptChapterCandidate`：若 enqueue 成功，Task INSERT 必须早于版本 INSERT（`task.createdAt <= chapterVersion.createdAt`）；若失败则为 `CHAPTER_CANDIDATE_NOT_FOUND` 且无任务；3 轮均无“校验通过但 adoption 后新建”窗口 | 同上（17） |
| AT-WF-680 | 既有 task 幂等路径零副作用 | 入队 + 采纳后重试：run / issue / task_contexts / llm_call_logs / audit / candidate / chapter 快照前后完全一致，review task 仍 1 条 | 同上（18） |

回归数字：workflow 1243 → **1249**（新增 **6** 条真实 PostgreSQL）、全量
2469 → **2475**（15 / 10 / 95 / 132 / 1249 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 把既有 task 查询移到 Candidate 状态门禁之后 → 第 13 条（adopted 后仍幂等）失败；
2. 去掉 Work 写锁并在候选校验后注入短暂 delay → 第 17 条（并发窗口）失败；
3. 既有 task 路径重新要求 Candidate 当前状态 → 第 14 条（事后删除仍幂等）失败。

恢复后 18/18。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-681 | C1-D-D-D-D-REV-01 本地复审通过 | 独立复跑 enqueue **18/18**、queue + enqueue **45/45**、workflow **1249/1249**、全仓 **2475**；adopted / deleted 后同 requestId 仍返回既有 task，异 fingerprint 冲突，新 requestId + adopted 404，首次创建与 adoption 在 Work 锁内串行，既有路径零副作用。lint / workflow typecheck / build / 相关 Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace 通过；灵敏度恢复优先分支后第 13 条失败，恢复后 18/18。未发现剩余缺陷 | `novel-continuity-review-enqueue.test.ts`、`queue.test.ts`、全仓 / 静态日志 |

## 95. C1-D-D-D-E Continuity review 任务输入与执行适配器

> 对应 `docs/tasks/C1-D-D-D-E-continuity-review-task-adapter.md`。
> 严格 parser 只接受 `{ candidateId, maxChapters? }`，再把白名单字段与
> 服务端上下文交给既有执行服务；不注册 Worker / workflow、不写
> task_contexts / llm_call_logs / audit、不改 task 状态，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-682 | parser 白名单与 maxChapters 边界 | 合法 `{candidateId}` / `{candidateId, maxChapters}` 精确返回白名单对象、UUID 小写、不复制原引用；null / 字符串 / 数组 / 缺 candidateId / 未知键 / `__proto__` / constructor / snapshot 字符串 / Symbol / 畸形 UUID / maxChapters null / 0 / 负数 / 小数 / NaN / Infinity / 字符串 / boolean / 非安全整数均固定 `TASK_INPUT_INVALID` | `packages/workflow/test/novel-continuity-review-task-adapter.test.ts`（1–7） |
| AT-WF-683 | 解析错误不回显 | 固定文案不含输入、candidateId、snapshot、raw | 同上（8） |
| AT-WF-684 | 新 run 执行 | Parser + 执行服务串通；Provider 1 次、status=succeeded、usage / latency 为本轮真实值、DB run succeeded | 同上（9） |
| AT-WF-685 | 已有 succeeded | status=terminal、attemptNo 不变、Provider 0 次、无新 run | 同上（10） |
| AT-WF-686 | 已有 running | status=busy、Provider 0 次、run owner / attempt 不被覆盖 | 同上（11） |
| AT-WF-687 | 已有 failed | status=retry_required、Provider 0 次、不自动 claim / 不新增 attempt | 同上（12） |
| AT-WF-688 | parser 失败零副作用 | `TASK_INPUT_INVALID`、Provider 0 次、零 run；task / candidate / chapter 状态与 task_contexts / llm_call_logs / audit 快照不变 | 同上（13） |
| AT-WF-689 | 安全 DTO | 结果不含正文、Story Memory、snapshot 原文、prompt、raw、digest、租约或封面字段 | 同上（14） |

回归数字：workflow 1249 → **1263**（新增 **14** 条：8 纯 parser + 6 真实 PostgreSQL）、
全量 2475 → **2489**（15 / 10 / 95 / 132 / 1263 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. parser 去掉未知键门禁 → 第 4 / 8 条失败；
2. maxChapters 用 `??` 吞 null → 第 6 条失败；
3. adapter 自动传 `retryFailed=true` → 第 12 条失败。

恢复后 14/14。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-690 | C1-D-D-D-E 本地复审通过 | 独立复跑 adapter **14/14**、adapter + enqueue + execution **72/72**、workflow **1263/1263**、全仓 **2489**；parser 白名单 / 原型 / Symbol / UUID / maxChapters 边界成立，执行四态正确透传，parser 失败与 terminal / busy / retry_required Provider 0 次，failed 不自动 claim。lint / workflow typecheck / build / Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace 通过；灵敏度允许未知键后第 4 条如预期失败，恢复后 14/14。未发现剩余缺陷 | `novel-continuity-review-task-adapter.test.ts`、三文件定向、全仓 / 静态日志 |

## 96. C1-D-D-D-F Provider 调用采集器与 llm_call_logs

> 对应 `docs/tasks/C1-D-D-D-F-continuity-review-call-collector.md`。
> Provider 边界采集安全 metadata，按实际调用写 0/1 条 `llm_call_logs`；
> 不注册 Worker / workflow、不写 task_contexts / audit、无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-691 | 采集器成功 / 失败 metadata | 代理 name / defaultModel；成功采集 provider / model / usage / latency；带 callMetadata 的失败采集该 metadata 并原样重抛原错误；无 metadata 的错误不采集 | `packages/workflow/test/novel-continuity-review-call-collector.test.ts`（1–3） |
| AT-WF-692 | 非法 metadata | 负 / 小数 / NaN token、负 / 小数 latency、空 provider / model → 固定 `MODEL_INVALID_RESPONSE`，不采集 | 同上（4） |
| AT-WF-693 | 重复 generateJson | 同一 attempt 第二次调用稳定失败，原 Provider 只被调用 1 次、采集 1 条 | 同上（5） |
| AT-WF-694 | 新 run succeeded | Provider 1 次、恰好 1 条 `success=true`；taskId / stage / provider / model / token / latency 与结果一致 | 同上（6） |
| AT-WF-695 | retry attempt N+1 | 日志为本次调用 metadata（本卡验证采集 + 记录函数） | 同上（7） |
| AT-WF-696 | Provider 超时带 callMetadata | 1 条 `success=false`、`MODEL_TIMEOUT`；原错误对象保留；run failed | 同上（8） |
| AT-WF-697 | 真实调用后输出非法 | 1 条 `success=false`、`AGENT_OUTPUT_INVALID`，usage 为本次调用 | 同上（9） |
| AT-WF-698 | completion 前 takeover | 1 条 `success=false`、`NOVEL_RUN_LEASE_LOST`；新 attempt 不被覆盖 | 同上（10） |
| AT-WF-699 | metadata 前失败 | `MODEL_NETWORK_ERROR`、0 条日志 | 同上（11） |
| AT-WF-700 | parser / terminal / busy / retry_required | Provider 0 次、0 条日志（terminal 首次成功仅 1 条） | 同上（12） |
| AT-WF-701 | 非法成功 metadata | 固定 `MODEL_INVALID_RESPONSE`，0 条日志，run failed 同码 | 同上（13） |
| AT-WF-702 | usage 额外 prompt / messages | 采集 / 日志 / 结果 usage 只保留两 token 字段，额外值不出现 | 同上（14） |
| AT-WF-703 | taskId 非法 | Provider 已调用但日志写入稳定失败（`VALIDATION_FAILED`），不伪造日志 | 同上（15） |
| AT-WF-704 | 零副作用 | 成功执行 + 写日志后 task / candidate / chapter 状态与 task_contexts / audit 快照不变 | 同上（16） |

回归数字：workflow 1263 → **1279**（新增 **16** 条：5 纯 collector + 11 真实 PostgreSQL）、
全量 2489 → **2505**（15 / 10 / 95 / 132 / 1279 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. completion 失败时跳过采集器日志 → 第 10 条少 1 行（第 8 / 9 条连带）；
2. Provider 0 次时固定写 0 值日志 → 第 11 / 12 / 13 条多行；
3. usage 直接复用原对象 → 第 14 条采集到额外字段（第 3 条连带）。

恢复后 16/16。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-705 | C1-D-D-D-F 本地复审通过 | 独立复跑 collector **16/16**、collector + adapter + execution **70/70**、workflow **1279/1279**、全仓 **2505**；Provider 边界采集真实 metadata，completion takeover 仍写 1 条 false，metadata 前失败与 Provider 0 次状态写 0 条；非法 / 额外 usage 字段被拒绝或剥离。lint / workflow typecheck / build / Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace 通过；灵敏度跳过失败日志后第 10 条失败，恢复后 16/16。未发现剩余缺陷 | `novel-continuity-review-call-collector.test.ts`、三文件定向、全仓 / 静态日志 |

## 97. C1-D-D-D-G Continuity review WorkflowDefinition

> 对应 `docs/tasks/C1-D-D-D-G-continuity-review-workflow-definition.md`。
> 单步骤 `execute_continuity_review` + 入口 / 执行后 task fence + 四态映射；
> 不注册 Worker / runtime、不写 task_contexts / audit、无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-706 | Definition 形状 | taskType=`continuity.review`、steps 恰为 `execute_continuity_review` | `packages/workflow/test/novel-continuity-review-workflow.test.ts`（1） |
| AT-WF-707 | 缺 chapterId | `TASK_INPUT_INVALID`（不可重试）、Provider 0、0 日志 | 同上（2） |
| AT-WF-708 | 缺 workerId | `WORKFLOW_INTERNAL_ERROR`、Provider 0 | 同上（3） |
| AT-WF-709 | 数据库 taskType 非法 | `WORKFLOW_INTERNAL_ERROR`、Provider 0 | 同上（4） |
| AT-WF-710 | 入口 ownership / cancel fence | 仍 queued / locked_by 不符 / 已请求取消 → `TaskLeaseLostError`、Provider 0 | 同上（5–7） |
| AT-WF-711 | 新 run succeeded | Provider 1 次、Kernel step 成功、`llm_call_logs` 1 条、run succeeded | 同上（8） |
| AT-WF-712 | 已有 succeeded terminal | Provider 0、步骤成功、不新增日志 | 同上（9） |
| AT-WF-713 | busy | 可重试 `WORKFLOW_STEP_FAILED`、Provider 0、0 日志 | 同上（10） |
| AT-WF-714 | retry_required | 不可重试 `WORKFLOW_STEP_FAILED`、Provider 0、不自动 claim | 同上（11） |
| AT-WF-715 | Provider timeout | `WorkflowStepError` 保留 `MODEL_TIMEOUT` 且 retryable=true；run failed；日志 1 条 false | 同上（12） |
| AT-WF-716 | 执行后 cancel 请求 | `TaskLeaseLostError`，Kernel 不返回 succeeded；review run 已 atomic 成功不回滚 | 同上（13） |
| AT-WF-717 | 执行后 owner 变化 | `TaskLeaseLostError` | 同上（14） |
| AT-WF-718 | 执行后 `isCancelled=true` | `TaskLeaseLostError` | 同上（15） |
| AT-WF-719 | 零副作用 | 成功路径 task / candidate / chapter 状态与 task_current_step / task_contexts / audit 快照不变 | 同上（16） |

回归数字：workflow 1279 → **1295**（新增 **16** 条 Kernel + 真实 PostgreSQL）、
全量 2505 → **2521**（15 / 10 / 95 / 132 / 1295 / 907 / 67）、九段 E2E **261**
回归、空库 **25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 去掉入口 task fence → 第 4–7 条被错误执行（Provider 被调用）；
2. busy / retry_required 当作成功继续 → 第 10 / 11 条不再抛固定码；
3. 去掉执行后 `isCancelled` / task 重验 → 第 13 / 14 / 15 条 Kernel 仍成功。

恢复后 16/16。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-720 | C1-D-D-D-G 本地复审通过 | 独立复跑 WorkflowDefinition + Kernel **27/27**、workflow **1295/1295**、全仓 **2521**；入口 / 执行后 task fence、四态映射、Provider 0/1 次、cancel / owner 变化拒绝与审计零副作用成立。lint / workflow typecheck / build / Prettier、空库 **25 / 35 / 40 / 121** 与 whitespace 通过；灵敏度忽略 cancel 后第 7 条如预期失败，恢复后 16/16。未发现剩余缺陷 | `novel-continuity-review-workflow.test.ts`、Kernel 定向、全仓 / 静态日志 |

## 98. C1-D-D-D-H Continuity review Worker runtime

> 对应 `docs/tasks/C1-D-D-D-H-continuity-review-worker-runtime.md`。
> generation-task registry 注册 continuity workflow，预检 / 执行共用同一
> Provider；mock 按 `novel.continuity` 身份分派。不改 API / UI、不写
> task_contexts / audit、无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-721 | runtime 注册 | registry 含 chapter.draft / review / summarize / continuity.review；provider 身份 mock / mock-model | `apps/worker/test/continuity-runtime.test.ts`（1） |
| AT-WF-722 | mock continuity 分派 | 输出确定、等于 `buildNovelContinuityMockOutput`、通过 Schema + 语义校验 | 同上（2） |
| AT-WF-723 | 章节 mock 回归 | writer / planner / reviewer / summarizer 输出与基线一致 | 同上（3） |
| AT-WF-724 | 未知 Agent 身份 | 仍走章节默认行为，不串到 continuity | 同上（4） |
| AT-WF-725 | 文本生成 | 仍由章节 Mock 返回确定性正文 | 同上（5） |
| AT-WF-726 | runtime runOnce 成功 | task succeeded / current_step、review succeeded、日志 1 条且 provider / model 与预检一致 | `apps/worker/test/continuity-runtime-db.test.ts`（1） |
| AT-WF-727 | 预检不一致 | `TASK_MODEL_CONFIG_MISMATCH`、Provider 0、0 日志 | 同上（2） |
| AT-WF-728 | runtime 执行期 cancel | lease-lost、不写 succeeded | 同上（3） |
| AT-WF-729 | WorkerRunner 成功 | runOnce succeeded、task succeeded / current_step、review succeeded、日志 1 条 | `packages/workflow/test/novel-continuity-review-worker.test.ts`（1） |
| AT-WF-730 | 预检不一致（Worker） | failed、Provider 0、0 run / 0 日志 | 同上（2） |
| AT-WF-731 | Provider 超时 | retried、task 回到 queued、错误码 MODEL_TIMEOUT | 同上（3） |
| AT-WF-732 | busy | retried、WORKFLOW_STEP_FAILED、Provider 0 | 同上（4） |
| AT-WF-733 | retry_required | failed、WORKFLOW_STEP_FAILED、Provider 0 | 同上（5） |
| AT-WF-734 | 执行期 cancel | lease-lost、不写 succeeded、review run 已 atomic 成功 | 同上（6） |
| AT-WF-735 | 执行期 owner 变化 | lease-lost、不写 succeeded | 同上（7） |
| AT-WF-736 | 零副作用 | 成功路径 task_contexts / audit / candidate / chapter 快照不变 | 同上（8） |

回归数字：worker 67 → **75**、workflow 1295 → **1303**（新增 **16**：8 条
runOnce 集成 + 5 条 mock / 注册 + 3 条 runtime DB）、全量 2521 → **2537**
（15 / 10 / 95 / 132 / 1303 / 907 / 75）、九段 E2E **261** 回归、空库
**25 / 35 / 40 / 121** 不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 去掉 continuity workflow 注册 → registry 用例与 runOnce 成功用例失败；
2. mock 组合不按 `novel.continuity` 分派 → mock 分派用例失败；
3. workflow 使用 novelProvider（与预检不同）→ runtime runOnce 成功用例失败。

恢复后 worker 75/75、workflow 1303/1303。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-737 | C1-D-D-D-H 首次本地复审不通过 | 新增定向测试 16/16、workflow 全量 1303/1303 通过；但独立首跑 worker 全量时，`continuity-runtime-db` 的 model mismatch 用例被另一个测试遗留的 `chapter.draft` queued task 抢先领取，实际得到 queued 而非目标 failed。第二次 worker 全量 75/75，说明测试依赖文件执行顺序 / 全局队列状态，不是确定性通过。产品 runtime 逻辑暂未发现缺陷；发 REV-01 只修测试隔离，要求连续多轮 worker / 全仓全量稳定 | `apps/worker/test/continuity-runtime-db.test.ts`、worker 全量日志 |

> 对应 `docs/tasks/C1-D-D-D-H-REV-01-worker-test-isolation.md`。
> 只修 `continuity-runtime-db` 的测试隔离与确定性；不改 Worker /
> workflow / Provider / mock / runtime 业务逻辑，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-738 | suite setup 队列隔离 | 专用临时库部署全部 migration；先注入无关 `chapter.draft` queued task，隔离后 `current_database()` 仍是专用库，队列无任何 `queued / processing` 任务 | `apps/worker/test/continuity-runtime-db.test.ts` beforeAll |
| AT-WF-739 | 预置 chapter.draft 不抢跑 | model mismatch 用例只领取本套件 continuity task，得到 `TASK_MODEL_CONFIG_MISMATCH`；预置 `chapter.draft` 行已被隔离删除 | 同上（2） |
| AT-WF-740 | 成功路径可重复 | 成功 runOnce 后队列只剩本套件终态任务；同用例再建新任务仍可 succeeded，证明清理不阻碍后续领取 | 同上（1） |
| AT-WF-741 | 残留清理 | 成功 / mismatch / cancel 用例的 afterEach 按本套件 workId 清理任务与 continuity run / issue，并断言无可领取残留；专用库在 afterAll 释放 | 同上 afterEach / afterAll |

隔离方案的回归证据：在**共享测试库预置一个 `chapter.draft` queued task** 后，
独立连续执行三轮 `pnpm --filter @novel/worker test` 均为 **75/75**；说明新
DB 测试不再依赖其它文件清理或执行顺序。现有 runtime 5 条、DB 3 条、
workflow runOnce 8 条全部保留，测试总数与基线一致（worker 75、全仓 2537）。

灵敏度（执行后还原）：

1. 临时移除 suite setup 的队列隔离 → mismatch 用例看到预置 `chapter.draft`
   仍可领取，断言失败；
2. 临时让 afterEach 不清理 continuity task → 下一例领取上一例遗留的
   queued continuity task，cancel 用例得到 succeeded 而非 lease-lost。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-742 | C1-D-D-D-H-REV-01 本地复审通过 | 实现提交只改隔离测试与文档；独立连续三轮 worker 75/75、连续两轮全仓 2537、九段 E2E 261、空库 25 / 35 / 40 / 121。关闭队列隔离或 afterEach 清理均有可复现失败，恢复后稳定。一次与本提交无关的既有 `novel-plot-runtime` 偶发失败已记录为基线风险 | `apps/worker/test/continuity-runtime-db.test.ts`、Codex 复审日志 |

> 对应 `docs/tasks/C1-D-D-D-I-continuity-review-read-api.md`。
> 只新增 Continuity review 只读 HTTP API；不接页面、不触发任务 / Provider、
> 不重试 / 取消 / 采纳 / 写回，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-743 | queued + 无 run | 200；task `queued / currentStep=null / errorCode=null`；`run=null`；`Cache-Control: no-store` | `apps/web/test/continuity-review-api.test.ts`（1） |
| AT-WF-744 | succeeded / passed=true | run 字段完整；`issueCount=0`、`issues=[]`、`memoryTruncated` 原样、`finishedAt` 非空 | 同上（2） |
| AT-WF-745 | succeeded / passed=false | `issueCount` 与 issues 数一致；按 ordinal 升序；severity / category / evidence / explanation / suggestion / 三类引用原样 | 同上（3） |
| AT-WF-746 | failed run | `passed=null`、`issues=[]`、稳定 errorCode、`finishedAt` 非空 | 同上（4） |
| AT-WF-747 | running run | `passed=null`、`finishedAt=null`、`issues=[]`、attemptNo 正确 | 同上（5） |
| AT-WF-748 | latest 选择 | 同候选多条 task / run 时取 `created_at DESC, id DESC` 最近一条 | 同上（6） |
| AT-WF-749 | 非白名单 errorCode | task / run 的内部 / 历史错误码收敛为 null，响应不含原值 | 同上（7） |
| AT-WF-750 | 从未入队 | 候选存在但没有 `continuity.review` 任务 → 404 `CONTINUITY_REVIEW_NOT_FOUND` | 同上（8） |
| AT-WF-751 | 跨章节 / 跨作品 | 即使存在错投的 continuity 任务，候选跨 Work / Chapter → 统一 404 | 同上（9） |
| AT-WF-752 | 跨作者 | 他人作品 / 他人候选 / 他人作者访问本作者候选 → 统一 404，不泄露存在性 | 同上（10） |
| AT-WF-753 | 畸形 UUID | 非 UUID work / chapter / candidate → 404（不返回 400 或校验细节） | 同上（11） |
| AT-WF-754 | 权限 | 未登录 401；管理员 403 | 同上（12） |
| AT-WF-755 | 响应脱敏 | 不含正文 / prompt / digest / snapshot / requestId / 租约 / attemptToken / provider / model | 同上（13） |
| AT-WF-756 | 零写入 | 连续两次 GET 响应一致；task / run / issue / candidate / chapter 快照不变；audit / llm / context 不新增 | 同上（14） |
| AT-WF-757 | 旧请求隔离 | 任务快照指向其它候选时不串数据；run 只按当前 candidate 读取 | 同上（15） |
| AT-WF-758 | 既有只读接口回归 | Candidate 详情仍 200；Reviewer 只读仍按 `REVIEW_NOT_FOUND` 返回 | 同上（16） |
| AT-WF-759 | C1-D-D-D-I 首次本地复审不通过 | 主链实现、构建与声明测试数成立；但稳定错误码白名单遗漏执行层会落库的 `PROVIDER_ERROR` 和队列会落库的 `LEASE_EXHAUSTED`。无数据库假事务探针以合法 failed task / run 输入返回两个 `errorCode: null`，违反 failed 返回稳定码契约。发 REV-01：只补白名单与真实 PostgreSQL 正反例，不改执行 / 队列 / DTO 形状 | `packages/workflow/src/novel/continuity-review-read.ts`、`apps/web/test/continuity-review-api.test.ts`、Codex 复审探针 |

回归数字：web 907 → **923**（新增 **16** 条 route handler + 真实 PostgreSQL），
全仓 2537 → **2553**（15 / 10 / 95 / 132 / 1303 / 923 / 75）；workflow
**1303**、worker **75** 不变；九段 E2E **261**、空库 **25 / 35 / 40 / 121**
不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 移除 Candidate 的 Work + Chapter 归属条件 → 跨章节 / 跨作品用例得到
   200 而不是 404，失败；
2. 把 task / run 的 latest 选择改成 `ASC` → 同候选多条记录用例选中旧记录，
   失败。

> REV-01 卡：
> `docs/tasks/C1-D-D-D-I-REV-01-stable-error-code-allowlist.md`
> 只修稳定错误码白名单；新增验收编号从 `AT-WF-760` 开始。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-760 | failed + PROVIDER_ERROR | task 与 run 均为 `failed` 时都原样返回 `PROVIDER_ERROR`，不得收敛为 `null`；响应正文可包含该稳定码 | `apps/web/test/continuity-review-api.test.ts`（4a） |
| AT-WF-761 | 任务 / run 租约码 | task `failed + LEASE_EXHAUSTED` 原样返回；run `failed + LEASE_EXPIRED` 原样返回；两个稳定码都不被白名单过滤 | 同上（4b） |
| AT-WF-762 | 未知内部码仍收敛 | 不在白名单的历史 / 内部 errorCode 继续返回 `null`，响应正文不含原值 | 同上（7） |
| AT-WF-763 | 既有 DTO / 隔离回归 | queued / succeeded / failed(MODEL_TIMEOUT) / running、latest、404 隔离、权限、脱敏、零写入与旧接口回归全部保留 | 同上（1–16） |

回归数字：web 923 → **925**（新增 **2** 条真实 PostgreSQL + route handler），
全仓 2553 → **2555**（15 / 10 / 95 / 132 / 1303 / 925 / 75）；workflow
**1303**、worker **75** 不变；九段 E2E **261**、空库 **25 / 35 / 40 / 121**
不变（无 migration）；静态与 build 全 0。

灵敏度（执行后还原）：

1. 从白名单删除 `PROVIDER_ERROR` → `failed + PROVIDER_ERROR` 用例得到
   `errorCode=null`，失败；
2. 从白名单删除 `LEASE_EXHAUSTED` → task 租约码用例得到 `null`，失败。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-764 | C1-D-D-D-I-REV-01 本地复审通过 | 实现提交只改白名单、测试与文档；生产来源确认执行层 / 队列 / 生命周期码覆盖，未知值收敛 `null`；两项灵敏度命中；静态检查与 build 通过。真实 PostgreSQL / E2E 因本机数据库环境缺失未独立复跑，明确保留为验证缺口 | `continuity-review-read.ts`、`apps/web/test/continuity-review-api.test.ts`、Codex 复审记录 |

## 99. C1-D-D-D-J Continuity review 严格只读 client

> 对应 `docs/tasks/C1-D-D-D-J-continuity-review-read-client.md`。
> 只新增前端严格 parser 与只读 fetch；不接页面 / hook、不触发任务或 Provider、
> 不重试 / 取消 / 采纳 / 写回，无 migration、无 browser E2E。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-765 | queued + run=null | `parseContinuityReview` 返回只含 `task / run` 的对象；task 只含 `status / currentStep / errorCode`；`run=null` | `apps/web/test/continuity-review-view.test.ts`（1） |
| AT-WF-766 | failed + PROVIDER_ERROR | task / run 都保留 `PROVIDER_ERROR`；run `passed=null`、`issues=[]`、`issueCount=0`、`finishedAt` 非空 | 同上（2） |
| AT-WF-767 | failed + 租约码 | task `LEASE_EXHAUSTED`、run `LEASE_EXPIRED` 原样返回，不被白名单过滤 | 同上（3） |
| AT-WF-768 | running 不变量 | `passed=null`、`finishedAt=null`、`issueCount=0`、`issues=[]`，attemptNo 原样 | 同上（4） |
| AT-WF-769 | succeeded + passed=true | `issueCount=0`、`issues=[]`、`memoryTruncated` 原样、`finishedAt` 非空 | 同上（5） |
| AT-WF-770 | succeeded + passed=false | 类别、严重度、三类引用与 issues 顺序原样返回；`issueCount` 等于 issues 数 | 同上（6） |
| AT-WF-771 | 缺字段 / 类型错误 / Symbol 键 | 最外层、`review`、`task`、`run`、每条 issue 任一缺字段、错型或带 Symbol 键都整份拒绝 | 同上（7、8、9、11） |
| AT-WF-772 | 未知状态 / 步骤 / severity / category | 未命中白名单的 task status、currentStep、run status、severity、category 整份拒绝 | 同上（10） |
| AT-WF-773 | 敏感额外字段 | provider / model / prompt / inputSnapshot / lease / attemptToken 等额外字段整份拒绝，不静默丢弃 | 同上（11） |
| AT-WF-774 | 状态不变量 | succeeded 缺 passed / finishedAt 或 issueCount 不一致；running 带 passed / finishedAt / issues；failed 带 passed / issues 或 finishedAt=null 均拒绝 | 同上（12） |
| AT-WF-775 | UUID / 整数 / 时间戳 / 引用数组 | run.id 非 UUID、attemptNo 非正安全整数、issueCount 非非负安全整数、时间戳不可解析、引用数组元素类型或章节号越界均拒绝 | 同上（13） |
| AT-WF-776 | fetch 成功与请求形态 | 合法 200 严格解析；same-origin GET、无 query / body、`cache: no-store`；可选 signal 原样透传 | 同上（14、15、16） |
| AT-WF-777 | fetch 畸形成功响应 | 畸形 200 与非 200 的 2xx 都收敛 `INTERNAL_ERROR`，不回显正文或未知字段 | 同上（19、20） |
| AT-WF-778 | fetch 错误映射 | 404 `CONTINUITY_REVIEW_NOT_FOUND` 保留；401 / 403 稳定码保留；未知 404 码与畸形错误体收敛 `INTERNAL_ERROR`；三个路径 id 本地非法时 400 `VALIDATION_FAILED` 且零请求 | 同上（17、18、21、22） |
| AT-WF-779 | C1-D-D-D-J 本地复审通过 | 实现提交只新增严格 parser / fetch、22 条纯测试与文档；Codex 独立恢复 PostgreSQL 后目标测试 22/22、全仓 2577、九段 E2E 261、空库 25 / 35 / 40 / 121；两项灵敏度命中并还原；未发现阻断项 | `continuity-review-view.ts`、`apps/web/test/continuity-review-view.test.ts`、Codex 复审记录 |

回归数字：web 925 → **947**（新增 **22** 条纯 client / parser 测试），
workflow **1303**、worker **75** 不变；Codex 复审实跑全仓 **2577**。
九段 E2E **261**、空库 **25 / 35 / 40 / 121** 不变（无 migration）；
format / lint / typecheck / build / whitespace 通过。

灵敏度（执行后还原）：

1. 去掉 `issueCount === issues.length` 校验 → succeeded 不一致用例与畸形 200
   用例失败（2 failed / 22）；
2. 移除 exact-key 未知字段拒绝 → 额外字段用例与畸形 200 用例失败
   （2 failed / 22）。

Trae 实现时本机 PostgreSQL / Docker 不可用；Codex 复审已恢复本地 PostgreSQL，
独立实跑全仓 **2577**、九段 E2E **261** 与空库 **25 / 35 / 40 / 121**，
环境缺口已补验关闭。

## 100. C1-D-D-D-K Continuity review 只读 UI

> 对应 `docs/tasks/C1-D-D-D-K-continuity-review-read-ui.md`。
> 只新增章节候选详情中的只读展示卡与纯 helper；不含自动轮询、可见性刷新、
> 问题处置、重试、采纳、写回、browser E2E 或 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-780 | task / run 状态标签 | task 五种（排队中 / 处理中 / 已完成 / 失败 / 已取消）与 run 三种（进行中 / 已完成 / 失败）都有稳定中文标签；未知值回退安全文案 | `apps/web/test/continuity-review-panel.test.ts`（1、4） |
| AT-WF-781 | severity / category 标签 | severity 低 / 中 / 高与七类 category（境界 / 战力 / 资源 / 物品 / 认知 / 时间线 / 伏笔）全部映射；严重度色调高危险、中警告、低中性 | 同上（2、3、4） |
| AT-WF-782 | 四态 | `idle` 无动作入口；`loading` 读取中；`not_found` 固定信息文案、非红色错误；`error` 显示局部失败与「重新读取」且只映射稳定码 | 同上（5、6、7、8） |
| AT-WF-783 | queued + run=null | `runMissing=true`、主文案等待审阅，面板不伪造运行结论 | 同上（9） |
| AT-WF-784 | running | 运行状态进行中、`passedLabel=null`、task step 显示「执行连续性审阅」 | 同上（10） |
| AT-WF-785 | succeeded + passed=true | 结论通过、无问题、`issueCount=0`、issues 为空 | 同上（11） |
| AT-WF-786 | succeeded + passed=false | 问题按服务端顺序返回 ordinal / 类别 / 严重度 / 证据，主文案为「发现 N 个连续性问题」 | 同上（12） |
| AT-WF-787 | failed + 稳定错误码 | task / run 的稳定 errorCode 都保留并展示，`passedLabel=null`，不显示问题 | 同上（13） |
| AT-WF-788 | memoryTruncated | `memoryTruncated=true` 在 run 视图保留，并展示固定「记忆已截断」提示 | 同上（14） |
| AT-WF-789 | 引用摘要 | 空引用返回空数组且 `hasAny=false`（不渲染空壳）；多引用保持顺序，章节号转成「第 N 章」 | 同上（15、16） |
| AT-WF-790 | 请求身份：候选 | 当前 / 响应候选不同或任一侧为 null → stale | 同上（17） |
| AT-WF-791 | 请求身份：序号 | 响应序号与当前序号不同 → stale（含同候选回切）；序号与候选都相同才 fresh | 同上（18） |
| AT-WF-792 | 页面读取与展示边界 | 只有候选详情成功后才读；切换 / 卸载 abort 旧请求；旧序号静默；404 信息态；evidence / explanation / suggestion / 引用纯文本；无处置 / 重试 / 采纳 / 写回入口；不改既有 Reviewer 布局 | `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`、`continuity-review-panel.ts` |
| AT-WF-793 | C1-D-D-D-K 实现与验证 | 只新增 panel helper、页面只读卡、18 条纯单测与文档；web 947 → 965、全仓 2577 → 2595；workflow 1303 / worker 75 / 九段 E2E 261 / 空库 25 / 35 / 40 / 121 不变；两项灵敏度命中并还原；静态检查与 build 通过 | `continuity-review-panel.ts`、`apps/web/test/continuity-review-panel.test.ts`、`page.tsx` |
| AT-WF-794 | C1-D-D-D-K 本地复审通过 | `7932c85` 只新增只读 UI / helper、测试与文档；Codex 独立实跑目标 18/18、全仓 2595、九段 E2E 261、空库 25 / 35 / 40 / 121；两项灵敏度命中并还原，未发现阻断项。按用户要求 K 后暂停，不创建轮询 / E2E 下一卡 | 同上、Codex 复审记录 |

回归数字：web 947 → **965**（新增 **18** 条纯展示 helper 测试），
workflow **1303**、worker **75** 不变；全仓 2577 → **2595**。
九段 E2E **261**、空库 **25 / 35 / 40 / 121** 不变（无 migration）；
format / lint / typecheck / build / whitespace 通过。

灵敏度（执行后还原）：

1. `isStaleContinuityReviewRequest` 恒返回 `false` → 两条 stale 用例失败
   （2 failed / 18）；
2. 移除 `not_found` 分支或把它并入 `error` → not_found 四态用例失败
   （1 failed / 18）。

## 101. C1-D-D-D-L Continuity review 自动轮询

> 对应 `docs/tasks/C1-D-D-D-L-continuity-review-polling.md`。
> 只给 K 卡只读 UI 增加自动轮询、页面隐藏暂停、恢复可见 / 窗口聚焦立即刷新；
> 不含 browser E2E、问题处置、重试、采纳、写回、入队、后端或 migration 改动。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-795 | task queued / processing | 任务仍在排队 / 处理中（含 `run=null`）时 `shouldPollContinuityReview=true` | `apps/web/test/continuity-review-panel.test.ts`（轮询判定 1、2） |
| AT-WF-796 | run running | run `running` 时继续轮询；task 仍 `processing` 但 run 已终结也继续轮询 | 同上（3、6） |
| AT-WF-797 | 终态停止 | task `succeeded / failed / cancelled` 且 `run=null` 或 run 终态时停止轮询 | 同上（4、5） |
| AT-WF-798 | 缺失 / 非 ready | `data=null`、`idle / loading / not_found / error` 都不是轮询触发条件 | 同上（6、轮询动作 3） |
| AT-WF-799 | 退避序列 | `nextContinuityReviewPollDelay` 按 1s → 2s → 5s 退避，初始间隔 1s | 同上（轮询退避 1） |
| AT-WF-800 | 5s 封顶 | 5s 及更大间隔保持 5s | 同上（轮询退避 2） |
| AT-WF-801 | 非法间隔 | 0 / 负数 / NaN / Infinity 回到 1s | 同上（轮询退避 3） |
| AT-WF-802 | hidden 暂停 | `visibility='hidden'` 时动作为 `stop`，即使带恢复信号也不刷新 | 同上（轮询动作 1） |
| AT-WF-803 | 恢复可见 | `visible + ready + 可轮询` 且有恢复信号时 `refresh-now`，刷新后退避重置为 1s 再调度 | 同上（轮询动作 2） |
| AT-WF-804 | focus / disposed | 恢复信号才立即刷新；`disposed` / 终态 / 数据缺失 → `stop`；非 ready → `idle` | 同上（轮询动作 3） |
| AT-WF-805 | 页面轮询接线 | 只有 `ready` 且可轮询时调度；切换候选 / 手动重读 / 卸载 / 终态停止旧循环；每次请求使用当前 candidate id、AbortController 与调用前单调序号，旧响应完全静默 | `apps/web/app/works/[id]/chapters/[chapterId]/page.tsx`、`continuity-review-panel.ts` |
| AT-WF-806 | 后台轮询数据语义 | 轮询不切 `loading`、不清空已有数据；成功原子替换；失败保留最近成功数据并停止调度。`continuityReviewPanelView('error' / 'not_found', data, …)` 在 `data !== null` 时继续暴露原 task / run / runMissing / issues，只把文案覆盖为局部失败提示并置 `canReload=true`；`data=null` 的初次读取失败仍走完整错误 / 信息态 | 同上（后台轮询失败的局部错误 1–3） |
| AT-WF-807 | 只读边界 | 轮询不改 URI、storage、candidate、chapter、review task 或任何业务状态；无处置 / 重试 / 采纳 / 写回 / 入队入口，无后端 / DTO / migration 改动 | 同上 |
| AT-WF-808 | C1-D-D-D-L 实现与验证 | 新增 16 条纯 helper 测试（12 条轮询 + 4 条后台失败保留结果）；web 965 → **981**、全仓 2595 → **2611**；workflow 1303 / worker 75 不变；无 migration；两轮共四项灵敏度命中并还原；format / lint / typecheck / build 通过 | `continuity-review-panel.ts`、`apps/web/test/continuity-review-panel.test.ts`、`page.tsx` |
| AT-WF-809 | 后台失败不再调度 | `continuityReviewPollingAction({ state: 'error', data: 可轮询数据, … })` 仍返回 `idle`，失败后不得排下一次 timer；`not_found` 同理 | 同上（后台轮询失败的局部错误 4、轮询动作 3） |
| AT-WF-810 | C1-D-D-D-L-REV-01 返工 | 修复“后台轮询失败清空面板”阻断项：仅改 panel helper、测试、page 与文档；新增 4 条回归用例（error 保留 task/run、error 保留 issues/结论、not_found 保留上次结果、失败态不 schedule）；目标 34/34、web **981**、workflow **1303**、worker **75**、全仓 **2611**；无 migration、无 browser E2E | 同上 |
| AT-WF-811 | C1-D-D-D-L 本地复审通过 | Codex 独立确认轮询动作、页面生命周期、AbortController + 单调序号 + candidate id 隔离与后台失败保留数据成立；实跑目标 34/34、全仓 2611、format / lint / typecheck / build / whitespace 通过；关闭数据保留分支命中 2 条、允许 error 继续调度命中 2 条，均恢复。按卡面 browser E2E 留给 C1-D-D-D-M，L 本地复审通过 | `continuity-review-panel.ts`、`apps/web/test/continuity-review-panel.test.ts`、`page.tsx`、Codex 复审记录 |

回归数字：web 965 → **981**（新增 **16** 条纯 helper 测试，其中 REV-01
新增 **4** 条），workflow **1303**、worker **75** 不变；全仓 2595 → **2611**。
九段 E2E 基线仍为 **261**、空库 **25 / 35 / 40 / 121** 不变（无 migration）。
本轮未新增 browser E2E；按任务卡「不做 browser E2E」，九段 E2E 未在本轮
重新执行，基线数字沿用 K 卡验收结果。

灵敏度（执行后还原）：

1. `shouldPollContinuityReview` 恒返回 `false` → 3 条可轮询用例
   （queued / processing / running）及 2 条依赖用例失败（5 failed / 30）；
2. `visibility='hidden'` 仍返回 `refresh-now` → hidden 用例失败
   （1 failed / 30）；
3. REV-01：`error / not_found + 已有数据` 仍走完整空错误态 → 3 条
   保留结果用例失败（3 failed / 34）；
4. REV-01：`continuityReviewPollingAction` 允许 `error` 继续调度 → 失败态
   不调度用例与既有非 ready 用例失败（2 failed / 34）。

## C1-D-D-D-M：Continuity review 浏览器 E2E

L 卡已用纯 helper 覆盖轮询动作与时序，但真实浏览器里的 timer、页面生命周期、
ABORT 语义、candidate 切换与存储副作用仍需真实页面证明。M 卡新增
`@continuity-review` 浏览器 E2E，全部在真实生产构建的章节页执行，Continuity
API 由 `page.route` 精确控制时序；候选直接种入真实 `chapter_candidate`
（含 generation_task / chapter_contract），因此不依赖真实模型，也不启动任何
可领取任务的遗留 Worker。

| 编号 | 场景 | 断言 | 实现 |
| --- | --- | --- | --- |
| AT-WF-812 | 自动更新 | 真实章节页返回 queued → processing/running → succeeded 时无需点击「重新读取」自动收敛；后台刷新在途期间保留已有内容，不切回整块 loading | `apps/web/e2e/continuity-review-flow.spec.ts`（1） |
| AT-WF-813 | 真实退避时序 | 浏览器真实时间下请求间隔为 1s → 2s → 5s，且 5s 后保持 5s | 同上（2） |
| AT-WF-814 | hidden 暂停 | `document.visibilityState='hidden'` 后清除 timer，隐藏期间不产生新的 continuity GET | 同上（3） |
| AT-WF-815 | visible 刷新与重置 | 恢复 visible 立即刷新一次，并把退避重置为 1s，不继承隐藏前的 5s | 同上（4） |
| AT-WF-816 | focus 防并发 | 在途请求期间 focus 不并发第二个请求；请求结束后 focus 立即且只刷新一次 | 同上（5） |
| AT-WF-817 | 候选切换隔离 | 切换候选停止旧轮询；A 的迟到响应完全静默；B 从 1s 退避重新开始 | 同上（6） |
| AT-WF-818 | 手动重读 | 重新读取作废旧在途读取，旧响应迟到静默，且不复活旧轮询 | 同上（7） |
| AT-WF-819 | 终态停止 | task `succeeded / failed / cancelled` 与 run 终态均不再调度 | 同上（8） |
| AT-WF-820 | 后台失败与重试 | 后台 500 保留上次 task / run、停止调度、显示「重新读取」；点击后恢复并再次停止 | 同上（9） |
| AT-WF-821 | 只读与安全边界 | 面板无处置 / 重试任务 / 采纳 / 写回 / 入队控件；轮询不改 URL / localStorage / sessionStorage / 候选正文；证据按纯文本渲染；390×844 不横向溢出；continuity GET 无 query、无 body、无 prompt / token / provider / model | 同上（10） |
| AT-WF-822 | C1-D-D-D-M 实现与验证 | 新增 **10** 条 `@continuity-review` 浏览器 E2E；九段 E2E 261 → **271**；web **981**、workflow **1303**、worker **75**、全仓 **2611** 不变；无 migration；两项灵敏度命中并还原 | `apps/web/e2e/continuity-review-flow.spec.ts` |
| AT-WF-823 | C1-D-D-D-M 本地复审通过 | Codex 独立复跑 `@continuity-review` 10/10、全仓 2611、完整九段 E2E 271（整脚本 exit 0）、format / lint / typecheck / build / whitespace；两项灵敏度命中并还原，未发现阻断项。按显式授权进入下一张“作者显式请求审阅” API / client 卡 | 同上、Codex 复审记录 |

回归数字：九段 E2E 261 → **271**（新增 **10** 条 `@continuity-review`，
在 pass A 的真实生产构建中执行）；web **981**、workflow **1303**、worker
**75**、全仓 **2611** 不变；空库 **25 / 35 / 40 / 121** 不变（无 migration）。

灵敏度（执行后还原）：

1. 移除 `tick` 与 `onVisible` 的 hidden 保护，让 hidden 仍继续请求 →
   第 3 条（Expected 1 / Received 2）与第 4 条（Expected 3 / Received 4）
   失败；
2. 移除 `continuityReviewPanelView('error', data, …)` 的「保留上次成功结果」
   分支 → 第 9 条失败（收到「连续性审阅读取失败」而非「后台刷新失败，
   显示上次结果」）。

两项恢复后目标 10/10。

## C1-D-D-D-N：Continuity review 显式入队 API 与严格 client

N 卡在既有只读 GET 上增加作者**显式**创建 `continuity.review` 任务的 POST，
复用 C1-D-D-D-D 的幂等入队服务；provider / model 只取服务端配置，请求体只允许
UUID `requestId`。不自动入队、不调 Provider、不含 UI 或 browser E2E。

| 编号 | 场景 | 断言 | 实现 |
| --- | --- | --- | --- |
| AT-WF-824 | 首次创建 | 合法 `{ requestId }` → 201 `{ taskId, created: true }`；任务 `taskType='continuity.review'`、chapter / provider / model 来自服务端、`inputSnapshot` 只含 `candidateId`、`status='queued'` | `apps/web/app/api/works/[id]/chapters/[chapterId]/candidates/[candidateId]/continuity-review/route.ts`（POST） |
| AT-WF-825 | 幂等重试 | 同 requestId 同 fingerprint → 200 `created=false`、同 taskId、任务数不增 | 同上 |
| AT-WF-826 | 请求体严格白名单 | malformed JSON / 空 body / 数组 / 缺 requestId / 非 UUID / 非字符串 / 未知 `provider`、`model`、`authorId`、`maxChapters` / 超长 body → 400 `VALIDATION_FAILED` 且零写入 | 同上、`apps/web/test/continuity-review-enqueue-api.test.ts` |
| AT-WF-827 | 路径 UUID | Work / Chapter / Candidate 任一非 UUID → 400 `VALIDATION_FAILED` 且零写入 | 同上 |
| AT-WF-828 | 权限与来源 | 未登录 401；管理员 403；缺 Origin 403 `INVALID_ORIGIN`；均零写入 | 同上 |
| AT-WF-829 | 归属统一 404 | 跨作者 Work、跨章节 Candidate、跨作品 Candidate → 统一 404，不区分存在性，零写入 | 同上 |
| AT-WF-830 | Candidate 状态门禁 | Candidate 已被 adopted 后首次 requestId → 404，不创建任务 | 同上 |
| AT-WF-831 | requestId 冲突 | 同 requestId 不同 candidate fingerprint → 409 `TASK_REQUEST_CONFLICT`，不覆盖既有任务 | 同上 |
| AT-WF-832 | Provider 配置不可用 | `openai-compatible` 缺配置 → 502 `MODEL_NOT_CONFIGURED`，不创建任务，不回显 Key / Base URL / 环境变量 | 同上 |
| AT-WF-833 | 脱敏与零副作用 | 成功响应只有 `taskId` / `created` 且 `no-store`；响应与数据库 snapshot 不含正文 / prompt / Key / 租约 / Worker；不写 review run / issue / task_contexts / llm_call_logs / audit | 同上 |
| AT-WF-834 | client 本地校验与请求形状 | 四个参数非法时 400 `VALIDATION_FAILED` 且不发 fetch；POST 同源、body 恰好 `{ requestId }`、`credentials='same-origin'`、`no-store`、signal 透传 | `apps/web/src/lib/api.ts`（`requestContinuityReview`）、`apps/web/test/continuity-review-client.test.ts` |
| AT-WF-835 | client 严格解析与错误映射 | 201 必须 `created=true`、200 必须 `created=false`，否则 `INTERNAL_ERROR`；未知 2xx / 未知字段 / taskId 非 UUID / `created` 非 boolean → `INTERNAL_ERROR`；401 / 403 / 404 / 409 稳定码原样保留 | 同上 |
| AT-WF-836 | C1-D-D-D-N 实现与验证 | 新增 route 11 条真实 PostgreSQL 用例 + client 8 条；web 981 → **1000**、全仓 2611 → **2630**；workflow 1303 / worker 75 不变；九段 E2E 回归 **271**；空库 **25 / 35 / 40 / 121**（无 migration）；两项灵敏度命中并还原 | 同上 |
| AT-WF-837 | C1-D-D-D-N 本地复审通过 | Codex 独立复跑 route 11/11、client 8/8、web **1000**、全仓 **2630**、完整 E2E **271** 与 format / lint / typecheck / build / whitespace；两项灵敏度命中并还原。未发现阻断项；按用户要求 N 后暂停，不创建 UI / E2E 下一卡 | route / client 测试、Codex 复审记录 |

回归数字：web **1000**（+19）、workflow **1303**、worker **75**、全仓
**2630**；九段 E2E 回归 **271**；空库 **25 / 35 / 40 / 121** 不变（无
migration、无 UI 改动）。

灵敏度（执行后还原）：

1. 移除 client 中 `created` 与 HTTP 201 / 200 的一致性检查 →
   「2xx 畸形 / created 不匹配」用例失败（1 failed / 8），201 + `created=false`
   被错误接受；
2. 移除 enqueue 服务的 Candidate `status='candidate'` 与 Work / Chapter 归属
   条件 → adopted 与跨章节用例失败（2 failed / 11），并实际创建了任务。

## C1-D-D-D-O：404 信息态的作者显式「请求连续性审阅」

O 卡只在 404「暂无连续性审阅记录」信息态增加作者显式请求入口，接 N 的
`requestContinuityReview`；不自动入队，不做问题处置 / 重试 / 采纳 / 写回，
也不改 N 的 client / route / service / Worker / Provider / DB / migration。

| 编号 | 场景 | 断言 | 实现 |
| --- | --- | --- | --- |
| AT-WF-838 | 入口门禁 | 仅当当前候选已加载且 `status='candidate'`、continuity 为 `not_found`、无已解析数据、无在途请求时显示唯一按钮；adopted / 无候选 / loading / error / ready / idle / 后台失败保留旧数据均不显示 | `apps/web/src/lib/continuity-review-panel.ts`（`canRequestContinuityReview` / `continuityReviewEnqueueControl`）、`apps/web/app/works/[id]/chapters/[chapterId]/page.tsx` |
| AT-WF-839 | 单次 POST 与自动接管 | 点击只发一次 POST，body 恰好 `{ requestId }`（UUID，仅内存生成，不进 URL / storage / 日志）；成功 201 / 200 后立即 GET，由既有 1s→2s→5s 轮询推进到终态，不写回、不伪造状态 | 同上、`apps/web/e2e/continuity-review-flow.spec.ts`（12 条） |
| AT-WF-840 | 双击与在途防抖 | 同 tick 多次点击只产生 1 个 POST；在途按钮禁用并显示「正在请求…」，响应结束前不重复发送 | 同上 |
| AT-WF-841 | 幂等 200 | 同 requestId 命中既有任务返回 200 `created=false` 时，重读 GET 展示既有 queued / running 任务，不新建本地状态 | 同上 |
| AT-WF-842 | 失败处置与脱敏 | 401 走会话跳转；403 固定权限文案；404 恢复信息态；409 固定冲突文案并重读 continuity；500 / 502 / 网络显示局部可重试文案；所有分支不回显服务端正文 | 同上 |
| AT-WF-843 | 迟到隔离与只读边界 | 切换候选 / 手动重读 / 卸载 abort 在途 POST 并自增序号，迟到响应完全静默且不改新候选；URL / storage / 正文不变；390×844 不横向溢出；无问题处置 / 重试 / 采纳 / 写回入口 | 同上 |
| AT-WF-844 | C1-D-D-D-O 本地复审通过 | Codex 独立复跑 web **1012**、全仓 **2642**、完整 E2E **283**（九段 exit 0）与 format / lint / typecheck / build / whitespace；M 原 10 条保留、新增显式入队 12 条；两项灵敏度命中并还原。未发现阻断项，O 后暂停 | `continuity-review-panel.ts`、页面、`continuity-review-flow.spec.ts`、Codex 复审记录 |

回归数字：web **1000** → **1012**（+12）、workflow **1303**、worker **75**、
全仓 **2630** → **2642**；九段 E2E **271** → **283**（M 原 10 条原断言
保留 + 新增 12 条）；空库 **25 / 35 / 40 / 121** 不变（无 migration）。

灵敏度（执行后还原）：

1. 移除 `canRequestContinuityReview` / `continuityReviewEnqueueControl` 中的
   `continuityState === 'not_found'` 条件 → 目标单测中 loading / ready /
   error / idle 用例失败（Expected false / Received true）；
2. 移除按钮 `disabled` 绑定与 handler 的 in-flight 判定 → 第 13 条
   `Expected 1 / Received 2`，同 tick 双击实际发出 2 次 POST。

两项恢复后目标单测 46/46、`@continuity-review` 22/22。

## C1-D-D-D-P：真实 Worker 全链连续性审阅浏览器 E2E

P-REV-01 只改两处：新增 `@c1-writing` 浏览器 E2E
（`apps/web/e2e/continuity-review-real-flow.spec.ts`，3 条），并让
failed task / failed run 的只读面板提供既有「重新读取」按钮（只发真实
GET 重读同一 task / run）。不改 route / client / enqueue 契约、DB /
migration 或 continuity Agent / Schema / Workflow 业务语义。与 M / O 的
`page.route` 方案不同，本卡全程使用真实生产 Web、真实作者会话、真实
`POST /api/works`、真实章节生成、真实 `continuity.review` generation task
与 `CHAPTER_MOCK_MODE=mock-c1-chapters` Worker；Continuity GET / POST 一律
不拦截、不伪造。

| 编号 | 场景 | 断言 | 实现 |
| --- | --- | --- | --- |
| AT-WF-845 | 真实成功链 | 作者会话创建 Work → 绑定夹具 Story Bible v1 → 真实 `chapter.draft` 生成候选；点击前 `continuity.review` 任务数为 0；点击「请求连续性审阅」只发一次真实 POST（201、`created=true`）；DB 任务类型固定、snapshot 恰为 `{ candidateId }`；Worker 执行后页面由真实 GET 轮询自动推进到 task / run 已完成、1 条 issue、证据与 DB 完全一致；`llm_call_logs` 仅 1 条 `agent:novel.continuity@1.0.0`；候选正文 / 字数 / 状态、章节状态、正式版本与采纳入口均不变 | `apps/web/e2e/continuity-review-real-flow.spec.ts` |
| AT-WF-846 | 幂等 / 入口消失 | 已有终态审阅后重新打开同一候选：入口与「重新读取」都不出现，真实 GET 返回同一 task / run；在多个轮询间隔的静默窗口内不新增 task、run、issue 或 Provider 调用；POST 次数为 0 | 同上 |
| AT-WF-847 | Worker 非重试失败隔离 | 在既有夹具的 Story Bible v1 插入一条标题 201 字的 concept 节点（不新增测试开关、不改生产代码）→ continuity 输入通过 `prepare` 后在 Agent 输入 Schema 边界稳定抛 `AgentInputInvalidError`（`WorkflowError`、不可重试）：页面显示局部「连续性审阅失败」与 `AGENT_INPUT_INVALID`，保留 1 条失败 run（0 issue）；`task.attemptCount=1`、Provider 调用 0 次、无自动重试；终态失败出现「重新读取」按钮，点击只发真实 GET 重读同一 task / run，不新建 POST / task / run / Provider；候选正文、Reviewer、章节状态、Story Bible 版本与采纳入口全部不变 | 同上 |
| AT-WF-848 | C1-D-D-D-P-REV-01 Trae 实现与验证 | 新增 **3** 条 `@c1-writing` 真实全链 E2E；九段 E2E 283 → **286**；web 1012 → **1013**、workflow **1303**、worker **75**、全仓 2642 → **2643**；无 migration；两项灵敏度命中并还原 | 同上 |

回归数字：web **1012** → **1013**（+1 失败终态「重新读取」单测）、
workflow **1303**、worker **75**、全仓 **2642** → **2643**；九段 E2E
**283** → **286**；空库 **25 / 35 / 40 / 121** 不变（无 migration）。

灵敏度（执行后还原）：

1. 把 failed task / failed run 分支的 `canReload` 临时改回 `false` →
   第 3 条在「重新读取」可见性断言处失败（element not found）；
2. 临时让 `AgentInputInvalidError` 可重试 → 第 3 条在任务错误码断言处
   失败，DB 显示同一任务 `attempt_count=2` 且 `WORKFLOW_STEP_FAILED`，
   证明失败会被既有队列自动重试；恢复后两项均重新通过（3/3）。

实现说明：`AgentInputInvalidError` 发生在 run 创建之后
（`startNovelContinuityReviewAttemptFromPrepared` 先建 running run，再校验
Agent 输入），因此本卡断言的是 1 条 failed run（0 issue），而不是 run 0；
这是既有生命周期语义，本卡未修改。成功终态仍不出现「重新读取」按钮，
只有 failed task / failed run 才提供，且点击只发真实 GET。

本地复审通过（2026-11-25）：Codex 独立复跑目标 E2E **3/3**、全仓单测
**2643**、完整九段 E2E **286**（九段 exit 0）与 format / lint /
typecheck / build / whitespace；另确认源码没有 Continuity
`page.route` 伪造，失败态 `attemptCount=1`、Provider 0 次，重读只发
GET。问题处置仍未开始，等待用户确定产品语义。

## 84. C1-D-D-D-Q-A Continuity 问题处置核心

> 对应 `docs/tasks/C1-D-D-D-Q-A-continuity-issue-disposition-core.md`。
> 只新增 migration、处置服务与真实 PostgreSQL 测试；不接 API / client / UI，
> 不生成修订候选，不改正文 / 候选 / 正式版本 / Story Bible / Entity /
> WorkSetting，不改既有 Agent / Worker / Queue 契约。

迁移 `20261125120000_c1d_ddd_qa_continuity_issue_disposition` 新增
`novel_continuity_issue_dispositions`（`issue_id` 主键、五列复合外键、
`works(id, author_id)` 归属外键、`decision` CHECK、INSERT 时间点 guard、
UPDATE / DELETE 全拒），并给 issues 补身份唯一键供复合外键引用。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-849 | 首次处置 | `handled` / `ignored` 各写入一行，归属、run、decision、数据库时间正确；`deduplicated=false` | `packages/workflow/test/novel-continuity-issue-disposition-service.test.ts`（1–2） |
| AT-WF-850 | 幂等与改判 | 同 issue + 同 decision 幂等，`decidedAt` 不变且只有一行；不同 decision 稳定 `CONTINUITY_ISSUE_DISPOSITION_CONFLICT` 409，不翻转 | 同上（3–4） |
| AT-WF-851 | 归属 404 矩阵 | 跨作者、错误 work / chapter / candidate / run / issue、run 不是候选最新一次，统一 `CONTINUITY_ISSUE_NOT_FOUND` 404；畸形 UUID / 非法 decision 为 `VALIDATION_FAILED`；全部零写入 | 同上（5–7、6a） |
| AT-WF-852 | 数据库兜底 | 非 `succeeded` / `passed=true` run 的绕过写入被 guard 拒绝；非法 decision 被 CHECK 拒绝；直接 UPDATE / DELETE 被 append-only 触发器拒绝；直接 SQL 跨作者被复合外键拒绝、旧 run 被 guard 拒绝 | 同上（8–10、13） |
| AT-WF-853 | 并发与零副作用 | 并发同 decision 只落一行、返回同一 `decidedAt`；失败前后 run / issue / task / candidate / chapter / 版本数量完全不变 | 同上（11–12） |
| AT-WF-854 | C1-D-D-D-Q-A 的独立复审 | 新增 **14** 条真实 PostgreSQL 测试；Codex 独立复跑 workflow **1317**、全仓 **2657**、九段 E2E **286**、空库 **26 / 36 / 42 / 122** 与静态 / build 均通过；三项可恢复灵敏度命中并还原。首轮全仓只出现既有 `novel-world-runtime` 跨文件抢占 flake，单文件 9/9 后全仓重跑 2657/2657 | 同上 |

灵敏度（执行后还原）：

1. 临时去掉“不同 decision”分支 → 第 4 条失败（期望 409，实际返回既有行）；
2. 临时移除服务的 latest-run `NOT EXISTS` → 第 7 条失败（旧 run 触发数据库
   guard，未按契约返回 404）；
3. 临时把迁移 INSERT guard 的 `passed` 条件删掉 → 第 8 条 `passed=true` 分支
   失败（绕过写入成功）；恢复后 14/14 全绿。

明确不做：不接 API / client / UI；不生成修订候选；不改正文、候选、正式版本、
Story Bible、Entity、WorkSetting、run、issue、task、chapter；不自动采纳 /
重试 / 写回；不修改已验收 migration。

### C1-D-D-D-Q-B：Continuity 问题处置 API 与严格 client

`GET .../continuity-review` 的 issue 只新增 `id` 与
`disposition(null | { decision, decidedAt })`；新增
`POST .../continuity-review/issues/:issueId/disposition`（body 仅
`{ runId, decision }`）。不加页面按钮、不生成修订候选、不改正文 / 候选 /
正式版本 / Story Bible / Entity / WorkSetting，不改 Q-A schema / 触发器 /
服务业务语义，无 migration。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-855 | GET issue id 与未处置投影 | 每条 issue 返回稳定 UUID `id`，未处置时 `disposition=null`；issue 字段集合与原字段不变；`no-store` | `apps/web/test/continuity-review-api.test.ts`（17） |
| AT-WF-856 | GET 已处置与一一对应 | 已处置 issue 返回恰好 `{ decision, decidedAt }`，未处置保持 `null`，同 run 内 id 唯一且与 disposition 一一对应 | 同上（18） |
| AT-WF-857 | GET 只投影最新 run | 旧 run 的 issue / disposition 不会出现在最新 run 的响应里，disposition 与 issue 同快照 | 同上（19） |
| AT-WF-858 | POST 首次处置 | `handled` / `ignored` 首次均为 201、响应恰好 5 字段、`no-store`、DB 恰一行且归属正确 | `apps/web/test/continuity-review-disposition-api.test.ts`（1–2） |
| AT-WF-859 | POST 幂等与冲突 | 同 decision 重试 200 `deduplicated=true`，`decidedAt` 不变、不增行；不同 decision 409 `CONTINUITY_ISSUE_DISPOSITION_CONFLICT` 且原决定不变 | 同上（3–4） |
| AT-WF-860 | POST 归属 404 矩阵 | 跨作者、错误 work / chapter / candidate / run / issue、旧 run 统一 404 `CONTINUITY_ISSUE_NOT_FOUND` 且零写入 | 同上（5–6） |
| AT-WF-861 | POST 请求校验与权限 | 未知字段 / 非 object / 非法 decision / 畸形 UUID（路径与 body）→ 400 `VALIDATION_FAILED` 零写入；未登录 401、管理员 403、缺 / 错 Origin 403 | 同上（7–8） |
| AT-WF-862 | POST 零副作用与脱敏 | 处置前后 task / run / issue / candidate / chapter / 版本与 audit / llm / context 完全不变；响应与错误体不含正文、原因、Provider、模型、租约 | 同上（9–10） |
| AT-WF-863 | 严格 client parser | issue `id` 必须 UUID 且同 run 唯一；`disposition` 为 null 或 exact `{ decision, decidedAt }`；未知字段 / 非法 decision / 畸形时间戳整份拒绝 | `apps/web/test/continuity-review-view.test.ts`、`apps/web/test/continuity-review-disposition-client.test.ts` |
| AT-WF-864 | `saveContinuityIssueDisposition` | 本地非法 UUID / decision 零请求；POST URL / body 恰好 `{ runId, decision }`、same-origin、no-store、signal；201 必须 `deduplicated=false`、200 必须 `true`；未知字段 / 畸形响应收敛 `INTERNAL_ERROR`；400 / 401 / 403 / 404 / 409 稳定；不写 storage / URL / 日志 | `apps/web/test/continuity-review-disposition-client.test.ts` |
| AT-WF-865 | 页面只读边界 | 现有页面不加按钮、不调用新 client、不做乐观更新；E2E fixture 仅同步新增只读字段，原断言不放松 | `apps/web/e2e/continuity-review-flow.spec.ts` |

灵敏度（执行后还原）：

1. 临时把 GET 的 disposition `LEFT JOIN` 改为恒不命中 → AT-WF-856 失败
   （已处置返回 `null`）；
2. 临时删除 client 的 200/201 `deduplicated` 一致性检查 → AT-WF-864 失败
   （201 + `deduplicated=true` 被当成成功）。

明确不做：页面按钮 / 编辑器 / 历史处置列表；撤销 / 改判；修订候选生成；
正文 / Story Bible / Entity / WorkSetting 写回；Coordinator / Runtime /
ToolWorkflow / Worker 改动；自动重试 / 采纳 / 处置；新 migration；推送远端。

本地复审通过（2026-11-25）：Codex 独立复跑 disposition route **10/10**、
strict client **11/11**、全仓 **2683**、空库 **26 / 36 / 42 / 122** 与
format / lint / typecheck / build 全通过。九段整跑首轮仅出现一次 Chromium
`newPage: Target crashed`，随后用同一生产构建在全新库重跑
`admin-flow + chapter-workbench` **70/70**，其余七段均 exit 0，286 条覆盖闭合。

### C1-D-D-D-Q-C：Continuity 问题处置 UI 与浏览器 E2E

只把 Q-B 的严格 client 接到现有 Continuity 只读卡：未处置 issue 显示
「标记已处理 / 忽略」两个按钮和一次性提示「首次决定不可撤销」；已处置 issue
只显示徽标（已处理 / 已忽略）与决定时间，**永不**再显示操作按钮。按钮只在
`run.status='succeeded' && passed=false` 且面板 `ready` 时出现；loading /
error / not_found / 后台失败保留旧结果 / 其它 run 状态一律不可操作。

不做撤销 / 改判 / 批量处置 / 修订候选 / 采纳 / 写回 / 自动重试；
不改 Q-A / Q-B 后端、route、client、DB / migration / Worker / Coordinator。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-866 | 未处置 issue 的两个操作 | `disposition=null` 时显示「标记已处理」「忽略」与不可撤销提示；两个按钮标签固定 | `apps/web/test/continuity-review-panel.test.ts` |
| AT-WF-867 | 已处置只读徽标 | handled / ignored 显示正确徽标与 `decidedAt`，`canDispose=false`；loading / error / not_found / 非成功或 passed=true 一律不显示操作 | 同上 |
| AT-WF-868 | 单 issue 在途隔离 | 一个 issue 在途只禁用该 issue 的两个按钮（`aria-busy=true`），其它 issue 仍可操作；同 tick 双击只发 1 次 POST | 同上；`apps/web/e2e/continuity-review-disposition-ui.spec.ts`（2） |
| AT-WF-869 | 本地身份门禁 | 候选镜像 id 与已加载候选不一致、面板非 ready、run 缺失 / 非成功 / passed=true、issue 不属于当前 run 或已处置时返回 `null`，页面零请求 | `apps/web/test/continuity-review-panel.test.ts` |
| AT-WF-870 | 真实 Worker handled 全链 | 真实候选 → 真实审阅 1 条 issue → 点击「标记已处理」→ 真实 POST 201 → DB disposition 恰一行 handled → 立即真实 GET 回显徽标与时间 → 两个按钮消失；issue / run / candidate / chapter / 正式版本 / 采纳入口不变 | `apps/web/e2e/continuity-review-real-flow.spec.ts`（1–2） |
| AT-WF-871 | ignored / 幂等 / 409 / 404 | ignored 201 后以 GET 为准且无乐观徽标；POST 200 `deduplicated=true` 接受；409 固定「该问题已做出不同处置，已重新读取」并重读；404 固定「审阅记录已变化，已重新读取」并重读，issue 消失时提示留在面板层 | `apps/web/e2e/continuity-review-disposition-ui.spec.ts`（1、3、4、5） |
| AT-WF-872 | 局部失败与重试 | 500 / 网络失败只显示本 issue 局部提示，原证据与两个按钮保留且可再次点击成功；响应正文不进页面 | 同上（6） |
| AT-WF-873 | 已处置无按钮 / 切换隔离 | 已有 disposition 只显示徽标与时间、零 POST；切换候选 abort 旧 POST，迟到成功与失败都静默且不污染新候选 | 同上（7、8） |
| AT-WF-874 | 移动端与安全边界 | 390×844 两个按钮完整可见、面板不横向撑破；成功处置不改变 URL / storage / 候选正文，POST 只带 `{ runId, decision }` | 同上（9、10） |

灵敏度（执行后还原）：

1. 让 `canDispose` 忽略 `disposition !== null` → AT-WF-867 失败（已处置仍可操作）；
2. 移除页面单 issue in-flight 早退门禁 → AT-WF-868 出现 2 次 POST，方向失败。

明确不做：撤销 / 改判 / 历史 decision；基于问题生成修订候选；自动采纳 /
自动处置 / 自动重试；正文、Story Bible、Entity、WorkSetting 写回；
后端 / DB / migration / Worker / Coordinator 改动；推送远端。

### C1-D-D-D-R-A：Continuity 修订 Agent 与内存修订草稿

只针对当前候选最新一次 `succeeded + passed=false` 审阅中的**单条未处置**
issue，生成一份**内存中的完整章节修订草稿 preview**；不是数据库
`chapter_candidates` 新行。修订由 `novel.continuity.revision@1.0.0` Agent
生成，服务端再校验完整替换、字数、与原文不同、`addressedIssueEvidence`
逐字匹配；全程零业务表写入，不接 API / client / UI / Worker / Coordinator /
Runtime / ToolWorkflow。

| 编号 | 用例 | 预期 | 自动化位置 |
| --- | --- | --- | --- |
| AT-WF-875 | 修订 Agent 合法契约 | 输入 / 输出顶层 exact-key；合法输出成功且只含 `revisedContent` / `addressedIssueEvidence` / `changeSummary` | `packages/workflow/test/novel-continuity-revision-agent.test.ts` |
| AT-WF-876 | 输入 exact-key 与类型门禁 | 顶层 / chapter / issue / contract / storyMemory 未知字段、数组代替 object、`null` 必填项、错误类型全部 `AGENT_INPUT_INVALID` 且 Provider 0 次 | 同上 |
| AT-WF-877 | 输入 evidence 与引用门禁 | `issue.evidence` 不是 draft 连续子串、`relatedFactIds` / `relatedNodeKeys` / `relatedChapterNos` 不命中本次 Story Memory 时拒绝，错误不回显正文或引文 | 同上 |
| AT-WF-878 | 输出语义门禁 | `<1200` 字符、`<1200` 非空白字符、`>200000` 字符、与原文相同、`addressedIssueEvidence` 不逐字相等、`changeSummary` 空 / 空白 / 超长统一 `AGENT_OUTPUT_INVALID`，错误不回显正文 / evidence / 摘要 | 同上 |
| AT-WF-879 | 确定性修订 Mock | 相同输入重复输出完全相同；`>=1200` 非空白字符且 `<=200000` 字符；`addressedIssueEvidence` 精确复制输入；复核固定且不含 prompt / provider / model / 数据库字段；不复制候选全文 / Story Memory / 请求 JSON / 上游 suggestion | 同上 |
| AT-WF-880 | Mock 身份隔离 | `novel.continuity.revision` 身份只走修订 Mock；既有 Composer / continuity review / 章节 Mock 行为不变，未知身份仍失败 | 同上 |
| AT-WF-881 | 只读 prepare 与单次调用 | 合法未处置 issue 生成 preview，Provider 恰 1 次；Agent 输入使用 source candidate、目标 issue、冻结合同与同一 `RepeatableRead` 快照 | `packages/workflow/test/novel-continuity-revision-service.test.ts` |
| AT-WF-882 | 返回结果边界 | `sourceWordCount` / `revisedWordCount` 由服务端 `countWords` 计算；七类 `sourceRevisions` 与 `memoryTruncated` 正确透传；不含 prompt / raw response / Key / Cookie / 租约 | 同上 |
| AT-WF-883 | 归属与最新 run 门禁 | 跨作者、错 Work / Chapter / candidate / run / issue、非最新 run、`failed` run、`passed=true` run 统一 404；畸形 UUID / `maxChapters` 为 `VALIDATION_FAILED` | 同上 |
| AT-WF-884 | 未处置门禁 | `handled` / `ignored` 已有 disposition 时稳定 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`；stale candidate / 非 candidate 状态 / 已关闭章节 404 | 同上 |
| AT-WF-885 | 零副作用 | 成功、Provider 失败、Agent 输入失败、输出失败后 run / issue / candidate / disposition / chapter / task / 正式版本 / Story Bible / Entity / WorkSetting / `llm_call_logs` / `task_contexts` / audit 逐字段不变；相同输入重复调用不建 task、不写日志 | 同上 |

### C1-D-D-D-R-B 修订候选持久化（真实 PostgreSQL）

| 编号 | 场景 | 期望 | 证据 |
| --- | --- | --- | --- |
| AT-WF-886 | 合法 preview 持久化 | `createNovelContinuityRevisionCandidate` 恰 1 行；`status='candidate'`，内容 / 字数 / evidence / summary / provider / model / 七类 refs / 两个 digest / `createdAt` 均由服务端生成且自洽；Provider 恰 1 次 | `packages/workflow/test/novel-continuity-revision-candidate-service.test.ts`（1） |
| AT-WF-887 | 同快照幂等 | 同 issue + 同 `source_snapshot_digest` 重试返回既有 candidate（`deduplicated=true`），Provider 0 次，原行 id / 时间 / 内容不变 | 同上（2） |
| AT-WF-888 | 并发同快照 | 两个并发调用最终只落 1 行，返回同一 candidate，一个首次写入、一个幂等读回 | 同上（3） |
| AT-WF-889 | 来源正文变化 | 生成期间 source candidate 正文变化 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，零写入 | 同上（4） |
| AT-WF-890 | Story Memory / refs 变化 | 生成期间 Story Bible `current_version` 或七类 source artifact 当前 revision 变化 → 409，零写入 | 同上（5） |
| AT-WF-891 | issue 处置变化 | 生成期间 issue 被 `handled` / `ignored` → 409，零写入 | 同上（6） |
| AT-WF-892 | 更新 run / 候选失效 / 章节关闭 | 生成期间出现更新 run、候选变为 `adopted`、章节 `finalized` → 409 或 404，零写入 | 同上（7） |
| AT-WF-893 | Provider / Agent 失败 | Provider 错误原样传播；输出过短 / 非法为 `AGENT_OUTPUT_INVALID`；均零写入 | 同上（8） |
| AT-WF-894 | 归属与参数门禁 | 跨作者、错 Work / Chapter / candidate / run / issue → 404 且 Provider 0 次；畸形 UUID / `maxChapters` → 400 `VALIDATION_FAILED` | 同上（9、10） |
| AT-WF-895 | 数据库兜底 | 直接 SQL 绕过：旧 run、已有 disposition、错误 Story Bible 版本、跨链 issue、非 `candidate` 状态、非法 content / digest / `source_revisions` 全部被 guard / CHECK / 复合外键拒绝，零行 | 同上（11） |
| AT-WF-896 | append-only | 直接 UPDATE / DELETE 修订候选被触发器拒绝 | 同上（12） |
| AT-WF-897 | 业务零副作用 | 成功 / 失败 / 幂等后原候选、章节、task、正式版本、Story Bible / Entity / WorkSetting、`task_contexts` / `llm_call_logs` / audit 计数与字段不变 | 同上（13） |
| AT-WF-898 | DTO 安全边界 | DTO 不含 prompt / raw response / Cookie / Key / 租约 / 原始 snapshot；正文不进入 URL、storage 或日志 | 同上（14） |
| AT-WF-899 | source_revisions 引用完整性（REV-01） | 直接 SQL：交换两个 artifactId、篡改一个 revisionNo、把 concept 槽位换成另一个真实 artifactId 全部被 INSERT guard 拒绝且零行；仅精确七类 `artifactId / revisionNo` 才允许写入 | 同上（15） |

灵敏度（执行后还原，三次均先失败后恢复 15/15）：

1. 移除写锁内 `source_snapshot_digest` 重验 → AT-WF-889 失败（调用反而成功）；
2. 移除幂等早退（先查既有候选）→ AT-WF-887 的 Provider 调用数由 0 变 1；
3. 移除 INSERT guard 的 Story Bible 版本七类引用逐项比对 → AT-WF-899 失败（伪造行被写入）。

明确不做：HTTP API / client / UI / 浏览器 E2E；写 `chapter_candidates` /
`chapter_versions` 或正式正文；自动采纳、Story Bible / Entity / WorkSetting
写回；自动处置 issue、自动重试 Provider；Worker / Coordinator / Runtime /
ToolWorkflow / 队列；修订 diff / 历史 / 撤销 / 改判；推送远端。


灵敏度（执行后还原，两轮均先失败后恢复 26/26）：

1. 移除 disposition=null / issue-open 门禁 → AT-WF-884 失败；
2. 移除输出 `addressedIssueEvidence` 逐字校验 → AT-WF-878 失败。

明确不做：持久化修订候选 / 新 `chapter_candidates` 行；HTTP API / client /
UI / 浏览器 E2E；自动标记 handled / ignored；自动采纳、正式版本 / Story
Bible / Entity / WorkSetting 写回；Coordinator / Runtime / ToolWorkflow /
Worker / 队列；自动重试、批量问题或自由重写循环；推送远端。

### C1-D-D-D-R-C 修订候选 API 与 client（真实 PostgreSQL + 无浏览器）

| 编号 | 场景 | 期望 | 证据 |
| --- | --- | --- | --- |
| AT-WF-901 | POST 首次创建 | 作者会话下 `POST .../revision-candidate` body 恰 `{ runId }` 返回 201、`Cache-Control: no-store`、响应恰 20 字段、`deduplicated=false`、provider / model 来自服务端、DB 恰 1 行 | `apps/web/test/continuity-review-revision-candidate-api.test.ts`（1） |
| AT-WF-902 | POST 同快照幂等 | 同 issue + 同来源快照重试返回 200 `deduplicated=true`，candidateId / createdAt / content 不变，DB 仍 1 行 | 同上（2） |
| AT-WF-903 | GET 最新候选 | `GET .../revision-candidate` 返回该 issue 最新一行（`created_at DESC, id DESC`）、20 字段、`no-store`、`deduplicated=false` | 同上（3） |
| AT-WF-904 | 统一 404 | 无候选、跨作者、错 Work / Chapter / candidate / issue、同 run 同 chapter 的另一条 issue 均 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` | 同上（4） |
| AT-WF-905 | 请求体门禁 | 未知字段（authorId / provider / model / prompt / requestId / content）、数组 / null / 畸形 JSON、缺失或畸形 `runId`、畸形路径 UUID → 400 `VALIDATION_FAILED` 且零写入 | 同上（5） |
| AT-WF-906 | 会话与 Origin | 未登录 401、管理员 403、缺 / 错 Origin 403 `INVALID_ORIGIN`、可信 Origin 放行；均零写入 | 同上（6） |
| AT-WF-907 | issue 已处置 | issue 已有 handled / ignored → 409 `CONTINUITY_REVISION_ISSUE_NOT_OPEN`，零写入 | 同上（7） |
| AT-WF-908 | 生成期间来源变化 | 本地 OpenAI 兼容服务在 Provider 调用期间真实改 source candidate 正文 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，零写入 | 同上（8） |
| AT-WF-909 | Provider 配置 / 输出失败 | 缺配置 → 502 `MODEL_NOT_CONFIGURED` 且不回显环境变量名；输出非法 → 500 `INTERNAL_ERROR`；均零写入 | 同上（9） |
| AT-WF-910 | 响应 / 请求安全边界 | 请求体只有 `runId`；响应不含 source 候选 marker / authorId / prompt / Key / Cookie / 租约 | 同上（10） |
| AT-WF-911 | GET 零副作用 | GET 在坏 Provider 配置下仍 200（不读配置），修订候选行数不变 | 同上（11） |
| AT-WF-912 | 处置后仍可读 | 创建候选后 issue 被处置，GET 仍返回原 candidateId 且 `deduplicated=false` | 同上（12） |
| AT-WF-913 | 严格 client 解析 | 20 字段 / 七类 sourceRevisions / UUID / digest / 时间 / status / 边界长度严格校验；未知 / 缺失 / Symbol 键一律拒绝 | `apps/web/test/continuity-review-revision-candidate-client.test.ts` |
| AT-WF-914 | client 零请求与形状 | 本地非法 UUID 零请求；POST URL 无 query、body 恰 `{ runId }`、same-origin、no-store；GET dedup 必须 false；POST 200/201 dedup 一致；signal 透传 | 同上 |
| AT-WF-915 | client 稳定错误码与无副作用 | 400/401/403/404/409 原样保留（含 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`）；畸形响应收敛 `INTERNAL_ERROR` 不回显正文；不写 URL / localStorage / sessionStorage / 日志 | 同上 |

灵敏度（执行后还原，两轮均先失败后恢复）：

1. 移除 GET 修订候选查询的 `source_issue_id / source_candidate_id` 归属过滤
   → AT-WF-904 的“同 run 另一条 issue 不得串读”用例失败（返回 200）；
2. 移除 client POST 的 200/201 dedup 一致性校验 → AT-WF-914 失败。

明确不做：UI / React / 浏览器 E2E；Worker / Coordinator / Runtime /
ToolWorkflow；修改 R-B migration / guard / service 或 Q-A / Q-B / Q-C；
写 `chapter_candidates` / `chapter_versions` / 正式正文；Story Bible / Entity /
WorkSetting 写回；自动采纳、自动处置、自动重试；推送远端。

### C1-D-D-D-R-D 修订候选 UI 与浏览器 E2E（复用 R-C client）

| 编号 | 场景 | 期望 | 证据 |
| --- | --- | --- | --- |
| AT-WF-916 | 唯一生成入口 | continuity 面板 `ready`、run `succeeded + passed=false`、issue 未处置、且该 issue 候选 GET 明确 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 时才显示「生成修订候选」；GET 无 query / body，不会自动 POST | `apps/web/e2e/continuity-review-revision-candidate-ui.spec.ts`（1） |
| AT-WF-917 | 不显示入口 | 已处置（handled / ignored）、候选 GET 4xx / 5xx、已存在候选、run 未成功或已通过、面板非 ready 都不显示生成入口；读取 500 只显示局部错误 + 「重新读取」，且不回显响应正文 | 同上（5） |
| AT-WF-918 | POST 201 与只读展示 | 点击恰好一次 `POST .../revision-candidate`，body 恰 `{ runId }`、无 query；以真实 20 字段响应展示字数 / 生成时间 / 修改摘要 / 处理证据 / 正文 / 七类来源锁定；不自动采纳、处置或替换正文 | 同上（2） |
| AT-WF-919 | POST 200 幂等 | `deduplicated=true` 的 200 与 201 一致地替换当前 issue 候选，不重复 POST、不伪造本地候选 | 同上（3） |
| AT-WF-920 | 同 tick 双击 | 双击只发 1 次 POST；在途按钮 disabled、`aria-busy=true`、固定「正在生成…」；响应后只保留 1 次请求 | 同上（4） |
| AT-WF-921 | 409 问题已处置 | 固定提示「该问题已处置，已重新读取连续性审阅。」；触发 continuity 重读，服务端 disposition 接管，生成入口消失；不回显响应正文 | 同上（6） |
| AT-WF-922 | 409 来源已变化 | 固定提示「来源已变化，请重新读取该问题后再试。」；保留 issue 与生成入口，不自动重读，可单独重新读取候选 | 同上（7） |
| AT-WF-923 | 404 / 502 / 5xx / 网络隔离 | 404 记录变化 → 固定提示并重读；502 `MODEL_NOT_CONFIGURED` → 固定模型未配置提示且不显示成功候选；5xx / 网络 → 局部可重试；均只影响当前 issue | 同上（8） |
| AT-WF-924 | 切换候选与迟到隔离 | 切换候选 / 重新读取 / 卸载会 abort 在途 GET / POST 并自增 epoch；旧候选的迟到成功或失败完全静默，不污染新候选的候选卡、错误或按钮 | 同上（9） |
| AT-WF-925 | 已处置只读与移动端 | 已处置 issue 有候选时仍只读展示，无生成 / 处置按钮；390×844 面板与候选正文不横向溢出；URL、localStorage、sessionStorage、候选正文不变，不出现 prompt / token / provider / model | 同上（10） |
| AT-WF-926 | helper 门禁与读取态 | 只有明确的候选不存在码记为 `missing`；5xx / 401 / 403 / 网络 / 其它 404 均为 `error`；五个门禁条件同时成立才允许生成 | `apps/web/test/continuity-revision-candidate-view.test.ts`（1-7） |
| AT-WF-927 | helper 按钮与失败映射 | 在途文案 / disabled / busy；409 问题已处置 / 来源变化、404、502、5xx、401、403 映射到各自固定文案与是否重读，且文案不含响应正文 | 同上（8-14） |
| AT-WF-928 | helper 展示模型 | 只输出摘要 / 证据 / 正文 / 字数 / 时间 / 七类来源锁定；来源不足七类用保守摘要；不泄露 provider / model / digest / id | 同上（15-17） |
| AT-WF-929 | 隐藏时 preview、恢复补读一次 | 页面隐藏期间 preview continuity 成功也不发候选 GET；恢复 visible 并同 tick 派发 focus 只补读 1 次，随后显示生成入口；已有 missing / present / loading 或存在在途请求时不重复读取，也不轮询 | `apps/web/e2e/continuity-review-revision-candidate-ui.spec.ts`（11） |

灵敏度（执行后还原，三轮均先失败后恢复）：

1. 把生成门禁的 `readState === 'missing'` 放宽为「非 present」→ AT-WF-926
   门禁用例与 AT-WF-917 的 500 场景失败（读取失败也显示生成入口）；
2. 移除提交前的 in-flight ref 前置检查（只依赖 React state）→ AT-WF-920
   同 tick 双击发出 2 次 POST；
3. 删除候选加载 effect 的 `visibilitychange` / `focus` 监听 → AT-WF-929
   恢复可见后候选 GET 仍为 0，生成入口不出现。

明确不做：自动生成 / 自动重试 / 自动处置 / 自动采纳 / 正文替换 / 写回；
修改 R-C route / service / DTO parser 或 Q-A / Q-B / Q-C；修改
`chapter_candidates` / `chapter_versions`、Story Bible / Entity / WorkSetting、
Worker / Coordinator / Runtime / ToolWorkflow；新增 migration；推送远端。

### C1-D-D-D-R-E-A 修订候选提交为正式章节版本（真实 PostgreSQL）

| 编号 | 场景 | 期望 | 证据 |
| --- | --- | --- | --- |
| AT-WF-930 | 合法提交生成新正式版本 | 章节 `planned → in_review`；新行 `versionNo=1`、`parentVersionId=NULL`、`source='revision'`、同时写 `source_candidate_id` 与 `source_revision_candidate_id`；`content` / `wordCount` 与保存候选**逐字节**一致 | `packages/workflow/test/novel-continuity-revision-commit-service.test.ts`（1） |
| AT-WF-931 | 来源候选只迁移一次 | 来源 `chapter_candidates` 行恰好 `candidate → adopted` 一次；修订候选保持 `candidate` 与原文不变 | 同上（2） |
| AT-WF-932 | 章节状态与审计 | 章节 `in_review`；审计恰一条 `chapter.revision_candidate_committed`，detail 只含 7 个白名单字段，不含正文 marker | 同上（3） |
| AT-WF-933 | 同修订候选幂等 | 重放返回同 `versionId / versionNo / wordCount`、`deduplicated=true`；版本数仍 1、审计不增加 | 同上（4） |
| AT-WF-934 | 章节后来 finalized | 重放仍幂等返回既有版本，`chapterStatus='finalized'`，不新建版本 | 同上（5） |
| AT-WF-935 | 统一 404 | 修订候选不存在、跨作者、错 Work、错 Chapter、错链、跨链均 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`，零写入 | 同上（6） |
| AT-WF-936 | 章节 finalized / abandoned | 首次提交 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`；版本 / 候选 / 章节 / 审计 / task 全部不变 | 同上（7） |
| AT-WF-937 | 来源候选已被普通采纳 | 409 `CONTINUITY_REVISION_SOURCE_CHANGED`；版本数仍 1（既有 ai 版本）、来源候选 adopted、章节状态与审计不变 | 同上（8） |
| AT-WF-938 | 两个修订候选共用来源 | 第一个成功，第二个 409 `CONTINUITY_REVISION_SOURCE_CHANGED`；只生成 1 个版本 / 1 条审计，两个修订候选均保持 candidate | 同上（9） |
| AT-WF-939 | 并发同修订候选 | 串行化后只生成 1 个版本与 1 条审计；成功结果指向同一 `versionId`，失败侧只允许稳定冲突码 | 同上（10） |
| AT-WF-940 | 并发同章节不同来源 | 版本号恰为 1 / 2，`parentVersionId` 连续，两条修订候选各自唯一；两个来源候选都 adopted，审计 2 条 | 同上（11） |
| AT-WF-941 | 数据库来源组合兜底 | `ai` 缺来源、`revision` 缺任一来源、`human` 带任一来源、未知 source 均被 CHECK 拒绝，零写入 | 同上（12） |
| AT-WF-942 | 复合外键错链 | 本 Work / Chapter 行引用另一 Work（或另一 Chapter）的修订候选 → 外键拒绝，零写入 | 同上（13） |
| AT-WF-943 | append-only 不变 | `chapter_versions` 的 UPDATE（版本号 / 正文）与 DELETE 仍被触发器拒绝 | 同上（14） |
| AT-WF-944 | 既有 AI / human 路径回归 | `adoptChapterCandidate` 仍写 `source='ai'` + 来源候选、修订列 NULL；`saveHumanChapterVersion` 仍写 `source='human'`、两列来源 NULL、正文逐字一致 | 同上（15） |
| AT-WF-945 | 审计失败整体回滚 | 临时触发器阻断审计 → 提交失败；版本 0、来源候选仍 candidate、章节仍 planned、修订候选不变、审计 0；移除阻断后同一提交成功 | 同上（16） |

灵敏度（执行后还原，两轮均先失败后恢复 16/16）：

1. 移除来源候选 `status='candidate'` 门禁 → AT-WF-937 / AT-WF-938 失败
   （已 adopted 的来源仍被继续提交，落到版本唯一冲突）；
2. 移除同修订候选的幂等早返回 → AT-WF-933 失败（重放被当成新提交）。

明确不做：重新检查 issue disposition（handled / ignored 后已保存候选仍可提交）；
修改 R-A / R-B / R-C / R-D、Q-A / Q-B / Q-C、既有 adopt / human / finalize；
HTTP API / client / UI / 浏览器 E2E；Worker / Coordinator / Runtime /
ToolWorkflow；Story Bible / Entity / WorkSetting 写回；自动采纳；
summary / facts / task；推送远端。

### C1-D-D-D-R-E-B 修订候选提交 API 与严格 client（真实 PostgreSQL + 无浏览器）

| 编号 | 场景 | 期望 | 证据 |
| --- | --- | --- | --- |
| AT-WF-946 | POST 首次提交 | 作者会话下 `POST .../revision-candidate/commit` body 恰 `{ runId, revisionCandidateId }` 返回 201、`Cache-Control: no-store`、顶层只有 `version`、版本恰 7 字段、`deduplicated=false`；DB 新增 `source='revision'` 版本且正文逐字复制、来源候选 adopted、审计 1 条 | `apps/web/test/continuity-review-revision-commit-api.test.ts`（1） |
| AT-WF-947 | 同修订候选重放 | 第二次提交返回 200 `deduplicated=true`、同 `versionId`；版本数仍 1、审计不增加 | 同上（2） |
| AT-WF-948 | 请求体精确白名单 | 缺 `runId` / 缺 `revisionCandidateId`；含 provider / model / authorId / content / prompt / requestId / workId → 400 `VALIDATION_FAILED` 且零写入 | 同上（3） |
| AT-WF-949 | 畸形输入 | 非 object / 数组 / null / 畸形 JSON、畸形路径 UUID、畸形 body UUID / 类型错误 → 400 `VALIDATION_FAILED` 零写入 | 同上（4） |
| AT-WF-950 | 会话与 Origin | 未登录 401、管理员 403、缺 / 错 Origin 403 `INVALID_ORIGIN`、跨作者 404，均零写入 | 同上（5） |
| AT-WF-951 | 原子归属统一 404 | 修订候选 / run / issue / 路径 source candidate 任一错链、同章节另一 issue 的候选、错 Chapter / Work 均 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` 且零写入 | 同上（6） |
| AT-WF-952 | 处置不阻断提交 | 修订候选生成后 issue 被标为 handled 或 ignored，仍返回 201 并生成版本 | 同上（7） |
| AT-WF-953 | 来源候选已采纳 | 来源候选先被普通采纳 → 409 `CONTINUITY_REVISION_SOURCE_CHANGED`，版本 / 审计不变 | 同上（8） |
| AT-WF-954 | 章节状态 | finalized / abandoned → 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION`，零写入 | 同上（9） |
| AT-WF-955 | 审计失败回滚 | 临时阻断审计 → 500 `INTERNAL_ERROR`，版本 / 审计 / 候选 / 章节状态不变；移除阻断后同一请求 201 | 同上（10） |
| AT-WF-956 | 响应安全边界 | 提交含 marker 的修订正文后，响应不含 marker、`content`、`provider`、`model`、`prompt`、digest；DB 版本正文逐字一致 | 同上（11） |
| AT-WF-957 | 既有入口回归 | 提交后 R-C GET 仍返回原修订候选（`deduplicated=false`）；普通 chapter adopt route 仍 201 写 `source='ai'` | 同上（12） |
| AT-WF-958 | service 期望归属全匹配 | 传入 expected source candidate / run / issue 且全部匹配时正常提交并生成 1 个版本 | `packages/workflow/test/novel-continuity-revision-commit-service.test.ts`（17） |
| AT-WF-959 | service 期望归属错链 | expected source candidate / run / issue 任一不符 → 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND`；畸形 expected UUID → 400 `VALIDATION_FAILED`；均零写入 | 同上（18） |
| AT-WF-960 | client 严格解析与 201/200 | 顶层只有 `version`、版本恰 7 字段；201 / 200 合法；未知 / 缺失 / Symbol / 错误 UUID / 非正安全整数 / 空 status / 非 boolean dedup 一律拒绝 | `apps/web/test/continuity-review-revision-commit-client.test.ts`（解析 2 条 + 1） |
| AT-WF-961 | client 形状与零请求 | URL 精确且无 query、body 恰 `{ runId, revisionCandidateId }`、same-origin、no-store、header、signal；六个 UUID 任一非法 → 本地 400 且零请求 | 同上（2、3、8） |
| AT-WF-962 | client dedup 与稳定码 | 201 必须 false / 200 必须 true；400 / 401 / 403 / 404 / 409（含 source changed / chapter state / version conflict / concurrent / invalid origin）原样保留 | 同上（4、5） |
| AT-WF-963 | client 畸形与无副作用 | 未知 / 缺失 / Symbol / 畸形成功响应 → `INTERNAL_ERROR` 且不回显正文；不写 URL / localStorage / sessionStorage / 日志 | 同上（6、7） |
| AT-WF-964 | versionSourceLabel | `revision → 修订`、`human → 人工`、`ai` / 其它 → `AI` | 同上（标签 1） |

灵敏度（执行后还原，两轮均先失败后恢复）：

1. 去掉 commit service 锁内 expected `source_issue_id` 匹配 → AT-WF-951 的
   issue 错链用例失败（返回 201）；
2. 去掉 client 200/201 dedup 一致性 → AT-WF-962 失败。

明确不做：UI / React / 浏览器 E2E；Worker / Coordinator / Runtime /
ToolWorkflow；修改 R-A / R-B / R-C / R-D、R-E-A schema / migration / 幂等语义、
Q-A / Q-B / Q-C、既有 adopt / human / finalize；Story Bible / Entity /
WorkSetting 写回；自动提交 / 采纳 / 处置；新 migration；推送远端。

## C1-D-D-D-R-E-C：修订候选「提交为正式版本」UI 与浏览器 E2E（2026-11-28）

### 入口与作者确认

- **AT-WF-965** 修订候选 GET 为 `present`、source chapter candidate
  `status='candidate'`、chapter 为 planned / outlined / drafting / in_review、
  候选 `sourceRunId` 等于当前 run、`sourceCandidateId` 等于当前候选时，
  revision candidate 卡显示唯一「提交为正式版本」入口；缺任一条件（含
  adopted、finalized、abandoned、run / id 不一致、非 present）都不显示。
- **AT-WF-966** issue 已 handled / ignored **不阻断**提交入口；提交成功后
  disposition 保持不变，不新增任何处置 POST。
- **AT-WF-967** 点击入口只打开确认弹窗，不发请求；弹窗固定说明新增仅追加
  正式版本、来源候选进入已采纳、不自动处理 Continuity 问题、不修改 Story
  Bible / Entity / WorkSetting；取消 / 关闭后零 POST，入口保留。
- **AT-WF-968** 确认后只调用 R-E-B `commitContinuityRevisionCandidate`，
  请求路径四个 id 与 body 恰为 `{ runId, revisionCandidateId }`，不携带
  正文、prompt、provider、model 或 digest。

### 成功与失败

- **AT-WF-969** 201 首次与 200 dedup 都按服务端结果成功：提示分别为
  「已提交为正式版本 N」与「正式版本 N 已存在」，均附带「问题仍需作者单独
  处理」；不乐观伪造版本号。
- **AT-WF-970** 成功后真实 GET 刷新 source candidate（`已采纳`）、章节正式
  版本列表（新版本来源 `修订`、默认选中最新）与章节状态（`待定稿`），
  修订候选卡保留只读且入口隐藏。
- **AT-WF-971** 404 `CONTINUITY_REVISION_CANDIDATE_NOT_FOUND` / 409
  `CONTINUITY_REVISION_SOURCE_CHANGED` 显示固定提示，并重读当前修订候选、
  章节、版本与来源候选；不显示成功提示。
- **AT-WF-972** 409 `CHAPTER_STATE_INVALID_FOR_ADOPTION` 显示固定提示并重读
  章节；409 `CHAPTER_VERSION_CONFLICT` / `CONCURRENT_MODIFICATION` 显示固定
  提示并重读正式版本。
- **AT-WF-973** 403 显示固定权限提示；502 / 5xx / 网络错误只做局部可重试
  提示，保留确认前内容；401 走会话处理；所有失败文案不回显响应正文。
- **AT-WF-974** 同 issue 同 tick 双击确认只发 1 次 POST；在途只锁当前
  issue，入口按钮 `disabled + aria-busy`，弹窗确认显示「处理中…」。
- **AT-WF-975** 切换 source candidate、重新读取 continuity、提交成功刷新与
  卸载都会 abort 在途提交并递增独立 epoch；迟到成功 / 失败静默，不污染新
  候选、不出现成功提示或版本刷新。

### 浏览器与安全

- **AT-WF-976** 浏览器 E2E 覆盖真实生产构建的章节页：上述入口 / 确认 /
  201 / 200 / 双击 / 409 / 404 / 502 / 5xx / 网络 / 切换迟到 / 已处置
  仍可提交 / 390×844。
- **AT-WF-977** 正文、证据、提示全部纯文本；不写 URL / localStorage /
  sessionStorage / 日志；390×844 面板与版本正文不横向溢出。

> 只修改 `apps/web`；不接 Worker / Coordinator / Runtime / ToolWorkflow，
> 不改 R-E-A commit service、R-E-B API / client / schema / migration、
> Q-A / Q-B / Q-C、既有 adopt / human / finalize、Story Bible / Entity /
> WorkSetting 或连续性问题自动处置；无 migration；不推送远端。
