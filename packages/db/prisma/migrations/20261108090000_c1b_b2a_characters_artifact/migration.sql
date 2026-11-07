-- C1-B-B2-A：第三类故事候选 characters 与 approved world 依赖。
--
-- 本迁移不修改已验收的历史迁移，只做增量：
-- 1. novel_artifacts.artifact_type 扩展为 concept | world | characters；
-- 2. revision schema_version 扩展为 concept@1.0.0 | world@1.0.0 | characters@1.0.0；
-- 3. novel_artifact_revisions_guard 增加 characters 门禁：
--    - schema_version 必须与 artifact_type 一一对应；
--    - characters revision 必须记录依赖；
--    - 依赖必须指向同一 run / author 的、已 approved 的 world 当前 revision；
--    - 不允许依赖 concept / draft / rejected / pending_approval world；
--    - Character 对 Concept 的间接依赖由 approved world revision 钉住。
--
-- 不放宽既有约束：UNIQUE(run_id, artifact_type)、revision / decision append-only、
-- approved / rejected 与 decision 值一致、current_revision = MAX(revision_no)、
-- world 只能依赖 approved concept 当前 revision、concept revision 不允许带依赖，
-- 以及 artifact / revision / decision 的 run + author 复合外键全部保持。

-- ---------------------------------------------------------------------------
-- 1. artifact_type：concept | world | characters
-- ---------------------------------------------------------------------------

ALTER TABLE "novel_artifacts" DROP CONSTRAINT "novel_artifacts_type_check";

ALTER TABLE "novel_artifacts" ADD CONSTRAINT "novel_artifacts_type_check"
    CHECK ("artifact_type" IN ('concept', 'world', 'characters'));

-- ---------------------------------------------------------------------------
-- 2. schema_version：concept@1.0.0 | world@1.0.0 | characters@1.0.0
-- ---------------------------------------------------------------------------

ALTER TABLE "novel_artifact_revisions"
    DROP CONSTRAINT "novel_artifact_revisions_schema_version_check";

ALTER TABLE "novel_artifact_revisions" ADD CONSTRAINT "novel_artifact_revisions_schema_version_check"
    CHECK ("schema_version" IN ('concept@1.0.0', 'world@1.0.0', 'characters@1.0.0'));

-- ---------------------------------------------------------------------------
-- 3. revision guard：characters 类型 / 依赖门禁
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "novel_artifact_revisions_guard"() RETURNS trigger AS $$
DECLARE
  artifact_status text;
  artifact_current integer;
  artifact_type text;
  dependency_type text;
  dependency_status text;
  dependency_current integer;
  dependency_run_id uuid;
  dependency_author_id uuid;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'novel_artifact_revisions 不可修改或删除（revision append-only）'
      USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT a."status", a."current_revision", a."artifact_type"
    INTO artifact_status, artifact_current, artifact_type
    FROM "novel_artifacts" a
    WHERE a."id" = NEW."artifact_id";

  IF NOT FOUND THEN
    -- 交给复合外键报错
    RETURN NEW;
  END IF;

  IF artifact_status = 'approved' THEN
    RAISE EXCEPTION 'approved novel_artifact 不允许新增 revision'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW."revision_no" > artifact_current + 1 THEN
    RAISE EXCEPTION 'revision_no 不能超过 current_revision + 1'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF artifact_type = 'world' THEN
    IF NEW."schema_version" <> 'world@1.0.0' THEN
      RAISE EXCEPTION 'world artifact 的 revision 必须使用 world@1.0.0'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF NEW."depends_on_artifact_id" IS NULL OR NEW."depends_on_revision_no" IS NULL THEN
      RAISE EXCEPTION 'world revision 必须记录 approved concept 依赖'
        USING ERRCODE = 'restrict_violation';
    END IF;

    SELECT a2."artifact_type", a2."status", a2."current_revision", a2."run_id", a2."author_id"
      INTO dependency_type, dependency_status, dependency_current, dependency_run_id, dependency_author_id
      FROM "novel_artifacts" a2
      WHERE a2."id" = NEW."depends_on_artifact_id";

    IF NOT FOUND THEN
      RAISE EXCEPTION 'world revision 依赖的候选不存在'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF dependency_type <> 'concept' THEN
      RAISE EXCEPTION 'world revision 只能依赖 concept 候选'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF dependency_run_id <> NEW."run_id" OR dependency_author_id <> NEW."author_id" THEN
      RAISE EXCEPTION 'world revision 只能依赖同一运行 / 作者的 concept 候选'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF dependency_status <> 'approved' OR dependency_current <> NEW."depends_on_revision_no" THEN
      RAISE EXCEPTION 'world revision 必须依赖已批准 concept 的当前 revision'
        USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF artifact_type = 'characters' THEN
    IF NEW."schema_version" <> 'characters@1.0.0' THEN
      RAISE EXCEPTION 'characters artifact 的 revision 必须使用 characters@1.0.0'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF NEW."depends_on_artifact_id" IS NULL OR NEW."depends_on_revision_no" IS NULL THEN
      RAISE EXCEPTION 'characters revision 必须记录 approved world 依赖'
        USING ERRCODE = 'restrict_violation';
    END IF;

    SELECT a2."artifact_type", a2."status", a2."current_revision", a2."run_id", a2."author_id"
      INTO dependency_type, dependency_status, dependency_current, dependency_run_id, dependency_author_id
      FROM "novel_artifacts" a2
      WHERE a2."id" = NEW."depends_on_artifact_id";

    IF NOT FOUND THEN
      RAISE EXCEPTION 'characters revision 依赖的候选不存在'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF dependency_type <> 'world' THEN
      RAISE EXCEPTION 'characters revision 只能依赖 world 候选'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF dependency_run_id <> NEW."run_id" OR dependency_author_id <> NEW."author_id" THEN
      RAISE EXCEPTION 'characters revision 只能依赖同一运行 / 作者的 world 候选'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF dependency_status <> 'approved' OR dependency_current <> NEW."depends_on_revision_no" THEN
      RAISE EXCEPTION 'characters revision 必须依赖已批准 world 的当前 revision'
        USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF artifact_type = 'concept' THEN
    IF NEW."schema_version" <> 'concept@1.0.0' THEN
      RAISE EXCEPTION 'concept artifact 的 revision 必须使用 concept@1.0.0'
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF NEW."depends_on_artifact_id" IS NOT NULL OR NEW."depends_on_revision_no" IS NOT NULL THEN
      RAISE EXCEPTION 'concept revision 不允许携带依赖'
        USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    RAISE EXCEPTION '未知 artifact_type：%', artifact_type
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
