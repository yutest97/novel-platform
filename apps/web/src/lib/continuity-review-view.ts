/**
 * Continuity review 只读结果的展示层纯逻辑（C1-D-D-D-J）。
 *
 * 与 `chapter-review-view.ts` 同一定位：这里**不查库**、不依赖 React，只负责：
 * - 严格解析只读接口 `GET .../continuity-review` 的响应体；
 * - 与后端只读 DTO 保持一致的稳定类型（任务 / run / issue）。
 *
 * 严格性：
 * - 每一层只允许契约中的字段，未知字段、Symbol 键、缺失字段都整份拒绝；
 * - 状态、步骤、severity、category 必须命中白名单，未知值整份拒绝；
 * - run 的状态不变量（passed / finishedAt / issueCount / issues）必须自洽；
 * - 只返回重建后的白名单对象，绝不扩散调用方无关属性。
 *
 * 响应形状不合法时抛 `ContinuityReviewPayloadError`，调用方统一收敛为
 * `INTERNAL_ERROR`，不把半截 review 交给页面。
 */

/** `continuity.review` 任务状态（与后端 CHECK 同集合）。 */
export type ContinuityReviewTaskStatus =
  'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled';

/** 当前唯一的 workflow 步骤。 */
export type ContinuityReviewTaskStep = 'execute_continuity_review';

/** continuity review run 状态（与后端 CHECK 同集合）。 */
export type ContinuityReviewRunStatus = 'running' | 'succeeded' | 'failed';

/** 问题严重度。 */
export type ContinuityReviewSeverity = 'low' | 'medium' | 'high';

/** 问题类型（与 Agent / 数据库白名单一致）。 */
export type ContinuityReviewCategory =
  'realm' | 'power' | 'resource' | 'item' | 'knowledge' | 'timeline' | 'foreshadow';

const TASK_STATUSES: readonly ContinuityReviewTaskStatus[] = [
  'queued',
  'processing',
  'succeeded',
  'failed',
  'cancelled',
];

const TASK_STEPS: readonly ContinuityReviewTaskStep[] = ['execute_continuity_review'];

const RUN_STATUSES: readonly ContinuityReviewRunStatus[] = ['running', 'succeeded', 'failed'];

const SEVERITIES: readonly ContinuityReviewSeverity[] = ['low', 'medium', 'high'];

const CATEGORIES: readonly ContinuityReviewCategory[] = [
  'realm',
  'power',
  'resource',
  'item',
  'knowledge',
  'timeline',
  'foreshadow',
];

const TASK_KEYS = ['status', 'currentStep', 'errorCode'] as const;

const RUN_KEYS = [
  'id',
  'status',
  'passed',
  'issueCount',
  'memoryTruncated',
  'errorCode',
  'attemptNo',
  'createdAt',
  'startedAt',
  'finishedAt',
  'issues',
] as const;

const ISSUE_KEYS = [
  'id',
  'disposition',
  'severity',
  'category',
  'evidence',
  'explanation',
  'suggestion',
  'relatedFactIds',
  'relatedNodeKeys',
  'relatedChapterNos',
] as const;

const DISPOSITION_KEYS = ['decision', 'decidedAt'] as const;

const DISPOSITION_DECISIONS: readonly ContinuityIssueDispositionDecision[] = ['handled', 'ignored'];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 作者对一条 Continuity 问题的处置决定（与后端 CHECK 一致）。 */
export type ContinuityIssueDispositionDecision = 'handled' | 'ignored';

/** 作者处置投影：`null` 表示尚未处置。 */
export interface ContinuityIssueDisposition {
  readonly decision: ContinuityIssueDispositionDecision;
  readonly decidedAt: string;
}

/** 一条 Continuity 问题（只含契约字段）。 */
export interface ContinuityReviewIssueView {
  readonly id: string;
  readonly disposition: ContinuityIssueDisposition | null;
  readonly severity: ContinuityReviewSeverity;
  readonly category: ContinuityReviewCategory;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly relatedFactIds: readonly string[];
  readonly relatedNodeKeys: readonly string[];
  readonly relatedChapterNos: readonly number[];
}

/** 审阅任务视图（不含 id / requestId / inputSnapshot / 租约）。 */
export interface ContinuityReviewTaskView {
  readonly status: ContinuityReviewTaskStatus;
  readonly currentStep: ContinuityReviewTaskStep | null;
  readonly errorCode: string | null;
}

/** 一次审阅运行；`passed` 只有 `succeeded` 时非 null。 */
export interface ContinuityReviewRunView {
  readonly id: string;
  readonly status: ContinuityReviewRunStatus;
  readonly passed: boolean | null;
  readonly issueCount: number;
  readonly memoryTruncated: boolean;
  readonly errorCode: string | null;
  readonly attemptNo: number;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly issues: readonly ContinuityReviewIssueView[];
}

/** 候选对应的 continuity review 结果；`run === null` 表示已入队但尚未创建 run。 */
export interface ContinuityReviewView {
  readonly task: ContinuityReviewTaskView;
  readonly run: ContinuityReviewRunView | null;
}

/** 响应形状不合法（调用方转成稳定错误码，不向用户暴露细节）。 */
export class ContinuityReviewPayloadError extends Error {
  constructor() {
    super('连续性审阅结果响应格式不正确');
    this.name = 'ContinuityReviewPayloadError';
  }
}

function fail(): never {
  throw new ContinuityReviewPayloadError();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 精确字段集合：own string 属性必须与契约完全一致，Symbol 键一律拒绝。
 *
 * 用 `getOwnPropertyNames` 而不是 `Object.keys`，连不可枚举的自定义属性也拒绝；
 * 数量相等 + 逐个命中白名单同时覆盖“缺字段”和“多字段”两种情况。
 */
function exactRecord(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) {
    fail();
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    fail();
  }
  const names = Object.getOwnPropertyNames(value);
  if (names.length !== allowed.length) {
    fail();
  }
  for (const name of names) {
    if (!allowed.includes(name)) {
      fail();
    }
  }
  return value;
}

function requireString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value !== 'string' || value === '') {
    fail();
  }
  return value;
}

function requireNullableString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    fail();
  }
  return value;
}

function requireBoolean(source: Record<string, unknown>, key: string): boolean {
  const value = source[key];
  if (typeof value !== 'boolean') {
    fail();
  }
  return value;
}

function requireNullableBoolean(source: Record<string, unknown>, key: string): boolean | null {
  const value = source[key];
  if (value === null) {
    return null;
  }
  if (typeof value !== 'boolean') {
    fail();
  }
  return value;
}

function requireUuid(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    fail();
  }
  return value;
}

/** 正安全整数（attemptNo / 章节号）。 */
function requirePositiveSafeInteger(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail();
  }
  return value;
}

/** 非负安全整数（issueCount）。 */
function requireNonNegativeSafeInteger(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail();
  }
  return value;
}

/** ISO-8601 时间戳（只检查可解析性，不重排格式）。 */
function requireTimestamp(source: Record<string, unknown>, key: string): string {
  const value = requireString(source, key);
  if (Number.isNaN(Date.parse(value))) {
    fail();
  }
  return value;
}

function requireNullableTimestamp(source: Record<string, unknown>, key: string): string | null {
  if (source[key] === null) {
    return null;
  }
  return requireTimestamp(source, key);
}

function toTaskStatus(value: unknown): ContinuityReviewTaskStatus {
  for (const status of TASK_STATUSES) {
    if (status === value) {
      return status;
    }
  }
  return fail();
}

function toTaskStep(value: unknown): ContinuityReviewTaskStep | null {
  if (value === null) {
    return null;
  }
  for (const step of TASK_STEPS) {
    if (step === value) {
      return step;
    }
  }
  return fail();
}

function toRunStatus(value: unknown): ContinuityReviewRunStatus {
  for (const status of RUN_STATUSES) {
    if (status === value) {
      return status;
    }
  }
  return fail();
}

function toSeverity(value: unknown): ContinuityReviewSeverity {
  for (const severity of SEVERITIES) {
    if (severity === value) {
      return severity;
    }
  }
  return fail();
}

function toCategory(value: unknown): ContinuityReviewCategory {
  for (const category of CATEGORIES) {
    if (category === value) {
      return category;
    }
  }
  return fail();
}

function toDispositionDecision(value: unknown): ContinuityIssueDispositionDecision {
  for (const decision of DISPOSITION_DECISIONS) {
    if (decision === value) {
      return decision;
    }
  }
  return fail();
}

function parseDisposition(value: unknown): ContinuityIssueDisposition | null {
  if (value === null) {
    return null;
  }
  const raw = exactRecord(value, DISPOSITION_KEYS);
  return {
    decision: toDispositionDecision(raw['decision']),
    decidedAt: requireTimestamp(raw, 'decidedAt'),
  };
}

function requireStringArray(source: Record<string, unknown>, key: string): string[] {
  const value = source[key];
  if (!Array.isArray(value)) {
    fail();
  }
  return value.map((item) => {
    if (typeof item !== 'string' || item.trim() === '') {
      fail();
    }
    return item;
  });
}

function requirePositiveIntegerArray(source: Record<string, unknown>, key: string): number[] {
  const value = source[key];
  if (!Array.isArray(value)) {
    fail();
  }
  return value.map((item) => {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 1) {
      fail();
    }
    return item;
  });
}

function parseTask(value: unknown): ContinuityReviewTaskView {
  const raw = exactRecord(value, TASK_KEYS);
  return {
    status: toTaskStatus(raw['status']),
    currentStep: toTaskStep(raw['currentStep']),
    errorCode: requireNullableString(raw, 'errorCode'),
  };
}

function parseIssues(value: unknown): ContinuityReviewIssueView[] {
  if (!Array.isArray(value)) {
    fail();
  }
  const seen = new Set<string>();
  return value.map((item) => {
    const raw = exactRecord(item, ISSUE_KEYS);
    const id = requireUuid(raw, 'id');
    // 同一 run 内 issue id 必须唯一，避免处置目标歧义。
    if (seen.has(id)) {
      fail();
    }
    seen.add(id);
    return {
      id,
      disposition: parseDisposition(raw['disposition']),
      severity: toSeverity(raw['severity']),
      category: toCategory(raw['category']),
      evidence: requireString(raw, 'evidence'),
      explanation: requireString(raw, 'explanation'),
      suggestion: requireString(raw, 'suggestion'),
      relatedFactIds: requireStringArray(raw, 'relatedFactIds'),
      relatedNodeKeys: requireStringArray(raw, 'relatedNodeKeys'),
      relatedChapterNos: requirePositiveIntegerArray(raw, 'relatedChapterNos'),
    };
  });
}

function parseRun(value: unknown): ContinuityReviewRunView | null {
  if (value === null) {
    return null;
  }
  const raw = exactRecord(value, RUN_KEYS);
  const status = toRunStatus(raw['status']);
  const passed = requireNullableBoolean(raw, 'passed');
  const issueCount = requireNonNegativeSafeInteger(raw, 'issueCount');
  const finishedAt = requireNullableTimestamp(raw, 'finishedAt');
  const issues = parseIssues(raw['issues']);

  if (status === 'succeeded') {
    // 成功才有结论，且 issueCount 必须等于本次返回的问题数。
    if (passed === null || finishedAt === null || issueCount !== issues.length) {
      fail();
    }
  } else if (status === 'running') {
    // 进行中既无结论也未结束，且不能携带任何问题。
    if (passed !== null || finishedAt !== null || issueCount !== 0 || issues.length !== 0) {
      fail();
    }
  } else if (passed !== null || finishedAt === null || issueCount !== 0 || issues.length !== 0) {
    // failed：无结论、必须已结束、不携带问题。
    fail();
  }

  return {
    id: requireUuid(raw, 'id'),
    status,
    passed,
    issueCount,
    memoryTruncated: requireBoolean(raw, 'memoryTruncated'),
    errorCode: requireNullableString(raw, 'errorCode'),
    attemptNo: requirePositiveSafeInteger(raw, 'attemptNo'),
    createdAt: requireTimestamp(raw, 'createdAt'),
    startedAt: requireTimestamp(raw, 'startedAt'),
    finishedAt,
    issues,
  };
}

/**
 * 解析 `GET /works/:id/chapters/:chapterId/candidates/:candidateId/continuity-review`
 * 的响应体。
 *
 * 顶层只接受 `{ review: { task, run } }`；任何字段缺失、未知字段、类型不符、
 * 状态未知或结论不自洽都整份拒绝（`ContinuityReviewPayloadError`）。
 */
export function parseContinuityReview(body: unknown): ContinuityReviewView {
  const outer = exactRecord(body, ['review']);
  const review = exactRecord(outer['review'], ['task', 'run']);
  return {
    task: parseTask(review['task']),
    run: parseRun(review['run']),
  };
}
