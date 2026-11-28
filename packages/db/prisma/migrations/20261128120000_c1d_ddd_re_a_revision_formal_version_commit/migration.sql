-- C1-D-D-D-R-E-A：把 Continuity 修订候选提交为新的正式章节版本。
--
-- 设计要点（改动前请先读）：
--
-- 1. 产品边界：作者显式提交**已保存**的修订候选时，正文从
--    `novel_continuity_revision_candidates` 逐字复制成新的 `chapter_versions` 行；
--    不生成新候选、不重新调用 Agent、不重新检查 issue disposition，
--    也不自动采纳 / 自动写回 Story Bible / Entity / WorkSetting。
--
-- 2. `chapter_versions.source` 增加 `revision`，三种来源与两列来源的组合
--    由数据库 CHECK 钉死（与 docs/03 一致）：
--
--    ai       : source_candidate_id IS NOT NULL, source_revision_candidate_id IS NULL
--    human    : source_candidate_id IS NULL,     source_revision_candidate_id IS NULL
--    revision : source_candidate_id IS NOT NULL, source_revision_candidate_id IS NOT NULL
--
--    既有 ai / human 行不回填；`chapter_versions_source_candidate_check`
--    （human 可无来源、其余必须有来源候选）对三种来源仍然成立，保留不变。
--
-- 3. 一个修订候选最多生成一个正式版本：`source_revision_candidate_id`
--    **部分唯一**（WHERE 非空），与既有 `source_candidate_id` 部分唯一同口径。
--
-- 4. 修订候选必须与正式版本属于**同一 Work / Chapter**：复合外键
--    `(source_revision_candidate_id, work_id, chapter_id)` →
--    `novel_continuity_revision_candidates(id, work_id, chapter_id)`，
--    引用 R-B 已建立的稳定身份唯一键。
--
-- 5. `chapter_versions` 仍是 append-only：本次不新增或放宽任何 UPDATE / DELETE
--    触发器；新列只在 INSERT 时写入。

-- ---------------------------------------------------------------------------
-- 新列：来源修订候选
-- ---------------------------------------------------------------------------
ALTER TABLE "chapter_versions"
    ADD COLUMN "source_revision_candidate_id" UUID;

-- ---------------------------------------------------------------------------
-- source 枚举与两列来源的组合（一条 CHECK 表达三者，总数不变）
-- ---------------------------------------------------------------------------
ALTER TABLE "chapter_versions" DROP CONSTRAINT "chapter_versions_source_check";

ALTER TABLE "chapter_versions" ADD CONSTRAINT "chapter_versions_source_check"
    CHECK (
        ("source" = 'ai'
            AND "source_candidate_id" IS NOT NULL
            AND "source_revision_candidate_id" IS NULL)
        OR ("source" = 'human'
            AND "source_candidate_id" IS NULL
            AND "source_revision_candidate_id" IS NULL)
        OR ("source" = 'revision'
            AND "source_candidate_id" IS NOT NULL
            AND "source_revision_candidate_id" IS NOT NULL)
    );

-- 一个修订候选最多生成一个正式版本；NULL（ai / human 版本）不参与唯一性
CREATE UNIQUE INDEX "chapter_versions_source_revision_candidate_id_key"
    ON "chapter_versions"("source_revision_candidate_id")
    WHERE "source_revision_candidate_id" IS NOT NULL;

-- 修订候选必须属于同一 Work / Chapter
ALTER TABLE "chapter_versions"
    ADD CONSTRAINT "chapter_versions_source_revision_candidate_fkey"
    FOREIGN KEY ("source_revision_candidate_id", "work_id", "chapter_id")
    REFERENCES "novel_continuity_revision_candidates"("id", "work_id", "chapter_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
