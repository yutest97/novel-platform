/**
 * Worker 运行配置（A1-3C）。
 *
 * 只从环境变量读取，不做任何网络/数据库访问：
 * - 非法值在**启动时**直接失败，不进入轮询；
 * - 错误消息只含字段名与允许范围，绝不回显 Key 或原始环境变量；
 * - `WORKER_ID` 可选（缺省由 WorkerRunner 生成 `host:pid:random`）。
 */

/** C1-B-A3 / C1-B-B2-B：Mock Coordinator 行为模式（只影响 mock provider）。 */
export type NovelCoordinatorMode =
  'questions' | 'concept' | 'world' | 'characters' | 'plot' | 'outlines';

/**
 * C1-C-H：章节流水线 Mock 模式（只影响 mock provider）。
 *
 * 默认 `a1-legacy` 保持既有 A1 Planner / Writer 行为；`mock-c1-chapters`
 * 额外按 Agent 身份响应 C1 `novel.composer`，供已绑定 Work 的 E2E 使用。
 */
export type ChapterMockMode = 'a1-legacy' | 'mock-c1-chapters';

/** Worker 运行参数。 */
export interface WorkerRuntimeConfig {
  /** 可选；缺省由 WorkerRunner 生成。 */
  readonly workerId: string | undefined;
  readonly leaseMs: number;
  /** 未配置时由 WorkerRunner 按 leaseMs/3 计算。 */
  readonly heartbeatIntervalMs: number | undefined;
  readonly pollIntervalMs: number;
  readonly sweepIntervalMs: number;
  readonly port: number;
  /** Mock Coordinator 模式；默认 `questions`（C1-A 问答）。 */
  readonly novelCoordinatorMode: NovelCoordinatorMode;
  /** 章节流水线 Mock 模式；默认 `a1-legacy`（行为不变）。 */
  readonly chapterMockMode: ChapterMockMode;
}

/** 配置错误（安全文案：字段 + 范围）。 */
export class WorkerConfigError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'WorkerConfigError';
    this.field = field;
  }
}

export const DEFAULT_WORKER_LEASE_MS = 30_000;
export const DEFAULT_WORKER_POLL_MS = 1_000;
export const DEFAULT_WORKER_SWEEP_MS = 5_000;
export const DEFAULT_WORKER_PORT = 3001;

/** 与队列层 `assertLeaseMs` 保持一致。 */
export const MIN_WORKER_LEASE_MS = 100;
export const MAX_WORKER_LEASE_MS = 3_600_000;
export const MIN_WORKER_INTERVAL_MS = 1;
export const MAX_WORKER_INTERVAL_MS = 600_000;
export const MAX_WORKER_ID_LENGTH = 128;

function parseInteger(
  env: NodeJS.ProcessEnv,
  field: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const raw = env[field];
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const trimmed = raw.trim();
  // Number('0x10') / Number('1e3') 会接受非十进制写法，这里只接受纯数字。
  if (!/^-?\d+$/.test(trimmed)) {
    throw new WorkerConfigError(field, `${field} 必须是 ${min}..${max} 的整数`);
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new WorkerConfigError(field, `${field} 必须是 ${min}..${max} 的整数`);
  }
  return value;
}

function parseWorkerId(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env['WORKER_ID'];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return undefined;
  }
  if (trimmed.length > MAX_WORKER_ID_LENGTH) {
    throw new WorkerConfigError('WORKER_ID', `WORKER_ID 不能超过 ${MAX_WORKER_ID_LENGTH} 个字符`);
  }
  return trimmed;
}

/**
 * C1-B-A3 / C1-B-B1-B1 / C1-B-B2-B / C1-B-B3-B / C1-B-C-D：Mock Coordinator 模式。
 *
 * 只接受六个显式值，避免用调用次数 / 随机值切换行为；
 * 未配置时保持 C1-A 的 `mock-questions`。
 */
function parseNovelCoordinatorMode(env: NodeJS.ProcessEnv): NovelCoordinatorMode {
  const raw = env['NOVEL_COORDINATOR_MODE'];
  if (raw === undefined || raw.trim() === '') {
    return 'questions';
  }
  const trimmed = raw.trim();
  if (trimmed === 'mock-questions') {
    return 'questions';
  }
  if (trimmed === 'mock-concept') {
    return 'concept';
  }
  if (trimmed === 'mock-world') {
    return 'world';
  }
  if (trimmed === 'mock-characters') {
    return 'characters';
  }
  if (trimmed === 'mock-plot') {
    return 'plot';
  }
  if (trimmed === 'mock-outlines') {
    return 'outlines';
  }
  throw new WorkerConfigError(
    'NOVEL_COORDINATOR_MODE',
    'NOVEL_COORDINATOR_MODE 只允许 mock-questions、mock-concept、mock-world、mock-characters、mock-plot 或 mock-outlines',
  );
}

/**
 * C1-C-H：章节流水线 Mock 模式。
 *
 * 只接受两个显式值；未配置时保持既有 `a1-legacy`，不改变 A1 E2E。
 */
function parseChapterMockMode(env: NodeJS.ProcessEnv): ChapterMockMode {
  const raw = env['CHAPTER_MOCK_MODE'];
  if (raw === undefined || raw.trim() === '') {
    return 'a1-legacy';
  }
  const trimmed = raw.trim();
  if (trimmed === 'a1-legacy') {
    return 'a1-legacy';
  }
  if (trimmed === 'mock-c1-chapters') {
    return 'mock-c1-chapters';
  }
  throw new WorkerConfigError(
    'CHAPTER_MOCK_MODE',
    'CHAPTER_MOCK_MODE 只允许 a1-legacy 或 mock-c1-chapters',
  );
}

/**
 * 读取并校验 Worker 运行配置。
 *
 * @throws WorkerConfigError 字段非法（消息不含任何密钥）
 */
export function readWorkerRuntimeConfig(env: NodeJS.ProcessEnv = process.env): WorkerRuntimeConfig {
  const leaseMs = parseInteger(
    env,
    'WORKER_LEASE_MS',
    DEFAULT_WORKER_LEASE_MS,
    MIN_WORKER_LEASE_MS,
    MAX_WORKER_LEASE_MS,
  );

  let heartbeatIntervalMs: number | undefined;
  const rawHeartbeat = env['WORKER_HEARTBEAT_MS'];
  if (rawHeartbeat !== undefined && rawHeartbeat.trim() !== '') {
    heartbeatIntervalMs = parseInteger(
      env,
      'WORKER_HEARTBEAT_MS',
      Math.max(1, Math.floor(leaseMs / 3)),
      MIN_WORKER_INTERVAL_MS,
      MAX_WORKER_INTERVAL_MS,
    );
    // 心跳必须严格早于租约到期，否则租约还没续上就被别的 Worker 回收。
    if (heartbeatIntervalMs >= leaseMs) {
      throw new WorkerConfigError(
        'WORKER_HEARTBEAT_MS',
        `WORKER_HEARTBEAT_MS 必须小于 WORKER_LEASE_MS（${leaseMs}）`,
      );
    }
  }

  const pollIntervalMs = parseInteger(
    env,
    'WORKER_POLL_MS',
    DEFAULT_WORKER_POLL_MS,
    MIN_WORKER_INTERVAL_MS,
    MAX_WORKER_INTERVAL_MS,
  );
  const sweepIntervalMs = parseInteger(
    env,
    'WORKER_SWEEP_MS',
    DEFAULT_WORKER_SWEEP_MS,
    MIN_WORKER_INTERVAL_MS,
    MAX_WORKER_INTERVAL_MS,
  );
  const port = parseInteger(env, 'WORKER_PORT', DEFAULT_WORKER_PORT, 1, 65_535);

  return {
    workerId: parseWorkerId(env),
    leaseMs,
    heartbeatIntervalMs,
    pollIntervalMs,
    sweepIntervalMs,
    port,
    novelCoordinatorMode: parseNovelCoordinatorMode(env),
    chapterMockMode: parseChapterMockMode(env),
  };
}
