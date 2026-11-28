/**
 * 前端与后端之间的最小 HTTP 客户端。
 *
 * 安全约束（M1-B3）：
 * - 只走**同源 fetch**，凭据由浏览器自动携带 HttpOnly Cookie，前端不读取令牌；
 * - 错误只按**稳定错误码**映射中文文案，不回显服务端原始信息；
 * - 不把任何响应写入 localStorage / sessionStorage。
 */

import {
  DiffPayloadError,
  parseChapterVersionDiff,
  type ChapterVersionDiff,
} from './chapter-diff-view';
import {
  ReviewPayloadError,
  parseChapterReview,
  type ChapterReviewView,
} from './chapter-review-view';
import {
  SummaryPayloadError,
  parseChapterVersionSummary,
  type ChapterSummaryRecord,
} from './chapter-summary-view';
import {
  ContinuityReviewPayloadError,
  parseContinuityReview,
  type ContinuityIssueDispositionDecision,
  type ContinuityReviewView,
} from './continuity-review-view';

export type {
  ChapterDiffLine,
  ChapterDiffLineKind,
  ChapterDiffStats,
  ChapterDiffVersionRef,
  ChapterVersionDiff,
} from './chapter-diff-view';
export type { ChapterSummaryRecord } from './chapter-summary-view';
export type {
  ChapterReviewIssueView,
  ChapterReviewRunView,
  ChapterReviewTaskView,
  ChapterReviewView,
  ReviewRunStatus,
  ReviewTaskStatus,
  ReviewTaskStep,
} from './chapter-review-view';
export type {
  ContinuityIssueDisposition,
  ContinuityIssueDispositionDecision,
  ContinuityReviewCategory,
  ContinuityReviewIssueView,
  ContinuityReviewRunStatus,
  ContinuityReviewRunView,
  ContinuityReviewSeverity,
  ContinuityReviewTaskStatus,
  ContinuityReviewTaskStep,
  ContinuityReviewTaskView,
  ContinuityReviewView,
} from './continuity-review-view';

/** 后端稳定错误码。 */
export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_DISABLED'
  | 'PASSWORD_CHANGE_REQUIRED'
  | 'INVALID_ORIGIN'
  | 'RATE_LIMITED'
  | 'VALIDATION_FAILED'
  | 'FORBIDDEN'
  | 'LAST_ADMIN_PROTECTED'
  | 'EMAIL_TAKEN'
  | 'USER_LIMIT_REACHED'
  | 'WORK_TITLE_TAKEN'
  | 'INVALID_RULE_PACKAGE'
  | 'ENTITY_NAME_TAKEN'
  | 'ENTITY_IN_USE'
  | 'ENTITY_TYPE_NOT_ALLOWED'
  | 'ITEM_EVENT_INVALID_TRANSITION'
  | 'ITEM_EVENT_NOT_REVERSIBLE'
  | 'ITEM_EVENT_IDEMPOTENCY_CONFLICT'
  | 'ITEM_EVENTS_CLOSED'
  // 任务创建幂等冲突：同一 requestId 被用于不同内容
  | 'TASK_REQUEST_CONFLICT'
  // 章节候选采纳（A1-3A）：候选不存在 / 不可采纳 / 版本冲突 / 章节状态不允许
  | 'CHAPTER_CANDIDATE_NOT_FOUND'
  | 'CHAPTER_CANDIDATE_NOT_ADOPTABLE'
  | 'CHAPTER_VERSION_CONFLICT'
  | 'CHAPTER_STATE_INVALID_FOR_ADOPTION'
  // 同一作品内章号重复（A1-3B）
  | 'CHAPTER_NO_TAKEN'
  // 章节已定稿 / 已废弃，不能再生成候选（A1-3B-REV-01）
  | 'CHAPTER_STATE_INVALID_FOR_GENERATION'
  // 人工版本保存（A1-4B-A）：正文不合法 / 章节已废弃
  | 'CHAPTER_CONTENT_INVALID'
  | 'CHAPTER_STATE_INVALID_FOR_SAVE'
  // 版本 diff（A1-4B-C-A）：正文规模超出对比上限
  | 'CHAPTER_DIFF_TOO_LARGE'
  // 历史版本恢复（A1-4B-C-B）：目标版本已是当前最新
  | 'CHAPTER_VERSION_ALREADY_LATEST'
  // 章节定稿（A1-4B-C-C）：状态不允许定稿
  | 'CHAPTER_STATE_INVALID_FOR_FINALIZE'
  // 连续性事实（A2-B）
  | 'CONTINUITY_CHAPTER_NOT_FINALIZED'
  | 'CONTINUITY_SOURCE_VERSION_STALE'
  | 'CONTINUITY_EXTRACTION_IN_PROGRESS'
  | 'CONTINUITY_EXTRACTION_LEASE_LOST'
  | 'CONTINUITY_FACTS_INVALID'
  | 'CONTINUITY_EXTRACTION_FAILED'
  // 事实候选决策（A2-F-A）
  | 'CONTINUITY_FACT_DECISION_STALE'
  | 'CONTINUITY_FACT_ALREADY_DECIDED'
  // 审阅结果（A2-C-D）：没有审阅任务 / 不属于该作品章节候选
  | 'REVIEW_NOT_FOUND'
  // Continuity review 只读（C1-D-D-D-J）：没有任务 / 不属于该候选
  | 'CONTINUITY_REVIEW_NOT_FOUND'
  // Continuity 问题处置（C1-D-D-D-Q-B）：问题不存在 / 已做出不同处置
  | 'CONTINUITY_ISSUE_NOT_FOUND'
  | 'CONTINUITY_ISSUE_DISPOSITION_CONFLICT'
  // Continuity 修订草稿 / 候选（C1-D-D-D-R-A / R-B）：问题已处置 / 来源已变化
  | 'CONTINUITY_REVISION_ISSUE_NOT_OPEN'
  | 'CONTINUITY_REVISION_SOURCE_CHANGED'
  // Continuity 修订候选读取（C1-D-D-D-R-C）：该 issue 还没有修订候选
  | 'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND'
  // 章节摘要（A2-D-D）：该版本还没有成功落盘的摘要
  | 'SUMMARY_NOT_FOUND'
  // Coordinator 问答（C1-A）：不存在 / 版本冲突 / 回答冲突 / 状态不允许
  | 'NOVEL_RUN_NOT_FOUND'
  | 'NOVEL_RUN_VERSION_CONFLICT'
  | 'NOVEL_RUN_ANSWER_CONFLICT'
  | 'NOVEL_RUN_INVALID_STATE'
  // Concept 候选（C1-B-A3）：不存在 / 版本或 revision 过期 / 已决定
  | 'NOVEL_ARTIFACT_NOT_FOUND'
  | 'NOVEL_ARTIFACT_VERSION_CONFLICT'
  | 'NOVEL_ARTIFACT_DECISION_STALE'
  | 'NOVEL_ARTIFACT_ALREADY_DECIDED'
  | 'NOVEL_ARTIFACT_ALREADY_APPROVED'
  // Story Bible（C1-B-D-C-C / C1-B-D-C-D）：不存在 / 版本或来源冲突
  | 'NOVEL_STORY_BIBLE_NOT_FOUND'
  | 'NOVEL_STORY_BIBLE_CONFLICT'
  // 绑定初始化（C1-B-D-D-B / C1-B-D-D-C）：缺少已批准前置候选 / 统一 404 /
  // 未完成 / 改绑 / Work 复用 / 并发冲突 / 投影来源非法
  | 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED'
  | 'WORK_NOT_FOUND'
  | 'NOVEL_RUN_NOT_COMPLETED'
  | 'NOVEL_RUN_ALREADY_BOUND'
  | 'WORK_ALREADY_BOUND'
  | 'NOVEL_RUN_WORK_BINDING_CONFLICT'
  | 'NOVEL_RUN_WORK_BINDING_NOT_FOUND'
  | 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID'
  // 并发修改冲突：同一作品的写操作串行化后仍发生写冲突/死锁（HTTP 409）
  | 'CONCURRENT_MODIFICATION'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

/** 错误码 → 中文文案。 */
const MESSAGES: Record<ApiErrorCode, string> = {
  UNAUTHENTICATED: '登录已失效，请重新登录',
  INVALID_CREDENTIALS: '邮箱或密码不正确',
  ACCOUNT_DISABLED: '账号已停用，请联系管理员',
  PASSWORD_CHANGE_REQUIRED: '请先完成首次改密',
  INVALID_ORIGIN: '请求来源校验未通过，请刷新页面后重试',
  RATE_LIMITED: '尝试过于频繁，请稍后再试',
  VALIDATION_FAILED: '提交的信息不合法，请检查后重试',
  FORBIDDEN: '没有权限执行该操作',
  LAST_ADMIN_PROTECTED: '不能停用最后一个可用管理员',
  EMAIL_TAKEN: '该邮箱已被占用',
  USER_LIMIT_REACHED: '账号数量已达上限（10 个）',
  WORK_TITLE_TAKEN: '你已创建过同名作品，请换一个标题',
  INVALID_RULE_PACKAGE: '题材不可用',
  ENTITY_NAME_TAKEN: '同名实体已存在',
  ENTITY_IN_USE: '该实体当前被引用，无法删除',
  ENTITY_TYPE_NOT_ALLOWED: '不支持该实体类型',
  ITEM_EVENT_INVALID_TRANSITION: '当前物品状态不允许该操作',
  ITEM_EVENT_NOT_REVERSIBLE: '只能冲正当前最新且未被冲正的事件',
  ITEM_EVENT_IDEMPOTENCY_CONFLICT: '该幂等键已用于不同的事件内容',
  ITEM_EVENTS_CLOSED: '物品已删除，不能再追加或冲正事件',
  TASK_REQUEST_CONFLICT: '该 requestId 已用于不同的请求内容',
  CHAPTER_CANDIDATE_NOT_FOUND: '章节候选不存在',
  CHAPTER_CANDIDATE_NOT_ADOPTABLE: '该章节候选当前不可采纳',
  CHAPTER_VERSION_CONFLICT: '章节版本发生冲突，请刷新后重试',
  CHAPTER_STATE_INVALID_FOR_ADOPTION: '章节当前状态不允许采纳候选',
  CHAPTER_NO_TAKEN: '该章号已被占用',
  CHAPTER_STATE_INVALID_FOR_GENERATION: '章节当前状态不允许生成候选',
  CHAPTER_CONTENT_INVALID: '章节正文不合法，请检查字数和内容',
  CHAPTER_STATE_INVALID_FOR_SAVE: '章节当前状态不允许保存人工版本',
  CHAPTER_DIFF_TOO_LARGE: '章节正文规模超出对比上限',
  CHAPTER_VERSION_ALREADY_LATEST: '该版本已是最新版本，无需恢复',
  CHAPTER_STATE_INVALID_FOR_FINALIZE: '章节当前状态不允许定稿',
  CONTINUITY_CHAPTER_NOT_FINALIZED: '章节尚未定稿，不能提取连续性事实',
  CONTINUITY_SOURCE_VERSION_STALE: '章节最新版本已变化，请重新提取',
  CONTINUITY_EXTRACTION_IN_PROGRESS: '该版本正在提取连续性事实，请稍后重试',
  CONTINUITY_EXTRACTION_LEASE_LOST: '该连续性提取任务已由新的尝试接管',
  CONTINUITY_FACTS_INVALID: '模型输出的连续性事实不合法',
  CONTINUITY_EXTRACTION_FAILED: '连续性事实提取失败，请稍后重试',
  CONTINUITY_FACT_DECISION_STALE: '该事实候选已过期：章节或版本已变化',
  CONTINUITY_FACT_ALREADY_DECIDED: '该事实候选已做出不同决定，不能改判',
  REVIEW_NOT_FOUND: '该候选还没有审阅结果',
  CONTINUITY_REVIEW_NOT_FOUND: '该候选还没有连续性审阅结果',
  CONTINUITY_ISSUE_NOT_FOUND: '连续性问题不存在',
  CONTINUITY_ISSUE_DISPOSITION_CONFLICT: '该连续性问题已做出不同处置，不能改判',
  CONTINUITY_REVISION_ISSUE_NOT_OPEN: '该连续性问题已处置，不能再生成修订草稿',
  CONTINUITY_REVISION_SOURCE_CHANGED: '修订来源已变化，请重新生成修订草稿',
  CONTINUITY_REVISION_CANDIDATE_NOT_FOUND: '该连续性问题还没有修订候选',
  SUMMARY_NOT_FOUND: '该版本还没有摘要',
  NOVEL_RUN_NOT_FOUND: '小说创作问答不存在',
  NOVEL_RUN_VERSION_CONFLICT: '问答版本已更新，请刷新后重试',
  NOVEL_RUN_ANSWER_CONFLICT: '该版本已提交过不同回答，请刷新后重试',
  NOVEL_RUN_INVALID_STATE: '当前状态不允许该操作',
  NOVEL_ARTIFACT_NOT_FOUND: '故事候选不存在',
  NOVEL_ARTIFACT_VERSION_CONFLICT: '故事候选已变化，请重新读取',
  NOVEL_ARTIFACT_DECISION_STALE: '故事候选已不是可决策的当前版本',
  NOVEL_ARTIFACT_ALREADY_DECIDED: '该故事候选已做出不同决定',
  NOVEL_ARTIFACT_ALREADY_APPROVED: '故事候选已批准，不能继续生成新版本',
  NOVEL_STORY_BIBLE_NOT_FOUND: '故事圣经不存在',
  NOVEL_STORY_BIBLE_CONFLICT: '故事圣经已变化，请重新读取后再保存',
  NOVEL_ARTIFACT_DEPENDENCY_REQUIRED: '缺少已批准的前置故事候选',
  WORK_NOT_FOUND: '作品不存在',
  NOVEL_RUN_NOT_COMPLETED: '规划尚未完成，不能绑定作品',
  NOVEL_RUN_ALREADY_BOUND: '该规划已绑定作品，不能改绑',
  WORK_ALREADY_BOUND: '该作品已由其它规划初始化',
  NOVEL_RUN_WORK_BINDING_CONFLICT: '绑定发生并发冲突，请刷新后重试',
  NOVEL_RUN_WORK_BINDING_NOT_FOUND: '作品绑定不存在',
  NOVEL_STORY_BIBLE_DEPENDENCY_INVALID: '故事圣经的来源已变化或不完整，请重新读取',
  // 并发修改冲突：可重试提示，**不**触发登录跳转
  CONCURRENT_MODIFICATION: '数据已被其他操作修改，请重试',
  NOT_FOUND: '目标不存在',
  INTERNAL_ERROR: '服务内部错误，请稍后重试',
};

/**
 * 删除保护摘要里的一条引用者（**只含定位信息**）。
 *
 * 服务端保证这里不含属性值 / 秘密 / 正文，前端也不做任何补全。
 */
export interface EntityReferenceItem {
  readonly id: string;
  readonly entityType: string;
  readonly name: string;
}

/** 删除保护摘要（`ENTITY_IN_USE` 时随错误一起返回）。 */
export interface EntityReferenceSummary {
  readonly total: number;
  readonly items: readonly EntityReferenceItem[];
}

/** 接口错误（携带稳定错误码、HTTP 状态，以及可选的安全引用摘要）。 */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  /** 仅 `ENTITY_IN_USE` 且服务端提供了摘要时存在。 */
  readonly references?: EntityReferenceSummary;

  constructor(code: ApiErrorCode, status: number, references?: EntityReferenceSummary) {
    super(MESSAGES[code] ?? MESSAGES.INTERNAL_ERROR);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (references !== undefined) {
      this.references = references;
    }
  }
}

/**
 * 从错误响应体里解析引用摘要。
 *
 * 逐字段校验形状：畸形数据一律当作"没有摘要"，绝不把未知字段带到界面上
 * （服务端已经只返回 id / entityType / name，这里再兜一层）。
 */
function parseReferenceSummary(value: unknown): EntityReferenceSummary | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const summary = value as { total?: unknown; items?: unknown };
  if (typeof summary.total !== 'number' || !Array.isArray(summary.items)) {
    return undefined;
  }
  const items: EntityReferenceItem[] = [];
  for (const entry of summary.items) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const item = entry as { id?: unknown; entityType?: unknown; name?: unknown };
    if (
      typeof item.id === 'string' &&
      typeof item.entityType === 'string' &&
      typeof item.name === 'string'
    ) {
      items.push({ id: item.id, entityType: item.entityType, name: item.name });
    }
  }
  if (items.length === 0) {
    return undefined;
  }
  return { total: Math.max(summary.total, items.length), items };
}

function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && value in MESSAGES;
}

interface ApiResponse {
  readonly status: number;
  readonly body: unknown;
}

/**
 * 发送 JSON 请求（同源，带 Cookie）。
 *
 * @throws ApiError 非 2xx 时抛出，`code` 为后端稳定错误码。
 */
export async function apiRequest(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<ApiResponse> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
  }

  const response = await fetch(path, {
    method,
    headers,
    // 同源请求由浏览器自动附带 Cookie 与 Origin 头
    credentials: 'same-origin',
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
    cache: 'no-store',
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const error =
      typeof body === 'object' && body !== null && 'error' in body
        ? (body as { error?: { code?: unknown; references?: unknown } }).error
        : undefined;
    const code = isApiErrorCode(error?.code) ? error.code : 'INTERNAL_ERROR';
    throw new ApiError(code, response.status, parseReferenceSummary(error?.references));
  }

  return { status: response.status, body };
}

/** 供 UI 展示的错误文案（只认稳定错误码）。 */
export function messageOf(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return '网络异常，请稍后重试';
}

/** 当前用户与会话信息。 */
export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly role: 'admin' | 'author';
  readonly status: 'active' | 'disabled';
  readonly mustChangePassword: boolean;
}

export interface SessionInfo {
  readonly user: SessionUser;
  readonly session: { absoluteExpiresAt: string; idleExpiresAt: string };
}

/** 读取当前会话（未登录/停用/待改密会抛 ApiError）。 */
export async function fetchSession(): Promise<SessionInfo> {
  const { body } = await apiRequest('/api/auth/me');
  return body as SessionInfo;
}

/** 管理接口的账号视图。 */
export interface AdminUser {
  readonly id: string;
  readonly email: string;
  readonly role: 'admin' | 'author';
  readonly status: 'active' | 'disabled';
  readonly mustChangePassword: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 角色中文名。 */
export function roleLabel(role: 'admin' | 'author'): string {
  return role === 'admin' ? '管理员' : '作者';
}

/** 状态中文名。 */
export function statusLabel(status: 'active' | 'disabled'): string {
  return status === 'active' ? '启用' : '停用';
}

/** 本地时间显示（固定 zh-CN，避免服务端/客户端水合差异）。 */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/* ---------------------------------------------------------------- 作品（M2-A） */

/** 作品列表项。 */
export interface WorkSummary {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly targetChapters: number;
  readonly targetWordsPerChapter: number;
  readonly genreRulePackage: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 作品设定。 */
export interface WorkSetting {
  readonly settingKey: string;
  readonly settingValue: unknown;
  readonly schemaRef: string;
  readonly updatedAt: string;
}

/** 作品详情。 */
export interface WorkDetail extends WorkSummary {
  readonly settings: readonly WorkSetting[];
}

/** 题材规则包。 */
export interface RulePackage {
  readonly code: string;
  readonly name: string;
  readonly version: string;
  readonly active: boolean;
}

/** 读取当前作者的作品列表。 */
export async function fetchWorks(): Promise<WorkSummary[]> {
  const { body } = await apiRequest('/api/works');
  return (body as { works: WorkSummary[] }).works;
}

/** 创建作品。 */
export async function createWork(input: {
  title: string;
  summary?: string;
  targetChapters?: number;
  targetWordsPerChapter?: number;
  genreRulePackage: string;
}): Promise<WorkSummary> {
  const { body } = await apiRequest('/api/works', { method: 'POST', body: input });
  return (body as { work: WorkSummary }).work;
}

/** 读取作品详情。 */
export async function fetchWork(workId: string): Promise<WorkDetail> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}`);
  return (body as { work: WorkDetail }).work;
}

/** 读取可用题材（仅启用中的规则包）。 */
export async function fetchRulePackages(): Promise<RulePackage[]> {
  const { body } = await apiRequest('/api/works/rule-packages');
  return (body as { rulePackages: RulePackage[] }).rulePackages;
}

/* ------------------------------------------------- 设定中心与实体（M2-B1） */

/** 规则包支持的字段类型（与 `@novel/works` 的 `FieldType` 一一对应）。 */
export type FieldType = 'string' | 'text' | 'integer' | 'enum' | 'entityRef' | 'entityRefs';

/** enum 的一个选项：`value` 入库、`label` 仅展示。 */
export interface EnumOption {
  readonly value: string;
  readonly label: string;
}

/** 字段定义（来自规则包的 field_schema）。 */
export interface FieldDefinition {
  readonly key: string;
  readonly label: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly order: number;
  readonly help?: string;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  /** type=enum 时的可选值集合。 */
  readonly options?: readonly EnumOption[];
  /** type=entityRef / entityRefs 时的目标实体类型。 */
  readonly refType?: string;
  /** type=entityRefs 时的元素个数上限。 */
  readonly maxItems?: number;
}

/** 一组字段定义。 */
export interface FieldGroup {
  readonly title: string;
  readonly schemaRef: string;
  /** 分组展示顺序（实体类型之间）；缺省表示排到最后。 */
  readonly order?: number;
  readonly fields: readonly FieldDefinition[];
}

/** 规则包的公开 schema 摘要。 */
export interface SchemaSummary {
  readonly code: string;
  readonly name: string;
  readonly version: string;
  readonly workDirection: FieldGroup | null;
  readonly entityTypes: readonly { key: string; group: FieldGroup }[];
}

/** 实体。 */
export interface EntityItem {
  readonly id: string;
  readonly entityType: string;
  readonly name: string;
  readonly orderIndex: number | null;
  readonly attributes: Record<string, unknown>;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 本轮启用 CRUD 的实体类型（与 `@novel/works` 的 `SUPPORTED_ENTITY_TYPES` 一致）。 */
export type SupportedEntityType = 'realm_level' | 'faction' | 'character' | 'item' | 'technique';

/** 设定中心里的一个实体分组（按 entityType 分区）。 */
export interface EntityGroupItem {
  readonly entityType: SupportedEntityType;
  readonly title: string;
  readonly schemaRef: string;
  readonly order: number;
  readonly entities: readonly EntityItem[];
}

/** 设定中心。 */
export interface SettingsCenter {
  readonly workId: string;
  readonly workTitle: string;
  readonly direction: Record<string, unknown>;
  readonly schema: SchemaSummary;
  readonly entityGroups: readonly EntityGroupItem[];
}

/** 读取设定中心。 */
export async function fetchSettingsCenter(workId: string): Promise<SettingsCenter> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}/settings`);
  return (body as { settings: SettingsCenter }).settings;
}

/** 更新作品方向。 */
export async function updateDirection(
  workId: string,
  direction: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}/settings`, {
    method: 'PATCH',
    body: { direction },
  });
  return (body as { direction: Record<string, unknown> }).direction;
}

/** 列出作品内指定类型的实体。 */
export async function fetchEntities(workId: string, entityType: string): Promise<EntityItem[]> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/entities?type=${encodeURIComponent(entityType)}`,
  );
  return (body as { entities: EntityItem[] }).entities;
}

/** 新建实体。 */
export async function createEntity(
  workId: string,
  input: {
    entityType: string;
    name: string;
    attributes: Record<string, unknown>;
  },
): Promise<EntityItem> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}/entities`, {
    method: 'POST',
    body: input,
  });
  return (body as { entity: EntityItem }).entity;
}

/**
 * 编辑实体。
 *
 * **排序值不在入参里**：orderIndex 由服务端独占，
 * 顺序变更只能通过 `reorderEntities`（完整集合重排）完成。
 */
export async function updateEntity(
  workId: string,
  entityId: string,
  input: {
    name?: string;
    attributes?: Record<string, unknown>;
  },
): Promise<EntityItem> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/entities/${encodeURIComponent(entityId)}`,
    { method: 'PATCH', body: input },
  );
  return (body as { entity: EntityItem }).entity;
}

/** 软删除实体。 */
export async function deleteEntity(workId: string, entityId: string): Promise<void> {
  await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/entities/${encodeURIComponent(entityId)}`,
    { method: 'DELETE' },
  );
}

/** 重排实体顺序。 */
export async function reorderEntities(
  workId: string,
  entityType: string,
  entityIds: readonly string[],
): Promise<EntityItem[]> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}/entities/reorder`, {
    method: 'PUT',
    body: { entityType, entityIds },
  });
  return (body as { entities: EntityItem[] }).entities;
}

/* -------------------------------------------------------------------------- */
/* 物品事件流水（M2-B3-B1）                                                     */
/* -------------------------------------------------------------------------- */

/** 物品事件类型。 */
export type ItemEventType = 'obtained' | 'transferred' | 'consumed' | 'lost';

/** 物品生命周期状态。 */
export type ItemStatus = 'unrecorded' | 'held' | 'consumed' | 'lost';

/**
 * 事件/状态里的持有人引用。
 *
 * **只含定位信息**：id / name / deleted。
 * 服务端保证不带人物属性、秘密或其它字段。
 */
export interface ItemHolderRef {
  readonly id: string;
  readonly name: string;
  readonly deleted: boolean;
}

/** 一条物品事件。 */
export interface ItemEventView {
  readonly id: string;
  readonly itemId: string;
  readonly seq: number;
  readonly eventType: ItemEventType;
  readonly fromHolder: ItemHolderRef | null;
  readonly toHolder: ItemHolderRef | null;
  readonly reversalOf: string | null;
  readonly reversedBy: string | null;
  readonly reversed: boolean;
  readonly note: string | null;
  readonly createdAt: string;
}

/** 事件分页。 */
export interface ItemEventPage {
  readonly events: readonly ItemEventView[];
  readonly hasMore: boolean;
  readonly nextAfterSeq: number;
}

/** 物品派生状态。 */
export interface ItemStateView {
  readonly itemId: string;
  readonly itemName: string;
  readonly status: ItemStatus;
  readonly holder: ItemHolderRef | null;
  readonly eventCount: number;
  readonly effectiveEventCount: number;
  readonly lastSeq: number;
  readonly lastEventAt: string | null;
}

/** 写操作结果。 */
export interface ItemEventMutation {
  readonly event: ItemEventView;
  readonly state: ItemStateView;
  /** 同一幂等键命中既有事件时为 true。 */
  readonly deduplicated: boolean;
}

/** 读取物品事件（seq 升序，afterSeq 游标）。 */
export async function listItemEvents(
  workId: string,
  itemId: string,
  options: { afterSeq?: number; limit?: number } = {},
): Promise<ItemEventPage> {
  const params = new URLSearchParams();
  if (options.afterSeq !== undefined) {
    params.set('afterSeq', String(options.afterSeq));
  }
  if (options.limit !== undefined) {
    params.set('limit', String(options.limit));
  }
  const query = params.toString();
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/items/${encodeURIComponent(itemId)}/events${
      query === '' ? '' : `?${query}`
    }`,
  );
  return body as ItemEventPage;
}

/**
 * 追加物品事件。
 *
 * 注意：**没有 fromHolder 参数** —— 转出方由服务端按当前状态推导。
 */
export async function appendItemEvent(
  workId: string,
  itemId: string,
  input: {
    eventType: ItemEventType;
    toHolder?: string | null;
    note?: string | null;
    idempotencyKey: string;
  },
): Promise<ItemEventMutation> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/items/${encodeURIComponent(itemId)}/events`,
    { method: 'POST', body: input },
  );
  return body as ItemEventMutation;
}

/** 冲正当前最新事件（服务端推导反向事件类型与双方持有人）。 */
export async function reverseItemEvent(
  workId: string,
  itemId: string,
  eventId: string,
  input: { note?: string | null; idempotencyKey: string },
): Promise<ItemEventMutation> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/items/${encodeURIComponent(itemId)}/events/${encodeURIComponent(eventId)}/reversal`,
    { method: 'POST', body: input },
  );
  return body as ItemEventMutation;
}

/** 读取物品派生状态（持有人 + 生命周期 + 计数）。 */
export async function getItemState(workId: string, itemId: string): Promise<ItemStateView> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/items/${encodeURIComponent(itemId)}/state`,
  );
  return (body as { state: ItemStateView }).state;
}

/* -------------------------------------------------------------------------- */
/* 章节 / 生成任务 / 候选（A1-3B）                                              */
/* -------------------------------------------------------------------------- */

/** 章节摘要。 */
export interface ChapterSummary {
  readonly id: string;
  readonly workId: string;
  readonly chapterNo: number;
  readonly title: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * 生成任务摘要。
 *
 * 服务端**不会**返回 `input_snapshot` / `input_hash` / `requestId` / 租约字段；
 * `errorMessage` 是服务端映射后的安全文案，不含模型原始错误。
 */
export interface GenerationTaskSummary {
  readonly id: string;
  readonly chapterId: string | null;
  readonly status: string;
  readonly currentStep: string | null;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly cancelRequestedAt: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 章节详情里的候选摘要（不含正文）。 */
export interface ChapterCandidateSummary {
  readonly id: string;
  readonly status: string;
  readonly wordCount: number;
  readonly createdAt: string;
}

/** 章节详情：章节 + 最新任务 + 候选摘要列表。 */
export interface ChapterDetail {
  readonly chapter: ChapterSummary;
  readonly latestTask: GenerationTaskSummary | null;
  readonly candidates: readonly ChapterCandidateSummary[];
}

/** 候选详情（含正文与结构化计划）。 */
export interface ChapterCandidateDetail {
  readonly id: string;
  readonly chapterId: string;
  readonly contractId: string;
  readonly status: string;
  readonly wordCount: number;
  readonly content: string;
  readonly structuredPlan: unknown;
  readonly createdAt: string;
}

/** 采纳结果摘要（不含正文）。 */
export interface ChapterVersionSummary {
  readonly versionId: string;
  readonly versionNo: number;
  readonly wordCount: number;
  readonly chapterStatus: string;
  /** true 表示该候选此前已被采纳，本次未新增版本。 */
  readonly deduplicated: boolean;
}

/** 写作风格参数（省略表示由服务端按作品方向推导）。 */
export interface ChapterStyleInput {
  readonly tone?: string;
  readonly pointOfView?: string;
  readonly pacing?: string;
}

/** 创建章节（章号在作品内唯一）。 */
export async function createChapter(
  workId: string,
  input: { readonly chapterNo: number; readonly title: string },
): Promise<ChapterSummary> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}/chapters`, {
    method: 'POST',
    body: input,
  });
  return (body as { chapter: ChapterSummary }).chapter;
}

/** 读取章节详情（含最新任务与候选摘要）。 */
export async function fetchChapter(workId: string, chapterId: string): Promise<ChapterDetail> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}`,
  );
  return body as ChapterDetail;
}

/**
 * 提交章节生成任务。
 *
 * `provider` / `model` 由服务端配置决定，**不接受前端参数**；
 * `requestId` 是幂等键：同键同内容返回同一任务，同键异内容报
 * `TASK_REQUEST_CONFLICT`。
 */
export async function startChapterGeneration(
  workId: string,
  chapterId: string,
  input: {
    readonly requestId: string;
    readonly targetWords?: number;
    readonly style?: ChapterStyleInput;
  },
): Promise<GenerationTaskSummary> {
  const payload: Record<string, unknown> = { requestId: input.requestId };
  if (input.targetWords !== undefined) {
    payload['targetWords'] = input.targetWords;
  }
  if (input.style !== undefined) {
    payload['style'] = input.style;
  }
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/generate`,
    { method: 'POST', body: payload },
  );
  return (body as { task: GenerationTaskSummary }).task;
}

/** 读取任务状态（轮询用）。 */
export async function fetchGenerationTask(
  workId: string,
  taskId: string,
): Promise<GenerationTaskSummary> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/generation-tasks/${encodeURIComponent(taskId)}`,
  );
  return (body as { task: GenerationTaskSummary }).task;
}

/** 请求取消任务（queued 立即取消，processing 在下一步之前停止）。 */
export async function cancelGenerationTask(
  workId: string,
  taskId: string,
): Promise<GenerationTaskSummary> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/generation-tasks/${encodeURIComponent(taskId)}/cancel`,
    { method: 'POST' },
  );
  return (body as { task: GenerationTaskSummary }).task;
}

/** 读取候选正文与结构化计划（已 adopted 的候选仍可读取）。 */
export async function fetchChapterCandidate(
  workId: string,
  chapterId: string,
  candidateId: string,
): Promise<ChapterCandidateDetail> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/candidates/${encodeURIComponent(candidateId)}`,
  );
  return (body as { candidate: ChapterCandidateDetail }).candidate;
}

/**
 * 采纳候选为正式章节版本。
 *
 * 成功返回版本摘要（不含正文）；重复采纳返回同一版本且 `deduplicated=true`。
 */
export async function adoptChapterCandidate(
  workId: string,
  chapterId: string,
  candidateId: string,
  input: { readonly requestId?: string } = {},
): Promise<ChapterVersionSummary> {
  const payload: Record<string, unknown> = {};
  if (input.requestId !== undefined) {
    payload['requestId'] = input.requestId;
  }
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/candidates/${encodeURIComponent(candidateId)}/adopt`,
    { method: 'POST', body: payload },
  );
  return (body as { version: ChapterVersionSummary }).version;
}

/* -------------------------------------------------------------------------- */
/* 章节列表 / 正式版本（A1-4A）                                                  */
/* -------------------------------------------------------------------------- */

/** 章节列表项（不含正文；`latestTask*` 供状态徽标）。 */
export interface ChapterListItem {
  readonly id: string;
  readonly workId: string;
  readonly chapterNo: number;
  readonly title: string;
  readonly status: string;
  readonly latestTaskStatus: string | null;
  readonly latestTaskStep: string | null;
  readonly updatedAt: string;
}

/** 正式版本摘要（列表用，不含正文）。 */
export interface ChapterVersionListItem {
  readonly id: string;
  readonly versionNo: number;
  /** `ai` | `human`。 */
  readonly source: string;
  readonly wordCount: number;
  readonly createdAt: string;
}

/** 正式版本详情（含正文）。 */
export interface ChapterVersionDetail extends ChapterVersionListItem {
  readonly chapterId: string;
  readonly content: string;
}

/** 读取作品下的章节列表（chapterNo 升序）。 */
export async function fetchChapters(workId: string): Promise<ChapterListItem[]> {
  const { body } = await apiRequest(`/api/works/${encodeURIComponent(workId)}/chapters`);
  return (body as { chapters: ChapterListItem[] }).chapters;
}

/** 读取章节的正式版本摘要（versionNo 倒序，最新在前）。 */
export async function fetchChapterVersions(
  workId: string,
  chapterId: string,
): Promise<ChapterVersionListItem[]> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/versions`,
  );
  return (body as { versions: ChapterVersionListItem[] }).versions;
}

/* -------------------------------------------------------------------------- */
/* 人工章节版本（A1-4B-A）                                                       */
/* -------------------------------------------------------------------------- */

/** 人工保存结果（**不含正文**；正文由 `fetchChapterVersion` 读取）。 */
export interface HumanChapterVersionSummary {
  readonly versionId: string;
  readonly versionNo: number;
  readonly wordCount: number;
  readonly source: 'human';
  readonly parentVersionId: string | null;
  /** 保存后的章节状态（人工保存会把 finalized 拉回 in_review）。 */
  readonly chapterStatus: string;
}

/**
 * 把一段正文保存为新的**人类版本**。
 *
 * - `baseVersionId` 必须显式给出：`null` 表示"当前还没有正式版本"（首版）；
 *   已有版本时传当前最大版本 id，服务端用它做乐观并发校验；
 * - 基线不一致 → 409 `CHAPTER_VERSION_CONFLICT`（不会覆盖别人的版本）；
 * - 正文由服务端 trim 并重新计算字数，空白 / 过短 / 超长 → 400 `CHAPTER_CONTENT_INVALID`；
 * - 章节已废弃 → 409 `CHAPTER_STATE_INVALID_FOR_SAVE`。
 */
export async function saveHumanChapterVersion(
  workId: string,
  chapterId: string,
  input: { readonly content: string; readonly baseVersionId: string | null },
): Promise<HumanChapterVersionSummary> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/versions`,
    {
      method: 'POST',
      body: { content: input.content, baseVersionId: input.baseVersionId },
    },
  );
  return (body as { version: HumanChapterVersionSummary }).version;
}

/** 读取正式版本正文。 */
export async function fetchChapterVersion(
  workId: string,
  chapterId: string,
  versionId: string,
): Promise<ChapterVersionDetail> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/versions/${encodeURIComponent(versionId)}`,
  );
  return (body as { version: ChapterVersionDetail }).version;
}

/* -------------------------------------------------------------------------- */
/* 版本对比与历史恢复（A1-4B-C）                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 读取两个正式版本之间的行级 diff（只读）。
 *
 * - `fromVersionId` / `toVersionId` 各传一次；服务端严格白名单校验；
 * - 响应**严格解析**：形状不对（缺字段 / 类型不符 / 行号与 kind 不自洽 /
 *   stats 与实际行数矛盾）按 `INTERNAL_ERROR` 处理，绝不渲染半截结果；
 * - `CHAPTER_DIFF_TOO_LARGE` 由统一错误映射给出稳定中文文案；
 * - 不写 URL / localStorage / sessionStorage。
 */
export async function fetchChapterVersionDiff(
  workId: string,
  chapterId: string,
  fromVersionId: string,
  toVersionId: string,
): Promise<ChapterVersionDiff> {
  const query = new URLSearchParams({ fromVersionId, toVersionId });
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/versions/diff?${query.toString()}`,
  );
  try {
    return parseChapterVersionDiff(body);
  } catch (error) {
    if (error instanceof DiffPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 历史版本恢复结果（**不含正文**；正文由 `fetchChapterVersion` 读取）。 */
export interface RestoredChapterVersionSummary {
  readonly versionId: string;
  readonly versionNo: number;
  readonly wordCount: number;
  readonly source: 'human';
  /** 新版本的父版本 = 恢复时的最新版本。 */
  readonly parentVersionId: string;
  /** 正文来源的历史版本 id（原版本保持不变）。 */
  readonly restoredFromVersionId: string;
  readonly chapterStatus: string;
}

/**
 * 把历史版本恢复为**新的**人工正式版本。
 *
 * - `baseVersionId` 必须是**当前最大版本 id**（用于乐观并发）；
 * - 正文与字数由服务端从历史版本原样复制，客户端不提交正文；
 * - 版本已是最新 → 409 `CHAPTER_VERSION_ALREADY_LATEST`；
 * - 基线过期 → 409 `CHAPTER_VERSION_CONFLICT`；章节废弃 → 409
 *   `CHAPTER_STATE_INVALID_FOR_SAVE`；历史版本不属于该章节 / 作品 → 404。
 */
export async function restoreChapterVersion(
  workId: string,
  chapterId: string,
  versionId: string,
  input: { readonly baseVersionId: string },
): Promise<RestoredChapterVersionSummary> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST', body: { baseVersionId: input.baseVersionId } },
  );
  return (body as { version: RestoredChapterVersionSummary }).version;
}

/* -------------------------------------------------------------------------- */
/* 章节定稿（A1-4B-C-C）                                                        */
/* -------------------------------------------------------------------------- */

/** 定稿结果（**不含正文**）。 */
export interface FinalizedChapterSummary {
  readonly chapterId: string;
  readonly status: 'finalized';
  readonly versionId: string;
  readonly versionNo: number;
  /** `true` 表示幂等重试：章节早已定稿在同一版本，没有新增审计。 */
  readonly deduplicated: boolean;
}

/**
 * 把章节定稿到**当前最新正式版本**。
 *
 * - `versionId` 必须是当前最大版本 id：否则 409 `CHAPTER_VERSION_CONFLICT`；
 * - 章节状态不是 `in_review` / 没有正式版本 / 已定稿但版本不同 →
 *   409 `CHAPTER_STATE_INVALID_FOR_FINALIZE`；
 * - 已定稿且同一版本 → 200 且 `deduplicated=true`（幂等，不重复写审计）；
 * - 定稿后人工保存 revision 会回到 `in_review`，需要重新定稿。
 */
export async function finalizeChapter(
  workId: string,
  chapterId: string,
  versionId: string,
): Promise<FinalizedChapterSummary> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/finalize`,
    { method: 'POST', body: { versionId } },
  );
  return (body as { chapter: FinalizedChapterSummary }).chapter;
}

/* -------------------------------------------------------------------------- */
/* 连续性事实（A2-B）                                                            */
/* -------------------------------------------------------------------------- */

/** 一次提取的结果摘要（**不含正文、prompt、模型原始响应、attemptToken**）。 */
export interface ChapterFactExtractionSummary {
  readonly runId: string;
  readonly created: boolean;
  readonly sourceVersionId: string;
  readonly sourceVersionNo: number;
  readonly agentName: string;
  readonly agentVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly factCount: number;
  readonly factTypeCounts: Readonly<Record<string, number>>;
}

/** 作者对该候选的决定（A2-F-B）；`null` 表示尚未决定。 */
export interface ChapterFactDecisionView {
  readonly value: ChapterFactDecisionValue;
  readonly decidedAt: string;
}

/** 一条候选（只读视图）。 */
export interface ChapterFactListItem {
  readonly id: string;
  readonly runId: string;
  readonly sourceVersionId: string;
  readonly sourceVersionNo: number;
  readonly factType: string;
  readonly summary: string;
  readonly reason: string;
  readonly subjectId: string | null;
  readonly objectId: string | null;
  readonly name: string | null;
  readonly threadStatus: string | null;
  readonly createdAt: string;
  /** 作者已有的决定；未决定为 `null`。不含 decidedBy / payload 副本。 */
  readonly decision: ChapterFactDecisionView | null;
}

/** 候选列表（最多 200 条；被截断时 `truncated=true`）。 */
export interface ChapterFactListPage {
  readonly facts: readonly ChapterFactListItem[];
  readonly total: number;
  readonly truncated: boolean;
}

/** 候选对应的 run 安全元信息。 */
export interface ChapterFactRunView {
  readonly runId: string;
  readonly sourceVersionId: string;
  readonly sourceVersionNo: number;
  readonly status: string;
  readonly agentName: string;
  readonly agentVersion: string;
  readonly provider: string;
  readonly model: string;
  readonly errorCode: string | null;
  readonly factCount: number;
  readonly createdAt: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

/** 候选详情。 */
export interface ChapterFactCandidateDetail {
  readonly fact: ChapterFactListItem;
  readonly run: ChapterFactRunView;
}

function chapterFactsBasePath(workId: string, chapterId: string): string {
  return `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/facts`;
}

/**
 * 触发当前定稿版本的连续性事实提取（A2-B）。
 *
 * - `sourceVersionId` 必须是当前最新正式版本 → 否则 409 `CONTINUITY_SOURCE_VERSION_STALE`；
 * - 章节未定稿 → 409 `CONTINUITY_CHAPTER_NOT_FINALIZED`；
 * - 同版本已有成功 run → 200 且 `created=false`（幂等，不新增候选与审计）；
 * - 同版本正在提取 → 409 `CONTINUITY_EXTRACTION_IN_PROGRESS`；
 * - 本次尝试被接管 → 409 `CONTINUITY_EXTRACTION_LEASE_LOST`。
 *
 * 只产生候选，不写回人物 / 物品 / 势力 / 关系 / 境界。
 */
export async function extractChapterFactsFromApi(
  workId: string,
  chapterId: string,
  sourceVersionId: string,
): Promise<ChapterFactExtractionSummary> {
  const { body } = await apiRequest(`${chapterFactsBasePath(workId, chapterId)}/extract`, {
    method: 'POST',
    body: { sourceVersionId },
  });
  return (body as { extraction: ChapterFactExtractionSummary }).extraction;
}

/** 读取某章节的候选列表（可选按 `factType` 过滤；最多 200 条）。 */
export async function fetchChapterFacts(
  workId: string,
  chapterId: string,
  options: { readonly factType?: string } = {},
): Promise<ChapterFactListPage> {
  const query = new URLSearchParams();
  if (options.factType !== undefined) {
    query.set('factType', options.factType);
  }
  const suffix = query.size === 0 ? '' : `?${query.toString()}`;
  const { body } = await apiRequest(`${chapterFactsBasePath(workId, chapterId)}${suffix}`);
  return body as ChapterFactListPage;
}

/** 读取单条候选详情（跨作品 / 跨章节 / 随机 id → 404）。 */
export async function fetchChapterFactCandidate(
  workId: string,
  chapterId: string,
  candidateId: string,
): Promise<ChapterFactCandidateDetail> {
  const { body } = await apiRequest(
    `${chapterFactsBasePath(workId, chapterId)}/${encodeURIComponent(candidateId)}`,
  );
  return body as ChapterFactCandidateDetail;
}

/** 事实候选决定的取值。 */
export type ChapterFactDecisionValue = 'accepted' | 'rejected';

/** 决定结果（**不含 payload / 正文**）。 */
export interface ChapterFactDecisionResult {
  readonly candidateId: string;
  readonly decision: ChapterFactDecisionValue;
  readonly decidedAt: string;
  /** `true` 表示同一决定的幂等重试，没有新增行、没有新增审计。 */
  readonly deduplicated: boolean;
}

/**
 * 记录作者对一条事实候选的决定（A2-F-A，写接口）。
 *
 * - 只允许成功 run、当前定稿且仍是最新版本的候选；
 * - 同决定重复提交 → `deduplicated=true`；不同决定 → 409，不翻转；
 * - **不写回任何实体或物品事件**：接受只表示"可作为后续写回输入"；
 * - 响应只含 candidateId / decision / decidedAt / deduplicated。
 */
export async function decideChapterFactFromApi(
  workId: string,
  chapterId: string,
  candidateId: string,
  decision: ChapterFactDecisionValue,
): Promise<ChapterFactDecisionResult> {
  const { body } = await apiRequest(
    `${chapterFactsBasePath(workId, chapterId)}/${encodeURIComponent(candidateId)}/decision`,
    { method: 'POST', body: { decision } },
  );
  return (body as { decision: ChapterFactDecisionResult }).decision;
}

/** 读取一次提取运行的状态（不含 `attemptToken` 与原始错误消息）。 */
export async function fetchChapterFactRun(
  workId: string,
  chapterId: string,
  runId: string,
): Promise<ChapterFactRunView> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/fact-runs/${encodeURIComponent(runId)}`,
  );
  return (body as { run: ChapterFactRunView }).run;
}

/* -------------------------------------------------------------------------- */
/* Reviewer 结果只读（A2-C-D）                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 读取候选对应的审阅任务状态、run 与 issues（只读，不触发审阅）。
 *
 * - 候选不属于该作品 / 该章节、或没有审阅任务 → 404 `REVIEW_NOT_FOUND`；
 * - 任务已入队但 run 尚未创建 → `run === null`（可轮询）；
 * - 响应严格解析：形状不符或结论不自洽时抛 `INTERNAL_ERROR`，不展示半截数据；
 * - 不返回正文全文、prompt、provider / model、租约或内部任务字段。
 *
 * `options.signal` 可选（A2-C-E）：切换候选 / 离开页面时中止在途请求；
 * 不传时行为与之前完全一致。
 */
export async function fetchChapterReview(
  workId: string,
  chapterId: string,
  candidateId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterReviewView> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/candidates/${encodeURIComponent(candidateId)}/review`,
    options.signal === undefined ? {} : { signal: options.signal },
  );
  try {
    return parseChapterReview(body);
  } catch (error) {
    if (error instanceof ReviewPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* 章节版本摘要只读（A2-D-D）                                                     */
/* -------------------------------------------------------------------------- */

/**
 * 读取某个正式版本已成功生成的章节摘要（只读，不触发摘要任务）。
 *
 * - 摘要按 `versionId`（sourceVersionId）定位：历史版本读到的是**那个版本**的摘要，
 *   不会被当前最新版本的摘要替换；
 * - 版本不属于该作品 / 章节、或该版本还没有摘要 → 404 `SUMMARY_NOT_FOUND`；
 * - 响应严格解析：字段缺失、摘要为空或超长、时间戳不可解析 → `INTERNAL_ERROR`；
 * - 不包含正文全文、generation task、provider / model 或 prompt。
 *
 * `options.signal` 可选（A2-D-E）：切换版本 / 离开页面时中止在途请求；
 * 不传时行为与之前完全一致。
 */
export async function fetchChapterVersionSummary(
  workId: string,
  chapterId: string,
  versionId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterSummaryRecord> {
  const { body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/versions/${encodeURIComponent(versionId)}/summary`,
    options.signal === undefined ? {} : { signal: options.signal },
  );
  try {
    return parseChapterVersionSummary(body);
  } catch (error) {
    if (error instanceof SummaryPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/* ---------------------------------------------------------- Coordinator 问答（C1-A） */

/** 一轮问答状态（与数据库 CHECK / Worker 状态机一致）。 */
export type NovelRunStatus =
  'queued' | 'running' | 'waiting_user' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';

const NOVEL_RUN_STATUSES: readonly NovelRunStatus[] = [
  'queued',
  'running',
  'waiting_user',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
];

/** 运行中 / 等待回答属于"未结束"，页面需要继续轮询。 */
export function isNovelRunStatus(value: unknown): value is NovelRunStatus {
  return typeof value === 'string' && (NOVEL_RUN_STATUSES as readonly string[]).includes(value);
}

/** 只读视图：不含 stateSummary、租约、provider、prompt 或调用日志。 */
export interface NovelRunView {
  readonly runId: string;
  readonly status: NovelRunStatus;
  readonly version: number;
  readonly currentGoal: string;
  readonly decisionSummary: string;
  readonly question: string | null;
  readonly options: readonly string[];
  readonly stepCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 创建接口的最小返回契约。 */
export interface NovelRunCreated {
  readonly runId: string;
  readonly status: NovelRunStatus;
  readonly version: number;
}

/** 响应形状不合契约时抛出的内部错误（不会把畸形字段带到界面）。 */
class NovelRunPayloadError extends Error {
  constructor() {
    super('小说问答响应不合法');
    this.name = 'NovelRunPayloadError';
  }
}

function parseNovelRunView(value: unknown): NovelRunView {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NovelRunPayloadError();
  }
  const raw = value as Record<string, unknown>;
  if (
    typeof raw['runId'] !== 'string' ||
    !isNovelRunStatus(raw['status']) ||
    typeof raw['version'] !== 'number' ||
    typeof raw['currentGoal'] !== 'string' ||
    typeof raw['decisionSummary'] !== 'string' ||
    (raw['question'] !== null && typeof raw['question'] !== 'string') ||
    !Array.isArray(raw['options']) ||
    raw['options'].some((option) => typeof option !== 'string') ||
    typeof raw['stepCount'] !== 'number' ||
    typeof raw['createdAt'] !== 'string' ||
    typeof raw['updatedAt'] !== 'string'
  ) {
    throw new NovelRunPayloadError();
  }
  return {
    runId: raw['runId'],
    status: raw['status'],
    version: raw['version'],
    currentGoal: raw['currentGoal'],
    decisionSummary: raw['decisionSummary'],
    question: raw['question'],
    options: raw['options'] as readonly string[],
    stepCount: raw['stepCount'],
    createdAt: raw['createdAt'],
    updatedAt: raw['updatedAt'],
  };
}

function parseNovelRunCreated(value: unknown): NovelRunCreated {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NovelRunPayloadError();
  }
  const raw = value as Record<string, unknown>;
  if (
    typeof raw['runId'] !== 'string' ||
    !isNovelRunStatus(raw['status']) ||
    typeof raw['version'] !== 'number'
  ) {
    throw new NovelRunPayloadError();
  }
  return { runId: raw['runId'], status: raw['status'], version: raw['version'] };
}

async function readNovelRunResponse(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<NovelRunView> {
  const { body } = await apiRequest(path, init);
  try {
    return parseNovelRunView(body);
  } catch (error) {
    if (error instanceof NovelRunPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 创建一轮 Coordinator 问答（`requestText` 是作者目标纯文本）。 */
export async function startNovelRun(
  requestText: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<NovelRunCreated> {
  const { body } = await apiRequest('/api/novel-runs', {
    method: 'POST',
    body: { requestText },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  try {
    return parseNovelRunCreated(body);
  } catch (error) {
    if (error instanceof NovelRunPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 读取当前作者的一轮问答。 */
export function fetchNovelRun(
  runId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<NovelRunView> {
  return readNovelRunResponse(
    `/api/novel-runs/${encodeURIComponent(runId)}`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
}

/** 提交作者回答（`expectedVersion` 用于乐观并发）。 */
export function submitNovelRunAnswer(
  runId: string,
  input: { readonly expectedVersion: number; readonly answer: string },
  options: { readonly signal?: AbortSignal } = {},
): Promise<NovelRunView> {
  return readNovelRunResponse(`/api/novel-runs/${encodeURIComponent(runId)}/answer`, {
    method: 'POST',
    body: { expectedVersion: input.expectedVersion, answer: input.answer },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

/** 取消一轮问答（非终态幂等）。 */
export function cancelNovelRun(
  runId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<NovelRunView> {
  return readNovelRunResponse(`/api/novel-runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

/* -------------------------------------------- 故事创意候选（C1-B-A3） */

/** 候选状态（与 `novel_artifacts` 状态机一致）。 */
export type ChapterConceptStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

const CHAPTER_CONCEPT_STATUSES: readonly ChapterConceptStatus[] = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
];

/** 作者决定值（仅这两种）。 */
export type ChapterConceptDecisionValue = 'approved' | 'rejected';

/**
 * Concept Agent 的结构化内容。
 *
 * 字段与 A1 `NOVEL_CONCEPT_OUTPUT_SCHEMA` 完全一致；前端不额外添加字段，
 * 也不展示 prompt / provider / stateSummary / lease。
 */
export interface ChapterConceptContent {
  readonly titleSuggestions: readonly string[];
  readonly logline: string;
  readonly coreConflict: string;
  readonly targetAudience: string;
  readonly tone: string;
  readonly sellingPoints: readonly string[];
  readonly themes: readonly string[];
  readonly storyPromise: string;
  readonly openQuestions: readonly string[];
}

/** 作者已做出的决定（只含值与时间）。 */
export interface ChapterConceptDecision {
  readonly value: ChapterConceptDecisionValue;
  readonly decidedAt: string;
}

/** GET /api/novel-runs/:runId/artifacts/concept 的只读 DTO。 */
export interface ChapterConceptArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ChapterConceptStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: ChapterConceptContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly decision: ChapterConceptDecision | null;
}

/** POST decision 的成功响应（服务端只返回决定与版本）。 */
export interface ChapterConceptDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: ChapterConceptDecisionValue;
  readonly status: ChapterConceptStatus;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

/**
 * 内容边界与 A1 Schema 对齐：标题 1..3（≤80）、卖点 3..6（≤120）、
 * 主题 1..5（≤60）、开放问题 0..5（≤200），其余单段 ≤120 / ≤300。
 */
const CONCEPT_LIMITS = {
  titles: { min: 1, max: 3, chars: 80 },
  logline: 300,
  coreConflict: 300,
  targetAudience: 120,
  tone: 120,
  sellingPoints: { min: 3, max: 6, chars: 120 },
  themes: { min: 1, max: 5, chars: 60 },
  storyPromise: 300,
  openQuestions: { min: 0, max: 5, chars: 200 },
} as const;

class ConceptPayloadError extends Error {
  constructor() {
    super('故事创意候选响应不合法');
    this.name = 'ConceptPayloadError';
  }
}

function conceptFail(): never {
  throw new ConceptPayloadError();
}

function conceptObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    conceptFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      conceptFail();
    }
  }
  return raw;
}

function conceptText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maxLength) {
    conceptFail();
  }
  return value;
}

function conceptInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    conceptFail();
  }
  return value;
}

function conceptStringArray(
  value: unknown,
  limits: { readonly min: number; readonly max: number; readonly chars: number },
): readonly string[] {
  if (!Array.isArray(value) || value.length < limits.min || value.length > limits.max) {
    conceptFail();
  }
  return value.map((item) => conceptText(item, limits.chars));
}

function isConceptStatus(value: unknown): value is ChapterConceptStatus {
  return (
    typeof value === 'string' && (CHAPTER_CONCEPT_STATUSES as readonly string[]).includes(value)
  );
}

function isDecisionValue(value: unknown): value is ChapterConceptDecisionValue {
  return value === 'approved' || value === 'rejected';
}

/** 严格解析 Concept 内容：数量、类型、长度与非法空字段都拒绝。 */
export function parseChapterConceptContent(value: unknown): ChapterConceptContent {
  const raw = conceptObject(value, [
    'titleSuggestions',
    'logline',
    'coreConflict',
    'targetAudience',
    'tone',
    'sellingPoints',
    'themes',
    'storyPromise',
    'openQuestions',
  ]);
  return {
    titleSuggestions: conceptStringArray(raw['titleSuggestions'], CONCEPT_LIMITS.titles),
    logline: conceptText(raw['logline'], CONCEPT_LIMITS.logline),
    coreConflict: conceptText(raw['coreConflict'], CONCEPT_LIMITS.coreConflict),
    targetAudience: conceptText(raw['targetAudience'], CONCEPT_LIMITS.targetAudience),
    tone: conceptText(raw['tone'], CONCEPT_LIMITS.tone),
    sellingPoints: conceptStringArray(raw['sellingPoints'], CONCEPT_LIMITS.sellingPoints),
    themes: conceptStringArray(raw['themes'], CONCEPT_LIMITS.themes),
    storyPromise: conceptText(raw['storyPromise'], CONCEPT_LIMITS.storyPromise),
    openQuestions: conceptStringArray(raw['openQuestions'], CONCEPT_LIMITS.openQuestions),
  };
}

function parseConceptDecision(value: unknown): ChapterConceptDecision | null {
  if (value === null) {
    return null;
  }
  const raw = conceptObject(value, ['value', 'decidedAt']);
  if (!isDecisionValue(raw['value'])) {
    conceptFail();
  }
  return {
    value: raw['value'],
    decidedAt: conceptText(raw['decidedAt'], 64),
  };
}

/** 严格解析 GET DTO，并校验 state 与 decision 的最终一致性。 */
export function parseChapterConceptArtifact(value: unknown): ChapterConceptArtifact {
  const raw = conceptObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'decision',
  ]);
  const status = raw['status'];
  if (!isConceptStatus(status)) {
    conceptFail();
  }
  const currentRevision = conceptInteger(raw['currentRevision']);
  const revisionNo = conceptInteger(raw['revisionNo']);
  if (revisionNo !== currentRevision) {
    conceptFail();
  }
  const decision = parseConceptDecision(raw['decision']);
  if (status === 'approved') {
    if (decision === null || decision.value !== 'approved') {
      conceptFail();
    }
  } else if (status === 'rejected') {
    if (decision === null || decision.value !== 'rejected') {
      conceptFail();
    }
  } else if (decision !== null) {
    conceptFail();
  }

  return {
    artifactId: conceptText(raw['artifactId'], 64),
    runId: conceptText(raw['runId'], 64),
    status,
    currentRevision,
    revisionNo,
    schemaVersion: conceptText(raw['schemaVersion'], 64),
    content: parseChapterConceptContent(raw['content']),
    sourceAgent: conceptText(raw['sourceAgent'], 64),
    sourceAgentVersion: conceptText(raw['sourceAgentVersion'], 64),
    decision,
  };
}

/** 严格解析 decision 成功响应。 */
export function parseChapterConceptDecisionResult(value: unknown): ChapterConceptDecisionResult {
  const raw = conceptObject(value, [
    'artifactId',
    'runId',
    'revisionNo',
    'decision',
    'status',
    'decidedAt',
    'runVersion',
    'deduplicated',
  ]);
  if (!isDecisionValue(raw['decision']) || !isConceptStatus(raw['status'])) {
    conceptFail();
  }
  if (typeof raw['deduplicated'] !== 'boolean') {
    conceptFail();
  }
  return {
    artifactId: conceptText(raw['artifactId'], 64),
    runId: conceptText(raw['runId'], 64),
    revisionNo: conceptInteger(raw['revisionNo']),
    decision: raw['decision'],
    status: raw['status'],
    decidedAt: conceptText(raw['decidedAt'], 64),
    runVersion: conceptInteger(raw['runVersion']),
    deduplicated: raw['deduplicated'],
  };
}

/** 读取当前作者的故事创意候选（404 保留 `NOVEL_ARTIFACT_NOT_FOUND`）。 */
export async function fetchConceptArtifact(
  runId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterConceptArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/concept`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  try {
    return parseChapterConceptArtifact(body);
  } catch (error) {
    if (error instanceof ConceptPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/* -------------------------------------------- 世界观候选（C1-B-B1-B2） */

/** World 候选状态（与 `novel_artifacts` 状态机一致）。 */
export type ChapterWorldStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

const CHAPTER_WORLD_STATUSES: readonly ChapterWorldStatus[] = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
];

export type ChapterWorldDecisionValue = 'approved' | 'rejected';

/**
 * World Agent 的结构化内容。
 *
 * 字段与 `NOVEL_WORLD_OUTPUT_SCHEMA` 完全一致，前端不额外添加字段，
 * 也不展示 prompt / provider / stateSummary / lease。
 */
export interface ChapterWorldContent {
  readonly overview: string;
  readonly coreRules: readonly string[];
  readonly locations: readonly string[];
  readonly factions: readonly string[];
  readonly history: string;
  readonly constraints: readonly string[];
  readonly openQuestions: readonly string[];
}

export interface ChapterWorldDecision {
  readonly value: ChapterWorldDecisionValue;
  readonly decidedAt: string;
}

/** GET /api/novel-runs/:runId/artifacts/world 的只读 DTO。 */
export interface ChapterWorldArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ChapterWorldStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: ChapterWorldContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly conceptArtifactId: string;
  readonly conceptRevisionNo: number;
  readonly decision: ChapterWorldDecision | null;
}

/** POST decision 的成功响应（与 Concept 共用同一通用 decision 契约）。 */
export interface ChapterWorldDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: ChapterWorldDecisionValue;
  readonly status: ChapterWorldStatus;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

/** 内容边界与 `NOVEL_WORLD_OUTPUT_SCHEMA` 对齐。 */
const WORLD_LIMITS = {
  overview: 600,
  coreRules: { min: 3, max: 8, chars: 200 },
  locations: { min: 3, max: 10, chars: 120 },
  factions: { min: 2, max: 8, chars: 120 },
  history: 600,
  constraints: { min: 3, max: 8, chars: 200 },
  openQuestions: { min: 0, max: 5, chars: 200 },
} as const;

const WORLD_SCHEMA_VERSION = 'world@1.0.0';
const WORLD_SOURCE_AGENT = 'novel.world';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class WorldPayloadError extends Error {
  constructor() {
    super('世界观候选响应不合法');
    this.name = 'WorldPayloadError';
  }
}

function worldFail(): never {
  throw new WorldPayloadError();
}

function worldObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    worldFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      worldFail();
    }
  }
  return raw;
}

function worldText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maxLength) {
    worldFail();
  }
  return value;
}

function worldInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    worldFail();
  }
  return value;
}

function worldUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    worldFail();
  }
  return value;
}

function worldTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || Number.isNaN(Date.parse(value))) {
    worldFail();
  }
  return value;
}

function worldStringArray(
  value: unknown,
  limits: { readonly min: number; readonly max: number; readonly chars: number },
): readonly string[] {
  if (!Array.isArray(value) || value.length < limits.min || value.length > limits.max) {
    worldFail();
  }
  return value.map((item) => worldText(item, limits.chars));
}

function isWorldStatus(value: unknown): value is ChapterWorldStatus {
  return typeof value === 'string' && (CHAPTER_WORLD_STATUSES as readonly string[]).includes(value);
}

/** 严格解析 World 内容：数量、类型、长度与非法空字段都拒绝。 */
export function parseChapterWorldContent(value: unknown): ChapterWorldContent {
  const raw = worldObject(value, [
    'overview',
    'coreRules',
    'locations',
    'factions',
    'history',
    'constraints',
    'openQuestions',
  ]);
  return {
    overview: worldText(raw['overview'], WORLD_LIMITS.overview),
    coreRules: worldStringArray(raw['coreRules'], WORLD_LIMITS.coreRules),
    locations: worldStringArray(raw['locations'], WORLD_LIMITS.locations),
    factions: worldStringArray(raw['factions'], WORLD_LIMITS.factions),
    history: worldText(raw['history'], WORLD_LIMITS.history),
    constraints: worldStringArray(raw['constraints'], WORLD_LIMITS.constraints),
    openQuestions: worldStringArray(raw['openQuestions'], WORLD_LIMITS.openQuestions),
  };
}

function parseWorldDecision(value: unknown): ChapterWorldDecision | null {
  if (value === null) {
    return null;
  }
  const raw = worldObject(value, ['value', 'decidedAt']);
  if (!isDecisionValue(raw['value'])) {
    worldFail();
  }
  return {
    value: raw['value'],
    decidedAt: worldTimestamp(raw['decidedAt']),
  };
}

/**
 * 严格解析 GET DTO。
 *
 * 除字段形状外还校验：状态枚举、`currentRevision === revisionNo`、
 * schema / source agent 固定值、approved / rejected 与 decision 自洽、
 * 三个 UUID、concept revision 为正整数、decidedAt 可解析、无未知字段。
 */
export function parseChapterWorldArtifact(value: unknown): ChapterWorldArtifact {
  const raw = worldObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'conceptArtifactId',
    'conceptRevisionNo',
    'decision',
  ]);
  const status = raw['status'];
  if (!isWorldStatus(status)) {
    worldFail();
  }
  const currentRevision = worldInteger(raw['currentRevision']);
  const revisionNo = worldInteger(raw['revisionNo']);
  if (revisionNo !== currentRevision) {
    worldFail();
  }
  const schemaVersion = worldText(raw['schemaVersion'], 64);
  if (schemaVersion !== WORLD_SCHEMA_VERSION) {
    worldFail();
  }
  const sourceAgent = worldText(raw['sourceAgent'], 64);
  if (sourceAgent !== WORLD_SOURCE_AGENT) {
    worldFail();
  }
  const decision = parseWorldDecision(raw['decision']);
  if (status === 'approved') {
    if (decision === null || decision.value !== 'approved') {
      worldFail();
    }
  } else if (status === 'rejected') {
    if (decision === null || decision.value !== 'rejected') {
      worldFail();
    }
  } else if (decision !== null) {
    worldFail();
  }

  return {
    artifactId: worldUuid(raw['artifactId']),
    runId: worldUuid(raw['runId']),
    status,
    currentRevision,
    revisionNo,
    schemaVersion,
    content: parseChapterWorldContent(raw['content']),
    sourceAgent,
    sourceAgentVersion: worldText(raw['sourceAgentVersion'], 64),
    conceptArtifactId: worldUuid(raw['conceptArtifactId']),
    conceptRevisionNo: worldInteger(raw['conceptRevisionNo']),
    decision,
  };
}

/**
 * decision 响应与 Concept 共用通用契约，复用同一严格解析；
 * 另外要求 `status` 与 `decision` 自洽（approved ↔ approved、rejected ↔ rejected）。
 */
export function parseChapterWorldDecisionResult(value: unknown): ChapterWorldDecisionResult {
  const result = parseChapterConceptDecisionResult(value);
  if (result.status !== result.decision) {
    throw new WorldPayloadError();
  }
  return result;
}

/** 读取当前作者的 World 候选（404 保留 `NOVEL_ARTIFACT_NOT_FOUND`）。 */
export async function fetchWorldArtifact(
  runId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterWorldArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/world`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  try {
    return parseChapterWorldArtifact(body);
  } catch (error) {
    if (error instanceof WorldPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/**
 * 批准 / 退回当前 revision（`expectedVersion` 与 `revisionNo` 均来自服务端）。
 *
 * 与 Concept 共用通用 decision 路由，不发送 `artifactType`。
 */
export async function decideWorldArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: ChapterWorldDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterWorldDecisionResult> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(
      artifactId,
    )}/decision`,
    {
      method: 'POST',
      body: {
        expectedVersion: input.expectedVersion,
        revisionNo: input.revisionNo,
        decision: input.decision,
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  try {
    return parseChapterWorldDecisionResult(body);
  } catch (error) {
    if (error instanceof ConceptPayloadError || error instanceof WorldPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

export type ChapterCharactersStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

const CHAPTER_CHARACTERS_STATUSES: readonly ChapterCharactersStatus[] = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
];

export type ChapterCharactersDecisionValue = 'approved' | 'rejected';

export type ChapterCharacterRole = 'protagonist' | 'antagonist' | 'supporting';

const CHAPTER_CHARACTER_ROLES: readonly ChapterCharacterRole[] = [
  'protagonist',
  'antagonist',
  'supporting',
];

/** 人物之间的关系候选（与 `NOVEL_CHARACTERS_OUTPUT_SCHEMA` 一致）。 */
export interface ChapterCharacterRelationship {
  readonly targetKey: string;
  readonly relation: string;
  readonly tension: string;
}

/** 单个人物候选（与 `NOVEL_CHARACTERS_OUTPUT_SCHEMA` 一致）。 */
export interface ChapterCharacter {
  readonly characterKey: string;
  readonly name: string;
  readonly role: ChapterCharacterRole;
  readonly identity: string;
  readonly appearance: string;
  readonly personality: readonly string[];
  readonly coreGoal: string;
  readonly motivation: string;
  readonly innerConflict: string;
  readonly secret: string | null;
  readonly growthArc: string;
  readonly relationships: readonly ChapterCharacterRelationship[];
}

export interface ChapterCharactersContent {
  readonly characters: readonly ChapterCharacter[];
}

export interface ChapterCharactersDecision {
  readonly value: ChapterCharactersDecisionValue;
  readonly decidedAt: string;
}

/** GET /api/novel-runs/:runId/artifacts/characters 的只读 DTO。 */
export interface ChapterCharactersArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ChapterCharactersStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: ChapterCharactersContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly worldArtifactId: string;
  readonly worldRevisionNo: number;
  readonly decision: ChapterCharactersDecision | null;
}

const CHARACTERS_SCHEMA_VERSION = 'characters@1.0.0';
const CHARACTERS_SOURCE_AGENT = 'novel.characters';
const CHARACTERS_MIN_COUNT = 2;
const CHARACTERS_MAX_COUNT = 12;
const CHARACTERS_MIN_TRAITS = 2;
const CHARACTERS_MAX_TRAITS = 6;
const CHARACTERS_MAX_RELATIONSHIPS = 12;
const CHARACTER_KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

class CharactersPayloadError extends Error {
  constructor() {
    super('人物候选响应不合法');
    this.name = 'CharactersPayloadError';
  }
}

function charactersFail(): never {
  throw new CharactersPayloadError();
}

function charactersObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    charactersFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      charactersFail();
    }
  }
  return raw;
}

function charactersText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maxLength) {
    charactersFail();
  }
  return value;
}

function charactersNullableText(value: unknown, maxLength: number): string | null {
  if (value === null) {
    return null;
  }
  return charactersText(value, maxLength);
}

function charactersInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    charactersFail();
  }
  return value;
}

function charactersUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    charactersFail();
  }
  return value;
}

function charactersTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || Number.isNaN(Date.parse(value))) {
    charactersFail();
  }
  return value;
}

function charactersKey(value: unknown): string {
  if (typeof value !== 'string' || !CHARACTER_KEY_PATTERN.test(value)) {
    charactersFail();
  }
  return value;
}

function charactersStringArray(
  value: unknown,
  limits: { readonly min: number; readonly max: number; readonly chars: number },
): readonly string[] {
  if (!Array.isArray(value) || value.length < limits.min || value.length > limits.max) {
    charactersFail();
  }
  return value.map((item) => charactersText(item, limits.chars));
}

function isCharactersStatus(value: unknown): value is ChapterCharactersStatus {
  return (
    typeof value === 'string' && (CHAPTER_CHARACTERS_STATUSES as readonly string[]).includes(value)
  );
}

function isCharacterRole(value: unknown): value is ChapterCharacterRole {
  return (
    typeof value === 'string' && (CHAPTER_CHARACTER_ROLES as readonly string[]).includes(value)
  );
}

function parseCharacterRelationship(value: unknown): ChapterCharacterRelationship {
  const raw = charactersObject(value, ['targetKey', 'relation', 'tension']);
  return {
    targetKey: charactersKey(raw['targetKey']),
    relation: charactersText(raw['relation'], 80),
    tension: charactersText(raw['tension'], 200),
  };
}

function parseChapterCharacter(value: unknown): ChapterCharacter {
  const raw = charactersObject(value, [
    'characterKey',
    'name',
    'role',
    'identity',
    'appearance',
    'personality',
    'coreGoal',
    'motivation',
    'innerConflict',
    'secret',
    'growthArc',
    'relationships',
  ]);
  const role = raw['role'];
  if (!isCharacterRole(role)) {
    charactersFail();
  }
  const relationships = raw['relationships'];
  if (!Array.isArray(relationships) || relationships.length > CHARACTERS_MAX_RELATIONSHIPS) {
    charactersFail();
  }
  return {
    characterKey: charactersKey(raw['characterKey']),
    name: charactersText(raw['name'], 60),
    role,
    identity: charactersText(raw['identity'], 200),
    appearance: charactersText(raw['appearance'], 200),
    personality: charactersStringArray(raw['personality'], {
      min: CHARACTERS_MIN_TRAITS,
      max: CHARACTERS_MAX_TRAITS,
      chars: 80,
    }),
    coreGoal: charactersText(raw['coreGoal'], 200),
    motivation: charactersText(raw['motivation'], 200),
    innerConflict: charactersText(raw['innerConflict'], 200),
    secret: charactersNullableText(raw['secret'], 200),
    growthArc: charactersText(raw['growthArc'], 200),
    relationships: relationships.map((item) => parseCharacterRelationship(item)),
  };
}

/** 严格解析 Characters 内容：数量、类型、长度与 key 规则不合法都拒绝。 */
export function parseChapterCharactersContent(value: unknown): ChapterCharactersContent {
  const raw = charactersObject(value, ['characters']);
  const characters = raw['characters'];
  if (
    !Array.isArray(characters) ||
    characters.length < CHARACTERS_MIN_COUNT ||
    characters.length > CHARACTERS_MAX_COUNT
  ) {
    charactersFail();
  }
  return {
    characters: characters.map((item) => parseChapterCharacter(item)),
  };
}

function parseCharactersDecision(value: unknown): ChapterCharactersDecision | null {
  if (value === null) {
    return null;
  }
  const raw = charactersObject(value, ['value', 'decidedAt']);
  if (!isDecisionValue(raw['value'])) {
    charactersFail();
  }
  return {
    value: raw['value'],
    decidedAt: charactersTimestamp(raw['decidedAt']),
  };
}

/**
 * 严格解析 GET DTO。
 *
 * 除字段形状外还校验：状态枚举、`currentRevision === revisionNo`、
 * schema / source agent 固定值、approved / rejected 与 decision 自洽、
 * 三个 UUID、world revision 为正整数、decidedAt 可解析、无未知字段。
 */
export function parseChapterCharactersArtifact(value: unknown): ChapterCharactersArtifact {
  const raw = charactersObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'worldArtifactId',
    'worldRevisionNo',
    'decision',
  ]);
  const status = raw['status'];
  if (!isCharactersStatus(status)) {
    charactersFail();
  }
  const currentRevision = charactersInteger(raw['currentRevision']);
  const revisionNo = charactersInteger(raw['revisionNo']);
  if (revisionNo !== currentRevision) {
    charactersFail();
  }
  const schemaVersion = charactersText(raw['schemaVersion'], 64);
  if (schemaVersion !== CHARACTERS_SCHEMA_VERSION) {
    charactersFail();
  }
  const sourceAgent = charactersText(raw['sourceAgent'], 64);
  if (sourceAgent !== CHARACTERS_SOURCE_AGENT) {
    charactersFail();
  }
  const decision = parseCharactersDecision(raw['decision']);
  if (status === 'approved') {
    if (decision === null || decision.value !== 'approved') {
      charactersFail();
    }
  } else if (status === 'rejected') {
    if (decision === null || decision.value !== 'rejected') {
      charactersFail();
    }
  } else if (decision !== null) {
    charactersFail();
  }

  return {
    artifactId: charactersUuid(raw['artifactId']),
    runId: charactersUuid(raw['runId']),
    status,
    currentRevision,
    revisionNo,
    schemaVersion,
    content: parseChapterCharactersContent(raw['content']),
    sourceAgent,
    sourceAgentVersion: charactersText(raw['sourceAgentVersion'], 64),
    worldArtifactId: charactersUuid(raw['worldArtifactId']),
    worldRevisionNo: charactersInteger(raw['worldRevisionNo']),
    decision,
  };
}

/** POST decision 的成功响应（与通用 decision 契约一致）。 */
export interface ChapterCharactersDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: ChapterCharactersDecisionValue;
  readonly status: ChapterCharactersStatus;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

/**
 * 严格解析 Characters decision 成功响应。
 *
 * 除字段形状外要求 `status === decision` 自洽、两个 UUID、正 revision /
 * runVersion、可解析时间戳与 boolean `deduplicated`；未知字段一律拒绝。
 */
export function parseChapterCharactersDecisionResult(
  value: unknown,
): ChapterCharactersDecisionResult {
  const raw = charactersObject(value, [
    'artifactId',
    'runId',
    'revisionNo',
    'decision',
    'status',
    'decidedAt',
    'runVersion',
    'deduplicated',
  ]);
  const decision = raw['decision'];
  if (!isDecisionValue(decision)) {
    charactersFail();
  }
  const status = raw['status'];
  if (!isCharactersStatus(status) || status !== decision) {
    charactersFail();
  }
  if (typeof raw['deduplicated'] !== 'boolean') {
    charactersFail();
  }
  return {
    artifactId: charactersUuid(raw['artifactId']),
    runId: charactersUuid(raw['runId']),
    revisionNo: charactersInteger(raw['revisionNo']),
    decision,
    status,
    decidedAt: charactersTimestamp(raw['decidedAt']),
    runVersion: charactersInteger(raw['runVersion']),
    deduplicated: raw['deduplicated'],
  };
}

/** 读取当前作者的 Characters 候选（404 保留 `NOVEL_ARTIFACT_NOT_FOUND`）。 */
export async function fetchCharactersArtifact(
  runId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterCharactersArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/characters`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  try {
    return parseChapterCharactersArtifact(body);
  } catch (error) {
    if (error instanceof CharactersPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 批准 / 退回当前 revision（`expectedVersion` 与 `revisionNo` 均来自服务端）。 */
export async function decideConceptArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: ChapterConceptDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterConceptDecisionResult> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(
      artifactId,
    )}/decision`,
    {
      method: 'POST',
      body: {
        expectedVersion: input.expectedVersion,
        revisionNo: input.revisionNo,
        decision: input.decision,
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  try {
    return parseChapterConceptDecisionResult(body);
  } catch (error) {
    if (error instanceof ConceptPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/**
 * 批准 / 退回当前 Characters revision（`expectedVersion` 与 `revisionNo` 均来自服务端）。
 *
 * 与 Concept / World 共用通用 decision 路由，请求体只有三个字段，不发送 `artifactType`；
 * 409 稳定错误码原样抛出，畸形成功响应收敛 `INTERNAL_ERROR`。
 */
export async function decideCharactersArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: ChapterCharactersDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterCharactersDecisionResult> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(
      artifactId,
    )}/decision`,
    {
      method: 'POST',
      body: {
        expectedVersion: input.expectedVersion,
        revisionNo: input.revisionNo,
        decision: input.decision,
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  try {
    return parseChapterCharactersDecisionResult(body);
  } catch (error) {
    if (error instanceof CharactersPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/* -------------------------------------------- Plot 候选（C1-B-B3-C） */

/** Plot 候选状态（与 `novel_artifacts` 状态机一致）。 */
export type ChapterPlotStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

const CHAPTER_PLOT_STATUSES: readonly ChapterPlotStatus[] = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
];

export type ChapterPlotDecisionValue = 'approved' | 'rejected';

export interface ChapterPlotTurningPoint {
  readonly ordinal: number;
  readonly title: string;
  readonly description: string;
  readonly characterKeys: readonly string[];
  readonly intendedChange: string;
}

export interface ChapterPlotSubplot {
  readonly title: string;
  readonly description: string;
  readonly characterKeys: readonly string[];
  readonly payoff: string;
}

export interface ChapterPlotForeshadowing {
  readonly label: string;
  readonly setupHint: string;
  readonly plannedPayoff: string;
}

/** Plot Agent 的结构化内容（与 `NOVEL_PLOT_OUTPUT_SCHEMA` 一致）。 */
export interface ChapterPlotContent {
  readonly premise: string;
  readonly centralConflict: string;
  readonly stakes: string;
  readonly turningPoints: readonly ChapterPlotTurningPoint[];
  readonly climax: string;
  readonly resolution: string;
  readonly subplots: readonly ChapterPlotSubplot[];
  readonly foreshadowing: readonly ChapterPlotForeshadowing[];
  readonly openQuestions: readonly string[];
}

export interface ChapterPlotDecision {
  readonly value: ChapterPlotDecisionValue;
  readonly decidedAt: string;
}

/** GET /api/novel-runs/:runId/artifacts/plot 的只读 DTO。 */
export interface ChapterPlotArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: ChapterPlotStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: ChapterPlotContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly charactersArtifactId: string;
  readonly charactersRevisionNo: number;
  readonly decision: ChapterPlotDecision | null;
}

/** POST decision 的成功响应（与通用 decision 契约一致）。 */
export interface ChapterPlotDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: ChapterPlotDecisionValue;
  readonly status: ChapterPlotStatus;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

const PLOT_SCHEMA_VERSION = 'plot@1.0.0';
const PLOT_SOURCE_AGENT = 'novel.plot';
const PLOT_TEXT_LIMITS = {
  premise: 300,
  centralConflict: 300,
  stakes: 300,
  climax: 300,
  resolution: 300,
  openQuestion: 300,
  turningTitle: 80,
  turningDescription: 400,
  turningChange: 300,
  subplotTitle: 80,
  subplotDescription: 300,
  subplotPayoff: 300,
  foreshadowingLabel: 60,
  foreshadowingSetup: 300,
  foreshadowingPayoff: 300,
} as const;
const PLOT_MIN_TURNING_POINTS = 3;
const PLOT_MAX_TURNING_POINTS = 10;
const PLOT_MAX_SUBPLOTS = 6;
const PLOT_MAX_FORESHADOWING = 10;
const PLOT_MAX_OPEN_QUESTIONS = 6;
const PLOT_MAX_CHARACTER_KEYS = 6;

class PlotPayloadError extends Error {
  constructor() {
    super('Plot 候选响应不合法');
    this.name = 'PlotPayloadError';
  }
}

function plotFail(): never {
  throw new PlotPayloadError();
}

function plotObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    plotFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      plotFail();
    }
  }
  return raw;
}

function plotText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maxLength) {
    plotFail();
  }
  return value;
}

function plotInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    plotFail();
  }
  return value;
}

function plotUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    plotFail();
  }
  return value;
}

function plotTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || Number.isNaN(Date.parse(value))) {
    plotFail();
  }
  return value;
}

function isPlotStatus(value: unknown): value is ChapterPlotStatus {
  return typeof value === 'string' && (CHAPTER_PLOT_STATUSES as readonly string[]).includes(value);
}

/**
 * 解析 characterKeys：1..6、合法 slug、去重，并必须引用当前已批准 Characters 的真实 key。
 *
 * 该集合由页面从当前展示的 approved Characters 候选装配；空集合表示没有可引用人物，
 * 任何 key 都会被拒绝（服务端本身也会做同样的校验）。
 */
function parsePlotCharacterKeys(
  value: unknown,
  approvedCharacterKeys: ReadonlySet<string>,
): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > PLOT_MAX_CHARACTER_KEYS) {
    plotFail();
  }
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !CHARACTER_KEY_PATTERN.test(item)) {
      plotFail();
    }
    if (keys.includes(item)) {
      plotFail();
    }
    if (!approvedCharacterKeys.has(item)) {
      plotFail();
    }
    keys.push(item);
  }
  return keys;
}

function parsePlotTurningPoint(
  value: unknown,
  index: number,
  approvedCharacterKeys: ReadonlySet<string>,
): ChapterPlotTurningPoint {
  const raw = plotObject(value, [
    'ordinal',
    'title',
    'description',
    'characterKeys',
    'intendedChange',
  ]);
  const ordinal = plotInteger(raw['ordinal']);
  // ordinal 必须从 1 连续递增：3..10 个转折，第 i 项的 ordinal 必须等于 i + 1。
  if (ordinal !== index + 1) {
    plotFail();
  }
  return {
    ordinal,
    title: plotText(raw['title'], PLOT_TEXT_LIMITS.turningTitle),
    description: plotText(raw['description'], PLOT_TEXT_LIMITS.turningDescription),
    characterKeys: parsePlotCharacterKeys(raw['characterKeys'], approvedCharacterKeys),
    intendedChange: plotText(raw['intendedChange'], PLOT_TEXT_LIMITS.turningChange),
  };
}

function parsePlotSubplot(
  value: unknown,
  approvedCharacterKeys: ReadonlySet<string>,
): ChapterPlotSubplot {
  const raw = plotObject(value, ['title', 'description', 'characterKeys', 'payoff']);
  return {
    title: plotText(raw['title'], PLOT_TEXT_LIMITS.subplotTitle),
    description: plotText(raw['description'], PLOT_TEXT_LIMITS.subplotDescription),
    characterKeys: parsePlotCharacterKeys(raw['characterKeys'], approvedCharacterKeys),
    payoff: plotText(raw['payoff'], PLOT_TEXT_LIMITS.subplotPayoff),
  };
}

function parsePlotForeshadowing(value: unknown): ChapterPlotForeshadowing {
  const raw = plotObject(value, ['label', 'setupHint', 'plannedPayoff']);
  return {
    label: plotText(raw['label'], PLOT_TEXT_LIMITS.foreshadowingLabel),
    setupHint: plotText(raw['setupHint'], PLOT_TEXT_LIMITS.foreshadowingSetup),
    plannedPayoff: plotText(raw['plannedPayoff'], PLOT_TEXT_LIMITS.foreshadowingPayoff),
  };
}

function parsePlotStringArray(
  value: unknown,
  maxItems: number,
  maxChars: number,
): readonly string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    plotFail();
  }
  return value.map((item) => plotText(item, maxChars));
}

/**
 * 严格解析 Plot 内容：数量、类型、长度、ordinal 连续性与 characterKeys 引用都校验。
 */
export function parseChapterPlotContent(
  value: unknown,
  approvedCharacterKeys: readonly string[],
): ChapterPlotContent {
  const raw = plotObject(value, [
    'premise',
    'centralConflict',
    'stakes',
    'turningPoints',
    'climax',
    'resolution',
    'subplots',
    'foreshadowing',
    'openQuestions',
  ]);
  const approvedKeys = new Set(approvedCharacterKeys);

  const turningPoints = raw['turningPoints'];
  if (
    !Array.isArray(turningPoints) ||
    turningPoints.length < PLOT_MIN_TURNING_POINTS ||
    turningPoints.length > PLOT_MAX_TURNING_POINTS
  ) {
    plotFail();
  }

  const subplots = raw['subplots'];
  if (!Array.isArray(subplots) || subplots.length > PLOT_MAX_SUBPLOTS) {
    plotFail();
  }

  const foreshadowing = raw['foreshadowing'];
  if (!Array.isArray(foreshadowing) || foreshadowing.length > PLOT_MAX_FORESHADOWING) {
    plotFail();
  }

  return {
    premise: plotText(raw['premise'], PLOT_TEXT_LIMITS.premise),
    centralConflict: plotText(raw['centralConflict'], PLOT_TEXT_LIMITS.centralConflict),
    stakes: plotText(raw['stakes'], PLOT_TEXT_LIMITS.stakes),
    turningPoints: turningPoints.map((item, index) =>
      parsePlotTurningPoint(item, index, approvedKeys),
    ),
    climax: plotText(raw['climax'], PLOT_TEXT_LIMITS.climax),
    resolution: plotText(raw['resolution'], PLOT_TEXT_LIMITS.resolution),
    subplots: subplots.map((item) => parsePlotSubplot(item, approvedKeys)),
    foreshadowing: foreshadowing.map((item) => parsePlotForeshadowing(item)),
    openQuestions: parsePlotStringArray(
      raw['openQuestions'],
      PLOT_MAX_OPEN_QUESTIONS,
      PLOT_TEXT_LIMITS.openQuestion,
    ),
  };
}

function parsePlotDecision(value: unknown): ChapterPlotDecision | null {
  if (value === null) {
    return null;
  }
  const raw = plotObject(value, ['value', 'decidedAt']);
  if (!isDecisionValue(raw['value'])) {
    plotFail();
  }
  return {
    value: raw['value'],
    decidedAt: plotTimestamp(raw['decidedAt']),
  };
}

/**
 * 严格解析 GET DTO（12 字段）。
 *
 * 除字段形状外校验状态枚举、`currentRevision === revisionNo`、固定 schema /
 * source agent、approved / rejected 与 decision 自洽、三个 UUID、
 * characters 依赖版本、decidedAt 与无未知字段。
 */
export function parseChapterPlotArtifact(
  value: unknown,
  approvedCharacterKeys: readonly string[],
): ChapterPlotArtifact {
  const raw = plotObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'charactersArtifactId',
    'charactersRevisionNo',
    'decision',
  ]);
  const status = raw['status'];
  if (!isPlotStatus(status)) {
    plotFail();
  }
  const currentRevision = plotInteger(raw['currentRevision']);
  const revisionNo = plotInteger(raw['revisionNo']);
  if (revisionNo !== currentRevision) {
    plotFail();
  }
  const schemaVersion = plotText(raw['schemaVersion'], 64);
  if (schemaVersion !== PLOT_SCHEMA_VERSION) {
    plotFail();
  }
  const sourceAgent = plotText(raw['sourceAgent'], 64);
  if (sourceAgent !== PLOT_SOURCE_AGENT) {
    plotFail();
  }
  const decision = parsePlotDecision(raw['decision']);
  if (status === 'approved') {
    if (decision === null || decision.value !== 'approved') {
      plotFail();
    }
  } else if (status === 'rejected') {
    if (decision === null || decision.value !== 'rejected') {
      plotFail();
    }
  } else if (decision !== null) {
    plotFail();
  }

  return {
    artifactId: plotUuid(raw['artifactId']),
    runId: plotUuid(raw['runId']),
    status,
    currentRevision,
    revisionNo,
    schemaVersion,
    content: parseChapterPlotContent(raw['content'], approvedCharacterKeys),
    sourceAgent,
    sourceAgentVersion: plotText(raw['sourceAgentVersion'], 64),
    charactersArtifactId: plotUuid(raw['charactersArtifactId']),
    charactersRevisionNo: plotInteger(raw['charactersRevisionNo']),
    decision,
  };
}

/** 严格解析 Plot decision 成功响应。 */
export function parseChapterPlotDecisionResult(value: unknown): ChapterPlotDecisionResult {
  const raw = plotObject(value, [
    'artifactId',
    'runId',
    'revisionNo',
    'decision',
    'status',
    'decidedAt',
    'runVersion',
    'deduplicated',
  ]);
  const decision = raw['decision'];
  if (!isDecisionValue(decision)) {
    plotFail();
  }
  const status = raw['status'];
  if (!isPlotStatus(status) || status !== decision) {
    plotFail();
  }
  if (typeof raw['deduplicated'] !== 'boolean') {
    plotFail();
  }
  return {
    artifactId: plotUuid(raw['artifactId']),
    runId: plotUuid(raw['runId']),
    revisionNo: plotInteger(raw['revisionNo']),
    decision,
    status,
    decidedAt: plotTimestamp(raw['decidedAt']),
    runVersion: plotInteger(raw['runVersion']),
    deduplicated: raw['deduplicated'],
  };
}

/**
 * 读取当前作者的 Plot 候选（404 保留 `NOVEL_ARTIFACT_NOT_FOUND`）。
 *
 * `approvedCharacterKeys` 来自页面当前展示的已批准 Characters，用于校验
 * characterKeys 不悬空；它不是 HTTP 参数，也不会写入 URL。
 */
export async function fetchPlotArtifact(
  runId: string,
  input: {
    readonly approvedCharacterKeys: readonly string[];
    readonly signal?: AbortSignal;
  },
): Promise<ChapterPlotArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/plot`,
    input.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: input.signal },
  );
  try {
    return parseChapterPlotArtifact(body, input.approvedCharacterKeys);
  } catch (error) {
    if (error instanceof PlotPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/**
 * 批准 / 退回当前 Plot revision（请求体只有三个字段，不发送 `artifactType`）。
 */
export async function decidePlotArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: ChapterPlotDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChapterPlotDecisionResult> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(
      artifactId,
    )}/decision`,
    {
      method: 'POST',
      body: {
        expectedVersion: input.expectedVersion,
        revisionNo: input.revisionNo,
        decision: input.decision,
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  try {
    return parseChapterPlotDecisionResult(body);
  } catch (error) {
    if (error instanceof PlotPayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/* ------------------------------------ 三级大纲候选（C1-B-C-E） */

/** 三类 outline artifact 共用四态（与 `novel_artifacts` 状态机一致）。 */
export type OutlineArtifactStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';

const OUTLINE_ARTIFACT_STATUSES: readonly OutlineArtifactStatus[] = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
];

export type OutlineDecisionValue = 'approved' | 'rejected';

export interface MasterOutlineCharacterArc {
  readonly characterKey: string;
  readonly startingState: string;
  readonly desire: string;
  readonly turningPoint: string;
  readonly endingState: string;
}

export interface MasterOutlineAct {
  readonly ordinal: number;
  readonly title: string;
  readonly purpose: string;
  readonly conflict: string;
  readonly turningPoint: string;
  readonly outcome: string;
}

/** Master Outline Agent 的结构化内容（与 `NOVEL_MASTER_OUTLINE_OUTPUT_SCHEMA` 一致）。 */
export interface MasterOutlineContent {
  readonly title: string;
  readonly logline: string;
  readonly themes: readonly string[];
  readonly centralQuestion: string;
  readonly characterArcs: readonly MasterOutlineCharacterArc[];
  readonly acts: readonly MasterOutlineAct[];
  readonly ending: string;
  readonly openQuestions: readonly string[];
}

export interface VolumeOutlineVolume {
  readonly ordinal: number;
  readonly title: string;
  readonly purpose: string;
  readonly coreConflict: string;
  readonly escalation: string;
  readonly climax: string;
  readonly outcome: string;
  readonly characterKeys: readonly string[];
}

/** Volume Outline Agent 的结构化内容。 */
export interface VolumeOutlineContent {
  readonly overview: string;
  readonly volumes: readonly VolumeOutlineVolume[];
  readonly openQuestions: readonly string[];
}

export interface ChapterOutlineScene {
  readonly ordinal: number;
  readonly goal: string;
  readonly conflict: string;
  readonly outcome: string;
}

export interface ChapterOutlineChapter {
  readonly chapterNo: number;
  readonly title: string;
  readonly goal: string;
  readonly coreConflict: string;
  readonly scenes: readonly ChapterOutlineScene[];
  readonly outcome: string;
  readonly foreshadowing: readonly string[];
  readonly characterKeys: readonly string[];
}

export interface ChapterOutlineVolume {
  readonly volumeOrdinal: number;
  readonly chapters: readonly ChapterOutlineChapter[];
}

/** Chapter Outline Agent 的结构化内容。 */
export interface ChapterOutlineContent {
  readonly overview: string;
  readonly volumes: readonly ChapterOutlineVolume[];
  readonly openQuestions: readonly string[];
}

export interface OutlineDecision {
  readonly value: OutlineDecisionValue;
  readonly decidedAt: string;
}

/** GET /api/novel-runs/:runId/artifacts/master-outline 的只读 DTO（12 字段）。 */
export interface MasterOutlineArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: OutlineArtifactStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: MasterOutlineContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly plotArtifactId: string;
  readonly plotRevisionNo: number;
  readonly decision: OutlineDecision | null;
}

/** GET .../artifacts/volume-outline 的只读 DTO（12 字段）。 */
export interface VolumeOutlineArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: OutlineArtifactStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: VolumeOutlineContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly masterOutlineArtifactId: string;
  readonly masterOutlineRevisionNo: number;
  readonly decision: OutlineDecision | null;
}

/** GET .../artifacts/chapter-outline 的只读 DTO（12 字段）。 */
export interface ChapterOutlineArtifact {
  readonly artifactId: string;
  readonly runId: string;
  readonly status: OutlineArtifactStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly content: ChapterOutlineContent;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly volumeOutlineArtifactId: string;
  readonly volumeOutlineRevisionNo: number;
  readonly decision: OutlineDecision | null;
}

/** POST decision 的成功响应（与通用 decision 契约一致）。 */
export interface OutlineDecisionResult {
  readonly artifactId: string;
  readonly runId: string;
  readonly revisionNo: number;
  readonly decision: OutlineDecisionValue;
  readonly status: OutlineArtifactStatus;
  readonly decidedAt: string;
  readonly runVersion: number;
  readonly deduplicated: boolean;
}

const MASTER_OUTLINE_SCHEMA_VERSION = 'master_outline@1.0.0';
const MASTER_OUTLINE_SOURCE_AGENT = 'novel.outline.master';
const VOLUME_OUTLINE_SCHEMA_VERSION = 'volume_outline@1.0.0';
const VOLUME_OUTLINE_SOURCE_AGENT = 'novel.outline.volume';
const CHAPTER_OUTLINE_SCHEMA_VERSION = 'chapter_outline@1.0.0';
const CHAPTER_OUTLINE_SOURCE_AGENT = 'novel.outline.chapter';

const MASTER_OUTLINE_MIN_ACTS = 3;
const MASTER_OUTLINE_MAX_ACTS = 7;
const MASTER_OUTLINE_MAX_CHARACTER_ARCS = 8;
const MASTER_OUTLINE_MAX_THEMES = 6;
const MASTER_OUTLINE_MAX_OPEN_QUESTIONS = 6;

const VOLUME_OUTLINE_MIN_VOLUMES = 1;
const VOLUME_OUTLINE_MAX_VOLUMES = 12;
const VOLUME_OUTLINE_MAX_CHARACTER_KEYS = 6;
const VOLUME_OUTLINE_MAX_OPEN_QUESTIONS = 6;

const CHAPTER_OUTLINE_MAX_VOLUMES = 12;
const CHAPTER_OUTLINE_MAX_CHAPTERS_PER_VOLUME = 20;
const CHAPTER_OUTLINE_MAX_CHAPTER_NO = 240;
const CHAPTER_OUTLINE_MAX_SCENES = 5;
const CHAPTER_OUTLINE_MAX_CHARACTER_KEYS = 6;
const CHAPTER_OUTLINE_MAX_FORESHADOWING = 4;
const CHAPTER_OUTLINE_MAX_OPEN_QUESTIONS = 6;

class OutlinePayloadError extends Error {
  constructor() {
    super('大纲候选响应不合法');
    this.name = 'OutlinePayloadError';
  }
}

function outlineFail(): never {
  throw new OutlinePayloadError();
}

function outlineObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    outlineFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      outlineFail();
    }
  }
  return raw;
}

function outlineText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maxLength) {
    outlineFail();
  }
  return value;
}

function outlineInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    outlineFail();
  }
  return value;
}

function outlineBoundedInteger(value: unknown, maxValue: number): number {
  const parsed = outlineInteger(value);
  if (parsed > maxValue) {
    outlineFail();
  }
  return parsed;
}

function outlineUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    outlineFail();
  }
  return value;
}

function outlineTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || Number.isNaN(Date.parse(value))) {
    outlineFail();
  }
  return value;
}

function isOutlineStatus(value: unknown): value is OutlineArtifactStatus {
  return (
    typeof value === 'string' && (OUTLINE_ARTIFACT_STATUSES as readonly string[]).includes(value)
  );
}

function isOutlineDecisionValue(value: unknown): value is OutlineDecisionValue {
  return value === 'approved' || value === 'rejected';
}

function parseOutlineDecision(value: unknown): OutlineDecision | null {
  if (value === null) {
    return null;
  }
  const raw = outlineObject(value, ['value', 'decidedAt']);
  if (!isOutlineDecisionValue(raw['value'])) {
    outlineFail();
  }
  return {
    value: raw['value'],
    decidedAt: outlineTimestamp(raw['decidedAt']),
  };
}

function parseOutlineStringArray(
  value: unknown,
  minItems: number,
  maxItems: number,
  maxChars: number,
): readonly string[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    outlineFail();
  }
  const items = value.map((item) => outlineText(item, maxChars));
  if (new Set(items).size !== items.length) {
    outlineFail();
  }
  return items;
}

/**
 * 解析 outline characterKeys：数量、slug、去重，并必须引用当前 approved Characters 的真实 key。
 *
 * 空集合表示当前没有可引用人物，任何 key 都会被拒绝（服务端同样会校验）。
 */
function parseOutlineCharacterKeys(
  value: unknown,
  approvedCharacterKeys: ReadonlySet<string>,
  maxItems: number,
): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxItems) {
    outlineFail();
  }
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !CHARACTER_KEY_PATTERN.test(item)) {
      outlineFail();
    }
    if (keys.includes(item) || !approvedCharacterKeys.has(item)) {
      outlineFail();
    }
    keys.push(item);
  }
  return keys;
}

function parseOutlineDecisionEnvelope(
  raw: Record<string, unknown>,
  status: OutlineArtifactStatus,
  schemaVersion: string,
  sourceAgent: string,
  dependencyArtifactKey: string,
  dependencyRevisionKey: string,
): {
  readonly status: OutlineArtifactStatus;
  readonly currentRevision: number;
  readonly revisionNo: number;
  readonly schemaVersion: string;
  readonly sourceAgent: string;
  readonly sourceAgentVersion: string;
  readonly dependencyArtifactId: string;
  readonly dependencyRevisionNo: number;
  readonly decision: OutlineDecision | null;
} {
  const currentRevision = outlineInteger(raw['currentRevision']);
  const revisionNo = outlineInteger(raw['revisionNo']);
  if (revisionNo !== currentRevision) {
    outlineFail();
  }
  if (outlineText(raw['schemaVersion'], 64) !== schemaVersion) {
    outlineFail();
  }
  if (outlineText(raw['sourceAgent'], 64) !== sourceAgent) {
    outlineFail();
  }
  const decision = parseOutlineDecision(raw['decision']);
  if (status === 'approved') {
    if (decision === null || decision.value !== 'approved') {
      outlineFail();
    }
  } else if (status === 'rejected') {
    if (decision === null || decision.value !== 'rejected') {
      outlineFail();
    }
  } else if (decision !== null) {
    outlineFail();
  }
  return {
    status,
    currentRevision,
    revisionNo,
    schemaVersion,
    sourceAgent,
    sourceAgentVersion: outlineText(raw['sourceAgentVersion'], 64),
    dependencyArtifactId: outlineUuid(raw[dependencyArtifactKey]),
    dependencyRevisionNo: outlineInteger(raw[dependencyRevisionKey]),
    decision,
  };
}

/** 严格解析 Master Outline 内容：数量、长度、act ordinal 连续与 characterKey 引用。 */
export function parseMasterOutlineContent(
  value: unknown,
  approvedCharacterKeys: readonly string[],
): MasterOutlineContent {
  const raw = outlineObject(value, [
    'title',
    'logline',
    'themes',
    'centralQuestion',
    'characterArcs',
    'acts',
    'ending',
    'openQuestions',
  ]);
  const approvedKeys = new Set(approvedCharacterKeys);

  const characterArcs = raw['characterArcs'];
  if (
    !Array.isArray(characterArcs) ||
    characterArcs.length < 1 ||
    characterArcs.length > MASTER_OUTLINE_MAX_CHARACTER_ARCS
  ) {
    outlineFail();
  }
  const arcs = characterArcs.map((item) => {
    const arc = outlineObject(item, [
      'characterKey',
      'startingState',
      'desire',
      'turningPoint',
      'endingState',
    ]);
    const characterKey = arc['characterKey'];
    if (
      typeof characterKey !== 'string' ||
      !CHARACTER_KEY_PATTERN.test(characterKey) ||
      !approvedKeys.has(characterKey)
    ) {
      outlineFail();
    }
    return {
      characterKey,
      startingState: outlineText(arc['startingState'], 300),
      desire: outlineText(arc['desire'], 300),
      turningPoint: outlineText(arc['turningPoint'], 300),
      endingState: outlineText(arc['endingState'], 300),
    };
  });
  if (new Set(arcs.map((arc) => arc.characterKey)).size !== arcs.length) {
    outlineFail();
  }

  const acts = raw['acts'];
  if (
    !Array.isArray(acts) ||
    acts.length < MASTER_OUTLINE_MIN_ACTS ||
    acts.length > MASTER_OUTLINE_MAX_ACTS
  ) {
    outlineFail();
  }

  return {
    title: outlineText(raw['title'], 100),
    logline: outlineText(raw['logline'], 300),
    themes: parseOutlineStringArray(raw['themes'], 1, MASTER_OUTLINE_MAX_THEMES, 80),
    centralQuestion: outlineText(raw['centralQuestion'], 300),
    characterArcs: arcs,
    acts: acts.map((item, index) => {
      const act = outlineObject(item, [
        'ordinal',
        'title',
        'purpose',
        'conflict',
        'turningPoint',
        'outcome',
      ]);
      const ordinal = outlineBoundedInteger(act['ordinal'], MASTER_OUTLINE_MAX_ACTS);
      if (ordinal !== index + 1) {
        outlineFail();
      }
      return {
        ordinal,
        title: outlineText(act['title'], 80),
        purpose: outlineText(act['purpose'], 300),
        conflict: outlineText(act['conflict'], 300),
        turningPoint: outlineText(act['turningPoint'], 300),
        outcome: outlineText(act['outcome'], 300),
      };
    }),
    ending: outlineText(raw['ending'], 600),
    openQuestions: parseOutlineStringArray(
      raw['openQuestions'],
      0,
      MASTER_OUTLINE_MAX_OPEN_QUESTIONS,
      300,
    ),
  };
}

/** 严格解析 Volume Outline 内容：1..12 卷、ordinal 连续与 characterKey 引用。 */
export function parseVolumeOutlineContent(
  value: unknown,
  approvedCharacterKeys: readonly string[],
): VolumeOutlineContent {
  const raw = outlineObject(value, ['overview', 'volumes', 'openQuestions']);
  const approvedKeys = new Set(approvedCharacterKeys);
  const volumes = raw['volumes'];
  if (
    !Array.isArray(volumes) ||
    volumes.length < VOLUME_OUTLINE_MIN_VOLUMES ||
    volumes.length > VOLUME_OUTLINE_MAX_VOLUMES
  ) {
    outlineFail();
  }

  return {
    overview: outlineText(raw['overview'], 600),
    volumes: volumes.map((item, index) => {
      const volume = outlineObject(item, [
        'ordinal',
        'title',
        'purpose',
        'coreConflict',
        'escalation',
        'climax',
        'outcome',
        'characterKeys',
      ]);
      const ordinal = outlineBoundedInteger(volume['ordinal'], VOLUME_OUTLINE_MAX_VOLUMES);
      if (ordinal !== index + 1) {
        outlineFail();
      }
      return {
        ordinal,
        title: outlineText(volume['title'], 80),
        purpose: outlineText(volume['purpose'], 300),
        coreConflict: outlineText(volume['coreConflict'], 400),
        escalation: outlineText(volume['escalation'], 400),
        climax: outlineText(volume['climax'], 400),
        outcome: outlineText(volume['outcome'], 400),
        characterKeys: parseOutlineCharacterKeys(
          volume['characterKeys'],
          approvedKeys,
          VOLUME_OUTLINE_MAX_CHARACTER_KEYS,
        ),
      };
    }),
    openQuestions: parseOutlineStringArray(
      raw['openQuestions'],
      0,
      VOLUME_OUTLINE_MAX_OPEN_QUESTIONS,
      300,
    ),
  };
}

/**
 * 严格解析 Chapter Outline 内容。
 *
 * - 卷结构与当前 approved Volume Outline 的 ordinal / 顺序完全一致；
 * - chapterNo 全书连续、title 全书唯一；
 * - scene ordinal 连续、characterKey 命中 approved Characters。
 */
export function parseChapterOutlineContent(
  value: unknown,
  approvedCharacterKeys: readonly string[],
  approvedVolumeOrdinals: readonly number[],
): ChapterOutlineContent {
  const raw = outlineObject(value, ['overview', 'volumes', 'openQuestions']);
  const approvedKeys = new Set(approvedCharacterKeys);
  const volumes = raw['volumes'];
  if (
    !Array.isArray(volumes) ||
    volumes.length < 1 ||
    volumes.length > CHAPTER_OUTLINE_MAX_VOLUMES ||
    volumes.length !== approvedVolumeOrdinals.length
  ) {
    outlineFail();
  }

  let nextChapterNo = 1;
  const titles: string[] = [];
  const parsedVolumes = volumes.map((item, volumeIndex) => {
    const volume = outlineObject(item, ['volumeOrdinal', 'chapters']);
    const volumeOrdinal = outlineBoundedInteger(
      volume['volumeOrdinal'],
      CHAPTER_OUTLINE_MAX_VOLUMES,
    );
    if (volumeOrdinal !== approvedVolumeOrdinals[volumeIndex]) {
      outlineFail();
    }
    const chapters = volume['chapters'];
    if (
      !Array.isArray(chapters) ||
      chapters.length < 1 ||
      chapters.length > CHAPTER_OUTLINE_MAX_CHAPTERS_PER_VOLUME
    ) {
      outlineFail();
    }
    return {
      volumeOrdinal,
      chapters: chapters.map((chapterItem) => {
        const chapter = outlineObject(chapterItem, [
          'chapterNo',
          'title',
          'goal',
          'coreConflict',
          'scenes',
          'outcome',
          'foreshadowing',
          'characterKeys',
        ]);
        const chapterNo = outlineBoundedInteger(
          chapter['chapterNo'],
          CHAPTER_OUTLINE_MAX_CHAPTER_NO,
        );
        if (chapterNo !== nextChapterNo) {
          outlineFail();
        }
        nextChapterNo += 1;
        const title = outlineText(chapter['title'], 80);
        if (titles.includes(title)) {
          outlineFail();
        }
        titles.push(title);
        const scenes = chapter['scenes'];
        if (
          !Array.isArray(scenes) ||
          scenes.length < 1 ||
          scenes.length > CHAPTER_OUTLINE_MAX_SCENES
        ) {
          outlineFail();
        }
        return {
          chapterNo,
          title,
          goal: outlineText(chapter['goal'], 300),
          coreConflict: outlineText(chapter['coreConflict'], 300),
          scenes: scenes.map((sceneItem, sceneIndex) => {
            const scene = outlineObject(sceneItem, ['ordinal', 'goal', 'conflict', 'outcome']);
            const ordinal = outlineBoundedInteger(scene['ordinal'], CHAPTER_OUTLINE_MAX_SCENES);
            if (ordinal !== sceneIndex + 1) {
              outlineFail();
            }
            return {
              ordinal,
              goal: outlineText(scene['goal'], 300),
              conflict: outlineText(scene['conflict'], 300),
              outcome: outlineText(scene['outcome'], 300),
            };
          }),
          outcome: outlineText(chapter['outcome'], 400),
          foreshadowing: parseOutlineStringArray(
            chapter['foreshadowing'],
            0,
            CHAPTER_OUTLINE_MAX_FORESHADOWING,
            300,
          ),
          characterKeys: parseOutlineCharacterKeys(
            chapter['characterKeys'],
            approvedKeys,
            CHAPTER_OUTLINE_MAX_CHARACTER_KEYS,
          ),
        };
      }),
    };
  });

  return {
    overview: outlineText(raw['overview'], 600),
    volumes: parsedVolumes,
    openQuestions: parseOutlineStringArray(
      raw['openQuestions'],
      0,
      CHAPTER_OUTLINE_MAX_OPEN_QUESTIONS,
      300,
    ),
  };
}

/** 严格解析 Master Outline GET DTO（12 字段）。 */
export function parseMasterOutlineArtifact(
  value: unknown,
  approvedCharacterKeys: readonly string[],
): MasterOutlineArtifact {
  const raw = outlineObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'plotArtifactId',
    'plotRevisionNo',
    'decision',
  ]);
  const status = raw['status'];
  if (!isOutlineStatus(status)) {
    outlineFail();
  }
  const envelope = parseOutlineDecisionEnvelope(
    raw,
    status,
    MASTER_OUTLINE_SCHEMA_VERSION,
    MASTER_OUTLINE_SOURCE_AGENT,
    'plotArtifactId',
    'plotRevisionNo',
  );
  return {
    artifactId: outlineUuid(raw['artifactId']),
    runId: outlineUuid(raw['runId']),
    status: envelope.status,
    currentRevision: envelope.currentRevision,
    revisionNo: envelope.revisionNo,
    schemaVersion: envelope.schemaVersion,
    content: parseMasterOutlineContent(raw['content'], approvedCharacterKeys),
    sourceAgent: envelope.sourceAgent,
    sourceAgentVersion: envelope.sourceAgentVersion,
    plotArtifactId: envelope.dependencyArtifactId,
    plotRevisionNo: envelope.dependencyRevisionNo,
    decision: envelope.decision,
  };
}

/** 严格解析 Volume Outline GET DTO（12 字段）。 */
export function parseVolumeOutlineArtifact(
  value: unknown,
  approvedCharacterKeys: readonly string[],
): VolumeOutlineArtifact {
  const raw = outlineObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'masterOutlineArtifactId',
    'masterOutlineRevisionNo',
    'decision',
  ]);
  const status = raw['status'];
  if (!isOutlineStatus(status)) {
    outlineFail();
  }
  const envelope = parseOutlineDecisionEnvelope(
    raw,
    status,
    VOLUME_OUTLINE_SCHEMA_VERSION,
    VOLUME_OUTLINE_SOURCE_AGENT,
    'masterOutlineArtifactId',
    'masterOutlineRevisionNo',
  );
  return {
    artifactId: outlineUuid(raw['artifactId']),
    runId: outlineUuid(raw['runId']),
    status: envelope.status,
    currentRevision: envelope.currentRevision,
    revisionNo: envelope.revisionNo,
    schemaVersion: envelope.schemaVersion,
    content: parseVolumeOutlineContent(raw['content'], approvedCharacterKeys),
    sourceAgent: envelope.sourceAgent,
    sourceAgentVersion: envelope.sourceAgentVersion,
    masterOutlineArtifactId: envelope.dependencyArtifactId,
    masterOutlineRevisionNo: envelope.dependencyRevisionNo,
    decision: envelope.decision,
  };
}

/** 严格解析 Chapter Outline GET DTO（12 字段）。 */
export function parseChapterOutlineArtifact(
  value: unknown,
  approvedCharacterKeys: readonly string[],
  approvedVolumeOrdinals: readonly number[],
): ChapterOutlineArtifact {
  const raw = outlineObject(value, [
    'artifactId',
    'runId',
    'status',
    'currentRevision',
    'revisionNo',
    'schemaVersion',
    'content',
    'sourceAgent',
    'sourceAgentVersion',
    'volumeOutlineArtifactId',
    'volumeOutlineRevisionNo',
    'decision',
  ]);
  const status = raw['status'];
  if (!isOutlineStatus(status)) {
    outlineFail();
  }
  const envelope = parseOutlineDecisionEnvelope(
    raw,
    status,
    CHAPTER_OUTLINE_SCHEMA_VERSION,
    CHAPTER_OUTLINE_SOURCE_AGENT,
    'volumeOutlineArtifactId',
    'volumeOutlineRevisionNo',
  );
  return {
    artifactId: outlineUuid(raw['artifactId']),
    runId: outlineUuid(raw['runId']),
    status: envelope.status,
    currentRevision: envelope.currentRevision,
    revisionNo: envelope.revisionNo,
    schemaVersion: envelope.schemaVersion,
    content: parseChapterOutlineContent(
      raw['content'],
      approvedCharacterKeys,
      approvedVolumeOrdinals,
    ),
    sourceAgent: envelope.sourceAgent,
    sourceAgentVersion: envelope.sourceAgentVersion,
    volumeOutlineArtifactId: envelope.dependencyArtifactId,
    volumeOutlineRevisionNo: envelope.dependencyRevisionNo,
    decision: envelope.decision,
  };
}

/** 严格解析通用 decision 成功响应。 */
export function parseOutlineDecisionResult(value: unknown): OutlineDecisionResult {
  return parseOutlineDecisionResultImpl(value);
}

function parseOutlineDecisionResultImpl(value: unknown): OutlineDecisionResult {
  const raw = outlineObject(value, [
    'artifactId',
    'runId',
    'revisionNo',
    'decision',
    'status',
    'decidedAt',
    'runVersion',
    'deduplicated',
  ]);
  const decision = raw['decision'];
  if (!isOutlineDecisionValue(decision)) {
    outlineFail();
  }
  const status = raw['status'];
  if (!isOutlineStatus(status) || status !== decision) {
    outlineFail();
  }
  if (typeof raw['deduplicated'] !== 'boolean') {
    outlineFail();
  }
  return {
    artifactId: outlineUuid(raw['artifactId']),
    runId: outlineUuid(raw['runId']),
    revisionNo: outlineInteger(raw['revisionNo']),
    decision,
    status,
    decidedAt: outlineTimestamp(raw['decidedAt']),
    runVersion: outlineInteger(raw['runVersion']),
    deduplicated: raw['deduplicated'],
  };
}

/** 读取当前作者的 Master Outline 候选（404 保留 `NOVEL_ARTIFACT_NOT_FOUND`）。 */
export async function fetchMasterOutlineArtifact(
  runId: string,
  input: { readonly approvedCharacterKeys: readonly string[]; readonly signal?: AbortSignal },
): Promise<MasterOutlineArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/master-outline`,
    input.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: input.signal },
  );
  try {
    return parseMasterOutlineArtifact(body, input.approvedCharacterKeys);
  } catch (error) {
    if (error instanceof OutlinePayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 读取当前作者的 Volume Outline 候选。 */
export async function fetchVolumeOutlineArtifact(
  runId: string,
  input: { readonly approvedCharacterKeys: readonly string[]; readonly signal?: AbortSignal },
): Promise<VolumeOutlineArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/volume-outline`,
    input.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: input.signal },
  );
  try {
    return parseVolumeOutlineArtifact(body, input.approvedCharacterKeys);
  } catch (error) {
    if (error instanceof OutlinePayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 读取当前作者的 Chapter Outline 候选。 */
export async function fetchChapterOutlineArtifact(
  runId: string,
  input: {
    readonly approvedCharacterKeys: readonly string[];
    readonly approvedVolumeOrdinals: readonly number[];
    readonly signal?: AbortSignal;
  },
): Promise<ChapterOutlineArtifact> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/chapter-outline`,
    input.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: input.signal },
  );
  try {
    return parseChapterOutlineArtifact(
      body,
      input.approvedCharacterKeys,
      input.approvedVolumeOrdinals,
    );
  } catch (error) {
    if (error instanceof OutlinePayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

async function decideOutlineArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: OutlineDecisionValue;
  },
  signal: AbortSignal | undefined,
): Promise<OutlineDecisionResult> {
  const { body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(
      artifactId,
    )}/decision`,
    {
      method: 'POST',
      body: {
        expectedVersion: input.expectedVersion,
        revisionNo: input.revisionNo,
        decision: input.decision,
      },
      ...(signal === undefined ? {} : { signal }),
    },
  );
  try {
    return parseOutlineDecisionResult(body);
  } catch (error) {
    if (error instanceof OutlinePayloadError) {
      throw new ApiError('INTERNAL_ERROR', 500);
    }
    throw error;
  }
}

/** 批准 / 退回 Master Outline（请求体只有三个字段，不发送 `artifactType`）。 */
export function decideMasterOutlineArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: OutlineDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<OutlineDecisionResult> {
  return decideOutlineArtifact(runId, artifactId, input, options.signal);
}

/** 批准 / 退回 Volume Outline。 */
export function decideVolumeOutlineArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: OutlineDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<OutlineDecisionResult> {
  return decideOutlineArtifact(runId, artifactId, input, options.signal);
}

/** 批准 / 退回 Chapter Outline。 */
export function decideChapterOutlineArtifact(
  runId: string,
  artifactId: string,
  input: {
    readonly expectedVersion: number;
    readonly revisionNo: number;
    readonly decision: OutlineDecisionValue;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<OutlineDecisionResult> {
  return decideOutlineArtifact(runId, artifactId, input, options.signal);
}

/* -------------------------------------------- Story Bible 客户端（C1-B-D-C-D） */

/** 版本引用的来源候选。 */
export interface StoryBibleSourceRef {
  readonly artifactId: string;
  readonly revisionNo: number;
}

/** 七类来源必须恰好齐全，顺序固定。 */
export interface StoryBibleSources {
  readonly concept: StoryBibleSourceRef;
  readonly world: StoryBibleSourceRef;
  readonly characters: StoryBibleSourceRef;
  readonly plot: StoryBibleSourceRef;
  readonly master_outline: StoryBibleSourceRef;
  readonly volume_outline: StoryBibleSourceRef;
  readonly chapter_outline: StoryBibleSourceRef;
}

export interface StoryBibleVersion {
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly sources: StoryBibleSources;
  readonly createdAt: string;
}

export interface StoryBibleManifest {
  readonly storyBibleId: string;
  readonly authorId: string;
  readonly workId: string;
  readonly bindingId: string;
  readonly currentVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: StoryBibleVersion;
}

/** 服务端 16 类节点白名单，前端不得从响应扩宽。 */
const STORY_BIBLE_NODE_TYPES = [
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
  'question',
] as const;

export type StoryBibleNodeType = (typeof STORY_BIBLE_NODE_TYPES)[number];

export interface StoryBibleNode {
  readonly nodeId: string;
  readonly nodeType: StoryBibleNodeType;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
}

export interface StoryBibleNodes {
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly nodes: readonly StoryBibleNode[];
}

/** 作者提交的单个节点：只允许七个字段。 */
export interface StoryBibleRevisionNodeInput {
  readonly nodeType: StoryBibleNodeType;
  readonly nodeKey: string;
  readonly parentKey: string | null;
  readonly ordinal: number;
  readonly title: string;
  readonly body: string;
  readonly metadata: Record<string, unknown>;
}

export interface StoryBibleRevisionRequest {
  readonly expectedCurrentVersion: number;
  readonly nodes: readonly StoryBibleRevisionNodeInput[];
}

export interface StoryBibleRevisionResult {
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly sourceDigest: string;
  readonly nodeCount: number;
  readonly deduplicated: boolean;
}

const STORY_BIBLE_SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

const STORY_BIBLE_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/** 与服务端 `createStoryBibleRevision` 的边界一致。 */
const STORY_BIBLE_LIMITS = {
  nodes: 1_000,
  nodeKey: 120,
  title: 200,
  body: 20_000,
  ordinal: 1_000_000,
  nodeCount: 1_000,
} as const;

class StoryBiblePayloadError extends Error {
  constructor() {
    super('故事圣经响应不合法');
    this.name = 'StoryBiblePayloadError';
  }
}

function storyBibleFail(): never {
  throw new StoryBiblePayloadError();
}

function storyBibleObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    storyBibleFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      storyBibleFail();
    }
  }
  return raw;
}

function storyBibleUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    storyBibleFail();
  }
  return value;
}

function storyBibleText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') {
    storyBibleFail();
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > maxLength) {
    storyBibleFail();
  }
  return value;
}

function storyBibleInteger(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    storyBibleFail();
  }
  return value;
}

function storyBibleTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || Number.isNaN(Date.parse(value))) {
    storyBibleFail();
  }
  return value;
}

function storyBibleDigest(value: unknown): string {
  if (typeof value !== 'string' || !STORY_BIBLE_DIGEST_PATTERN.test(value)) {
    storyBibleFail();
  }
  return value;
}

function storyBibleNodeType(value: unknown): StoryBibleNodeType {
  if (typeof value !== 'string' || !(STORY_BIBLE_NODE_TYPES as readonly string[]).includes(value)) {
    storyBibleFail();
  }
  return value as StoryBibleNodeType;
}

function storyBibleMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    storyBibleFail();
  }
  return value as Record<string, unknown>;
}

function storyBibleParentKey(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  return storyBibleText(value, STORY_BIBLE_LIMITS.nodeKey).trim();
}

/** 严格解析一条来源引用。 */
export function parseStoryBibleSourceRef(value: unknown): StoryBibleSourceRef {
  const raw = storyBibleObject(value, ['artifactId', 'revisionNo']);
  return {
    artifactId: storyBibleUuid(raw['artifactId']),
    revisionNo: storyBibleInteger(raw['revisionNo'], 1, Number.MAX_SAFE_INTEGER),
  };
}

function parseStoryBibleSources(value: unknown): StoryBibleSources {
  const raw = storyBibleObject(value, STORY_BIBLE_SOURCE_KEYS);
  return {
    concept: parseStoryBibleSourceRef(raw['concept']),
    world: parseStoryBibleSourceRef(raw['world']),
    characters: parseStoryBibleSourceRef(raw['characters']),
    plot: parseStoryBibleSourceRef(raw['plot']),
    master_outline: parseStoryBibleSourceRef(raw['master_outline']),
    volume_outline: parseStoryBibleSourceRef(raw['volume_outline']),
    chapter_outline: parseStoryBibleSourceRef(raw['chapter_outline']),
  };
}

/** 严格解析版本 manifest。 */
export function parseStoryBibleVersion(value: unknown): StoryBibleVersion {
  const raw = storyBibleObject(value, [
    'storyBibleId',
    'versionNo',
    'sourceDigest',
    'sources',
    'createdAt',
  ]);
  return {
    storyBibleId: storyBibleUuid(raw['storyBibleId']),
    versionNo: storyBibleInteger(raw['versionNo'], 1, Number.MAX_SAFE_INTEGER),
    sourceDigest: storyBibleDigest(raw['sourceDigest']),
    sources: parseStoryBibleSources(raw['sources']),
    createdAt: storyBibleTimestamp(raw['createdAt']),
  };
}

/** 严格解析当前 manifest，并校验 version 与 header 一致。 */
export function parseStoryBibleManifest(value: unknown): StoryBibleManifest {
  const raw = storyBibleObject(value, [
    'storyBibleId',
    'authorId',
    'workId',
    'bindingId',
    'currentVersion',
    'createdAt',
    'updatedAt',
    'version',
  ]);
  const storyBibleId = storyBibleUuid(raw['storyBibleId']);
  const currentVersion = storyBibleInteger(raw['currentVersion'], 1, Number.MAX_SAFE_INTEGER);
  const version = parseStoryBibleVersion(raw['version']);
  if (version.storyBibleId !== storyBibleId || version.versionNo !== currentVersion) {
    storyBibleFail();
  }
  return {
    storyBibleId,
    authorId: storyBibleUuid(raw['authorId']),
    workId: storyBibleUuid(raw['workId']),
    bindingId: storyBibleUuid(raw['bindingId']),
    currentVersion,
    createdAt: storyBibleTimestamp(raw['createdAt']),
    updatedAt: storyBibleTimestamp(raw['updatedAt']),
    version,
  };
}

/** 严格解析版本列表：versionNo 必须严格降序且无重复。 */
export function parseStoryBibleVersions(value: unknown): readonly StoryBibleVersion[] {
  const raw = storyBibleObject(value, ['versions']);
  const list = raw['versions'];
  if (!Array.isArray(list) || list.length < 1) {
    storyBibleFail();
  }
  const versions = list.map((item) => parseStoryBibleVersion(item));
  for (let index = 1; index < versions.length; index += 1) {
    const current = versions[index];
    const previous = versions[index - 1];
    if (
      current === undefined ||
      previous === undefined ||
      current.versionNo >= previous.versionNo
    ) {
      storyBibleFail();
    }
  }
  return versions;
}

/** 严格解析单个节点（9 个字段）。 */
export function parseStoryBibleNode(value: unknown): StoryBibleNode {
  const raw = storyBibleObject(value, [
    'nodeId',
    'nodeType',
    'nodeKey',
    'parentKey',
    'ordinal',
    'title',
    'body',
    'metadata',
    'createdAt',
  ]);
  return {
    nodeId: storyBibleUuid(raw['nodeId']),
    nodeType: storyBibleNodeType(raw['nodeType']),
    nodeKey: storyBibleText(raw['nodeKey'], STORY_BIBLE_LIMITS.nodeKey).trim(),
    parentKey: storyBibleParentKey(raw['parentKey']),
    ordinal: storyBibleInteger(raw['ordinal'], 0, STORY_BIBLE_LIMITS.ordinal),
    title: storyBibleText(raw['title'], STORY_BIBLE_LIMITS.title),
    body: storyBibleText(raw['body'], STORY_BIBLE_LIMITS.body),
    metadata: storyBibleMetadata(raw['metadata']),
    createdAt: storyBibleTimestamp(raw['createdAt']),
  };
}

/** 严格解析节点集合：nodeKey 唯一、parent 命中同一集合、禁止自指与环。 */
export function parseStoryBibleNodes(value: unknown): StoryBibleNodes {
  const raw = storyBibleObject(value, ['storyBibleId', 'versionNo', 'sourceDigest', 'nodes']);
  const list = raw['nodes'];
  if (!Array.isArray(list) || list.length < 1 || list.length > STORY_BIBLE_LIMITS.nodes) {
    storyBibleFail();
  }
  const nodes = list.map((item) => parseStoryBibleNode(item));

  const byKey = new Map<string, StoryBibleNode>();
  for (const node of nodes) {
    if (byKey.has(node.nodeKey)) {
      storyBibleFail();
    }
    byKey.set(node.nodeKey, node);
  }
  for (const node of nodes) {
    if (node.parentKey === null) {
      continue;
    }
    if (node.parentKey === node.nodeKey || !byKey.has(node.parentKey)) {
      storyBibleFail();
    }
  }
  for (const node of nodes) {
    const seen = new Set<string>([node.nodeKey]);
    let cursor = node.parentKey;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        storyBibleFail();
      }
      seen.add(cursor);
      cursor = byKey.get(cursor)?.parentKey ?? null;
    }
  }

  return {
    storyBibleId: storyBibleUuid(raw['storyBibleId']),
    versionNo: storyBibleInteger(raw['versionNo'], 1, Number.MAX_SAFE_INTEGER),
    sourceDigest: storyBibleDigest(raw['sourceDigest']),
    nodes,
  };
}

/** 严格解析 revision 成功响应（5 个字段）。 */
export function parseStoryBibleRevisionResult(value: unknown): StoryBibleRevisionResult {
  const raw = storyBibleObject(value, [
    'storyBibleId',
    'versionNo',
    'sourceDigest',
    'nodeCount',
    'deduplicated',
  ]);
  if (typeof raw['deduplicated'] !== 'boolean') {
    storyBibleFail();
  }
  return {
    storyBibleId: storyBibleUuid(raw['storyBibleId']),
    versionNo: storyBibleInteger(raw['versionNo'], 1, Number.MAX_SAFE_INTEGER),
    sourceDigest: storyBibleDigest(raw['sourceDigest']),
    nodeCount: storyBibleInteger(raw['nodeCount'], 1, STORY_BIBLE_LIMITS.nodeCount),
    deduplicated: raw['deduplicated'],
  };
}

/** 本地参数错误：不发请求，直接按稳定错误码拒绝。 */
function storyBibleValidationFailed(): never {
  throw new ApiError('VALIDATION_FAILED', 400);
}

function assertStoryBibleWorkId(workId: string): void {
  if (typeof workId !== 'string' || !UUID_PATTERN.test(workId)) {
    storyBibleValidationFailed();
  }
}

function assertStoryBibleVersionNo(versionNo: number): void {
  if (typeof versionNo !== 'number' || !Number.isSafeInteger(versionNo) || versionNo < 1) {
    storyBibleValidationFailed();
  }
}

/** 与服务端 `canonicalText` 一致：CRLF / CR → LF，再 trim。 */
function canonicalStoryBibleText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

/**
 * 校验并规范化 revision 请求：顶层只允许两个字段，
 * 每个 node 只保留 7 个字段；任何非法结构都在发请求前拒绝。
 */
function normalizeStoryBibleRevisionRequest(request: StoryBibleRevisionRequest): {
  readonly expectedCurrentVersion: number;
  readonly nodes: readonly StoryBibleRevisionNodeInput[];
} {
  const raw = storyBibleObjectStrictForRequest(request, ['expectedCurrentVersion', 'nodes']);
  const expectedCurrentVersion = raw['expectedCurrentVersion'];
  if (
    typeof expectedCurrentVersion !== 'number' ||
    !Number.isSafeInteger(expectedCurrentVersion) ||
    expectedCurrentVersion < 1
  ) {
    storyBibleValidationFailed();
  }
  const list = raw['nodes'];
  if (!Array.isArray(list) || list.length < 1 || list.length > STORY_BIBLE_LIMITS.nodes) {
    storyBibleValidationFailed();
  }

  const nodes = list.map((item): StoryBibleRevisionNodeInput => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      storyBibleValidationFailed();
    }
    const record = item as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (
        !['nodeType', 'nodeKey', 'parentKey', 'ordinal', 'title', 'body', 'metadata'].includes(key)
      ) {
        storyBibleValidationFailed();
      }
    }
    const nodeType = record['nodeType'];
    if (
      typeof nodeType !== 'string' ||
      !(STORY_BIBLE_NODE_TYPES as readonly string[]).includes(nodeType)
    ) {
      storyBibleValidationFailed();
    }
    const nodeKeyRaw = record['nodeKey'];
    if (typeof nodeKeyRaw !== 'string') {
      storyBibleValidationFailed();
    }
    const nodeKey = nodeKeyRaw.trim();
    if (nodeKey.length < 1 || nodeKey.length > STORY_BIBLE_LIMITS.nodeKey) {
      storyBibleValidationFailed();
    }
    const parentKeyRaw = record['parentKey'];
    if (parentKeyRaw !== null && typeof parentKeyRaw !== 'string') {
      storyBibleValidationFailed();
    }
    const parentKey = parentKeyRaw === null ? null : parentKeyRaw.trim();
    if (
      parentKey !== null &&
      (parentKey.length < 1 || parentKey.length > STORY_BIBLE_LIMITS.nodeKey)
    ) {
      storyBibleValidationFailed();
    }
    const ordinal = record['ordinal'];
    if (
      typeof ordinal !== 'number' ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 0 ||
      ordinal > STORY_BIBLE_LIMITS.ordinal
    ) {
      storyBibleValidationFailed();
    }
    const titleRaw = record['title'];
    if (typeof titleRaw !== 'string') {
      storyBibleValidationFailed();
    }
    const title = canonicalStoryBibleText(titleRaw);
    if (title.length < 1 || title.length > STORY_BIBLE_LIMITS.title) {
      storyBibleValidationFailed();
    }
    const bodyRaw = record['body'];
    if (typeof bodyRaw !== 'string') {
      storyBibleValidationFailed();
    }
    const body = canonicalStoryBibleText(bodyRaw);
    if (body.length < 1 || body.length > STORY_BIBLE_LIMITS.body) {
      storyBibleValidationFailed();
    }
    const metadata = record['metadata'];
    if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
      storyBibleValidationFailed();
    }
    return {
      nodeType: nodeType as StoryBibleNodeType,
      nodeKey,
      parentKey,
      ordinal,
      title,
      body,
      metadata: metadata as Record<string, unknown>,
    };
  });

  const byKey = new Map<string, StoryBibleRevisionNodeInput>();
  for (const node of nodes) {
    if (byKey.has(node.nodeKey)) {
      storyBibleValidationFailed();
    }
    byKey.set(node.nodeKey, node);
  }
  for (const node of nodes) {
    if (node.parentKey === null) {
      continue;
    }
    if (node.parentKey === node.nodeKey || !byKey.has(node.parentKey)) {
      storyBibleValidationFailed();
    }
  }
  for (const node of nodes) {
    const seen = new Set<string>([node.nodeKey]);
    let cursor = node.parentKey;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        storyBibleValidationFailed();
      }
      seen.add(cursor);
      cursor = byKey.get(cursor)?.parentKey ?? null;
    }
  }

  return { expectedCurrentVersion, nodes };
}

/** 请求对象也拒绝未知字段，避免把 authorId / sources 等带进请求体。 */
function storyBibleObjectStrictForRequest(
  value: unknown,
  allowedKeys: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    storyBibleValidationFailed();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      storyBibleValidationFailed();
    }
  }
  return raw;
}

/** 只发送契约允许的 7 个 node 字段，不复制调用方对象上的其它属性。 */
function serializeStoryBibleRevisionNode(node: StoryBibleRevisionNodeInput) {
  return {
    nodeType: node.nodeType,
    nodeKey: node.nodeKey,
    parentKey: node.parentKey,
    ordinal: node.ordinal,
    title: node.title,
    body: node.body,
    metadata: node.metadata,
  };
}

function parseStoryBibleResponse<T>(
  parser: (value: unknown) => T,
  body: unknown,
  status: number,
): T {
  try {
    return parser(body);
  } catch (error) {
    if (error instanceof StoryBiblePayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }
}

/** 读取当前 Story Bible manifest（404 保留 `NOVEL_STORY_BIBLE_NOT_FOUND`）。 */
export async function fetchStoryBible(
  workId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<StoryBibleManifest> {
  assertStoryBibleWorkId(workId);
  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/story-bible`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  return parseStoryBibleResponse(parseStoryBibleManifest, body, status);
}

/** 读取版本 manifest 列表（严格降序）。 */
export async function fetchStoryBibleVersions(
  workId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<readonly StoryBibleVersion[]> {
  assertStoryBibleWorkId(workId);
  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/story-bible/versions`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  return parseStoryBibleResponse(parseStoryBibleVersions, body, status);
}

/** 读取指定版本 manifest。 */
export async function fetchStoryBibleVersion(
  workId: string,
  versionNo: number,
  options: { readonly signal?: AbortSignal } = {},
): Promise<StoryBibleVersion> {
  assertStoryBibleWorkId(workId);
  assertStoryBibleVersionNo(versionNo);
  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/story-bible/versions/${versionNo}`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  return parseStoryBibleResponse(parseStoryBibleVersion, body, status);
}

/** 读取当前 / 指定版本的完整节点集。 */
export async function fetchStoryBibleNodes(
  workId: string,
  versionNo?: number,
  options: { readonly signal?: AbortSignal } = {},
): Promise<StoryBibleNodes> {
  assertStoryBibleWorkId(workId);
  if (versionNo !== undefined) {
    assertStoryBibleVersionNo(versionNo);
  }
  const suffix = versionNo === undefined ? '' : `?versionNo=${versionNo}`;
  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/story-bible/nodes${suffix}`,
    options.signal === undefined ? { method: 'GET' } : { method: 'GET', signal: options.signal },
  );
  return parseStoryBibleResponse(parseStoryBibleNodes, body, status);
}

/**
 * 提交完整节点集生成新版本。
 *
 * 请求体只有 `expectedCurrentVersion` 与 7 字段节点；归属、storyBibleId、
 * sources 与版本号全部由会话和数据库推导。只接受 200 / 201。
 */
export async function saveStoryBibleRevision(
  workId: string,
  request: StoryBibleRevisionRequest,
  options: { readonly signal?: AbortSignal } = {},
): Promise<StoryBibleRevisionResult> {
  assertStoryBibleWorkId(workId);
  const normalized = normalizeStoryBibleRevisionRequest(request);

  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/story-bible/revisions`,
    {
      method: 'POST',
      body: {
        expectedCurrentVersion: normalized.expectedCurrentVersion,
        nodes: normalized.nodes.map(serializeStoryBibleRevisionNode),
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  if (status !== 200 && status !== 201) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  return parseStoryBibleResponse(parseStoryBibleRevisionResult, body, status);
}

/** 绑定初始化成功结果：本接口只初始化 v1，恰好 6 个字段。 */
export interface NovelRunWorkInitializationResult {
  readonly bindingId: string;
  readonly bindingDeduplicated: boolean;
  readonly storyBibleId: string;
  readonly versionNo: number;
  readonly versionDeduplicated: boolean;
  readonly nodeCount: number;
}

/** 绑定初始化响应字段白名单（顺序与契约一致）。 */
const NOVEL_RUN_WORK_RESULT_KEYS = [
  'bindingId',
  'bindingDeduplicated',
  'storyBibleId',
  'versionNo',
  'versionDeduplicated',
  'nodeCount',
] as const;

class NovelRunWorkPayloadError extends Error {
  constructor() {
    super('绑定初始化响应不合法');
    this.name = 'NovelRunWorkPayloadError';
  }
}

function novelRunWorkFail(): never {
  throw new NovelRunWorkPayloadError();
}

function novelRunWorkObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    novelRunWorkFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!(NOVEL_RUN_WORK_RESULT_KEYS as readonly string[]).includes(key)) {
      novelRunWorkFail();
    }
  }
  return raw;
}

function novelRunWorkUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    novelRunWorkFail();
  }
  return value;
}

function novelRunWorkBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    novelRunWorkFail();
  }
  return value;
}

function novelRunWorkInteger(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    novelRunWorkFail();
  }
  return value;
}

/**
 * 严格解析绑定初始化成功响应（C1-B-D-D-C）。
 *
 * - 只接受恰好 6 个字段，未知 / 缺失 / 数组 / null / 非 object 一律拒绝；
 * - `versionNo` 必须是整数 1（本接口不产生 v2+）；
 * - `nodeCount` 必须是正整数；
 * - 只返回 6 字段白名单，不扩散调用方无关属性。
 */
export function parseNovelRunWorkInitializationResult(
  value: unknown,
): NovelRunWorkInitializationResult {
  const raw = novelRunWorkObject(value);
  const versionNo = novelRunWorkInteger(raw['versionNo'], 1);
  if (versionNo !== 1) {
    novelRunWorkFail();
  }
  return {
    bindingId: novelRunWorkUuid(raw['bindingId']),
    bindingDeduplicated: novelRunWorkBoolean(raw['bindingDeduplicated']),
    storyBibleId: novelRunWorkUuid(raw['storyBibleId']),
    versionNo,
    versionDeduplicated: novelRunWorkBoolean(raw['versionDeduplicated']),
    nodeCount: novelRunWorkInteger(raw['nodeCount'], 1),
  };
}

/** 本地参数错误：UUID 形态不合法时不发请求，直接按稳定错误码拒绝。 */
function assertNovelRunWorkUuid(value: unknown): void {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ApiError('VALIDATION_FAILED', 400);
  }
}

/**
 * 绑定规划 run 到 Work 并初始化 Story Bible v1（C1-B-D-D-C）。
 *
 * 请求体只有 `workId`；作者身份由同源会话提供，runId 走路径。
 * 首次建档 201，binding 或投影幂等复用 200；只接受 200 / 201。
 */
export async function initializeNovelRunWork(
  runId: string,
  workId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<NovelRunWorkInitializationResult> {
  assertNovelRunWorkUuid(runId);
  assertNovelRunWorkUuid(workId);

  const { status, body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/bind-work`,
    {
      method: 'POST',
      body: { workId },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  if (status !== 200 && status !== 201) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  try {
    return parseNovelRunWorkInitializationResult(body);
  } catch (error) {
    if (error instanceof NovelRunWorkPayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }
}

/** 绑定状态只读结果（恰好 6 字段）。 */
export interface NovelRunWorkBinding {
  readonly bindingId: string;
  readonly runId: string;
  readonly workId: string;
  readonly chapterOutlineArtifactId: string;
  readonly chapterOutlineRevisionNo: number;
  readonly boundAt: string;
}

/** 绑定状态响应字段白名单（顺序与契约一致）。 */
const NOVEL_RUN_WORK_BINDING_KEYS = [
  'bindingId',
  'runId',
  'workId',
  'chapterOutlineArtifactId',
  'chapterOutlineRevisionNo',
  'boundAt',
] as const;

class NovelRunWorkBindingPayloadError extends Error {
  constructor() {
    super('绑定状态响应不合法');
    this.name = 'NovelRunWorkBindingPayloadError';
  }
}

function novelRunWorkBindingFail(): never {
  throw new NovelRunWorkBindingPayloadError();
}

function novelRunWorkBindingObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    novelRunWorkBindingFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!(NOVEL_RUN_WORK_BINDING_KEYS as readonly string[]).includes(key)) {
      novelRunWorkBindingFail();
    }
  }
  return raw;
}

function novelRunWorkBindingUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    novelRunWorkBindingFail();
  }
  return value;
}

function novelRunWorkBindingRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    novelRunWorkBindingFail();
  }
  return value;
}

function novelRunWorkBindingTimestamp(value: unknown): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    novelRunWorkBindingFail();
  }
  return value;
}

/**
 * 严格解析绑定状态成功响应（C1-B-D-D-D-B）。
 *
 * - 只接受恰好 6 个字段，未知 / 缺失 / 数组 / null / 非 object 一律拒绝；
 * - 四个 id 必须是 UUID，revision 正整数，`boundAt` 必须可解析；
 * - 只返回白名单字段，不扩散调用方无关属性。
 */
export function parseNovelRunWorkBinding(value: unknown): NovelRunWorkBinding {
  const raw = novelRunWorkBindingObject(value);
  return {
    bindingId: novelRunWorkBindingUuid(raw['bindingId']),
    runId: novelRunWorkBindingUuid(raw['runId']),
    workId: novelRunWorkBindingUuid(raw['workId']),
    chapterOutlineArtifactId: novelRunWorkBindingUuid(raw['chapterOutlineArtifactId']),
    chapterOutlineRevisionNo: novelRunWorkBindingRevision(raw['chapterOutlineRevisionNo']),
    boundAt: novelRunWorkBindingTimestamp(raw['boundAt']),
  };
}

/**
 * 读取当前作者在某规划 run 上的绑定状态（C1-B-D-D-D-B）。
 *
 * runId 只走路径，身份由同源会话提供；不发 query / body，可选 signal。
 * 成功只接受 200；404 binding not found 与 401 / 403 稳定码原样上抛。
 */
export async function fetchNovelRunWorkBinding(
  runId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<NovelRunWorkBinding> {
  if (typeof runId !== 'string' || !UUID_PATTERN.test(runId)) {
    throw new ApiError('VALIDATION_FAILED', 400);
  }

  const { status, body } = await apiRequest(
    `/api/novel-runs/${encodeURIComponent(runId)}/binding`,
    options.signal === undefined ? {} : { signal: options.signal },
  );
  if (status !== 200) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  try {
    return parseNovelRunWorkBinding(body);
  } catch (error) {
    if (error instanceof NovelRunWorkBindingPayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Continuity review 只读（C1-D-D-D-J）                                          */
/* -------------------------------------------------------------------------- */

/**
 * 读取候选最近的 Continuity review 任务、run 与 issues（只读，不触发审阅）。
 *
 * - 候选不存在 / 跨作品 / 跨章节 / 跨作者 / 从未入队 → 404
 *   `CONTINUITY_REVIEW_NOT_FOUND`；未登录 401、管理员 403 沿用既有稳定码；
 * - 任务已入队但 run 尚未创建 → `run === null`（可轮询）；
 * - 三个路径 id 先在本地做 UUID 校验，非法值直接 400 `VALIDATION_FAILED`
 *   且不发请求；
 * - 成功只接受 HTTP 200，响应形状不符或结论不自洽时收敛 `INTERNAL_ERROR`，
 *   不把半截 review 交给调用方；
 * - 不返回正文、prompt、digest、snapshot、requestId、租约、attemptToken、
 *   provider / model。
 *
 * `options.signal` 可选：离开页面 / 切换候选时中止在途请求；不传时行为与
 * 既有只读 fetch 一致。
 */
export async function fetchContinuityReview(
  workId: string,
  chapterId: string,
  candidateId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ContinuityReviewView> {
  for (const id of [workId, chapterId, candidateId]) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError('VALIDATION_FAILED', 400);
    }
  }

  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/candidates/${encodeURIComponent(candidateId)}/continuity-review`,
    options.signal === undefined ? {} : { signal: options.signal },
  );
  if (status !== 200) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  try {
    return parseContinuityReview(body);
  } catch (error) {
    if (error instanceof ContinuityReviewPayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Continuity review 显式入队（C1-D-D-D-N）                                      */
/* -------------------------------------------------------------------------- */

/** 显式创建的 continuity.review 任务（恰好 2 字段，不含 provider / model）。 */
export interface ContinuityReviewEnqueueResult {
  readonly taskId: string;
  readonly created: boolean;
}

/** 成功响应字段白名单（顺序与契约一致）。 */
const CONTINUITY_REVIEW_ENQUEUE_KEYS = ['taskId', 'created'] as const;

class ContinuityReviewEnqueuePayloadError extends Error {
  constructor() {
    super('Continuity review 入队响应不合法');
    this.name = 'ContinuityReviewEnqueuePayloadError';
  }
}

function continuityReviewEnqueueFail(): never {
  throw new ContinuityReviewEnqueuePayloadError();
}

function continuityReviewEnqueueObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    continuityReviewEnqueueFail();
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!(CONTINUITY_REVIEW_ENQUEUE_KEYS as readonly string[]).includes(key)) {
      continuityReviewEnqueueFail();
    }
  }
  return raw;
}

/**
 * 严格解析入队成功响应（C1-D-D-D-N）。
 *
 * - 只接受恰好 `taskId` / `created` 两个字段，未知 / 缺失 / 数组 / null 一律拒绝；
 * - `taskId` 必须是 UUID，`created` 必须是 boolean；
 * - HTTP 状态与 `created` 的一致性由调用方校验，这里只做形状校验。
 */
export function parseContinuityReviewEnqueueResult(value: unknown): ContinuityReviewEnqueueResult {
  const raw = continuityReviewEnqueueObject(value);
  const taskId = raw['taskId'];
  if (typeof taskId !== 'string' || !UUID_PATTERN.test(taskId)) {
    continuityReviewEnqueueFail();
  }
  const created = raw['created'];
  if (typeof created !== 'boolean') {
    continuityReviewEnqueueFail();
  }
  return { taskId, created };
}

/**
 * 作者显式请求一次 Continuity review（C1-D-D-D-N）。
 *
 * - 四个参数先在本地做 UUID 校验，非法值直接 400 `VALIDATION_FAILED` 且不发请求；
 * - 只发同源 POST，body 恰好 `{ requestId }`，凭据由浏览器自动携带，可选 signal；
 * - provider / model 只由服务端配置决定，客户端无法提交；
 * - 只接受 200 / 201：201 必须 `created=true`，200 必须 `created=false`，
 *   否则 `INTERNAL_ERROR`；
 * - 401 / 403 / 404 / 409 等稳定错误码沿用 `apiRequest` 的映射原样上抛；
 * - 未知 2xx、畸形响应或字段不合法一律收敛 `INTERNAL_ERROR`，不回显响应正文；
 * - 不写 localStorage / sessionStorage / URL / 日志，也不影响只读 GET 契约。
 */
export async function requestContinuityReview(
  workId: string,
  chapterId: string,
  candidateId: string,
  requestId: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ContinuityReviewEnqueueResult> {
  for (const id of [workId, chapterId, candidateId, requestId]) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError('VALIDATION_FAILED', 400);
    }
  }

  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
      chapterId,
    )}/candidates/${encodeURIComponent(candidateId)}/continuity-review`,
    {
      method: 'POST',
      body: { requestId },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );

  if (status !== 200 && status !== 201) {
    throw new ApiError('INTERNAL_ERROR', status);
  }

  let parsed: ContinuityReviewEnqueueResult;
  try {
    parsed = parseContinuityReviewEnqueueResult(body);
  } catch (error) {
    if (error instanceof ContinuityReviewEnqueuePayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }

  if (status === 201 && parsed.created !== true) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  if (status === 200 && parsed.created !== false) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  return parsed;
}

/* -------------------------------------------------------------------------- */
/* Continuity 问题处置（C1-D-D-D-Q-B）                                           */
/* -------------------------------------------------------------------------- */

/** 作者对一条 Continuity 问题的处置结果（恰好 5 字段）。 */
export interface ContinuityIssueDispositionResult {
  readonly issueId: string;
  readonly runId: string;
  readonly decision: ContinuityIssueDispositionDecision;
  readonly decidedAt: string;
  /** `true` 表示同决定幂等重试，没有新增行。 */
  readonly deduplicated: boolean;
}

/** 成功响应字段白名单（顺序与契约一致）。 */
const CONTINUITY_ISSUE_DISPOSITION_KEYS = [
  'issueId',
  'runId',
  'decision',
  'decidedAt',
  'deduplicated',
] as const;

const CONTINUITY_ISSUE_DISPOSITION_DECISIONS: readonly ContinuityIssueDispositionDecision[] = [
  'handled',
  'ignored',
];

class ContinuityIssueDispositionPayloadError extends Error {
  constructor() {
    super('Continuity 问题处置响应不合法');
    this.name = 'ContinuityIssueDispositionPayloadError';
  }
}

function continuityIssueDispositionFail(): never {
  throw new ContinuityIssueDispositionPayloadError();
}

function continuityIssueDispositionObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    continuityIssueDispositionFail();
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    continuityIssueDispositionFail();
  }
  const raw = value as Record<string, unknown>;
  const names = Object.getOwnPropertyNames(raw);
  if (names.length !== CONTINUITY_ISSUE_DISPOSITION_KEYS.length) {
    continuityIssueDispositionFail();
  }
  for (const name of names) {
    if (!(CONTINUITY_ISSUE_DISPOSITION_KEYS as readonly string[]).includes(name)) {
      continuityIssueDispositionFail();
    }
  }
  return raw;
}

function continuityIssueDispositionUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    continuityIssueDispositionFail();
  }
  return value;
}

function continuityIssueDispositionDecision(value: unknown): ContinuityIssueDispositionDecision {
  for (const decision of CONTINUITY_ISSUE_DISPOSITION_DECISIONS) {
    if (decision === value) {
      return decision;
    }
  }
  return continuityIssueDispositionFail();
}

function continuityIssueDispositionTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value === '' || Number.isNaN(Date.parse(value))) {
    continuityIssueDispositionFail();
  }
  return value;
}

/**
 * 严格解析处置成功响应（C1-D-D-D-Q-B）。
 *
 * - 只接受恰好 `issueId` / `runId` / `decision` / `decidedAt` / `deduplicated`；
 * - 未知 / 缺失 / Symbol 键 / 数组 / null 一律拒绝；
 * - `issueId` / `runId` 必须是 UUID，`decision` 命中白名单，`decidedAt` 可解析，
 *   `deduplicated` 必须是 boolean。
 */
export function parseContinuityIssueDispositionResult(
  value: unknown,
): ContinuityIssueDispositionResult {
  const raw = continuityIssueDispositionObject(value);
  const deduplicated = raw['deduplicated'];
  if (typeof deduplicated !== 'boolean') {
    continuityIssueDispositionFail();
  }
  return {
    issueId: continuityIssueDispositionUuid(raw['issueId']),
    runId: continuityIssueDispositionUuid(raw['runId']),
    decision: continuityIssueDispositionDecision(raw['decision']),
    decidedAt: continuityIssueDispositionTimestamp(raw['decidedAt']),
    deduplicated,
  };
}

/**
 * 作者处置一条 Continuity 问题（C1-D-D-D-Q-B）。
 *
 * - 五个 id 与 decision 先在本地严格校验，任一非法直接 400
 *   `VALIDATION_FAILED` 且不发请求；
 * - 只发同源 POST，body 恰好 `{ runId, decision }`；author 只来自会话；
 * - 只接受 200 / 201：201 必须 `deduplicated=false`，200 必须
 *   `deduplicated=true`，否则 `INTERNAL_ERROR`；
 * - 401 / 403 / 404 / 409 等稳定错误码由 `apiRequest` 原样上抛；
 * - 畸形成功响应收敛 `INTERNAL_ERROR`，不回显服务端正文；
 * - 不写 localStorage / sessionStorage / URL / 日志。
 */
export async function saveContinuityIssueDisposition(input: {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly issueId: string;
  readonly runId: string;
  readonly decision: ContinuityIssueDispositionDecision;
  readonly signal?: AbortSignal;
}): Promise<ContinuityIssueDispositionResult> {
  for (const id of [input.workId, input.chapterId, input.candidateId, input.issueId, input.runId]) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError('VALIDATION_FAILED', 400);
    }
  }
  if (
    typeof input.decision !== 'string' ||
    !(CONTINUITY_ISSUE_DISPOSITION_DECISIONS as readonly string[]).includes(input.decision)
  ) {
    throw new ApiError('VALIDATION_FAILED', 400);
  }

  const { status, body } = await apiRequest(
    `/api/works/${encodeURIComponent(input.workId)}/chapters/${encodeURIComponent(
      input.chapterId,
    )}/candidates/${encodeURIComponent(input.candidateId)}/continuity-review/issues/${encodeURIComponent(
      input.issueId,
    )}/disposition`,
    {
      method: 'POST',
      body: { runId: input.runId, decision: input.decision },
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  );

  if (status !== 200 && status !== 201) {
    throw new ApiError('INTERNAL_ERROR', status);
  }

  let parsed: ContinuityIssueDispositionResult;
  try {
    parsed = parseContinuityIssueDispositionResult(body);
  } catch (error) {
    if (error instanceof ContinuityIssueDispositionPayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }

  if (status === 201 && parsed.deduplicated !== false) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  if (status === 200 && parsed.deduplicated !== true) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  return parsed;
}

/* -------------------------------------------------------------------------- */
/* Continuity 修订候选（C1-D-D-D-R-C）                                          */
/* -------------------------------------------------------------------------- */

/** Story Memory 七类来源引用键（顺序与契约一致）。 */
export const CONTINUITY_REVISION_SOURCE_KEYS = [
  'concept',
  'world',
  'characters',
  'plot',
  'master_outline',
  'volume_outline',
  'chapter_outline',
] as const;

export type ContinuityRevisionSourceKey = (typeof CONTINUITY_REVISION_SOURCE_KEYS)[number];

/** 一条 Story Memory 安全引用（恰好 3 字段）。 */
export interface ContinuityRevisionSourceRevision {
  readonly artifactType: ContinuityRevisionSourceKey;
  readonly artifactId: string;
  readonly revisionNo: number;
}

/** 作者确认保存的修订候选（恰好 20 字段，不含 prompt / raw response / Key / 租约）。 */
export interface ContinuityRevisionCandidate {
  readonly candidateId: string;
  readonly workId: string;
  readonly chapterId: string;
  readonly sourceCandidateId: string;
  readonly sourceRunId: string;
  readonly sourceIssueId: string;
  readonly sourceSnapshotDigest: string;
  readonly contentDigest: string;
  readonly content: string;
  readonly wordCount: number;
  readonly addressedIssueEvidence: string;
  readonly changeSummary: string;
  readonly storyBibleId: string;
  readonly storyBibleVersionNo: number;
  readonly sourceRevisions: readonly ContinuityRevisionSourceRevision[];
  readonly status: 'candidate';
  readonly provider: string;
  readonly model: string;
  readonly createdAt: string;
  readonly deduplicated: boolean;
}

/** 成功响应字段白名单（顺序与契约一致）。 */
const CONTINUITY_REVISION_CANDIDATE_KEYS = [
  'candidateId',
  'workId',
  'chapterId',
  'sourceCandidateId',
  'sourceRunId',
  'sourceIssueId',
  'sourceSnapshotDigest',
  'contentDigest',
  'content',
  'wordCount',
  'addressedIssueEvidence',
  'changeSummary',
  'storyBibleId',
  'storyBibleVersionNo',
  'sourceRevisions',
  'status',
  'provider',
  'model',
  'createdAt',
  'deduplicated',
] as const;

const CONTINUITY_REVISION_SOURCE_REVISION_KEYS = [
  'artifactType',
  'artifactId',
  'revisionNo',
] as const;

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

class ContinuityRevisionCandidatePayloadError extends Error {
  constructor() {
    super('Continuity 修订候选响应不合法');
    this.name = 'ContinuityRevisionCandidatePayloadError';
  }
}

function continuityRevisionCandidateFail(): never {
  throw new ContinuityRevisionCandidatePayloadError();
}

function continuityRevisionCandidateObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    continuityRevisionCandidateFail();
  }
  const raw = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    continuityRevisionCandidateFail();
  }
  const names = Object.getOwnPropertyNames(raw);
  if (names.length !== CONTINUITY_REVISION_CANDIDATE_KEYS.length) {
    continuityRevisionCandidateFail();
  }
  for (const name of names) {
    if (!(CONTINUITY_REVISION_CANDIDATE_KEYS as readonly string[]).includes(name)) {
      continuityRevisionCandidateFail();
    }
  }
  return raw;
}

function continuityRevisionCandidateUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    continuityRevisionCandidateFail();
  }
  return value;
}

function continuityRevisionCandidateDigest(value: unknown): string {
  if (typeof value !== 'string' || !DIGEST_PATTERN.test(value)) {
    continuityRevisionCandidateFail();
  }
  return value;
}

function continuityRevisionCandidateText(value: unknown, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    continuityRevisionCandidateFail();
  }
  return value;
}

function continuityRevisionCandidatePositiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    continuityRevisionCandidateFail();
  }
  return value;
}

function continuityRevisionCandidateTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value === '' || Number.isNaN(Date.parse(value))) {
    continuityRevisionCandidateFail();
  }
  return value;
}

function continuityRevisionSourceRevisions(
  value: unknown,
): readonly ContinuityRevisionSourceRevision[] {
  if (!Array.isArray(value) || value.length !== CONTINUITY_REVISION_SOURCE_KEYS.length) {
    continuityRevisionCandidateFail();
  }
  const seen = new Set<string>();
  const revisions: ContinuityRevisionSourceRevision[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continuityRevisionCandidateFail();
    }
    const raw = item as Record<string, unknown>;
    if (Object.getOwnPropertySymbols(raw).length > 0) {
      continuityRevisionCandidateFail();
    }
    const names = Object.getOwnPropertyNames(raw);
    if (names.length !== CONTINUITY_REVISION_SOURCE_REVISION_KEYS.length) {
      continuityRevisionCandidateFail();
    }
    for (const name of names) {
      if (!(CONTINUITY_REVISION_SOURCE_REVISION_KEYS as readonly string[]).includes(name)) {
        continuityRevisionCandidateFail();
      }
    }
    const artifactType = raw['artifactType'];
    if (
      typeof artifactType !== 'string' ||
      !(CONTINUITY_REVISION_SOURCE_KEYS as readonly string[]).includes(artifactType)
    ) {
      continuityRevisionCandidateFail();
    }
    if (seen.has(artifactType)) {
      continuityRevisionCandidateFail();
    }
    seen.add(artifactType);
    revisions.push({
      artifactType: artifactType as ContinuityRevisionSourceKey,
      artifactId: continuityRevisionCandidateUuid(raw['artifactId']),
      revisionNo: continuityRevisionCandidatePositiveInt(raw['revisionNo']),
    });
  }
  if (seen.size !== CONTINUITY_REVISION_SOURCE_KEYS.length) {
    continuityRevisionCandidateFail();
  }
  return revisions;
}

/**
 * 严格解析修订候选 DTO（C1-D-D-D-R-C）。
 *
 * - 恰好 20 字段；未知 / 缺失 / Symbol 键 / 数组 / null 一律拒绝；
 * - UUID / 64 位小写 hex digest / 正安全整数 / 可解析时间戳严格校验；
 * - `content` 1..200000、`changeSummary` 1..1000、`addressedIssueEvidence` 1..300；
 * - `sourceRevisions` 恰 7 项且七类 `artifactType` 各出现一次，
 *   `artifactId` 是 UUID，`revisionNo` 是正整数；
 * - `status` 固定 `candidate`，`deduplicated` 必须是 boolean。
 */
export function parseContinuityRevisionCandidate(value: unknown): ContinuityRevisionCandidate {
  const raw = continuityRevisionCandidateObject(value);
  const status = raw['status'];
  if (status !== 'candidate') {
    continuityRevisionCandidateFail();
  }
  const deduplicated = raw['deduplicated'];
  if (typeof deduplicated !== 'boolean') {
    continuityRevisionCandidateFail();
  }
  return {
    candidateId: continuityRevisionCandidateUuid(raw['candidateId']),
    workId: continuityRevisionCandidateUuid(raw['workId']),
    chapterId: continuityRevisionCandidateUuid(raw['chapterId']),
    sourceCandidateId: continuityRevisionCandidateUuid(raw['sourceCandidateId']),
    sourceRunId: continuityRevisionCandidateUuid(raw['sourceRunId']),
    sourceIssueId: continuityRevisionCandidateUuid(raw['sourceIssueId']),
    sourceSnapshotDigest: continuityRevisionCandidateDigest(raw['sourceSnapshotDigest']),
    contentDigest: continuityRevisionCandidateDigest(raw['contentDigest']),
    content: continuityRevisionCandidateText(raw['content'], 1, 200_000),
    wordCount: continuityRevisionCandidatePositiveInt(raw['wordCount']),
    addressedIssueEvidence: continuityRevisionCandidateText(raw['addressedIssueEvidence'], 1, 300),
    changeSummary: continuityRevisionCandidateText(raw['changeSummary'], 1, 1000),
    storyBibleId: continuityRevisionCandidateUuid(raw['storyBibleId']),
    storyBibleVersionNo: continuityRevisionCandidatePositiveInt(raw['storyBibleVersionNo']),
    sourceRevisions: continuityRevisionSourceRevisions(raw['sourceRevisions']),
    status: 'candidate',
    provider: continuityRevisionCandidateText(raw['provider'], 1, 200),
    model: continuityRevisionCandidateText(raw['model'], 1, 200),
    createdAt: continuityRevisionCandidateTimestamp(raw['createdAt']),
    deduplicated,
  };
}

function continuityRevisionCandidatePath(
  workId: string,
  chapterId: string,
  candidateId: string,
  issueId: string,
): string {
  return `/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(
    chapterId,
  )}/candidates/${encodeURIComponent(candidateId)}/continuity-review/issues/${encodeURIComponent(
    issueId,
  )}/revision-candidate`;
}

/**
 * 读取某条 Continuity 问题**最新一条**修订候选（C1-D-D-D-R-C，只读）。
 *
 * - 四个 id 先在本地做 UUID 校验，非法时 400 `VALIDATION_FAILED` 且零请求；
 * - 只发同源 GET，`credentials: 'same-origin'`、`cache: 'no-store'`，支持 signal；
 * - 只接受 200；`deduplicated` 必须为 `false`（读取不是幂等命中）；
 * - 401 / 403 / 404 稳定错误码由 `apiRequest` 原样上抛；
 * - 畸形响应收敛 `INTERNAL_ERROR`，不回显服务端正文；
 * - 不写 localStorage / sessionStorage / URL / 日志。
 */
export async function fetchContinuityRevisionCandidate(input: {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly issueId: string;
  readonly signal?: AbortSignal;
}): Promise<ContinuityRevisionCandidate> {
  for (const id of [input.workId, input.chapterId, input.candidateId, input.issueId]) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError('VALIDATION_FAILED', 400);
    }
  }

  const { status, body } = await apiRequest(
    continuityRevisionCandidatePath(
      input.workId,
      input.chapterId,
      input.candidateId,
      input.issueId,
    ),
    input.signal === undefined ? {} : { signal: input.signal },
  );
  if (status !== 200) {
    throw new ApiError('INTERNAL_ERROR', status);
  }

  let parsed: ContinuityRevisionCandidate;
  try {
    parsed = parseContinuityRevisionCandidate(body);
  } catch (error) {
    if (error instanceof ContinuityRevisionCandidatePayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }

  if (parsed.deduplicated !== false) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  return parsed;
}

/**
 * 作者显式创建一条 Continuity 修订候选（C1-D-D-D-R-C）。
 *
 * - 五个 id（含 `runId`）先在本地做 UUID 校验，非法时 400 且零请求；
 * - 只发同源 POST，body 恰好 `{ runId }`；author / provider / model / prompt
 *   只来自服务端，客户端不可提交；
 * - 只接受 200 / 201：201 必须 `deduplicated=false`，200 必须
 *   `deduplicated=true`，否则 `INTERNAL_ERROR`；
 * - 400 / 401 / 403 / 404 / 409 稳定错误码由 `apiRequest` 原样上抛；
 * - 畸形响应收敛 `INTERNAL_ERROR`，不回显服务端正文；
 * - 不写 localStorage / sessionStorage / URL / 日志。
 */
export async function createContinuityRevisionCandidate(input: {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly issueId: string;
  readonly runId: string;
  readonly signal?: AbortSignal;
}): Promise<ContinuityRevisionCandidate> {
  for (const id of [input.workId, input.chapterId, input.candidateId, input.issueId, input.runId]) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError('VALIDATION_FAILED', 400);
    }
  }

  const { status, body } = await apiRequest(
    continuityRevisionCandidatePath(
      input.workId,
      input.chapterId,
      input.candidateId,
      input.issueId,
    ),
    {
      method: 'POST',
      body: { runId: input.runId },
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  );

  if (status !== 200 && status !== 201) {
    throw new ApiError('INTERNAL_ERROR', status);
  }

  let parsed: ContinuityRevisionCandidate;
  try {
    parsed = parseContinuityRevisionCandidate(body);
  } catch (error) {
    if (error instanceof ContinuityRevisionCandidatePayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }

  if (status === 201 && parsed.deduplicated !== false) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  if (status === 200 && parsed.deduplicated !== true) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  return parsed;
}

/* -------------------------------------------------------------------------- */
/* Continuity 修订候选提交为正式版本（C1-D-D-D-R-E-B）                           */
/* -------------------------------------------------------------------------- */

/** 提交成功后新建的正式章节版本（恰好 7 字段，不含正文 / prompt / provider / model）。 */
export interface ContinuityRevisionCommittedVersion {
  readonly versionId: string;
  readonly versionNo: number;
  readonly wordCount: number;
  readonly chapterStatus: string;
  readonly sourceCandidateId: string;
  readonly revisionCandidateId: string;
  readonly deduplicated: boolean;
}

/** 提交响应（顶层恰好一个 `version`）。 */
export interface ContinuityRevisionCommitResult {
  readonly version: ContinuityRevisionCommittedVersion;
}

const CONTINUITY_REVISION_COMMIT_KEYS = ['version'] as const;

const CONTINUITY_REVISION_COMMITTED_VERSION_KEYS = [
  'versionId',
  'versionNo',
  'wordCount',
  'chapterStatus',
  'sourceCandidateId',
  'revisionCandidateId',
  'deduplicated',
] as const;

class ContinuityRevisionCommitPayloadError extends Error {
  constructor() {
    super('Continuity 修订候选提交响应不合法');
    this.name = 'ContinuityRevisionCommitPayloadError';
  }
}

function continuityRevisionCommitFail(): never {
  throw new ContinuityRevisionCommitPayloadError();
}

/** 校验一个普通对象：非 null / 非数组 / 无 Symbol 键。 */
function continuityRevisionCommitObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    continuityRevisionCommitFail();
  }
  const raw = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    continuityRevisionCommitFail();
  }
  return raw;
}

/** 校验对象键集合与白名单**完全一致**（数量 + 名称）。 */
function continuityRevisionCommitExactKeys(
  raw: Record<string, unknown>,
  keys: readonly string[],
): void {
  const names = Object.getOwnPropertyNames(raw);
  if (names.length !== keys.length) {
    continuityRevisionCommitFail();
  }
  for (const name of names) {
    if (!keys.includes(name)) {
      continuityRevisionCommitFail();
    }
  }
}

function continuityRevisionCommitUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    continuityRevisionCommitFail();
  }
  return value;
}

function continuityRevisionCommitPositiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    continuityRevisionCommitFail();
  }
  return value;
}

/**
 * 严格解析修订候选提交响应（C1-D-D-D-R-E-B）。
 *
 * - 顶层恰好 `version` 一个键；版本恰好 7 字段；未知 / 缺失 / Symbol 键拒绝；
 * - 三个 id 是 UUID，`versionNo` / `wordCount` 是正安全整数，
 *   `chapterStatus` 是非空字符串，`deduplicated` 是 boolean；
 * - 不含正文、prompt、provider、model、digest 或租约。
 */
export function parseContinuityRevisionCommitResult(
  value: unknown,
): ContinuityRevisionCommitResult {
  const top = continuityRevisionCommitObject(value);
  continuityRevisionCommitExactKeys(top, CONTINUITY_REVISION_COMMIT_KEYS);

  const versionRaw = continuityRevisionCommitObject(top['version']);
  continuityRevisionCommitExactKeys(versionRaw, CONTINUITY_REVISION_COMMITTED_VERSION_KEYS);

  const chapterStatus = versionRaw['chapterStatus'];
  if (typeof chapterStatus !== 'string' || chapterStatus === '') {
    continuityRevisionCommitFail();
  }
  const deduplicated = versionRaw['deduplicated'];
  if (typeof deduplicated !== 'boolean') {
    continuityRevisionCommitFail();
  }

  return {
    version: {
      versionId: continuityRevisionCommitUuid(versionRaw['versionId']),
      versionNo: continuityRevisionCommitPositiveInt(versionRaw['versionNo']),
      wordCount: continuityRevisionCommitPositiveInt(versionRaw['wordCount']),
      chapterStatus,
      sourceCandidateId: continuityRevisionCommitUuid(versionRaw['sourceCandidateId']),
      revisionCandidateId: continuityRevisionCommitUuid(versionRaw['revisionCandidateId']),
      deduplicated,
    },
  };
}

function continuityRevisionCommitPath(
  workId: string,
  chapterId: string,
  candidateId: string,
  issueId: string,
): string {
  return `${continuityRevisionCandidatePath(workId, chapterId, candidateId, issueId)}/commit`;
}

/**
 * 作者显式把一条已保存的修订候选提交为新的正式章节版本（C1-D-D-D-R-E-B）。
 *
 * - 六个 id（路径四个 + `runId` / `revisionCandidateId`）先在本地做 UUID 校验，
 *   非法时 400 `VALIDATION_FAILED` 且零请求；
 * - 只发同源 POST，body 恰好 `{ runId, revisionCandidateId }`；
 *   author / provider / model / prompt / 正文只来自服务端；
 * - 只接受 200 / 201：201 必须 `deduplicated=false`，200 必须
 *   `deduplicated=true`，否则 `INTERNAL_ERROR`；
 * - 400 / 401 / 403 / 404 / 409 稳定错误码由 `apiRequest` 原样上抛；
 * - 畸形响应收敛 `INTERNAL_ERROR`，不回显服务端正文；
 * - 支持 `AbortSignal`；不写 localStorage / sessionStorage / URL / 日志。
 */
export async function commitContinuityRevisionCandidate(input: {
  readonly workId: string;
  readonly chapterId: string;
  readonly candidateId: string;
  readonly issueId: string;
  readonly runId: string;
  readonly revisionCandidateId: string;
  readonly signal?: AbortSignal;
}): Promise<ContinuityRevisionCommittedVersion> {
  for (const id of [
    input.workId,
    input.chapterId,
    input.candidateId,
    input.issueId,
    input.runId,
    input.revisionCandidateId,
  ]) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new ApiError('VALIDATION_FAILED', 400);
    }
  }

  const { status, body } = await apiRequest(
    continuityRevisionCommitPath(input.workId, input.chapterId, input.candidateId, input.issueId),
    {
      method: 'POST',
      body: { runId: input.runId, revisionCandidateId: input.revisionCandidateId },
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
  );

  if (status !== 200 && status !== 201) {
    throw new ApiError('INTERNAL_ERROR', status);
  }

  let parsed: ContinuityRevisionCommitResult;
  try {
    parsed = parseContinuityRevisionCommitResult(body);
  } catch (error) {
    if (error instanceof ContinuityRevisionCommitPayloadError) {
      throw new ApiError('INTERNAL_ERROR', status);
    }
    throw error;
  }

  if (status === 201 && parsed.version.deduplicated !== false) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  if (status === 200 && parsed.version.deduplicated !== true) {
    throw new ApiError('INTERNAL_ERROR', status);
  }
  return parsed.version;
}
