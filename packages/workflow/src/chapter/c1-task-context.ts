/**
 * C1-C-G-REV-01：C1 路由的 `task_contexts` 实际来源。
 *
 * C1 Composer / Writer 读取的是 completed bound run、Story Bible 当前版本、
 * Chapter Outline 当前 revision、七类 approved 当前 revision 与前章 finalized
 * 摘要——不是 legacy `buildChapterDraftContext` 的 direction / Entity。
 *
 * 因此 C1 路径必须写自己的来源行：只记安全引用与计数，snippet ≤ 500，
 * 不写 prompt、正文、Key、Cookie；重试仍由调用方先删后插，rank 稳定。
 */

import type { Prisma } from '@novel/db';

import { COMPOSER_SOURCE_KEYS, loadComposerSources } from '../novel/chapter-composer-service.js';
import type { ChapterStyle, ContextSource } from './types.js';

const MAX_SNIPPET = 500;

const RANK_CHAPTER = 1;
const RANK_STORY_BIBLE = 10;
const RANK_CHAPTER_OUTLINE = 20;
const RANK_SOURCE_REF_BASE = 30;
const RANK_PRIOR_SUMMARY_BASE = 40;

function clip(text: string): string {
  return text.length <= MAX_SNIPPET ? text : `${text.slice(0, MAX_SNIPPET - 1)}…`;
}

/** 读取 C1 真实来源并转换为 `task_contexts` 行（只读，不落库）。 */
export async function buildC1TaskContextSources(
  tx: Prisma.TransactionClient,
  input: {
    readonly authorId: string;
    readonly runId: string;
    readonly chapter: { readonly id: string; readonly chapterNo: number; readonly title: string };
    readonly style: ChapterStyle;
    readonly targetWords: number;
  },
): Promise<readonly ContextSource[]> {
  const sources = await loadComposerSources(tx, {
    authorId: input.authorId,
    runId: input.runId,
    chapterNo: input.chapter.chapterNo,
  });

  const rows: ContextSource[] = [
    {
      contextType: 'chapter',
      refId: input.chapter.id,
      snippet: clip(
        `第${input.chapter.chapterNo}章《${input.chapter.title}》｜目标 ${input.targetWords} 字｜视角：${input.style.pointOfView}｜节奏：${input.style.pacing}`,
      ),
      rank: RANK_CHAPTER,
    },
    {
      contextType: 'story_bible',
      refId: sources.storyBibleId,
      snippet: clip(
        `Story Bible v${sources.storyBibleVersionNo}｜nodes ${sources.nodes.length}｜前章摘要 ${sources.priorChapterSummaries.length}`,
      ),
      rank: RANK_STORY_BIBLE,
    },
    {
      contextType: 'chapter_outline',
      refId: sources.chapterOutlineArtifactId,
      snippet: clip(`Chapter Outline revision ${sources.chapterOutlineRevisionNo}`),
      rank: RANK_CHAPTER_OUTLINE,
    },
    ...COMPOSER_SOURCE_KEYS.map((key, index) => ({
      contextType: `source_ref:${key}`,
      refId: sources.sourceRefs[key].artifactId,
      snippet: clip(`${key} revision ${sources.sourceRefs[key].revisionNo}`),
      rank: RANK_SOURCE_REF_BASE + index,
    })),
    ...sources.priorChapterSummaries.map((_summary, index) => ({
      contextType: 'prior_chapter_summary',
      refId: null,
      // 只记序号，不写入摘要正文。
      snippet: clip(`前章摘要 ${index + 1}`),
      rank: RANK_PRIOR_SUMMARY_BASE + index,
    })),
  ];
  return rows;
}
