-- C1-D-D-D-R-B：Continuity 修订候选（novel_continuity_revision_candidates）。
--
-- 设计要点（改动前请先读）：
--
-- 1. 产品边界：作者显式“保存修订候选”时，把 R-A 生成的内存 preview 落成一条
--    **独立、append-only 的修订候选**。它不写 `chapter_candidates`、不写
--    `chapter_versions`、不改章节状态或正式正文，不写回 Story Bible / Entity /
--    WorkSetting，也不创建 task / task_context / audit / llm_call_logs。
--
-- 2. 幂等：`UNIQUE(source_issue_id, source_snapshot_digest)`。同一 issue + 同一
--    来源快照只允许一条；服务端命中即返回既有行（Provider 0 次）。
--
-- 3. 归属用复合外键钉死：
--    - `(work_id, author_id)` → `works(id, author_id)`；
--    - `(chapter_id, work_id)` → `chapters(id, work_id)`；
--    - `(source_candidate_id, chapter_id, work_id)` →
--      `chapter_candidates(id, chapter_id, work_id)`；
--    - `(source_run_id, source_candidate_id, chapter_id, work_id)` →
--      `novel_continuity_review_runs(id, candidate_id, chapter_id, work_id)`；
--    - `(source_issue_id, source_run_id, chapter_id, source_candidate_id, work_id)` →
--      `novel_continuity_review_issues(id, run_id, chapter_id, candidate_id, work_id)`；
--    - `(source_story_bible_id, work_id)` → `story_bibles(id, work_id)`；
--    - `(source_story_bible_id, source_story_bible_version_no)` →
--      `story_bible_versions(story_bible_id, version_no)`。
--    issue / run / candidate 的身份唯一键由 C1-D-D-A / C1-D-D-D-Q-A 提供。
--
-- 4. 数据库必须兜底（直接 INSERT 绕过服务时也拒绝）：
--    - 状态只允许 `candidate`；
--    - 章节必须仍处于可生成状态（`planned / outlined / drafting / in_review`）；
--    - source candidate 必须仍是 `candidate`；
--    - source run 必须是该 candidate 当前**最近一次** run，且 `succeeded + passed=false`；
--    - source issue 必须属于该 run（复合外键）且没有 disposition；
--    - source Story Bible 必须是该 Work 当前版本；
--    - 正文 / 字数 / evidence / summary / digest / 七类 source revisions 形状自洽。
--
-- 5. `created_at` 使用数据库时钟；UPDATE / DELETE 一律由触发器拒绝。
--
-- 6. 测试清理沿用受控 `ALTER TABLE ... DISABLE TRIGGER USER` 策略。

-- ---------------------------------------------------------------------------
-- novel_continuity_revision_candidates：作者确认保存的修订候选（append-only）
-- ---------------------------------------------------------------------------
CREATE TABLE "novel_continuity_revision_candidates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "author_id" UUID NOT NULL,
    "work_id" UUID NOT NULL,
    "chapter_id" UUID NOT NULL,
    "source_candidate_id" UUID NOT NULL,
    "source_run_id" UUID NOT NULL,
    "source_issue_id" UUID NOT NULL,
    "source_story_bible_id" UUID NOT NULL,
    "source_story_bible_version_no" INTEGER NOT NULL,
    -- 64 位小写 hex；只保存摘要，不保存原始 snapshot JSON
    "source_snapshot_digest" CHAR(64) NOT NULL,
    -- 七类 {artifactType, artifactId, revisionNo} 安全引用
    "source_revisions" JSONB NOT NULL,
    -- 固定白名单 novel.continuity.revision / 1.0.0
    "agent_name" TEXT NOT NULL,
    "agent_version" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    -- 完整替换正文（不是 diff / patch）
    "content" TEXT NOT NULL,
    "word_count" INTEGER NOT NULL,
    -- 64 位小写 hex
    "content_digest" CHAR(64) NOT NULL,
    "addressed_issue_evidence" TEXT NOT NULL,
    "change_summary" TEXT NOT NULL,
    -- 当前只允许 candidate
    "status" TEXT NOT NULL DEFAULT 'candidate',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "novel_continuity_revision_candidates_pkey" PRIMARY KEY ("id")
);

-- 同 issue + 同来源快照幂等：并发只允许一行
CREATE UNIQUE INDEX "novel_continuity_revision_candidates_issue_snapshot_key"
    ON "novel_continuity_revision_candidates"("source_issue_id", "source_snapshot_digest");

-- 供后续 API / 引用使用的稳定身份键
CREATE UNIQUE INDEX "novel_continuity_revision_candidates_identity_key"
    ON "novel_continuity_revision_candidates"("id", "work_id", "chapter_id");

CREATE INDEX "novel_continuity_revision_candidates_chapter_created_at_idx"
    ON "novel_continuity_revision_candidates"("chapter_id", "created_at");

-- 作者归属：候选 author 必须就是 Work 的 author
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_work_author_fkey"
    FOREIGN KEY ("work_id", "author_id")
    REFERENCES "works"("id", "author_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 作者外键：与 Prisma schema 的 User relation 对齐（复合 work_author 已保证同一作者，
-- 这里补一条直接外键，避免 schema / 数据库漂移）
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_author_id_fkey"
    FOREIGN KEY ("author_id")
    REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 章节必须属于同一 Work
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_chapter_work_fkey"
    FOREIGN KEY ("chapter_id", "work_id")
    REFERENCES "chapters"("id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 来源候选必须同章节同作品
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_source_candidate_fkey"
    FOREIGN KEY ("source_candidate_id", "chapter_id", "work_id")
    REFERENCES "chapter_candidates"("id", "chapter_id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 来源 run 必须与候选 / 章节 / 作品完全同源
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_source_run_fkey"
    FOREIGN KEY ("source_run_id", "source_candidate_id", "chapter_id", "work_id")
    REFERENCES "novel_continuity_review_runs"("id", "candidate_id", "chapter_id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 来源 issue 必须与 run / 候选 / 章节 / 作品完全同源
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_source_issue_fkey"
    FOREIGN KEY ("source_issue_id", "source_run_id", "chapter_id", "source_candidate_id", "work_id")
    REFERENCES "novel_continuity_review_issues"("id", "run_id", "chapter_id", "candidate_id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Story Bible 必须属于同一 Work
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_story_bible_work_fkey"
    FOREIGN KEY ("source_story_bible_id", "work_id")
    REFERENCES "story_bibles"("id", "work_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Story Bible 版本必须真实存在
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_story_bible_version_fkey"
    FOREIGN KEY ("source_story_bible_id", "source_story_bible_version_no")
    REFERENCES "story_bible_versions"("story_bible_id", "version_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_status_check"
    CHECK ("status" = 'candidate');

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_agent_identity_check"
    CHECK ("agent_name" = 'novel.continuity.revision' AND "agent_version" = '1.0.0');

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_provider_model_check"
    CHECK (btrim("provider") <> '' AND btrim("model") <> '');

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_content_length_check"
    CHECK (char_length("content") BETWEEN 1200 AND 200000);

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_word_count_check"
    CHECK ("word_count" >= 1200 AND "word_count" <= char_length("content"));

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_evidence_check"
    CHECK (
        char_length("addressed_issue_evidence") BETWEEN 1 AND 300
        AND btrim("addressed_issue_evidence") <> ''
    );

ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_summary_check"
    CHECK (
        char_length("change_summary") BETWEEN 1 AND 1000
        AND btrim("change_summary") <> ''
    );

-- 两个摘要都必须是 64 位小写 hex
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_digest_check"
    CHECK (
        "source_snapshot_digest" ~ '^[0-9a-f]{64}$'
        AND "content_digest" ~ '^[0-9a-f]{64}$'
    );

-- source_revisions 必须是 JSON array，且恰 7 项（类型集合由 INSERT guard 校验）
ALTER TABLE "novel_continuity_revision_candidates"
    ADD CONSTRAINT "novel_continuity_revision_candidates_source_revisions_shape_check"
    CHECK (
        jsonb_typeof("source_revisions") = 'array'
        AND jsonb_array_length("source_revisions") = 7
    );

-- ---------------------------------------------------------------------------
-- INSERT guard：来源必须仍是作者可确认的“当前最新未处置 issue”
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_revision_candidates_insert_guard"() RETURNS trigger AS $$
DECLARE
  chapter_status TEXT;
  candidate_status TEXT;
  target_run RECORD;
  bible RECORD;
  bible_version RECORD;
  rev JSONB;
  seen TEXT[] := ARRAY[]::TEXT[];
  expected JSONB;
  actual JSONB;
BEGIN
  IF NEW."status" <> 'candidate' THEN
    RAISE EXCEPTION 'continuity 修订候选初始状态只能是 candidate'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT c."status" INTO chapter_status
    FROM "chapters" c
   WHERE c."id" = NEW."chapter_id"
     AND c."work_id" = NEW."work_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'continuity 修订候选的 chapter 不存在或不属于该 Work'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF chapter_status NOT IN ('planned', 'outlined', 'drafting', 'in_review') THEN
    RAISE EXCEPTION '只能为仍可生成的章节保存 continuity 修订候选'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT cc."status" INTO candidate_status
    FROM "chapter_candidates" cc
   WHERE cc."id" = NEW."source_candidate_id"
     AND cc."chapter_id" = NEW."chapter_id"
     AND cc."work_id" = NEW."work_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'continuity 修订候选的 source candidate 不存在或不属于该 Chapter / Work'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF candidate_status <> 'candidate' THEN
    RAISE EXCEPTION '只能为仍是 candidate 的来源候选保存 continuity 修订候选'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT r."status", r."passed", r."candidate_id", r."created_at", r."id"
    INTO target_run
    FROM "novel_continuity_review_runs" r
   WHERE r."id" = NEW."source_run_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'continuity 修订候选的 source run 不存在'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF target_run."candidate_id" IS DISTINCT FROM NEW."source_candidate_id" THEN
    RAISE EXCEPTION 'continuity 修订候选的 run 与 source candidate 不一致'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF target_run."status" <> 'succeeded' OR target_run."passed" IS DISTINCT FROM false THEN
    RAISE EXCEPTION '只能基于 succeeded 且 passed=false 的 continuity review run 保存修订候选'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM "novel_continuity_review_runs" newer
     WHERE newer."candidate_id" = NEW."source_candidate_id"
       AND (newer."created_at", newer."id") > (target_run."created_at", target_run."id")
  ) THEN
    RAISE EXCEPTION '只能基于候选最近一次 continuity review run 保存修订候选'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM "novel_continuity_review_issues" i
     WHERE i."id" = NEW."source_issue_id"
       AND i."run_id" = NEW."source_run_id"
       AND i."candidate_id" = NEW."source_candidate_id"
       AND i."chapter_id" = NEW."chapter_id"
       AND i."work_id" = NEW."work_id"
  ) THEN
    RAISE EXCEPTION 'continuity 修订候选的 source issue 不属于该 run / candidate / chapter / Work'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM "novel_continuity_issue_dispositions" d
     WHERE d."issue_id" = NEW."source_issue_id"
  ) THEN
    RAISE EXCEPTION '来源 issue 已有处置，不能再保存修订候选'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT sb."work_id", sb."author_id", sb."current_version"
    INTO bible
    FROM "story_bibles" sb
   WHERE sb."id" = NEW."source_story_bible_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'continuity 修订候选的 Story Bible 不存在'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF bible."work_id" <> NEW."work_id" THEN
    RAISE EXCEPTION 'continuity 修订候选的 Story Bible 不属于该 Work'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF bible."current_version" <> NEW."source_story_bible_version_no" THEN
    RAISE EXCEPTION '只能基于 Story Bible 当前版本保存修订候选'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM "works" w
     WHERE w."id" = NEW."work_id"
       AND w."author_id" = bible."author_id"
  ) THEN
    RAISE EXCEPTION 'continuity 修订候选的 Story Bible 与 Work / author 不同源'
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

  IF cardinality(seen) <> 7 THEN
    RAISE EXCEPTION 'source_revisions 必须覆盖七个不同的 artifactType'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- 关键校验：source_revisions 必须与所选 Story Bible 版本行的七类引用逐项一致。
  -- 只校验形状会让直接 SQL 写入“7 个类型合法但 artifactId / revisionNo 伪造”的行。
  SELECT v."concept_artifact_id", v."concept_revision_no",
         v."world_artifact_id", v."world_revision_no",
         v."characters_artifact_id", v."characters_revision_no",
         v."plot_artifact_id", v."plot_revision_no",
         v."master_outline_artifact_id", v."master_outline_revision_no",
         v."volume_outline_artifact_id", v."volume_outline_revision_no",
         v."chapter_outline_artifact_id", v."chapter_outline_revision_no"
    INTO bible_version
    FROM "story_bible_versions" v
   WHERE v."story_bible_id" = NEW."source_story_bible_id"
     AND v."version_no" = NEW."source_story_bible_version_no";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'continuity 修订候选的 Story Bible 版本不存在'
      USING ERRCODE = 'restrict_violation';
  END IF;

  expected := (
    SELECT jsonb_agg(item ORDER BY item ->> 'artifactType')
      FROM (VALUES
        (jsonb_build_object(
          'artifactType', 'concept',
          'artifactId', bible_version."concept_artifact_id",
          'revisionNo', bible_version."concept_revision_no"
        )),
        (jsonb_build_object(
          'artifactType', 'world',
          'artifactId', bible_version."world_artifact_id",
          'revisionNo', bible_version."world_revision_no"
        )),
        (jsonb_build_object(
          'artifactType', 'characters',
          'artifactId', bible_version."characters_artifact_id",
          'revisionNo', bible_version."characters_revision_no"
        )),
        (jsonb_build_object(
          'artifactType', 'plot',
          'artifactId', bible_version."plot_artifact_id",
          'revisionNo', bible_version."plot_revision_no"
        )),
        (jsonb_build_object(
          'artifactType', 'master_outline',
          'artifactId', bible_version."master_outline_artifact_id",
          'revisionNo', bible_version."master_outline_revision_no"
        )),
        (jsonb_build_object(
          'artifactType', 'volume_outline',
          'artifactId', bible_version."volume_outline_artifact_id",
          'revisionNo', bible_version."volume_outline_revision_no"
        )),
        (jsonb_build_object(
          'artifactType', 'chapter_outline',
          'artifactId', bible_version."chapter_outline_artifact_id",
          'revisionNo', bible_version."chapter_outline_revision_no"
        ))
      ) AS t(item)
  );

  actual := (
    SELECT jsonb_agg(item ORDER BY item ->> 'artifactType')
      FROM jsonb_array_elements(NEW."source_revisions") AS e(item)
  );

  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'source_revisions 必须与所选 Story Bible 版本的七类 artifactId / revisionNo 逐项一致'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_revision_candidates_insert_guard_trigger"
  BEFORE INSERT ON "novel_continuity_revision_candidates"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_revision_candidates_insert_guard"();

-- ---------------------------------------------------------------------------
-- append-only：修订候选不可修改或删除
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "novel_continuity_revision_candidates_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'novel_continuity_revision_candidates 不可修改或删除（修订候选 append-only）'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_continuity_revision_candidates_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "novel_continuity_revision_candidates"
  FOR EACH ROW EXECUTE FUNCTION "novel_continuity_revision_candidates_immutable"();
