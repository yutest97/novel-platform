/**
 * C1-B-D-D-D-C：Work 绑定初始化 UI 的纯逻辑与页面静态断言。
 *
 * 覆盖区域状态、初始化门禁、404 判定、Work 标题回退、固定中文文案、错误兜底，
 * 以及页面确实使用现有三个 client、AbortController、in-flight ref 与安全链接。
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ApiError } from '../src/lib/api.js';
import {
  NOVEL_BINDING_UNKNOWN_ERROR,
  canInitializeNovelBinding,
  isNovelBindingMissingError,
  novelBindingArtifactText,
  novelBindingBoundAtText,
  novelBindingErrorText,
  novelBindingRevisionText,
  novelBindingWorkTitle,
  resolveNovelBindingAreaState,
} from '../src/lib/novel-binding-view.js';

const WORK_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ID = 'abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_WORK_ID = '33333333-3333-4333-8333-333333333333';

const PAGE_SOURCE = readFileSync(
  new URL('../app/novel-runs/[runId]/page.tsx', import.meta.url),
  'utf8',
);

describe('resolveNovelBindingAreaState', () => {
  it('run 未完成 → waiting，且优先于其它标记', () => {
    expect(
      resolveNovelBindingAreaState({
        runCompleted: false,
        loading: true,
        bound: true,
        failed: true,
      }),
    ).toBe('waiting');
    expect(
      resolveNovelBindingAreaState({
        runCompleted: false,
        loading: false,
        bound: false,
        failed: false,
      }),
    ).toBe('waiting');
  });

  it('已完成 → loading / bound / unbound / unavailable', () => {
    expect(
      resolveNovelBindingAreaState({
        runCompleted: true,
        loading: true,
        bound: false,
        failed: false,
      }),
    ).toBe('loading');
    expect(
      resolveNovelBindingAreaState({
        runCompleted: true,
        loading: false,
        bound: true,
        failed: false,
      }),
    ).toBe('bound');
    expect(
      resolveNovelBindingAreaState({
        runCompleted: true,
        loading: false,
        bound: false,
        failed: false,
      }),
    ).toBe('unbound');
    expect(
      resolveNovelBindingAreaState({
        runCompleted: true,
        loading: false,
        bound: false,
        failed: true,
      }),
    ).toBe('unavailable');
  });
});

describe('isNovelBindingMissingError', () => {
  it('只认 NOVEL_RUN_WORK_BINDING_NOT_FOUND', () => {
    expect(isNovelBindingMissingError(new ApiError('NOVEL_RUN_WORK_BINDING_NOT_FOUND', 404))).toBe(
      true,
    );
  });

  it('其它 404、其它错误码与普通异常都不误判', () => {
    expect(isNovelBindingMissingError(new ApiError('NOT_FOUND', 404))).toBe(false);
    expect(isNovelBindingMissingError(new ApiError('NOVEL_RUN_NOT_FOUND', 404))).toBe(false);
    expect(isNovelBindingMissingError(new ApiError('INTERNAL_ERROR', 500))).toBe(false);
    expect(isNovelBindingMissingError(new Error('boom'))).toBe(false);
    expect(isNovelBindingMissingError('NOVEL_RUN_WORK_BINDING_NOT_FOUND')).toBe(false);
    expect(isNovelBindingMissingError(null)).toBe(false);
  });
});

describe('canInitializeNovelBinding', () => {
  const works = [{ id: WORK_ID }, { id: OTHER_WORK_ID }];

  it('只有 completed + 未绑定 + 合法 Work + 空闲才允许', () => {
    expect(
      canInitializeNovelBinding({
        runCompleted: true,
        bound: false,
        loading: false,
        inFlight: false,
        selectedWorkId: WORK_ID,
        works,
      }),
    ).toBe(true);
  });

  it('未完成 / 已绑定 / loading / in-flight / 未选择 / 非法 Work / 列表未加载分别禁用', () => {
    const base = {
      runCompleted: true,
      bound: false,
      loading: false,
      inFlight: false,
      selectedWorkId: WORK_ID,
      works,
    };
    expect(canInitializeNovelBinding({ ...base, runCompleted: false })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, bound: true })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, loading: true })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, inFlight: true })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, selectedWorkId: '' })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, selectedWorkId: 'not-a-work' })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, works: null })).toBe(false);
    expect(canInitializeNovelBinding({ ...base, works: [] })).toBe(false);
  });
});

describe('novelBindingWorkTitle', () => {
  it('命中返回 title，未命中或空标题回退安全短 id', () => {
    expect(novelBindingWorkTitle([{ id: WORK_ID, title: '寒山志' }], WORK_ID)).toBe('寒山志');
    expect(novelBindingWorkTitle([{ id: WORK_ID, title: '寒山志' }], OTHER_WORK_ID)).toBe(
      `作品 ${OTHER_WORK_ID.slice(0, 8)}`,
    );
    expect(novelBindingWorkTitle([{ id: WORK_ID, title: '  ' }], WORK_ID)).toBe(
      `作品 ${WORK_ID.slice(0, 8)}`,
    );
    expect(novelBindingWorkTitle(null, WORK_ID)).toBe(`作品 ${WORK_ID.slice(0, 8)}`);
  });
});

describe('绑定摘要固定文案', () => {
  it('artifact 文案只使用 chapterOutlineArtifactId 的安全短 id', () => {
    expect(novelBindingArtifactText({ chapterOutlineArtifactId: ARTIFACT_ID })).toBe(
      '章节结构候选：abcd1234…',
    );
    expect(novelBindingArtifactText({ chapterOutlineArtifactId: ARTIFACT_ID })).not.toContain(
      WORK_ID,
    );
    expect(novelBindingArtifactText({ chapterOutlineArtifactId: ARTIFACT_ID })).not.toContain(
      ARTIFACT_ID,
    );
  });

  it('revision 使用固定中文', () => {
    expect(novelBindingRevisionText({ chapterOutlineRevisionNo: 3 })).toBe('章节结构候选版本：v3');
  });

  it('时间使用固定中文，畸形时间显示占位', () => {
    const text = novelBindingBoundAtText('2026-11-13T03:04:05.000Z');
    expect(text.startsWith('绑定时间：')).toBe(true);
    expect(text).not.toContain('2026-11-13T03:04:05.000Z');
    expect(novelBindingBoundAtText('not-a-date')).toBe('绑定时间：—');
  });
});

describe('novelBindingErrorText', () => {
  it('稳定错误使用映射文案，不回显异常正文', () => {
    expect(novelBindingErrorText(new ApiError('NOVEL_RUN_NOT_COMPLETED', 409))).toBe(
      '规划尚未完成，不能绑定作品',
    );
    expect(novelBindingErrorText(new ApiError('NOVEL_ARTIFACT_DEPENDENCY_REQUIRED', 409))).toBe(
      '缺少已批准的前置故事候选',
    );
    expect(novelBindingErrorText(new ApiError('WORK_ALREADY_BOUND', 409))).toBe(
      '该作品已由其它规划初始化',
    );
  });

  it('未知错误与畸形值使用固定兜底', () => {
    expect(novelBindingErrorText(new Error('SQLSTATE 23505 secret'))).toBe(
      NOVEL_BINDING_UNKNOWN_ERROR,
    );
    expect(novelBindingErrorText('boom')).toBe(NOVEL_BINDING_UNKNOWN_ERROR);
    expect(novelBindingErrorText(null)).toBe(NOVEL_BINDING_UNKNOWN_ERROR);
  });
});

describe('run 页静态约束', () => {
  it('使用三个现有 client、AbortController、in-flight ref，且不注入 HTML', () => {
    expect(PAGE_SOURCE).toContain('fetchNovelRunWorkBinding(');
    expect(PAGE_SOURCE).toContain('fetchWorks(');
    expect(PAGE_SOURCE).toContain('initializeNovelRunWork(');
    expect(PAGE_SOURCE).toContain('new AbortController()');
    expect(PAGE_SOURCE).toContain('initInFlightRef');
    expect(PAGE_SOURCE).toContain('bindingSeqRef');
    expect(PAGE_SOURCE).toContain('<NovelBindingSection');
    // 文件头注释会提到该属性名；断言的是没有作为 JSX 属性使用。
    expect(PAGE_SOURCE).not.toContain('dangerouslySetInnerHTML=');
    expect(PAGE_SOURCE).not.toContain('localStorage.setItem');
  });

  it('Story Bible 入口只使用 binding.workId', () => {
    expect(PAGE_SOURCE).toContain('`/works/${binding.workId}/story-bible`');
    expect(PAGE_SOURCE).not.toContain('/works/${run.');
  });

  it('绑定摘要渲染 artifact 短 id，且不复用 Work / run id 冒充', () => {
    expect(PAGE_SOURCE).toContain('data-testid="novel-binding-artifact"');
    expect(PAGE_SOURCE).toContain('novelBindingArtifactText(binding)');
    expect(PAGE_SOURCE).not.toMatch(/novel-binding-artifact[\s\S]{0,120}binding\.workId/);
    expect(PAGE_SOURCE).not.toMatch(/novel-binding-artifact[\s\S]{0,120}binding\.runId/);
  });
});
