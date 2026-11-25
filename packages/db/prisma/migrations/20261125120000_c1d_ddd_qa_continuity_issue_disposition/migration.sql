-- C1-D-D-D-Q-A：Continuity 问题处置（novel_continuity_issue_dispositions）。
--
-- 设计要点（改动前请先读）：
--
-- 1. 产品边界：作者只能把一条 Continuity 问题**首次**标记为 `handled` / `ignored`。
--    本迁移不生成修订候选、不改正文 / 候选 / 正式版本 / Story Bible / Entity /
--    WorkSetting，也不提供撤销或改判。表里没有自由文本、原因、prompt、正文副本
--    或模型响应。
--
-- 2. 一条 issue 最多一条 disposition：`issue_id` 直接作为主键。
--
-- 3. 归属用**复合外键**在数据库层钉死：
--    - `(issue_id, run_id, chapter_id, candidate_id, work_id)` →
--      `novel_continuity_review_issues(id, run_id, chapter_id, candidate_id, work_id)`；
--    - `(work_id, author_id)` → `works(id, author_id)`。
--    为了让第一条复合外键可建立，本迁移给 issues 补一个身份唯一键
--    （`id` 已是主键，因此是冗余但必需的约束，与 runs / decisions 的做法一致）。
--
-- 4. 数据库必须兜底：
--    - 目标 issue 所属 run 必须是 `succeeded` 且 `passed=false`；
--    - 目标 run 必须是该 candidate 当前**最近一次** run
--      （与只读服务相同的 `created_at DESC, id DESC` 口径）；
--    - 非法 decision / 跨作者 / 旧 run / 悬空或错配 issue 一律拒绝并回滚。
--
-- 5. `decided_at` 使用数据库时钟；UPDATE / DELETE 一律由触发器拒绝，
--    同一 issue 的首次处置不可变。
--
-- 6. 测试清理沿用受控 `ALTER TABLE ... DISABLE TRIGGER USER` 策略。

-- ---------------------------------------------------------------------------
-- issue 身份键：供 dispositions 的复合外键引用
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "novel_continuity_review_issues_identity_key"
    ON "novel_continuity_review_issues"("id", "run_id", "chapter_id", "candidate_id", "work_id");

-- ---------------------------------------------------------------------------
-- novel_continuity_issue_dispositions：作者对单条问题的首次处置
-- ---------------------------------------------------------------------------
CREATE TABLE "novel_continuity_issue_dispositions" (
    "issue_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "work_id" UUID NOT NULL,
    "chapter_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    -- handled | ignored
    "decision" TEXT NOT NULL,
    "decided_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "novel_continuity_issue_dispositions_pkey" PRIMARY KEY ("issue_id")
);

CREATE INDEX "novel_continuity_issue_dispositions_work_id_decided_at_idx"
    ON "novel_continuity_issue_dispositions"("work_id", "decided_at");

-- 复合 issue 外键：处置必须与 issue / run / candidate / chapter / Work 完全同源
ALTER TABLE "novel_continuity_issue_dispositions"
    ADD CONSTRAINT "novel_continuity_issue_dispositions_issue_fkey"
    FOREIGN KEY ("issue_id", "run_id", "chapter_id", "candidate_id", "work_id")
    REFERENCES "novel_continuity_review_issues"("id", "run_id", "chapter_id", "candidate_id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 作者归属：处置的 author 必须就是 Work 的 author
ALTER TABLE "novel_continuity_issue_dispositions"
    ADD CONSTRAINT "novel_continuity_issue_dispositions_work_author_fkey"
    FOREIGN KEY ("work_id", "author_id")
    REFERENCES "works"("id", "author_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_issue_dispositions"
    ADD CONSTRAINT "novel_continuity_issue_dispositions_decision_check"
    CHECK ("decision" IN ('handled', 'ignored'));

-- ---------------------------------------------------------------------------
-- dispositions：INSERT 只能指向 succeeded + passed=false 且为候选最近一次的 run
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_issue_dispositions_insert_guard"() RETURNS trigger AS $$
DECLARE
  target_run RECORD;
BEGIN
  SELECT r."status", r."passed", r."candidate_id", r."created_at", r."id"
    INTO target_run
    FROM "novel_continuity_review_runs" r
   WHERE r."id" = NEW."run_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'continuity issue disposition 指向的 run 不存在'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF target_run."status" <> 'succeeded' OR target_run."passed" IS DISTINCT FROM false THEN
    RAISE EXCEPTION '只能处置 succeeded 且 passed=false 的 continuity review run 的问题'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF target_run."candidate_id" IS DISTINCT FROM NEW."candidate_id" THEN
    RAISE EXCEPTION 'continuity issue disposition 的 candidate 与 run 不一致'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM "novel_continuity_review_runs" newer
     WHERE newer."candidate_id" = NEW."candidate_id"
       AND (newer."created_at", newer."id") > (target_run."created_at", target_run."id")
  ) THEN
    RAISE EXCEPTION '只能处置候选最近一次 continuity review run 的问题'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_issue_dispositions_insert_guard_trigger"
  BEFORE INSERT ON "novel_continuity_issue_dispositions"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_issue_dispositions_insert_guard"();

-- ---------------------------------------------------------------------------
-- dispositions：append-only（首次处置不可变，不提供撤销 / 改判）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_issue_dispositions_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'novel_continuity_issue_dispositions 不可修改或删除（处置 append-only）'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_issue_dispositions_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "novel_continuity_issue_dispositions"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_issue_dispositions_immutable"();
