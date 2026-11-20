/**
 * Worker 运行时装配（A1-3C）。
 *
 * 启动时**只构造一次** Provider，并把同一个实例同时交给：
 * - `chapter.draft` 工作流（Planner / Writer 的实际模型调用）；
 * - `WorkerRunner` 的预检（任务记录的 provider/model 必须与它一致）。
 *
 * 这样不会出现「预检用一个 Provider、执行用另一个 Provider」的漂移。
 */

import type { PrismaClient } from '@novel/db';
import {
  createChapterDraftWorkflow,
  createChapterMockProvider,
  createChapterReviewWorkflow,
  createChapterSummaryWorkflow,
  createModelProvider,
  createNovelContinuityMockProvider,
  createNovelContinuityReviewWorkflow,
  createNovelMockProvider,
  NOVEL_CONTINUITY_AGENT,
  NovelCoordinatorWorker,
  readProviderConfig,
  WorkflowKernel,
  WorkflowRegistry,
  WorkerRunner,
  type ChapterMockMode,
  type ModelJsonInput,
  type ModelProvider,
  type ModelTextInput,
  type ProviderRuntimeConfig,
} from '@novel/workflow';

import { readWorkerRuntimeConfig, type WorkerRuntimeConfig } from './config.js';

/**
 * generation task 专用 Mock 组合 Provider。
 *
 * `createChapterMockProvider` 只认识章节侧 Agent；continuity review 由
 * `novel.continuity` system prompt 身份分派到既有
 * `createNovelContinuityMockProvider`，不复制第二套业务输出算法。
 * 身份保持 `mock / mock-model`，与任务预检及章节 Mock 一致。
 */
function createGenerationMockProvider(mode: ChapterMockMode): ModelProvider {
  const chapter = createChapterMockProvider({ mode });
  const continuity = createNovelContinuityMockProvider();

  return {
    name: chapter.name,
    defaultModel: chapter.defaultModel,
    generateJson(input: ModelJsonInput) {
      const system = input.messages[0]?.content ?? '';
      if (system.includes(NOVEL_CONTINUITY_AGENT.name)) {
        return continuity.generateJson(input);
      }
      return chapter.generateJson(input);
    },
    generateText(input: ModelTextInput) {
      return chapter.generateText(input);
    },
  };
}

/** 装配结果（不启动任何循环 / 端口）。 */
export interface WorkerRuntime {
  readonly provider: ModelProvider;
  readonly novelProvider: ModelProvider;
  readonly config: WorkerRuntimeConfig;
  readonly runner: WorkerRunner;
  readonly novelRunner: NovelCoordinatorWorker;
  /** generation-task 已注册的 workflow（供测试 / 诊断）。 */
  readonly registry: WorkflowRegistry;
}

/** 测试注入点：默认 `createModelProvider` / Coordinator Mock，生产不传。 */
export interface WorkerRuntimeDeps {
  readonly createProvider?: (config: ProviderRuntimeConfig) => ModelProvider;
  readonly createNovelProvider?: (config: ProviderRuntimeConfig) => ModelProvider;
}

/**
 * 构造 Worker 运行时。
 *
 * 不做任何数据库连接或网络请求：健康检查与轮询由 `index.ts` 启动。
 * 配置错误（`WorkerConfigError` / `ModelProviderError`）原样抛出，
 * 由进程入口转成安全日志 + 退出码 1。
 */
export function createWorkerRuntime(
  db: PrismaClient,
  env: NodeJS.ProcessEnv = process.env,
  deps: WorkerRuntimeDeps = {},
): WorkerRuntime {
  const config = readWorkerRuntimeConfig(env);
  const providerConfig = readProviderConfig(env);
  // 只构造一次：同一个实例同时用于工作流执行与 Worker 预检。
  // Mock 模式使用章节专用输出（通用 MockProvider 的默认值无法通过 Planner Schema）。
  const provider =
    deps.createProvider !== undefined
      ? deps.createProvider(providerConfig)
      : providerConfig.kind === 'mock'
        ? createGenerationMockProvider(config.chapterMockMode)
        : createModelProvider(providerConfig);

  // C1-B-A2：小说侧 Mock 需要同时承载 Coordinator 与 Concept；
  // 组合 Provider 按 Agent system prompt 身份分派，不依赖调用顺序或全局计数。
  // C1-B-A3：Coordinator 行为由 `NOVEL_COORDINATOR_MODE` 显式选择，
  // 默认 questions 保持 C1-A E2E；concept 只用于 Concept UI E2E。
  const novelProvider =
    deps.createNovelProvider !== undefined
      ? deps.createNovelProvider(providerConfig)
      : providerConfig.kind === 'mock'
        ? createNovelMockProvider({ coordinatorMode: config.novelCoordinatorMode })
        : createModelProvider(providerConfig);

  const registry = new WorkflowRegistry();
  registry.register(createChapterDraftWorkflow({ db, provider }));
  // A2-C-B：候选审阅是独立任务，与正文生成共用同一个 Provider 实例。
  registry.register(createChapterReviewWorkflow({ db, provider }));
  // A2-D-B：定稿章节摘要是独立任务，同样复用同一个 Provider 实例。
  registry.register(createChapterSummaryWorkflow({ db, provider }));
  // C1-D-D-D-H：continuity review 复用同一 Provider 实例与预检身份。
  registry.register(createNovelContinuityReviewWorkflow({ db, provider }));

  const runner = new WorkerRunner(db, new WorkflowKernel(registry), {
    provider,
    ...(config.workerId === undefined ? {} : { workerId: config.workerId }),
    leaseMs: config.leaseMs,
    ...(config.heartbeatIntervalMs === undefined
      ? {}
      : { heartbeatIntervalMs: config.heartbeatIntervalMs }),
    pollIntervalMs: config.pollIntervalMs,
    sweepIntervalMs: config.sweepIntervalMs,
  });

  // C1-A：Coordinator 轮询与 generation task 轮询共用一个 supervisor 策略，
  // 由 index.ts 启动独立循环，任一循环永久失败都退出进程。
  const novelRunner = new NovelCoordinatorWorker(db, {
    provider: novelProvider,
    ...(config.workerId === undefined ? {} : { workerId: `${config.workerId}:novel` }),
    leaseMs: config.leaseMs,
    ...(config.heartbeatIntervalMs === undefined
      ? {}
      : { heartbeatIntervalMs: config.heartbeatIntervalMs }),
    sweepIntervalMs: config.sweepIntervalMs,
  });

  return { provider, novelProvider, config, runner, novelRunner, registry };
}
