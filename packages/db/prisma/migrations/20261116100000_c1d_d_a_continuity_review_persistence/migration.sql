-- C1-D-D-A：Continuity 审阅运行与问题持久化表结构。
--
-- 设计要点（改动前请先读）：
--
-- 1. **同输入幂等**：`UNIQUE(candidate_id, input_digest)`；同一候选、同一输入摘要
--    只允许一条 run，失败重试复用同一行，不产生重复记录。
--
-- 2. **归属用复合外键钉死**：
--    - run：(chapter_id, work_id) → chapters(id, work_id)，
--           (candidate_id, chapter_id, work_id) → chapter_candidates(id, chapter_id, work_id)；
--    - run：(story_bible_id, work_id) → story_bibles(id, work_id)，
--           (story_bible_id, story_bible_version_no) → story_bible_versions(story_bible_id, version_no)；
--    - issue：(run_id, candidate_id, chapter_id, work_id) →
--           novel_continuity_review_runs(id, candidate_id, chapter_id, work_id)。
--    story_bibles(id, work_id) 的复合唯一键由本迁移补充（只新增唯一索引，不放宽既有约束），
--    加上 INSERT guard 校验 `story_bibles.author_id = works.author_id`，保证 Story Bible
--    版本与 Work / author 同源。
--
-- 3. **run 只允许受控更新**：
--    - 归属 / Story Bible 引用 / source_revisions 与摘要 / input_digest / Agent 身份 /
--      created_at 不可变；
--    - 状态只允许 running → succeeded / failed、failed → running；
--    - succeeded 是终态：不可再改；DELETE 一律拒绝；
--    - passed / issue_count / memory_truncated / error_code / finished_at 只在成功落库
--      或失败落库 / 重试开始时变化；started_at 只在重试开始时刷新；
--    - provider / model 只在 running 期间或重试开始时更新。
--
-- 3a. **C1-D-D-C-A 生命周期**：
--    - running 必须同时有 locked_by / lease_until / heartbeat_at，且
--      lease_until > heartbeat_at >= started_at；
--    - succeeded / failed 必须清空三个租约字段；
--    - running 期间只能续租（不缩短、未过期）与更新 provider / model，
--      不能更换 locked_by 或 attempt 身份；
--    - failed → running 时 attempt_no 精确 +1、attempt_token 轮换。
--
-- 4. **结论一致性由数据库兜底**：
--    - succeeded ⇔ passed IS NOT NULL、finished_at IS NOT NULL、error_code IS NULL；
--    - passed=true ⇔ issue_count = 0；passed=false ⇔ issue_count 1..20；
--    - running / failed ⇒ passed IS NULL 且 issue_count = 0；
--    - running 必须没有 finished_at / error_code；failed 必须有 error_code 与 finished_at。
--
-- 5. **issues 只能挂在已成功且 passed=false 的 run 上**，`(run_id, ordinal)` 唯一且
--    ordinal 从 0 连续；severity / category / 长度 / 数组上限由 CHECK 兜底，
--    数组内重复由 INSERT guard 拒绝。issues 是 append-only：UPDATE / DELETE 一律拒绝。
--    两张表都不含正文全文、prompt、模型原始响应或租约列。
--
-- 6. 测试清理沿用受控 `ALTER TABLE ... DISABLE TRIGGER USER` 策略。

-- ---------------------------------------------------------------------------
-- 复合唯一键：让 run 的 Story Bible 外键能同时锁定 work
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "story_bibles_id_work_id_key"
    ON "story_bibles"("id", "work_id");

-- ---------------------------------------------------------------------------
-- novel_continuity_review_runs：一次候选 Continuity 审阅运行
-- ---------------------------------------------------------------------------
CREATE TABLE "novel_continuity_review_runs" (
    "id" UUID NOT NULL,
    "work_id" UUID NOT NULL,
    "chapter_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "story_bible_id" UUID NOT NULL,
    "story_bible_version_no" INTEGER NOT NULL,
    -- 只保存本次审阅的七类 {artifactType, artifactId, revisionNo} 安全快照
    "source_revisions" JSONB NOT NULL,
    "source_revisions_digest" CHAR(64) NOT NULL,
    "input_digest" CHAR(64) NOT NULL,
    -- 固定白名单 novel.continuity / 1.0.0
    "agent_name" TEXT NOT NULL,
    "agent_version" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    -- running | succeeded | failed
    "status" TEXT NOT NULL,
    -- 成功结论：true = 没有问题，false = 有 1..20 个问题；未终结时为 NULL
    "passed" BOOLEAN,
    "issue_count" INTEGER NOT NULL DEFAULT 0,
    -- 本次输入是否发生 Story Memory 截断
    "memory_truncated" BOOLEAN NOT NULL DEFAULT false,
    "error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    -- 本次尝试开始时间（失败重试时刷新）
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "finished_at" TIMESTAMPTZ(3),
    -- 第几次尝试（从 1 起，失败重试时精确 +1）
    "attempt_no" INTEGER NOT NULL DEFAULT 1,
    -- 本次 attempt 身份；失败重试必须轮换成不同 UUID
    "attempt_token" UUID NOT NULL DEFAULT gen_random_uuid(),
    -- running 期间的租约字段；succeeded / failed 必须清空
    "locked_by" TEXT,
    "lease_until" TIMESTAMPTZ(3),
    "heartbeat_at" TIMESTAMPTZ(3),

    CONSTRAINT "novel_continuity_review_runs_pkey" PRIMARY KEY ("id")
);

-- 同候选 + 同输入摘要幂等；失败重试复用同一行
CREATE UNIQUE INDEX "novel_continuity_review_runs_candidate_input_key"
    ON "novel_continuity_review_runs"("candidate_id", "input_digest");

-- 复合归属键：让 issue 的外键能同时锁定 candidate / chapter / work
CREATE UNIQUE INDEX "novel_continuity_review_runs_identity_key"
    ON "novel_continuity_review_runs"("id", "candidate_id", "chapter_id", "work_id");

CREATE INDEX "novel_continuity_review_runs_chapter_id_created_at_idx"
    ON "novel_continuity_review_runs"("chapter_id", "created_at");

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_work_id_fkey"
    FOREIGN KEY ("work_id") REFERENCES "works"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_chapter_work_fkey"
    FOREIGN KEY ("chapter_id", "work_id")
    REFERENCES "chapters"("id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_candidate_fkey"
    FOREIGN KEY ("candidate_id", "chapter_id", "work_id")
    REFERENCES "chapter_candidates"("id", "chapter_id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_story_bible_work_fkey"
    FOREIGN KEY ("story_bible_id", "work_id")
    REFERENCES "story_bibles"("id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_story_bible_version_fkey"
    FOREIGN KEY ("story_bible_id", "story_bible_version_no")
    REFERENCES "story_bible_versions"("story_bible_id", "version_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_status_check"
    CHECK ("status" IN ('running', 'succeeded', 'failed'));

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_issue_count_check"
    CHECK ("issue_count" BETWEEN 0 AND 20);

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_agent_identity_check"
    CHECK ("agent_name" = 'novel.continuity' AND "agent_version" = '1.0.0');

ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_source_revisions_shape_check"
    CHECK (
        jsonb_typeof("source_revisions") = 'array'
        AND jsonb_array_length("source_revisions") BETWEEN 0 AND 7
    );

-- 两个摘要都必须是 64 位小写 hex
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_digest_check"
    CHECK ("source_revisions_digest" ~ '^[0-9a-f]{64}$' AND "input_digest" ~ '^[0-9a-f]{64}$');

-- 状态、结论、计数与时间戳必须自洽
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_outcome_check"
    CHECK (
        (
            "status" = 'running'
            AND "passed" IS NULL
            AND "issue_count" = 0
            AND "finished_at" IS NULL
            AND "error_code" IS NULL
        )
        OR (
            "status" = 'succeeded'
            AND "passed" IS NOT NULL
            AND "finished_at" IS NOT NULL
            AND "error_code" IS NULL
            AND (
                ("passed" AND "issue_count" = 0)
                OR (NOT "passed" AND "issue_count" BETWEEN 1 AND 20)
            )
        )
        OR (
            "status" = 'failed'
            AND "passed" IS NULL
            AND "issue_count" = 0
            AND "finished_at" IS NOT NULL
            AND "error_code" IS NOT NULL
        )
    );

-- C1-D-D-C-A：attempt 计数从 1 起
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_attempt_no_check"
    CHECK ("attempt_no" >= 1);

-- locked_by 只有 NULL 或 btrim 后非空两种形态
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_locked_by_check"
    CHECK ("locked_by" IS NULL OR btrim("locked_by") <> '');

-- 租约字段与状态绑定：running 三件套齐全
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_lock_presence_check"
    CHECK (
        "status" <> 'running'
        OR (
            "locked_by" IS NOT NULL
            AND "lease_until" IS NOT NULL
            AND "heartbeat_at" IS NOT NULL
        )
    );

-- 租约字段与状态绑定：终结态必须全部清空
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_lock_absent_check"
    CHECK (
        "status" = 'running'
        OR (
            "locked_by" IS NULL
            AND "lease_until" IS NULL
            AND "heartbeat_at" IS NULL
        )
    );

-- running 的 lease 必须晚于 heartbeat，且二者不早于本次 started_at
ALTER TABLE "novel_continuity_review_runs"
    ADD CONSTRAINT "novel_continuity_review_runs_lease_order_check"
    CHECK (
        "status" <> 'running'
        OR (
            "lease_until" > "heartbeat_at"
            AND "lease_until" >= "started_at"
            AND "heartbeat_at" >= "started_at"
        )
    );

-- ---------------------------------------------------------------------------
-- novel_continuity_review_issues：结构化 Continuity 问题（append-only）
-- ---------------------------------------------------------------------------
CREATE TABLE "novel_continuity_review_issues" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "work_id" UUID NOT NULL,
    "chapter_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    -- 0 起算，从 0 连续
    "ordinal" INTEGER NOT NULL,
    -- high | medium | low
    "severity" TEXT NOT NULL,
    -- realm | power | resource | item | knowledge | timeline | foreshadow
    "category" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "suggestion" TEXT NOT NULL,
    "related_fact_ids" UUID[] NOT NULL DEFAULT '{}',
    "related_node_keys" TEXT[] NOT NULL DEFAULT '{}',
    "related_chapter_nos" INTEGER[] NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "novel_continuity_review_issues_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "novel_continuity_review_issues_run_id_ordinal_key"
    ON "novel_continuity_review_issues"("run_id", "ordinal");

CREATE INDEX "novel_continuity_review_issues_candidate_id_ordinal_idx"
    ON "novel_continuity_review_issues"("candidate_id", "ordinal");

-- 复合 run 外键：issue 的 candidate / chapter / work 必须与 run 完全一致
ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_run_fkey"
    FOREIGN KEY ("run_id", "candidate_id", "chapter_id", "work_id")
    REFERENCES "novel_continuity_review_runs"("id", "candidate_id", "chapter_id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_ordinal_check"
    CHECK ("ordinal" BETWEEN 0 AND 19);

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_severity_check"
    CHECK ("severity" IN ('high', 'medium', 'low'));

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_category_check"
    CHECK ("category" IN (
        'realm',
        'power',
        'resource',
        'item',
        'knowledge',
        'timeline',
        'foreshadow'
    ));

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_evidence_check"
    CHECK (char_length("evidence") BETWEEN 1 AND 300 AND btrim("evidence") <> '');

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_explanation_check"
    CHECK (char_length("explanation") BETWEEN 1 AND 500 AND btrim("explanation") <> '');

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_suggestion_check"
    CHECK (char_length("suggestion") BETWEEN 1 AND 500 AND btrim("suggestion") <> '');

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_related_fact_ids_check"
    CHECK (cardinality("related_fact_ids") BETWEEN 0 AND 20);

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_related_node_keys_check"
    CHECK (cardinality("related_node_keys") BETWEEN 0 AND 20);

ALTER TABLE "novel_continuity_review_issues"
    ADD CONSTRAINT "novel_continuity_review_issues_related_chapter_nos_check"
    CHECK (cardinality("related_chapter_nos") BETWEEN 0 AND 20);

-- ---------------------------------------------------------------------------
-- runs：INSERT 校验 source_revisions 形状与 Story Bible / author 同源
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_review_runs_insert_guard"() RETURNS trigger AS $$
DECLARE
  rev JSONB;
  seen TEXT[] := ARRAY[]::TEXT[];
BEGIN
  -- C1-D-D-C-A-REV-01：新 run 必须从第 1 次尝试开始；
  -- 默认值是便利，不是约束 —— 只有 failed → running 才能递增。
  IF NEW."attempt_no" <> 1 THEN
    RAISE EXCEPTION '新 continuity review run 的 attempt_no 必须为 1'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM "story_bibles" sb
      JOIN "works" w ON w."id" = sb."work_id"
     WHERE sb."id" = NEW."story_bible_id"
       AND sb."work_id" = NEW."work_id"
       AND sb."author_id" = w."author_id"
  ) THEN
    RAISE EXCEPTION 'Story Bible 必须与 Work / author 同源'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF jsonb_typeof(NEW."source_revisions") <> 'array' THEN
    RAISE EXCEPTION 'source_revisions 必须是数组'
      USING ERRCODE = 'restrict_violation';
  END IF;

  FOR rev IN SELECT elem.value FROM jsonb_array_elements(NEW."source_revisions") AS elem LOOP
    IF jsonb_typeof(rev) <> 'object'
       OR NOT (rev ? 'artifactType' AND rev ? 'artifactId' AND rev ? 'revisionNo')
       OR (rev - 'artifactType' - 'artifactId' - 'revisionNo') <> '{}'::jsonb
    THEN
      RAISE EXCEPTION 'source_revisions 元素只允许 {artifactType, artifactId, revisionNo}'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF (rev ->> 'artifactType') NOT IN (
      'concept', 'world', 'characters', 'plot',
      'master_outline', 'volume_outline', 'chapter_outline'
    ) THEN
      RAISE EXCEPTION 'source_revisions.artifactType 必须是七类之一'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF (rev ->> 'artifactId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'source_revisions.artifactId 必须是 UUID'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF jsonb_typeof(rev -> 'revisionNo') <> 'number'
       OR (rev ->> 'revisionNo') !~ '^[0-9]+$'
       OR (rev ->> 'revisionNo')::int < 1
    THEN
      RAISE EXCEPTION 'source_revisions.revisionNo 必须是正整数'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF (rev ->> 'artifactType') = ANY(seen) THEN
      RAISE EXCEPTION 'source_revisions 的 artifactType 不得重复'
        USING ERRCODE = 'restrict_violation';
    END IF;
    seen := seen || (rev ->> 'artifactType');
  END LOOP;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_review_runs_insert_guard_trigger"
  BEFORE INSERT ON "novel_continuity_review_runs"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_review_runs_insert_guard"();

-- ---------------------------------------------------------------------------
-- runs：只允许受控状态更新
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_review_runs_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'novel_continuity_review_runs 不可删除'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- 归属、Story Bible 引用、摘要、Agent 身份与创建时间不可变
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."work_id" IS DISTINCT FROM OLD."work_id"
     OR NEW."chapter_id" IS DISTINCT FROM OLD."chapter_id"
     OR NEW."candidate_id" IS DISTINCT FROM OLD."candidate_id"
     OR NEW."story_bible_id" IS DISTINCT FROM OLD."story_bible_id"
     OR NEW."story_bible_version_no" IS DISTINCT FROM OLD."story_bible_version_no"
     OR NEW."source_revisions" IS DISTINCT FROM OLD."source_revisions"
     OR NEW."source_revisions_digest" IS DISTINCT FROM OLD."source_revisions_digest"
     OR NEW."input_digest" IS DISTINCT FROM OLD."input_digest"
     OR NEW."agent_name" IS DISTINCT FROM OLD."agent_name"
     OR NEW."agent_version" IS DISTINCT FROM OLD."agent_version"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
  THEN
    RAISE EXCEPTION 'novel_continuity_review_runs 的归属、摘要、digest 与 Agent 身份不可修改'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- 成功是终态：不允许再改
  IF OLD."status" = 'succeeded' THEN
    RAISE EXCEPTION '已成功的 continuity review run 不可再修改'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT (
      (OLD."status" = 'running' AND NEW."status" IN ('succeeded', 'failed'))
      OR (OLD."status" = 'failed' AND NEW."status" = 'running')
    ) THEN
      RAISE EXCEPTION '非法的 continuity review run 状态迁移：% → %', OLD."status", NEW."status"
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  -- started_at 是「本次尝试」的时间戳：只允许在重试开始时刷新
  IF NEW."started_at" IS DISTINCT FROM OLD."started_at"
     AND NOT (OLD."status" = 'failed' AND NEW."status" = 'running')
  THEN
    RAISE EXCEPTION 'started_at 只允许在重试开始时刷新'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- provider / model：running 期间记录本次实际模型，或重试开始时更新为新配置
  IF (
       NEW."provider" IS DISTINCT FROM OLD."provider"
       OR NEW."model" IS DISTINCT FROM OLD."model"
     )
     AND NOT (
       OLD."status" = 'running'
       OR (OLD."status" = 'failed' AND NEW."status" = 'running')
     )
  THEN
    RAISE EXCEPTION 'provider / model 只允许在 running 期间或重试开始时更新'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- 结论与终态时间只允许在成功 / 失败落库或重试开始时变化
  IF (
       NEW."passed" IS DISTINCT FROM OLD."passed"
       OR NEW."issue_count" IS DISTINCT FROM OLD."issue_count"
       OR NEW."memory_truncated" IS DISTINCT FROM OLD."memory_truncated"
       OR NEW."error_code" IS DISTINCT FROM OLD."error_code"
       OR NEW."finished_at" IS DISTINCT FROM OLD."finished_at"
     )
     AND NOT (OLD."status" = 'running' AND NEW."status" IN ('succeeded', 'failed'))
     AND NOT (OLD."status" = 'failed' AND NEW."status" = 'running')
  THEN
    RAISE EXCEPTION 'passed / issue_count / memory_truncated / error_code / finished_at 只允许在落库或重试开始时变化'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- C1-D-D-C-A：attempt 身份只允许在 failed → running 重试时变化
  IF (
       NEW."attempt_no" IS DISTINCT FROM OLD."attempt_no"
       OR NEW."attempt_token" IS DISTINCT FROM OLD."attempt_token"
     )
     AND NOT (OLD."status" = 'failed' AND NEW."status" = 'running')
  THEN
    RAISE EXCEPTION 'continuity review run 的 attempt_no / attempt_token 只允许在重试开始时变化'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- 重试：attempt_no 精确 +1，token 必须轮换
  IF OLD."status" = 'failed' AND NEW."status" = 'running' THEN
    IF NEW."attempt_no" <> OLD."attempt_no" + 1 THEN
      RAISE EXCEPTION 'continuity review run 重试必须将 attempt_no 精确 +1（% → %）',
        OLD."attempt_no", NEW."attempt_no"
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."attempt_token" = OLD."attempt_token" THEN
      RAISE EXCEPTION 'continuity review run 重试必须轮换 attempt_token'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  -- 租约字段只能按生命周期规则变化
  IF OLD."status" = 'running' AND NEW."status" = 'running' THEN
    IF NEW."locked_by" IS DISTINCT FROM OLD."locked_by" THEN
      RAISE EXCEPTION 'continuity review run running 期间不可更换 locked_by'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."lease_until" IS DISTINCT FROM OLD."lease_until"
       OR NEW."heartbeat_at" IS DISTINCT FROM OLD."heartbeat_at"
    THEN
      IF clock_timestamp() >= OLD."lease_until" THEN
        RAISE EXCEPTION 'continuity review run 的 lease 已过期，不能续租'
          USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW."lease_until" < OLD."lease_until" OR NEW."heartbeat_at" < OLD."heartbeat_at" THEN
        RAISE EXCEPTION 'continuity review run 续租不得缩短 lease_until / heartbeat_at'
          USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
  ELSIF OLD."status" = 'running' THEN
    IF NEW."locked_by" IS NOT NULL
       OR NEW."lease_until" IS NOT NULL
       OR NEW."heartbeat_at" IS NOT NULL
    THEN
      RAISE EXCEPTION 'continuity review run 终结时必须清空 locked_by / lease_until / heartbeat_at'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_review_runs_guard_trigger"
  BEFORE UPDATE OR DELETE ON "novel_continuity_review_runs"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_review_runs_guard"();

-- ---------------------------------------------------------------------------
-- issues：append-only + 插入边界
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_review_issues_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'novel_continuity_review_issues 不可修改或删除（问题 append-only）'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_review_issues_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "novel_continuity_review_issues"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_review_issues_immutable"();

-- 问题只能写入「已成功且 passed=false」的 run；ordinal 必须小于声明的
-- issue_count，且等于现有问题数（从 0 连续）；三类引用数组内不得重复。
-- run 成功后 issue_count 已固定，不能再追加；提交时的总量一致性由下面的
-- DEFERRABLE 约束触发器兜底。
CREATE OR REPLACE FUNCTION "novel_continuity_review_issues_insert_guard"() RETURNS trigger AS $$
DECLARE
  declared_count INTEGER;
  expected_ordinal INTEGER;
BEGIN
  -- 身份一致性交给复合外键；这里只关心 run 是否已成功且存在问题
  SELECT "issue_count"
    INTO declared_count
    FROM "novel_continuity_review_runs"
   WHERE "id" = NEW."run_id"
     AND "status" = 'succeeded'
     AND "passed" = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION '只有 succeeded 且 passed=false 的 continuity review run 可以追加问题'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- 即时上界：最多只能写到 issue_count - 1
  IF NEW."ordinal" >= declared_count THEN
    RAISE EXCEPTION 'continuity review issue 的 ordinal（%）必须小于 issue_count（%）',
      NEW."ordinal", declared_count
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT count(*)::int
    INTO expected_ordinal
    FROM "novel_continuity_review_issues"
   WHERE "run_id" = NEW."run_id";

  IF NEW."ordinal" <> expected_ordinal THEN
    RAISE EXCEPTION 'continuity review issue 的 ordinal 必须从 0 连续'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF cardinality(NEW."related_fact_ids") <> (
       SELECT count(DISTINCT item) FROM unnest(NEW."related_fact_ids") AS item
     )
  THEN
    RAISE EXCEPTION 'related_fact_ids 不得重复'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF cardinality(NEW."related_node_keys") <> (
       SELECT count(DISTINCT item) FROM unnest(NEW."related_node_keys") AS item
     )
  THEN
    RAISE EXCEPTION 'related_node_keys 不得重复'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF cardinality(NEW."related_chapter_nos") <> (
       SELECT count(DISTINCT item) FROM unnest(NEW."related_chapter_nos") AS item
     )
  THEN
    RAISE EXCEPTION 'related_chapter_nos 不得重复'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_review_issues_insert_guard_trigger"
  BEFORE INSERT ON "novel_continuity_review_issues"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_review_issues_insert_guard"();

-- ---------------------------------------------------------------------------
-- run：事务提交时核对 issue 明细总量与 issue_count 严格一致
-- ---------------------------------------------------------------------------
-- 使用 DEFERRABLE INITIALLY DEFERRED 约束触发器：允许同一事务先写
-- succeeded + passed=false 的 run，再逐条写 issue，提交时统一校验。
-- 少插（实际 < issue_count）→ 整个事务提交失败并回滚；
-- 多插（实际 > issue_count）→ 由上面的即时 upper-bound 先拒绝；
-- passed=true / running / failed 的 run 不参与该分支。
CREATE OR REPLACE FUNCTION "novel_continuity_review_runs_issue_count_guard"() RETURNS trigger AS $$
DECLARE
  actual_count INTEGER;
BEGIN
  IF NEW."status" = 'succeeded' AND NEW."passed" = false THEN
    SELECT count(*)::int
      INTO actual_count
      FROM "novel_continuity_review_issues"
     WHERE "run_id" = NEW."id";

    IF actual_count <> NEW."issue_count" THEN
      RAISE EXCEPTION 'continuity review run 声明的 issue_count（%）与实际问题数（%）不一致',
        NEW."issue_count", actual_count
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "novel_continuity_review_runs_issue_count_trigger"
  AFTER INSERT OR UPDATE ON "novel_continuity_review_runs"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_review_runs_issue_count_guard"();
