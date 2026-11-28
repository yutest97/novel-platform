/**
 * C1-D-D-D-R-E-A：修订候选提交为正式章节版本（真实 PostgreSQL）。
 *
 * 覆盖：
 * - 合法提交：版本号 / 父版本 / 正文 / 字数 / source 三列精确；
 * - 来源候选一次 `candidate → adopted`，修订候选保持 candidate；
 * - 章节进入 in_review，审计恰一条且无正文；
 * - 同修订候选重放幂等（含章节后来 finalized）；
 * - 不存在 / 跨作者 / 错 Work / Chapter / 错链统一 404；
 * - chapter finalized / abandoned 首次提交 409 且零写入；
 * - 来源候选已被普通采纳 → 409 SOURCE_CHANGED 且零写入；
 * - 两个修订候选共用同一来源候选：一个成功、另一个 409；
 * - 并发同修订候选 / 同章节不同来源候选；
 * - 数据库 source 组合、复合外键与 append-only 兜底；
 * - 既有 AI / human 采纳路径回归；
 * - 审计写入失败整体回滚（失败零写入）。
 */

import { randomUUID } from 'node:crypto';

import { AUDIT_ACTIONS } from '@novel/auth';
import type { PrismaClient } from '@novel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { adoptChapterCandidate } from '../src/chapter/adoption.js';
import { countWords } from '../src/chapter/agents.js';
import { saveHumanChapterVersion } from '../src/chapter/human.js';
import { commitNovelContinuityRevisionAsChapterVersion } from '../src/novel/continuity-revision-commit-service.js';
import { STORY_MEMORY_SOURCE_KEYS } from '../src/novel/story-memory-snapshot.js';
import {
  C1_LONG_TEXT,
  cleanupC1,
  createC1DraftTask,
  seedC1Chapter,
  seedC1Work,
  tamperWithDisabledTriggers,
  type C1WorkChain,
} from './helpers/c1-work.js';
import { closeTestDb, createTestUser, testDb } from './helpers/db.js';

let db: PrismaClient;
let authorId = '';
let otherAuthorId = '';

const EVIDENCE = '雨落在青瓦上，他数着更声。';
const REVISION_TABLE = 'novel_continuity_revision_candidates';

interface Fixture {
  readonly chain: C1WorkChain;
  readonly chapterId: string;
  readonly candidateIds: readonly string[];
}

interface SeededConclusion {
  readonly runId: string;
  readonly issueIds: readonly string[];
}

const chains: C1WorkChain[] = [];
const taskIds: string[] = [];

const SCENE = {
  purpose: '让沈砚发现雾潮异常',
  location: '旧港灯塔',
  conflict: '灯塔看守阻拦',
  outcome: '沈砚取得第一枚铜钥匙',
};

beforeAll(async () => {
  db = testDb();
  authorId = (await createTestUser(db, 'author')).id;
  otherAuthorId = (await createTestUser(db, 'author')).id;
});

afterEach(async () => {
  const workIds = [...new Set(chains.map((chain) => chain.workId))];
  if (workIds.length > 0) {
    await tamperWithDisabledTriggers(
      db,
      [
        'chapter_versions',
        REVISION_TABLE,
        'novel_continuity_issue_dispositions',
        'novel_continuity_review_issues',
        'novel_continuity_review_runs',
      ],
      async (tx) => {
        for (const workId of workIds) {
          // 正式版本引用修订候选（ON DELETE RESTRICT），必须先删版本。
          await tx.$executeRawUnsafe(
            'DELETE FROM "chapter_versions" WHERE "work_id" = $1::uuid',
            workId,
          );
          await tx.$executeRawUnsafe(
            `DELETE FROM "${REVISION_TABLE}" WHERE "work_id" = $1::uuid`,
            workId,
          );
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_issue_dispositions" WHERE "work_id" = $1::uuid',
            workId,
          );
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_review_issues" WHERE "work_id" = $1::uuid',
            workId,
          );
          await tx.$executeRawUnsafe(
            'DELETE FROM "novel_continuity_review_runs" WHERE "work_id" = $1::uuid',
            workId,
          );
        }
      },
    );
  }
  await cleanupC1(db, {
    runIds: chains.map((chain) => chain.runId),
    workIds,
  });
  chains.length = 0;
  taskIds.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

function digest64(): string {
  return `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 64);
}

/** 建 Work + Story Bible + 章节 + N 个候选（每个候选独立 task / 合同）。 */
async function seedFixture(candidateCount = 1): Promise<Fixture> {
  const chain = await seedC1Work(db, authorId);
  chains.push(chain);
  const chapter = await seedC1Chapter(db, chain);
  const candidateIds: string[] = [];
  for (let index = 0; index < candidateCount; index += 1) {
    const { taskId } = await createC1DraftTask(db, {
      authorId,
      workId: chain.workId,
      chapterId: chapter.chapterId,
    });
    taskIds.push(taskId);
    const contract = await db.chapterContract.create({
      data: {
        workId: chain.workId,
        chapterId: chapter.chapterId,
        generationTaskId: taskId,
        versionNo: index + 1,
        goal: '按已批准大纲推进',
        mustInclude: ['雾潮上涨'],
        mustNotInclude: ['现代枪械'],
        sceneBeats: { version: 1, characters: ['沈砚'], scenes: [SCENE] },
        targetWords: 3000,
      },
      select: { id: true },
    });
    const content = `${C1_LONG_TEXT}候选正文-${index}`;
    const candidate = await db.chapterCandidate.create({
      data: {
        workId: chain.workId,
        chapterId: chapter.chapterId,
        generationTaskId: taskId,
        contractId: contract.id,
        content,
        wordCount: countWords(content),
        structuredPlan: {},
        status: 'candidate',
      },
      select: { id: true },
    });
    candidateIds.push(candidate.id);
  }
  return { chain, chapterId: chapter.chapterId, candidateIds };
}

/** 同事务写一条 succeeded + passed=false 的 run 与 issues。 */
async function seedConclusion(
  fixture: Fixture,
  candidateId: string,
  issueCount = 1,
): Promise<SeededConclusion> {
  return db.$transaction(async (tx) => {
    const runId = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO "novel_continuity_review_runs"
         ("id", "work_id", "chapter_id", "candidate_id", "story_bible_id",
          "story_bible_version_no", "source_revisions", "source_revisions_digest",
          "input_digest", "agent_name", "agent_version", "provider", "model",
          "status", "passed", "issue_count", "memory_truncated", "error_code",
          "created_at", "started_at", "finished_at",
          "attempt_no", "locked_by", "lease_until", "heartbeat_at")
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 1, $6::jsonb, $7, $8,
               'novel.continuity', '1.0.0', 'mock', 'mock-model',
               'succeeded', false, $9, false, NULL,
               clock_timestamp() - interval '30 seconds',
               clock_timestamp() - interval '30 seconds',
               clock_timestamp(), 1, NULL, NULL, NULL)`,
      runId,
      fixture.chain.workId,
      fixture.chapterId,
      candidateId,
      fixture.chain.storyBibleId,
      JSON.stringify(sevenSourceRevisions()),
      digest64(),
      digest64(),
      issueCount,
    );
    const issueIds: string[] = [];
    for (let ordinal = 0; ordinal < issueCount; ordinal += 1) {
      const issueId = randomUUID();
      await tx.$executeRawUnsafe(
        `INSERT INTO "novel_continuity_review_issues"
           ("id", "run_id", "work_id", "chapter_id", "candidate_id", "ordinal",
            "severity", "category", "evidence", "explanation", "suggestion",
            "related_fact_ids", "related_node_keys", "related_chapter_nos")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
                 'medium', 'timeline', $7,
                 '与既有事实的时间线冲突。', '把离开时间改为五年前，或补一段回港交代。',
                 '{}'::uuid[], '{}'::text[], '{}'::int[])`,
        issueId,
        runId,
        fixture.chain.workId,
        fixture.chapterId,
        candidateId,
        ordinal,
        EVIDENCE,
      );
      issueIds.push(issueId);
    }
    return { runId, issueIds };
  });
}

function sevenSourceRevisions(): readonly unknown[] {
  return STORY_MEMORY_SOURCE_KEYS.map((artifactType) => ({
    artifactType,
    artifactId: randomUUID(),
    revisionNo: 1,
  }));
}

/** 读取 Story Bible 当前版本行的七类真实 artifact / revision 引用。 */
async function versionSourceRevisions(
  fixture: Fixture,
): Promise<Array<{ artifactType: string; artifactId: string; revisionNo: number }>> {
  const rows = await db.$queryRawUnsafe<
    Array<{
      conceptArtifactId: string;
      conceptRevisionNo: number;
      worldArtifactId: string;
      worldRevisionNo: number;
      charactersArtifactId: string;
      charactersRevisionNo: number;
      plotArtifactId: string;
      plotRevisionNo: number;
      masterOutlineArtifactId: string;
      masterOutlineRevisionNo: number;
      volumeOutlineArtifactId: string;
      volumeOutlineRevisionNo: number;
      chapterOutlineArtifactId: string;
      chapterOutlineRevisionNo: number;
    }>
  >(
    `SELECT "concept_artifact_id" AS "conceptArtifactId", "concept_revision_no" AS "conceptRevisionNo",
            "world_artifact_id" AS "worldArtifactId", "world_revision_no" AS "worldRevisionNo",
            "characters_artifact_id" AS "charactersArtifactId", "characters_revision_no" AS "charactersRevisionNo",
            "plot_artifact_id" AS "plotArtifactId", "plot_revision_no" AS "plotRevisionNo",
            "master_outline_artifact_id" AS "masterOutlineArtifactId", "master_outline_revision_no" AS "masterOutlineRevisionNo",
            "volume_outline_artifact_id" AS "volumeOutlineArtifactId", "volume_outline_revision_no" AS "volumeOutlineRevisionNo",
            "chapter_outline_artifact_id" AS "chapterOutlineArtifactId", "chapter_outline_revision_no" AS "chapterOutlineRevisionNo"
       FROM "story_bible_versions"
      WHERE "story_bible_id" = $1::uuid AND "version_no" = 1`,
    fixture.chain.storyBibleId,
  );
  const row = rows[0];
  if (row === undefined) {
    throw new Error('story bible version 1 missing');
  }
  return [
    {
      artifactType: 'concept',
      artifactId: row.conceptArtifactId,
      revisionNo: row.conceptRevisionNo,
    },
    { artifactType: 'world', artifactId: row.worldArtifactId, revisionNo: row.worldRevisionNo },
    {
      artifactType: 'characters',
      artifactId: row.charactersArtifactId,
      revisionNo: row.charactersRevisionNo,
    },
    { artifactType: 'plot', artifactId: row.plotArtifactId, revisionNo: row.plotRevisionNo },
    {
      artifactType: 'master_outline',
      artifactId: row.masterOutlineArtifactId,
      revisionNo: row.masterOutlineRevisionNo,
    },
    {
      artifactType: 'volume_outline',
      artifactId: row.volumeOutlineArtifactId,
      revisionNo: row.volumeOutlineRevisionNo,
    },
    {
      artifactType: 'chapter_outline',
      artifactId: row.chapterOutlineArtifactId,
      revisionNo: row.chapterOutlineRevisionNo,
    },
  ];
}

/** 直接 INSERT 一条合法修订候选（R-B guard 会完整校验来源链）。 */
async function insertRevisionCandidate(
  fixture: Fixture,
  input: {
    readonly candidateId: string;
    readonly runId: string;
    readonly issueId: string;
    readonly content?: string;
    readonly sourceSnapshotDigest?: string;
  },
): Promise<string> {
  const id = randomUUID();
  const content = input.content ?? `${C1_LONG_TEXT}修订候选正文`;
  await db.$executeRawUnsafe(
    `INSERT INTO "${REVISION_TABLE}"
       ("id", "author_id", "work_id", "chapter_id", "source_candidate_id", "source_run_id",
        "source_issue_id", "source_story_bible_id", "source_story_bible_version_no",
        "source_snapshot_digest", "source_revisions", "agent_name", "agent_version",
        "provider", "model", "content", "word_count", "content_digest",
        "addressed_issue_evidence", "change_summary", "status")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
             $7::uuid, $8::uuid, 1, $9, $10::jsonb, 'novel.continuity.revision', '1.0.0',
             'mock', 'mock-model', $11, $12, $13, $14, '修订摘要。', 'candidate')`,
    id,
    authorId,
    fixture.chain.workId,
    fixture.chapterId,
    input.candidateId,
    input.runId,
    input.issueId,
    fixture.chain.storyBibleId,
    input.sourceSnapshotDigest ?? digest64(),
    JSON.stringify(await versionSourceRevisions(fixture)),
    content,
    countWords(content),
    digest64(),
    EVIDENCE,
  );
  return id;
}

/** 一步：候选 + 结论 + 修订候选。 */
async function seedRevision(
  fixture: Fixture,
  candidateId: string,
  options: { readonly content?: string; readonly issueCount?: number } = {},
): Promise<{ revisionCandidateId: string; conclusion: SeededConclusion }> {
  const conclusion = await seedConclusion(fixture, candidateId, options.issueCount ?? 1);
  const revisionCandidateId = await insertRevisionCandidate(fixture, {
    candidateId,
    runId: conclusion.runId,
    issueId: conclusion.issueIds[0]!,
    ...(options.content === undefined ? {} : { content: options.content }),
  });
  return { revisionCandidateId, conclusion };
}

function commit(
  fixture: Fixture,
  revisionCandidateId: string,
  overrides: {
    readonly authorId?: string;
    readonly workId?: string;
    readonly chapterId?: string;
    readonly expectedSourceCandidateId?: string;
    readonly expectedRunId?: string;
    readonly expectedIssueId?: string;
  } = {},
) {
  return commitNovelContinuityRevisionAsChapterVersion({
    db,
    authorId: overrides.authorId ?? authorId,
    workId: overrides.workId ?? fixture.chain.workId,
    chapterId: overrides.chapterId ?? fixture.chapterId,
    revisionCandidateId,
    ...(overrides.expectedSourceCandidateId === undefined
      ? {}
      : { expectedSourceCandidateId: overrides.expectedSourceCandidateId }),
    ...(overrides.expectedRunId === undefined ? {} : { expectedRunId: overrides.expectedRunId }),
    ...(overrides.expectedIssueId === undefined
      ? {}
      : { expectedIssueId: overrides.expectedIssueId }),
  });
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as Error & { readonly code?: string; readonly status?: number };
    expect(candidate.code).toBe(code);
    return candidate;
  }
  throw new Error(`expected ${code}, but the call resolved`);
}

/** 零副作用快照：版本 / 候选 / 章节 / 修订候选 / 审计 / task。 */
async function writeSnapshot(workId: string, chapterId: string) {
  return {
    versions: await db.chapterVersion.findMany({
      where: { workId, chapterId },
      select: { id: true, versionNo: true, source: true, content: true, wordCount: true },
      orderBy: { versionNo: 'asc' },
    }),
    candidates: await db.chapterCandidate.findMany({
      where: { workId, chapterId },
      select: { id: true, status: true, content: true, wordCount: true },
      orderBy: { id: 'asc' },
    }),
    chapter: await db.chapter.findUniqueOrThrow({
      where: { id: chapterId },
      select: { status: true },
    }),
    revisionCandidates: await db.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS "count" FROM "${REVISION_TABLE}" WHERE "work_id" = $1::uuid`,
      workId,
    ),
    audits: await db.auditLog.count({
      where: { action: AUDIT_ACTIONS.CHAPTER_REVISION_CANDIDATE_COMMITTED, targetId: chapterId },
    }),
    tasks: await db.generationTask.count({ where: { workId } }),
  };
}

async function commitAuditRows(chapterId: string) {
  return db.auditLog.findMany({
    where: { action: AUDIT_ACTIONS.CHAPTER_REVISION_CANDIDATE_COMMITTED, targetId: chapterId },
    orderBy: { createdAt: 'asc' },
  });
}

describe('合法提交', () => {
  it('1. 生成新正式版本：versionNo / parent / 正文 / 字数 / source 三列精确', async () => {
    const fixture = await seedFixture();
    const revisionContent = `${C1_LONG_TEXT}\n\n修订后的结尾：灯火熄灭。\n`;
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!, {
      content: revisionContent,
    });

    const result = await commit(fixture, seeded.revisionCandidateId);

    expect(result.deduplicated).toBe(false);
    expect(result.versionNo).toBe(1);
    expect(result.chapterStatus).toBe('in_review');
    expect(result.sourceCandidateId).toBe(fixture.candidateIds[0]);
    expect(result.revisionCandidateId).toBe(seeded.revisionCandidateId);
    expect(result.wordCount).toBe(countWords(revisionContent));

    const version = await db.chapterVersion.findUniqueOrThrow({ where: { id: result.versionId } });
    expect(version).toMatchObject({
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      versionNo: 1,
      source: 'revision',
      sourceCandidateId: fixture.candidateIds[0],
      sourceRevisionCandidateId: seeded.revisionCandidateId,
      parentVersionId: null,
      createdBy: authorId,
    });
    // 逐字节复制：不 trim、不归一、不重新生成
    expect(version.content).toBe(revisionContent);
    expect(Buffer.from(version.content, 'utf8').equals(Buffer.from(revisionContent, 'utf8'))).toBe(
      true,
    );
    expect(version.wordCount).toBe(countWords(revisionContent));
  });

  it('2. 来源候选只迁移一次 candidate → adopted，修订候选保持 candidate', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);

    await commit(fixture, seeded.revisionCandidateId);

    const sourceCandidate = await db.chapterCandidate.findUniqueOrThrow({
      where: { id: fixture.candidateIds[0]! },
    });
    expect(sourceCandidate.status).toBe('adopted');

    const revision = await db.$queryRawUnsafe<Array<{ status: string; content: string }>>(
      `SELECT "status", "content" FROM "${REVISION_TABLE}" WHERE "id" = $1::uuid`,
      seeded.revisionCandidateId,
    );
    expect(revision[0]?.status).toBe('candidate');
    expect(revision[0]?.content).toBe(`${C1_LONG_TEXT}修订候选正文`);
  });

  it('3. 章节 → in_review；审计恰一条且只含白名单字段，不含正文', async () => {
    const fixture = await seedFixture();
    const marker = '唯一标记短语-修订提交';
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!, {
      content: `${marker}${C1_LONG_TEXT}`,
    });
    expect((await db.chapter.findUniqueOrThrow({ where: { id: fixture.chapterId } })).status).toBe(
      'planned',
    );

    const result = await commit(fixture, seeded.revisionCandidateId);

    expect((await db.chapter.findUniqueOrThrow({ where: { id: fixture.chapterId } })).status).toBe(
      'in_review',
    );
    const rows = await commitAuditRows(fixture.chapterId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(authorId);
    const detail = rows[0]?.detail as Record<string, unknown>;
    expect(Object.keys(detail).sort()).toEqual(
      [
        'chapterId',
        'revisionCandidateId',
        'sourceCandidateId',
        'versionId',
        'versionNo',
        'wordCount',
        'workId',
      ].sort(),
    );
    expect(detail).toMatchObject({
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      sourceCandidateId: fixture.candidateIds[0],
      revisionCandidateId: seeded.revisionCandidateId,
      versionId: result.versionId,
      versionNo: 1,
      wordCount: result.wordCount,
    });
    expect(JSON.stringify(rows)).not.toContain(marker);
  });
});

describe('幂等', () => {
  it('4. 同修订候选重放：同版本、deduplicated=true、无新版本 / 审计', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);

    const first = await commit(fixture, seeded.revisionCandidateId);
    const auditsAfterFirst = (await commitAuditRows(fixture.chapterId)).length;

    const second = await commit(fixture, seeded.revisionCandidateId);

    expect(second.deduplicated).toBe(true);
    expect(second.versionId).toBe(first.versionId);
    expect(second.versionNo).toBe(first.versionNo);
    expect(second.wordCount).toBe(first.wordCount);
    expect(second.chapterStatus).toBe('in_review');
    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
    expect((await commitAuditRows(fixture.chapterId)).length).toBe(auditsAfterFirst);
  });

  it('5. 章节后来 finalized，重复提交仍幂等返回既有版本', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);

    const first = await commit(fixture, seeded.revisionCandidateId);
    await db.chapter.update({ where: { id: fixture.chapterId }, data: { status: 'finalized' } });

    const second = await commit(fixture, seeded.revisionCandidateId);

    expect(second.deduplicated).toBe(true);
    expect(second.versionId).toBe(first.versionId);
    expect(second.chapterStatus).toBe('finalized');
    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
  });
});

describe('404 / 409 拒绝', () => {
  it('6. 不存在 / 跨作者 / 错 Work / 错 Chapter / 错链统一 404', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const otherWork = await seedC1Work(db, otherAuthorId);
    chains.push(otherWork);
    const otherChapter = await seedC1Chapter(db, otherWork);

    const cases: Array<Parameters<typeof commit>[2]> = [
      { authorId: otherAuthorId },
      { workId: randomUUID() },
      { workId: otherWork.workId },
      { chapterId: randomUUID() },
      { chapterId: otherChapter.chapterId },
    ];
    for (const overrides of cases) {
      const error = await expectCode(
        commit(fixture, seeded.revisionCandidateId, overrides),
        'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND',
      );
      expect((error as { status?: number }).status).toBe(404);
    }

    // 随机不存在的修订候选
    const missing = await expectCode(
      commit(fixture, randomUUID()),
      'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND',
    );
    expect((missing as { status?: number }).status).toBe(404);

    // 跨链：把另一 Work 的合法修订候选拿到本作品提交 → 404
    const otherFixture = await seedFixture();
    const otherSeeded = await seedRevision(otherFixture, otherFixture.candidateIds[0]!);
    await expectCode(
      commit(fixture, otherSeeded.revisionCandidateId),
      'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND',
    );

    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(0);
    expect(await db.chapterVersion.count({ where: { chapterId: otherFixture.chapterId } })).toBe(0);
  });

  it('7. 章节 finalized / abandoned：首次提交 409 且零写入', async () => {
    for (const status of ['finalized', 'abandoned'] as const) {
      const fixture = await seedFixture();
      const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
      await db.chapter.update({ where: { id: fixture.chapterId }, data: { status } });
      const before = await writeSnapshot(fixture.chain.workId, fixture.chapterId);

      const error = await expectCode(
        commit(fixture, seeded.revisionCandidateId),
        'CHAPTER_STATE_INVALID_FOR_ADOPTION',
      );
      expect((error as { status?: number }).status).toBe(409);

      const after = await writeSnapshot(fixture.chain.workId, fixture.chapterId);
      expect(after).toEqual(before);
      expect(after.versions).toHaveLength(0);
      expect(after.audits).toBe(0);
    }
  });

  it('8. 来源候选已被普通采纳 → 409 SOURCE_CHANGED 且零写入', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const adopted = await adoptChapterCandidate({
      db,
      workId: fixture.chain.workId,
      chapterId: fixture.chapterId,
      candidateId: fixture.candidateIds[0]!,
      authorId,
    });
    expect(adopted.versionNo).toBe(1);
    const before = await writeSnapshot(fixture.chain.workId, fixture.chapterId);

    const error = await expectCode(
      commit(fixture, seeded.revisionCandidateId),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect((error as { status?: number }).status).toBe(409);

    const after = await writeSnapshot(fixture.chain.workId, fixture.chapterId);
    expect(after).toEqual(before);
    expect(after.versions).toHaveLength(1);
    expect(after.versions[0]?.source).toBe('ai');
    expect(after.candidates[0]?.status).toBe('adopted');
    expect(after.audits).toBe(0);
  });

  it('9. 两个修订候选共用同一来源候选：第一个成功，第二个 409', async () => {
    const fixture = await seedFixture();
    const conclusion = await seedConclusion(fixture, fixture.candidateIds[0]!, 2);
    const firstRevision = await insertRevisionCandidate(fixture, {
      candidateId: fixture.candidateIds[0]!,
      runId: conclusion.runId,
      issueId: conclusion.issueIds[0]!,
      content: `${C1_LONG_TEXT}第一个修订`,
    });
    const secondRevision = await insertRevisionCandidate(fixture, {
      candidateId: fixture.candidateIds[0]!,
      runId: conclusion.runId,
      issueId: conclusion.issueIds[1]!,
      content: `${C1_LONG_TEXT}第二个修订`,
    });

    const first = await commit(fixture, firstRevision);
    expect(first.deduplicated).toBe(false);

    const error = await expectCode(
      commit(fixture, secondRevision),
      'CONTINUITY_REVISION_SOURCE_CHANGED',
    );
    expect((error as { status?: number }).status).toBe(409);

    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
    expect((await commitAuditRows(fixture.chapterId)).length).toBe(1);
    const revisionRows = await db.$queryRawUnsafe<Array<{ status: string }>>(
      `SELECT "status" FROM "${REVISION_TABLE}" WHERE "work_id" = $1::uuid`,
      fixture.chain.workId,
    );
    expect(revisionRows).toHaveLength(2);
    expect(revisionRows.every((row) => row.status === 'candidate')).toBe(true);
  });
});

describe('期望归属（R-E-B 原子匹配）', () => {
  it('17. expected source candidate / run / issue 全部精确匹配时才提交', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);

    const result = await commit(fixture, seeded.revisionCandidateId, {
      expectedSourceCandidateId: fixture.candidateIds[0]!,
      expectedRunId: seeded.conclusion.runId,
      expectedIssueId: seeded.conclusion.issueIds[0]!,
    });

    expect(result.deduplicated).toBe(false);
    expect(result.sourceCandidateId).toBe(fixture.candidateIds[0]);
    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
  });

  it('18. expected source candidate / run / issue 任一错链 → 404 零写入', async () => {
    const fixture = await seedFixture(2);
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const before = await writeSnapshot(fixture.chain.workId, fixture.chapterId);

    const cases = [
      { expectedSourceCandidateId: fixture.candidateIds[1]! },
      { expectedSourceCandidateId: randomUUID() },
      { expectedRunId: randomUUID() },
      { expectedIssueId: randomUUID() },
      { expectedRunId: seeded.conclusion.issueIds[0]! },
    ];
    for (const overrides of cases) {
      const error = await expectCode(
        commit(fixture, seeded.revisionCandidateId, overrides),
        'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND',
      );
      expect((error as { status?: number }).status, JSON.stringify(overrides)).toBe(404);
    }

    const malformed = await expectCode(
      commit(fixture, seeded.revisionCandidateId, { expectedRunId: 'not-a-uuid' }),
      'VALIDATION_FAILED',
    );
    expect((malformed as { status?: number }).status).toBe(400);

    const after = await writeSnapshot(fixture.chain.workId, fixture.chapterId);
    expect(after).toEqual(before);
    expect(after.versions).toHaveLength(0);
    expect(after.audits).toBe(0);
  });
});

describe('并发', () => {
  it('10. 并发同修订候选：最终只有一个正式版本与一条审计', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);

    const results = await Promise.allSettled([
      commit(fixture, seeded.revisionCandidateId),
      commit(fixture, seeded.revisionCandidateId),
    ]);
    const fulfilled = results.filter(
      (item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof commit>>> =>
        item.status === 'fulfilled',
    );
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const item of results) {
      if (item.status === 'rejected') {
        expect(item.reason).toMatchObject({ code: 'CHAPTER_VERSION_CONFLICT' });
      }
    }

    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
    expect((await commitAuditRows(fixture.chapterId)).length).toBe(1);
    expect(new Set(fulfilled.map((item) => item.value.versionId)).size).toBe(1);
  });

  it('11. 并发同章节不同来源候选：版本号 1 / 2 连续且各自唯一', async () => {
    const fixture = await seedFixture(2);
    const firstRevision = await seedRevision(fixture, fixture.candidateIds[0]!);
    const secondRevision = await seedRevision(fixture, fixture.candidateIds[1]!);

    const [a, b] = await Promise.all([
      commit(fixture, firstRevision.revisionCandidateId),
      commit(fixture, secondRevision.revisionCandidateId),
    ]);

    expect([a.versionNo, b.versionNo].sort((x, y) => x - y)).toEqual([1, 2]);
    expect(a.versionId).not.toBe(b.versionId);
    const versions = await db.chapterVersion.findMany({
      where: { chapterId: fixture.chapterId },
      orderBy: { versionNo: 'asc' },
      select: { versionNo: true, parentVersionId: true, sourceRevisionCandidateId: true },
    });
    expect(versions.map((row) => row.versionNo)).toEqual([1, 2]);
    expect(versions[0]?.parentVersionId).toBeNull();
    expect(versions[1]?.parentVersionId).not.toBeNull();
    expect(new Set(versions.map((row) => row.sourceRevisionCandidateId)).size).toBe(2);
    expect((await commitAuditRows(fixture.chapterId)).length).toBe(2);
    const candidates = await db.chapterCandidate.findMany({
      where: { chapterId: fixture.chapterId },
      select: { status: true },
    });
    expect(candidates.every((row) => row.status === 'adopted')).toBe(true);
  });
});

describe('数据库兜底', () => {
  it('12. source 与两列来源组合由 CHECK 拒绝（ai 缺来源 / revision 缺任一 / human 带来源）', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const content = C1_LONG_TEXT;
    const wordCount = countWords(content);

    const insertVersion = (
      source: string,
      sourceCandidateId: string | null,
      sourceRevisionCandidateId: string | null,
    ) =>
      db.$executeRawUnsafe(
        `INSERT INTO "chapter_versions"
           ("id", "work_id", "chapter_id", "version_no", "content", "word_count", "source",
            "source_candidate_id", "source_revision_candidate_id", "created_by")
         VALUES ($1::uuid, $2::uuid, $3::uuid, 99, $4, $5, $6, $7, $8, $9::uuid)`,
        randomUUID(),
        fixture.chain.workId,
        fixture.chapterId,
        content,
        wordCount,
        source,
        sourceCandidateId,
        sourceRevisionCandidateId,
        authorId,
      );

    await expect(insertVersion('ai', null, null)).rejects.toThrow();
    await expect(insertVersion('revision', fixture.candidateIds[0]!, null)).rejects.toThrow();
    await expect(insertVersion('revision', null, seeded.revisionCandidateId)).rejects.toThrow();
    await expect(insertVersion('human', fixture.candidateIds[0]!, null)).rejects.toThrow();
    await expect(insertVersion('human', null, seeded.revisionCandidateId)).rejects.toThrow();
    await expect(insertVersion('unknown', null, null)).rejects.toThrow();

    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(0);
  });

  it('13. 跨 Work / Chapter 的修订候选复合外键直接写库拒绝', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const otherFixture = await seedFixture();
    const otherSeeded = await seedRevision(otherFixture, otherFixture.candidateIds[0]!);
    const content = C1_LONG_TEXT;

    // 本 Work / Chapter 行 + 另一 Work 的修订候选 id → 复合外键失败
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "chapter_versions"
           ("id", "work_id", "chapter_id", "version_no", "content", "word_count", "source",
            "source_candidate_id", "source_revision_candidate_id", "created_by")
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4, $5, 'revision', $6::uuid, $7::uuid, $8::uuid)`,
        randomUUID(),
        fixture.chain.workId,
        fixture.chapterId,
        content,
        countWords(content),
        fixture.candidateIds[0],
        otherSeeded.revisionCandidateId,
        authorId,
      ),
    ).rejects.toThrow(/foreign key|外键|violates/i);

    // 换成同 Work 另一 Chapter 的修订候选同样失败
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "chapter_versions"
           ("id", "work_id", "chapter_id", "version_no", "content", "word_count", "source",
            "source_candidate_id", "source_revision_candidate_id", "created_by")
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4, $5, 'revision', $6::uuid, $7::uuid, $8::uuid)`,
        randomUUID(),
        fixture.chain.workId,
        otherFixture.chapterId,
        content,
        countWords(content),
        fixture.candidateIds[0],
        seeded.revisionCandidateId,
        authorId,
      ),
    ).rejects.toThrow();

    expect(await db.chapterVersion.count({ where: { workId: fixture.chain.workId } })).toBe(0);
    expect(await db.chapterVersion.count({ where: { workId: otherFixture.chain.workId } })).toBe(0);
  });

  it('14. UPDATE / DELETE chapter_versions 仍被 append-only 触发器拒绝', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const result = await commit(fixture, seeded.revisionCandidateId);

    await expect(
      db.$executeRawUnsafe(
        'UPDATE "chapter_versions" SET "version_no" = 99 WHERE "id" = $1::uuid',
        result.versionId,
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.$executeRawUnsafe(
        `UPDATE "chapter_versions" SET "content" = '被篡改' WHERE "id" = $1::uuid`,
        result.versionId,
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.$executeRawUnsafe(
        'DELETE FROM "chapter_versions" WHERE "id" = $1::uuid',
        result.versionId,
      ),
    ).rejects.toThrow(/append-only/);

    const version = await db.chapterVersion.findUniqueOrThrow({ where: { id: result.versionId } });
    expect(version.versionNo).toBe(1);
    expect(version.source).toBe('revision');
  });
});

describe('回归与失败零写入', () => {
  it('15. 既有 AI 采纳与 human 保存路径仍可用，且 source 组合不受影响', async () => {
    const aiFixture = await seedFixture();
    const aiAdopted = await adoptChapterCandidate({
      db,
      workId: aiFixture.chain.workId,
      chapterId: aiFixture.chapterId,
      candidateId: aiFixture.candidateIds[0]!,
      authorId,
    });
    const aiVersion = await db.chapterVersion.findUniqueOrThrow({
      where: { id: aiAdopted.versionId },
    });
    expect(aiVersion).toMatchObject({
      source: 'ai',
      sourceCandidateId: aiFixture.candidateIds[0],
      sourceRevisionCandidateId: null,
    });

    const humanFixture = await seedFixture();
    const human = await saveHumanChapterVersion({
      db,
      workId: humanFixture.chain.workId,
      chapterId: humanFixture.chapterId,
      authorId,
      content: C1_LONG_TEXT,
      baseVersionId: null,
    });
    const humanVersion = await db.chapterVersion.findUniqueOrThrow({
      where: { id: human.versionId },
    });
    expect(humanVersion).toMatchObject({
      source: 'human',
      sourceCandidateId: null,
      sourceRevisionCandidateId: null,
      versionNo: 1,
    });
    expect(humanVersion.content).toBe(C1_LONG_TEXT);
  });

  it('16. 审计写入失败 → 版本 / 候选状态 / 章节状态全部回滚', async () => {
    const fixture = await seedFixture();
    const seeded = await seedRevision(fixture, fixture.candidateIds[0]!);
    const before = await writeSnapshot(fixture.chain.workId, fixture.chapterId);

    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_block_revision_commit_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'chapter.revision_candidate_committed' THEN
          RAISE EXCEPTION 'test: blocked revision commit audit';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER test_block_revision_commit_audit_trigger
        BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION test_block_revision_commit_audit()
    `);

    try {
      await expect(commit(fixture, seeded.revisionCandidateId)).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS test_block_revision_commit_audit_trigger ON audit_logs',
      );
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_block_revision_commit_audit()');
    }

    const after = await writeSnapshot(fixture.chain.workId, fixture.chapterId);
    expect(after).toEqual(before);
    expect(after.versions).toHaveLength(0);
    expect(after.candidates[0]?.status).toBe('candidate');
    expect(after.chapter.status).toBe('planned');
    expect(after.audits).toBe(0);

    // 去掉拦截后可以正常提交（证明失败只是审计导致的整体回滚）
    const result = await commit(fixture, seeded.revisionCandidateId);
    expect(result.versionNo).toBe(1);
    expect(await db.chapterVersion.count({ where: { chapterId: fixture.chapterId } })).toBe(1);
  });
});
