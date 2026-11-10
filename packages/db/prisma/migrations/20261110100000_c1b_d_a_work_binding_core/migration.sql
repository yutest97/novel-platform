-- C1-B-D-A：一次性 Work 绑定核心。
--
-- 本迁移只建立「completed 规划 run + approved Chapter Outline 当前 revision
-- + 同作者既有 Work」之间的 append-only 绑定：
-- 1. 新增 novel_run_work_bindings；
-- 2. (run_id) / (work_id) 双唯一：一个 run 最多绑定一次，一个 Work 最多由
--    一个规划 run 初始化；
-- 3. 复合外键把 run / work / artifact / revision 的归属钉在同一作者；
-- 4. INSERT guard 校验引用的是同一 run / author 的 approved chapter_outline
--    当前 revision，且 schema / source agent 正确；
-- 5. UPDATE / DELETE 由触发器拒绝。
--
-- 不创建 Work，不改 novel_artifacts.work_id，不改历史迁移。

-- ---------------------------------------------------------------------------
-- 1. novel_run_work_bindings
-- ---------------------------------------------------------------------------

CREATE TABLE "novel_run_work_bindings" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "work_id" UUID NOT NULL,
    "chapter_outline_artifact_id" UUID NOT NULL,
    "chapter_outline_revision_no" INTEGER NOT NULL,
    "bound_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "novel_run_work_bindings_pkey" PRIMARY KEY ("id")
);

-- 一个 run 最多绑定一次；一个 Work 最多由一个规划 run 初始化。
CREATE UNIQUE INDEX "novel_run_work_bindings_run_id_key"
    ON "novel_run_work_bindings"("run_id");

-- Prisma 一对一关系要求定义侧复合唯一（语义上被 run_id 唯一蕴含）
CREATE UNIQUE INDEX "novel_run_work_bindings_run_id_author_id_key"
    ON "novel_run_work_bindings"("run_id", "author_id");

CREATE UNIQUE INDEX "novel_run_work_bindings_work_id_key"
    ON "novel_run_work_bindings"("work_id");

CREATE INDEX "novel_run_work_bindings_author_id_bound_at_idx"
    ON "novel_run_work_bindings"("author_id", "bound_at");

ALTER TABLE "novel_run_work_bindings" ADD CONSTRAINT "novel_run_work_bindings_revision_no_check"
    CHECK ("chapter_outline_revision_no" >= 1);

-- binding 的 author 必须等于 run 的 author
ALTER TABLE "novel_run_work_bindings" ADD CONSTRAINT "novel_run_work_bindings_run_author_fkey"
    FOREIGN KEY ("run_id", "author_id") REFERENCES "novel_runs"("id", "author_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Work 必须属于同一 author
ALTER TABLE "novel_run_work_bindings" ADD CONSTRAINT "novel_run_work_bindings_work_author_fkey"
    FOREIGN KEY ("work_id", "author_id") REFERENCES "works"("id", "author_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 引用的 artifact 必须属于同一 run / author
ALTER TABLE "novel_run_work_bindings" ADD CONSTRAINT "novel_run_work_bindings_artifact_fkey"
    FOREIGN KEY ("chapter_outline_artifact_id", "run_id", "author_id")
    REFERENCES "novel_artifacts"("id", "run_id", "author_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 引用的 revision 必须属于该 artifact
ALTER TABLE "novel_run_work_bindings" ADD CONSTRAINT "novel_run_work_bindings_revision_fkey"
    FOREIGN KEY ("chapter_outline_artifact_id", "chapter_outline_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "novel_run_work_bindings" ADD CONSTRAINT "novel_run_work_bindings_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 2. INSERT guard：类型 / 归属 / approved / 当前 revision / schema 身份
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "novel_run_work_bindings_insert_guard"() RETURNS trigger AS $$
DECLARE
  artifact_type text;
  artifact_status text;
  artifact_run uuid;
  artifact_author uuid;
  artifact_current integer;
  revision_schema text;
  revision_source text;
BEGIN
  SELECT a."artifact_type", a."status", a."run_id", a."author_id", a."current_revision"
    INTO artifact_type, artifact_status, artifact_run, artifact_author, artifact_current
    FROM "novel_artifacts" a
    WHERE a."id" = NEW."chapter_outline_artifact_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'binding 引用的 chapter outline artifact 不存在'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF artifact_run <> NEW."run_id" OR artifact_author <> NEW."author_id" THEN
    RAISE EXCEPTION 'binding 必须引用同一 run / author 的 chapter outline'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF artifact_type <> 'chapter_outline' THEN
    RAISE EXCEPTION 'binding 只能引用 chapter_outline artifact（实际 %）', artifact_type
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF artifact_status <> 'approved' THEN
    RAISE EXCEPTION 'binding 只能引用 approved chapter outline（实际 %）', artifact_status
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW."chapter_outline_revision_no" <> artifact_current THEN
    RAISE EXCEPTION 'binding 必须引用 chapter outline 的当前 revision'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT r."schema_version", r."source_agent"
    INTO revision_schema, revision_source
    FROM "novel_artifact_revisions" r
    WHERE r."artifact_id" = NEW."chapter_outline_artifact_id"
      AND r."revision_no" = NEW."chapter_outline_revision_no";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'binding 引用的 chapter outline revision 不存在'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF revision_schema <> 'chapter_outline@1.0.0'
     OR revision_source <> 'novel.outline.chapter'
  THEN
    RAISE EXCEPTION 'binding 引用的 revision 不是 chapter_outline@1.0.0 / novel.outline.chapter'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_run_work_bindings_insert_guard_trigger"
  BEFORE INSERT ON "novel_run_work_bindings"
  FOR EACH ROW EXECUTE FUNCTION "novel_run_work_bindings_insert_guard"();

-- ---------------------------------------------------------------------------
-- 3. append-only：UPDATE / DELETE 一律拒绝
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "novel_run_work_bindings_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'novel_run_work_bindings 不可修改或删除（binding append-only）'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "novel_run_work_bindings_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "novel_run_work_bindings"
  FOR EACH ROW EXECUTE FUNCTION "novel_run_work_bindings_immutable"();
