-- C1-B-D-B：Story Bible v1 初始投影核心。
--
-- 本迁移只建立「一次性绑定 run 的七类 approved 当前 revision → 规范化
-- Story Bible v1 manifest + nodes」：
-- 1. story_bibles：一个 Work / binding 只对应一个 Story Bible；
-- 2. story_bible_versions：append-only，七类来源 revision 复合外键；
-- 3. story_bible_nodes：append-only，节点自引用复合外键拒绝悬空 parent；
-- 4. current_version = MAX(version_no) 由延迟约束触发器保证；
-- 5. 版本 INSERT guard 校验七类来源属于绑定 run / author、approved 当前
--    revision，且 artifact type / schema / source agent 与列语义一致；
-- 6. UPDATE / DELETE 由触发器拒绝。
--
-- 不写 work_settings / entities / entity_attributes，不创建 Chapter / 正文，
-- 不改已验收历史迁移。

-- ---------------------------------------------------------------------------
-- 0. 供故事 Bible 复合外键引用的 binding 唯一键（binding 本身不变）
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX "novel_run_work_bindings_id_work_id_author_id_key"
    ON "novel_run_work_bindings"("id", "work_id", "author_id");

-- ---------------------------------------------------------------------------
-- 1. story_bibles
-- ---------------------------------------------------------------------------

CREATE TABLE "story_bibles" (
    "id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "work_id" UUID NOT NULL,
    "binding_id" UUID NOT NULL,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "story_bibles_pkey" PRIMARY KEY ("id")
);

-- 一个 Work 只对应一个 Story Bible；一个 binding 只投影一次。
CREATE UNIQUE INDEX "story_bibles_work_id_key"
    ON "story_bibles"("work_id");

CREATE UNIQUE INDEX "story_bibles_binding_id_key"
    ON "story_bibles"("binding_id");

CREATE INDEX "story_bibles_author_id_created_at_idx"
    ON "story_bibles"("author_id", "created_at");

ALTER TABLE "story_bibles" ADD CONSTRAINT "story_bibles_current_version_check"
    CHECK ("current_version" >= 1);

-- binding / work / author 必须与 novel_run_work_bindings 完全一致
ALTER TABLE "story_bibles" ADD CONSTRAINT "story_bibles_binding_fkey"
    FOREIGN KEY ("binding_id", "work_id", "author_id")
    REFERENCES "novel_run_work_bindings"("id", "work_id", "author_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bibles" ADD CONSTRAINT "story_bibles_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 2. story_bible_versions
-- ---------------------------------------------------------------------------

CREATE TABLE "story_bible_versions" (
    "id" UUID NOT NULL,
    "story_bible_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "concept_artifact_id" UUID NOT NULL,
    "concept_revision_no" INTEGER NOT NULL,
    "world_artifact_id" UUID NOT NULL,
    "world_revision_no" INTEGER NOT NULL,
    "characters_artifact_id" UUID NOT NULL,
    "characters_revision_no" INTEGER NOT NULL,
    "plot_artifact_id" UUID NOT NULL,
    "plot_revision_no" INTEGER NOT NULL,
    "master_outline_artifact_id" UUID NOT NULL,
    "master_outline_revision_no" INTEGER NOT NULL,
    "volume_outline_artifact_id" UUID NOT NULL,
    "volume_outline_revision_no" INTEGER NOT NULL,
    "chapter_outline_artifact_id" UUID NOT NULL,
    "chapter_outline_revision_no" INTEGER NOT NULL,
    "source_digest" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "story_bible_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "story_bible_versions_story_bible_id_version_no_key"
    ON "story_bible_versions"("story_bible_id", "version_no");

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_version_no_check"
    CHECK ("version_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_concept_revision_check"
    CHECK ("concept_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_world_revision_check"
    CHECK ("world_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_characters_revision_check"
    CHECK ("characters_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_plot_revision_check"
    CHECK ("plot_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_master_outline_revision_check"
    CHECK ("master_outline_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_volume_outline_revision_check"
    CHECK ("volume_outline_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_chapter_outline_revision_check"
    CHECK ("chapter_outline_revision_no" >= 1);

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_source_digest_check"
    CHECK ("source_digest" ~ '^[0-9a-f]{64}$');

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_story_bible_fkey"
    FOREIGN KEY ("story_bible_id") REFERENCES "story_bibles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- 七类来源的 revision 必须存在，并属于对应 artifact。
ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_concept_fkey"
    FOREIGN KEY ("concept_artifact_id", "concept_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_world_fkey"
    FOREIGN KEY ("world_artifact_id", "world_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_characters_fkey"
    FOREIGN KEY ("characters_artifact_id", "characters_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_plot_fkey"
    FOREIGN KEY ("plot_artifact_id", "plot_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_master_outline_fkey"
    FOREIGN KEY ("master_outline_artifact_id", "master_outline_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_volume_outline_fkey"
    FOREIGN KEY ("volume_outline_artifact_id", "volume_outline_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "story_bible_versions" ADD CONSTRAINT "story_bible_versions_chapter_outline_fkey"
    FOREIGN KEY ("chapter_outline_artifact_id", "chapter_outline_revision_no")
    REFERENCES "novel_artifact_revisions"("artifact_id", "revision_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 3. story_bible_nodes
-- ---------------------------------------------------------------------------

CREATE TABLE "story_bible_nodes" (
    "id" UUID NOT NULL,
    "story_bible_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "node_type" TEXT NOT NULL,
    "node_key" TEXT NOT NULL,
    "parent_key" TEXT,
    "ordinal" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),

    CONSTRAINT "story_bible_nodes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "story_bible_nodes_story_bible_id_version_no_node_key_key"
    ON "story_bible_nodes"("story_bible_id", "version_no", "node_key");

CREATE INDEX "story_bible_nodes_read_idx"
    ON "story_bible_nodes"("story_bible_id", "version_no", "node_type", "ordinal", "node_key");

ALTER TABLE "story_bible_nodes" ADD CONSTRAINT "story_bible_nodes_type_check"
    CHECK ("node_type" IN (
        'concept',
        'world_overview',
        'world_rule',
        'location',
        'faction',
        'world_history',
        'constraint',
        'character',
        'relationship',
        'plot',
        'master_act',
        'volume',
        'chapter',
        'scene',
        'foreshadowing',
        'question'
    ));

ALTER TABLE "story_bible_nodes" ADD CONSTRAINT "story_bible_nodes_ordinal_check"
    CHECK ("ordinal" >= 0);

ALTER TABLE "story_bible_nodes" ADD CONSTRAINT "story_bible_nodes_key_check"
    CHECK (char_length("node_key") > 0 AND char_length("title") > 0 AND char_length("body") > 0);

ALTER TABLE "story_bible_nodes" ADD CONSTRAINT "story_bible_nodes_version_fkey"
    FOREIGN KEY ("story_bible_id", "version_no")
    REFERENCES "story_bible_versions"("story_bible_id", "version_no")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- parent 必须指向同一 Story Bible / version 的既有节点。
ALTER TABLE "story_bible_nodes" ADD CONSTRAINT "story_bible_nodes_parent_fkey"
    FOREIGN KEY ("story_bible_id", "version_no", "parent_key")
    REFERENCES "story_bible_nodes"("story_bible_id", "version_no", "node_key")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 4. story_bibles 身份不可修改
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "story_bibles_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."author_id" IS DISTINCT FROM OLD."author_id"
     OR NEW."work_id" IS DISTINCT FROM OLD."work_id"
     OR NEW."binding_id" IS DISTINCT FROM OLD."binding_id"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
  THEN
    RAISE EXCEPTION 'story_bible 的归属、绑定与创建时间不可修改'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW."current_version" < OLD."current_version" THEN
    RAISE EXCEPTION 'story_bible.current_version 只能单调递增'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "story_bibles_guard_trigger"
  BEFORE UPDATE ON "story_bibles"
  FOR EACH ROW EXECUTE FUNCTION "story_bibles_guard"();

-- ---------------------------------------------------------------------------
-- 5. story_bible_versions INSERT guard：来源类型 / 归属 / approved / 当前
--    revision / schema / source agent
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "story_bible_versions_insert_guard"() RETURNS trigger AS $$
DECLARE
  binding_run uuid;
  binding_author uuid;
  expected_types text[] := ARRAY[
    'concept',
    'world',
    'characters',
    'plot',
    'master_outline',
    'volume_outline',
    'chapter_outline'
  ];
  expected_schemas text[] := ARRAY[
    'concept@1.0.0',
    'world@1.0.0',
    'characters@1.0.0',
    'plot@1.0.0',
    'master_outline@1.0.0',
    'volume_outline@1.0.0',
    'chapter_outline@1.0.0'
  ];
  expected_agents text[] := ARRAY[
    'novel.concept',
    'novel.world',
    'novel.characters',
    'novel.plot',
    'novel.outline.master',
    'novel.outline.volume',
    'novel.outline.chapter'
  ];
  artifact_ids uuid[] := ARRAY[
    NEW."concept_artifact_id",
    NEW."world_artifact_id",
    NEW."characters_artifact_id",
    NEW."plot_artifact_id",
    NEW."master_outline_artifact_id",
    NEW."volume_outline_artifact_id",
    NEW."chapter_outline_artifact_id"
  ];
  revision_nos integer[] := ARRAY[
    NEW."concept_revision_no",
    NEW."world_revision_no",
    NEW."characters_revision_no",
    NEW."plot_revision_no",
    NEW."master_outline_revision_no",
    NEW."volume_outline_revision_no",
    NEW."chapter_outline_revision_no"
  ];
  i integer;
  artifact_type text;
  artifact_status text;
  artifact_run uuid;
  artifact_author uuid;
  artifact_current integer;
  revision_schema text;
  revision_source text;
BEGIN
  SELECT b."run_id", b."author_id"
    INTO binding_run, binding_author
    FROM "story_bibles" sb
    JOIN "novel_run_work_bindings" b ON b."id" = sb."binding_id"
    WHERE sb."id" = NEW."story_bible_id";

  IF NOT FOUND THEN
    -- 交给复合外键报错
    RETURN NEW;
  END IF;

  FOR i IN 1..array_length(artifact_ids, 1) LOOP
    SELECT a."artifact_type", a."status", a."run_id", a."author_id", a."current_revision"
      INTO artifact_type, artifact_status, artifact_run, artifact_author, artifact_current
      FROM "novel_artifacts" a
      WHERE a."id" = artifact_ids[i];

    IF NOT FOUND THEN
      RAISE EXCEPTION 'story_bible 引用的 % artifact 不存在', expected_types[i]
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF artifact_run <> binding_run OR artifact_author <> binding_author THEN
      RAISE EXCEPTION 'story_bible 只能引用绑定 run / author 的 % artifact', expected_types[i]
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF artifact_type <> expected_types[i] THEN
      RAISE EXCEPTION 'story_bible % 列引用了错误的 artifact_type（实际 %）',
        expected_types[i], artifact_type
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF artifact_status <> 'approved' THEN
      RAISE EXCEPTION 'story_bible 只能引用 approved 的 % artifact（实际 %）',
        expected_types[i], artifact_status
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF revision_nos[i] <> artifact_current THEN
      RAISE EXCEPTION 'story_bible 必须引用 % 的当前 revision', expected_types[i]
        USING ERRCODE = 'restrict_violation';
    END IF;

    SELECT r."schema_version", r."source_agent"
      INTO revision_schema, revision_source
      FROM "novel_artifact_revisions" r
      WHERE r."artifact_id" = artifact_ids[i]
        AND r."revision_no" = revision_nos[i];

    IF NOT FOUND THEN
      RAISE EXCEPTION 'story_bible 引用的 % revision 不存在', expected_types[i]
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF revision_schema <> expected_schemas[i] OR revision_source <> expected_agents[i] THEN
      RAISE EXCEPTION 'story_bible % revision 的 schema / source agent 不匹配',
        expected_types[i]
        USING ERRCODE = 'restrict_violation';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "story_bible_versions_insert_guard_trigger"
  BEFORE INSERT ON "story_bible_versions"
  FOR EACH ROW EXECUTE FUNCTION "story_bible_versions_insert_guard"();

-- ---------------------------------------------------------------------------
-- 6. story_bible_versions / story_bible_nodes append-only
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "story_bible_versions_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'story_bible_versions 不可修改或删除（version append-only）'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "story_bible_versions_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "story_bible_versions"
  FOR EACH ROW EXECUTE FUNCTION "story_bible_versions_immutable"();

CREATE OR REPLACE FUNCTION "story_bible_nodes_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'story_bible_nodes 不可修改或删除（node append-only）'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "story_bible_nodes_immutable_trigger"
  BEFORE UPDATE OR DELETE ON "story_bible_nodes"
  FOR EACH ROW EXECUTE FUNCTION "story_bible_nodes_immutable"();

-- ---------------------------------------------------------------------------
-- 7. 提交时最终一致性：current_version = MAX(version_no)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "story_bible_current_version_consistency"() RETURNS trigger AS $$
DECLARE
  target_id uuid;
  header_current integer;
  max_version integer;
BEGIN
  IF TG_TABLE_NAME = 'story_bible_versions' THEN
    IF TG_OP = 'DELETE' THEN
      target_id := OLD."story_bible_id";
    ELSE
      target_id := NEW."story_bible_id";
    END IF;
  ELSE
    target_id := NEW."id";
  END IF;

  SELECT sb."current_version" INTO header_current
    FROM "story_bibles" sb
    WHERE sb."id" = target_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(MAX(v."version_no"), 0) INTO max_version
    FROM "story_bible_versions" v
    WHERE v."story_bible_id" = target_id;

  IF max_version = 0 THEN
    RAISE EXCEPTION 'story_bible 必须至少有一个 version'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF header_current <> max_version THEN
    RAISE EXCEPTION 'story_bible.current_version (%) 必须等于最大 version_no (%)',
      header_current, max_version
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "story_bible_versions_current_version_trigger"
  AFTER INSERT OR UPDATE OR DELETE ON "story_bible_versions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "story_bible_current_version_consistency"();

CREATE CONSTRAINT TRIGGER "story_bibles_current_version_trigger"
  AFTER INSERT OR UPDATE ON "story_bibles"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "story_bible_current_version_consistency"();
