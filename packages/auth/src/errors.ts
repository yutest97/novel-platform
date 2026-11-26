/**
 * 认证错误类型。
 *
 * 设计约束：
 * - 对外错误信息必须**不泄露**账号是否存在、密码是否错误等细节。
 * - 所有错误都带稳定的 `code`，便于前端分支处理与测试断言。
 */

/** 对外暴露的错误码（稳定契约）。 */
export type AuthErrorCode =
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
  | 'TASK_REQUEST_CONFLICT'
  | 'CHAPTER_CANDIDATE_NOT_FOUND'
  | 'CHAPTER_CANDIDATE_NOT_ADOPTABLE'
  | 'CHAPTER_VERSION_CONFLICT'
  | 'CHAPTER_STATE_INVALID_FOR_ADOPTION'
  | 'CHAPTER_NO_TAKEN'
  | 'CHAPTER_STATE_INVALID_FOR_GENERATION'
  // 人工版本保存（A1-4B-A）：正文不合法 / 章节状态不允许保存
  | 'CHAPTER_CONTENT_INVALID'
  | 'CHAPTER_STATE_INVALID_FOR_SAVE'
  // 版本 diff（A1-4B-C-A）：正文规模超出对比上限
  | 'CHAPTER_DIFF_TOO_LARGE'
  // 历史版本恢复（A1-4B-C-B）：准备恢复的版本已经是当前最新
  | 'CHAPTER_VERSION_ALREADY_LATEST'
  // 章节定稿（A1-4B-C-C）：当前状态不允许定稿
  | 'CHAPTER_STATE_INVALID_FOR_FINALIZE'
  // 连续性事实提取（A2-A）
  | 'CONTINUITY_CHAPTER_NOT_FINALIZED'
  | 'CONTINUITY_SOURCE_VERSION_STALE'
  | 'CONTINUITY_EXTRACTION_IN_PROGRESS'
  | 'CONTINUITY_EXTRACTION_LEASE_LOST'
  | 'CONTINUITY_FACTS_INVALID'
  | 'CONTINUITY_EXTRACTION_FAILED'
  // 事实候选决策（A2-F-A）：候选已过期，或已做出不同决定
  | 'CONTINUITY_FACT_DECISION_STALE'
  | 'CONTINUITY_FACT_ALREADY_DECIDED'
  // Reviewer 结果只读接口（A2-C-D）：候选没有审阅任务，或归属不匹配
  | 'REVIEW_NOT_FOUND'
  // Continuity review 只读接口（C1-D-D-D-I）：候选没有 continuity.review
  // 任务 / run，或归属不匹配；统一 404 避免探测
  | 'CONTINUITY_REVIEW_NOT_FOUND'
  // Continuity 问题处置（C1-D-D-D-Q-A）：问题不存在 / 不是当前作者的，
  // 或该问题已做出不同处置
  | 'CONTINUITY_ISSUE_NOT_FOUND'
  | 'CONTINUITY_ISSUE_DISPOSITION_CONFLICT'
  // Continuity 修订草稿（C1-D-D-D-R-A）：目标问题已被处置，不能再生成修订
  | 'CONTINUITY_REVISION_ISSUE_NOT_OPEN'
  // Continuity 修订候选（C1-D-D-D-R-B）：生成后来源链已变化，不能入库
  | 'CONTINUITY_REVISION_SOURCE_CHANGED'
  // Continuity 修订候选读取（C1-D-D-D-R-C）：该 issue 还没有修订候选
  | 'CONTINUITY_REVISION_CANDIDATE_NOT_FOUND'
  // 章节版本摘要只读接口（A2-D-D）：该版本还没有成功落库的摘要
  | 'SUMMARY_NOT_FOUND'
  // 小说创作问答（C1-A）：运行不存在 / 版本或回答冲突 / 状态不允许回答
  | 'NOVEL_RUN_NOT_FOUND'
  | 'NOVEL_RUN_VERSION_CONFLICT'
  | 'NOVEL_RUN_ANSWER_CONFLICT'
  | 'NOVEL_RUN_INVALID_STATE'
  | 'NOVEL_ARTIFACT_NOT_FOUND'
  | 'NOVEL_ARTIFACT_VERSION_CONFLICT'
  | 'NOVEL_ARTIFACT_DECISION_STALE'
  | 'NOVEL_ARTIFACT_ALREADY_DECIDED'
  | 'NOVEL_ARTIFACT_ALREADY_APPROVED'
  // 故事候选依赖（C1-B-B1-A）：缺少已批准的前置候选
  | 'NOVEL_ARTIFACT_DEPENDENCY_REQUIRED'
  // 规划 run → Work 一次性绑定（C1-B-D-A）
  | 'WORK_NOT_FOUND'
  | 'NOVEL_RUN_NOT_COMPLETED'
  | 'NOVEL_RUN_ALREADY_BOUND'
  | 'WORK_ALREADY_BOUND'
  | 'NOVEL_RUN_WORK_BINDING_CONFLICT'
  | 'NOVEL_RUN_WORK_BINDING_NOT_FOUND'
  // Story Bible v1 初始投影（C1-B-D-B）
  | 'NOVEL_STORY_BIBLE_NOT_FOUND'
  | 'NOVEL_STORY_BIBLE_CONFLICT'
  | 'NOVEL_STORY_BIBLE_DEPENDENCY_INVALID'
  | 'CONCURRENT_MODIFICATION'
  | 'NOT_FOUND';

/** 错误码 → HTTP 状态码。 */
const STATUS_BY_CODE: Record<AuthErrorCode, number> = {
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_DISABLED: 403,
  PASSWORD_CHANGE_REQUIRED: 403,
  INVALID_ORIGIN: 403,
  RATE_LIMITED: 429,
  VALIDATION_FAILED: 400,
  FORBIDDEN: 403,
  LAST_ADMIN_PROTECTED: 403,
  EMAIL_TAKEN: 409,
  USER_LIMIT_REACHED: 409,
  // 稳定冲突错误：同一作者下作品标题重复
  WORK_TITLE_TAKEN: 409,
  // 题材规则包不存在或未启用
  INVALID_RULE_PACKAGE: 400,
  // 稳定冲突错误：同一作品同类型下实体名重复
  ENTITY_NAME_TAKEN: 409,
  // 稳定冲突错误：实体被其它实体引用，无法删除
  ENTITY_IN_USE: 409,
  // 实体类型不在当前阶段允许范围内
  ENTITY_TYPE_NOT_ALLOWED: 400,
  // 物品事件状态机不允许该操作（例如未持有就转手）
  ITEM_EVENT_INVALID_TRANSITION: 409,
  // 只允许冲正当前最新、且未被冲正过的事件
  ITEM_EVENT_NOT_REVERSIBLE: 409,
  // 同一幂等键被用于不同内容
  ITEM_EVENT_IDEMPOTENCY_CONFLICT: 409,
  // 物品已软删除，流水封闭
  ITEM_EVENTS_CLOSED: 409,
  // 同一 requestId 被用于不同内容（任务创建幂等冲突）
  TASK_REQUEST_CONFLICT: 409,
  // 候选不存在，或不属于当前作品 / 章节（不区分"不存在"与"不是你的"，避免探测）
  CHAPTER_CANDIDATE_NOT_FOUND: 404,
  // 候选已不是 candidate（无正式版本支撑），或重复采纳时数据不一致
  CHAPTER_CANDIDATE_NOT_ADOPTABLE: 409,
  // 版本号 / 来源候选唯一冲突（并发采纳同一候选或同一版本号）
  CHAPTER_VERSION_CONFLICT: 409,
  // 章节当前状态（finalized / abandoned）不允许采纳
  CHAPTER_STATE_INVALID_FOR_ADOPTION: 409,
  // 同一作品内章号重复
  CHAPTER_NO_TAKEN: 409,
  // 章节已定稿 / 已废弃，不能再生成候选
  CHAPTER_STATE_INVALID_FOR_GENERATION: 409,
  // 人工版本正文不合法（字数 / 长度 / 空白）
  CHAPTER_CONTENT_INVALID: 400,
  // 章节已废弃，不能再保存人工版本
  CHAPTER_STATE_INVALID_FOR_SAVE: 409,
  // diff：正文行数 / 长度超出对比上限（规模保护）
  CHAPTER_DIFF_TOO_LARGE: 400,
  // 恢复目标已是当前最新版本：拒绝创建无意义的新版本
  CHAPTER_VERSION_ALREADY_LATEST: 409,
  // 章节状态不允许定稿（含无正式版本、已定稿但版本不同）
  CHAPTER_STATE_INVALID_FOR_FINALIZE: 409,
  // 连续性事实提取：章节未定稿 / 版本过期 / 已有进行中的提取
  CONTINUITY_CHAPTER_NOT_FINALIZED: 409,
  CONTINUITY_SOURCE_VERSION_STALE: 409,
  CONTINUITY_EXTRACTION_IN_PROGRESS: 409,
  // 本次尝试已被新尝试接管：结果被丢弃
  CONTINUITY_EXTRACTION_LEASE_LOST: 409,
  // 模型输出不合法：不可重试
  CONTINUITY_FACTS_INVALID: 422,
  // Provider / 内部失败：可重试
  CONTINUITY_EXTRACTION_FAILED: 502,
  // 决定已过期：章节不再定稿，或候选不是当前最新版本
  CONTINUITY_FACT_DECISION_STALE: 409,
  // 已做出相反决定：不翻转、不改判
  CONTINUITY_FACT_ALREADY_DECIDED: 409,
  // 审阅结果不存在（含"不是你的作品 / 章节 / 候选"与"没有审阅任务"）
  REVIEW_NOT_FOUND: 404,
  // Continuity review 结果不存在（含"不是你的作品 / 章节 / 候选"与"从未入队"）
  CONTINUITY_REVIEW_NOT_FOUND: 404,
  // 统一 404：不区分"问题不存在"与"不是当前作者的"，避免探测
  CONTINUITY_ISSUE_NOT_FOUND: 404,
  // 同一问题已做出不同处置：不改判
  CONTINUITY_ISSUE_DISPOSITION_CONFLICT: 409,
  // 问题已被处置（handled / ignored）：不能再生成修订草稿
  CONTINUITY_REVISION_ISSUE_NOT_OPEN: 409,
  // 生成期间来源候选 / run / issue / 处置 / Story Memory 已变化：不得入库
  CONTINUITY_REVISION_SOURCE_CHANGED: 409,
  // 统一 404：不区分"没有修订候选"与"不是你的作品 / 章节 / 候选 / 问题"
  CONTINUITY_REVISION_CANDIDATE_NOT_FOUND: 404,
  // 摘要不存在（含"不是你的作品 / 章节 / 版本"与"尚未生成"）
  SUMMARY_NOT_FOUND: 404,
  // 统一 404：不区分"不存在"与"不是当前作者的运行"，避免探测
  NOVEL_RUN_NOT_FOUND: 404,
  // 作者回答基于的版本已过期
  NOVEL_RUN_VERSION_CONFLICT: 409,
  // 同一版本提交了不同回答（幂等键冲突）
  NOVEL_RUN_ANSWER_CONFLICT: 409,
  // 运行当前状态不允许回答 / 取消等操作
  NOVEL_RUN_INVALID_STATE: 409,
  // 故事候选不存在（含"不属于当前作者 / run"），统一 404 避免探测
  NOVEL_ARTIFACT_NOT_FOUND: 404,
  // 候选 / 运行版本已变化：旧 revision 或旧 expectedVersion
  NOVEL_ARTIFACT_VERSION_CONFLICT: 409,
  // 候选已不是可决策的当前 pending revision
  NOVEL_ARTIFACT_DECISION_STALE: 409,
  // 同一 revision 已做出不同决定：不翻转、不改判
  NOVEL_ARTIFACT_ALREADY_DECIDED: 409,
  // 已批准的候选不允许继续生成新 revision
  NOVEL_ARTIFACT_ALREADY_APPROVED: 409,
  // 缺少已批准的前置候选：当前类型不能生成
  NOVEL_ARTIFACT_DEPENDENCY_REQUIRED: 409,
  // 绑定：不区分"不存在"与"不是当前作者"，避免探测
  WORK_NOT_FOUND: 404,
  // 规划 run 尚未完成，不能绑定 Work
  NOVEL_RUN_NOT_COMPLETED: 409,
  // 同一 run 已绑定另一个 Work
  NOVEL_RUN_ALREADY_BOUND: 409,
  // 同一 Work 已被另一个规划 run 初始化
  WORK_ALREADY_BOUND: 409,
  // 并发绑定冲突：唯一约束 / 复合外键兜底
  NOVEL_RUN_WORK_BINDING_CONFLICT: 409,
  // 绑定读取：不存在或不属于当前作者，统一 404
  NOVEL_RUN_WORK_BINDING_NOT_FOUND: 404,
  // Story Bible 读取：不存在或不属于当前作者，统一 404
  NOVEL_STORY_BIBLE_NOT_FOUND: 404,
  // 同一 binding 已存在不同 digest 的 v1，或并发初始化唯一冲突
  NOVEL_STORY_BIBLE_CONFLICT: 409,
  // 七类来源缺失 / 非 approved / 非当前 revision / 链不一致
  NOVEL_STORY_BIBLE_DEPENDENCY_INVALID: 409,
  // 并发修改冲突：同一作品的写操作串行化后仍发生写冲突
  CONCURRENT_MODIFICATION: 409,
  NOT_FOUND: 404,
};

/** 错误码 → 对外文案。 */
const MESSAGE_BY_CODE: Record<AuthErrorCode, string> = {
  UNAUTHENTICATED: '未登录或登录已失效',
  // 账号不存在与密码错误必须使用**完全相同**的文案。
  INVALID_CREDENTIALS: '邮箱或密码不正确',
  ACCOUNT_DISABLED: '账号已停用',
  PASSWORD_CHANGE_REQUIRED: '首次登录必须先修改密码',
  INVALID_ORIGIN: '请求来源不受信任',
  RATE_LIMITED: '尝试过于频繁，请稍后再试',
  VALIDATION_FAILED: '请求参数不合法',
  // 越权与"操作者不存在"使用同一文案，避免泄露账号是否存在。
  FORBIDDEN: '没有权限执行该操作',
  // 稳定的专用错误码：不允许停用最后一个可用管理员
  LAST_ADMIN_PROTECTED: '不能停用最后一个可用管理员',
  // 稳定冲突错误：邮箱已被占用（不区分大小写，因为入库前已规范化）
  EMAIL_TAKEN: '该邮箱已被占用',
  // 稳定冲突错误：账号总数已达上限
  USER_LIMIT_REACHED: '账号数量已达上限',
  // 稳定冲突错误：同一作者下作品标题重复
  WORK_TITLE_TAKEN: '该作者下已存在同名作品',
  // 题材无效：规则包不存在或未启用
  INVALID_RULE_PACKAGE: '题材不可用',
  // 稳定冲突错误：同一作品同类型下实体名重复
  ENTITY_NAME_TAKEN: '同名实体已存在',
  // 稳定冲突错误：实体被引用，无法删除
  ENTITY_IN_USE: '该实体当前被引用，无法删除',
  // 实体类型不允许
  ENTITY_TYPE_NOT_ALLOWED: '不支持该实体类型',
  ITEM_EVENT_INVALID_TRANSITION: '当前物品状态不允许该操作',
  ITEM_EVENT_NOT_REVERSIBLE: '只能冲正当前最新且未被冲正的事件',
  ITEM_EVENT_IDEMPOTENCY_CONFLICT: '该幂等键已用于不同的事件内容',
  ITEM_EVENTS_CLOSED: '物品已删除，不能再追加或冲正事件',
  // 不要求客户端换 requestId，也不回显任何输入内容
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
  // 区分两种 409：一个是"候选不再适用"，一个是"已做出相反决定"
  CONTINUITY_FACT_DECISION_STALE: '该事实候选已过期：章节或版本已变化',
  CONTINUITY_FACT_ALREADY_DECIDED: '该事实候选已做出不同决定，不能改判',
  // 统一 404：不区分"没有审阅结果"与"不是你的"，避免探测
  REVIEW_NOT_FOUND: '审阅结果不存在',
  // 统一 404：不区分"没有 continuity 审阅"与"不是你的"，避免探测
  CONTINUITY_REVIEW_NOT_FOUND: '连续性审阅结果不存在',
  // 统一 404：不区分"问题不存在"与"不是你的"，避免探测
  CONTINUITY_ISSUE_NOT_FOUND: '连续性问题不存在',
  // 首次处置不可改判
  CONTINUITY_ISSUE_DISPOSITION_CONFLICT: '该连续性问题已做出不同处置，不能改判',
  // 问题已被处置：不能再生成修订草稿
  CONTINUITY_REVISION_ISSUE_NOT_OPEN: '该连续性问题已处置，不能再生成修订草稿',
  // 生成后来源链已变化：不覆盖、不重试，零写入
  CONTINUITY_REVISION_SOURCE_CHANGED: '修订来源已变化，请重新生成修订草稿',
  // 统一 404：不区分"尚未生成"与"不是你的"
  CONTINUITY_REVISION_CANDIDATE_NOT_FOUND: '该连续性问题还没有修订候选',
  // 同样统一 404，不区分"尚未生成"与"不是你的"
  SUMMARY_NOT_FOUND: '章节摘要不存在',
  // 统一 404，不区分"不存在"与"不是当前作者"
  NOVEL_RUN_NOT_FOUND: '小说创作问答不存在',
  NOVEL_RUN_VERSION_CONFLICT: '问答版本已更新，请刷新后重试',
  NOVEL_RUN_ANSWER_CONFLICT: '该版本已提交过不同回答，请刷新后重试',
  NOVEL_RUN_INVALID_STATE: '当前状态不允许该操作',
  // 故事候选：不区分"不存在"与"不属于当前作者 / run"
  NOVEL_ARTIFACT_NOT_FOUND: '故事候选不存在',
  NOVEL_ARTIFACT_VERSION_CONFLICT: '故事候选已变化，请重新读取',
  NOVEL_ARTIFACT_DECISION_STALE: '故事候选已不是可决策的当前版本',
  NOVEL_ARTIFACT_ALREADY_DECIDED: '该故事候选已做出不同决定',
  NOVEL_ARTIFACT_ALREADY_APPROVED: '故事候选已批准，不能继续生成新版本',
  NOVEL_ARTIFACT_DEPENDENCY_REQUIRED: '缺少已批准的前置故事候选',
  // 绑定：统一 404，不区分"不存在"与"不是当前作者"
  WORK_NOT_FOUND: '作品不存在',
  NOVEL_RUN_NOT_COMPLETED: '规划尚未完成，不能绑定作品',
  NOVEL_RUN_ALREADY_BOUND: '该规划已绑定作品，不能改绑',
  WORK_ALREADY_BOUND: '该作品已由其它规划初始化',
  NOVEL_RUN_WORK_BINDING_CONFLICT: '绑定发生并发冲突，请刷新后重试',
  NOVEL_RUN_WORK_BINDING_NOT_FOUND: '作品绑定不存在',
  // Story Bible：统一 404，不区分"不存在"与"不是当前作者"
  NOVEL_STORY_BIBLE_NOT_FOUND: '故事设定集不存在',
  NOVEL_STORY_BIBLE_CONFLICT: '故事设定集已初始化，不能重复投影',
  NOVEL_STORY_BIBLE_DEPENDENCY_INVALID: '故事设定集的来源已变化或不完整，请重新读取',
  // 并发修改冲突
  CONCURRENT_MODIFICATION: '数据已被其他操作修改，请重试',
  NOT_FOUND: '资源不存在',
};

/** 认证领域错误。 */
export class AuthError extends Error {
  readonly code: AuthErrorCode;
  readonly status: number;
  /**
   * 允许对外暴露的结构化附加信息。
   *
   * 仅用于**安全摘要**类信息（例如「该实体被哪些实体引用」的名称与类型），
   * 绝不允许放属性值、秘密、正文等业务内容。
   * 未提供时响应体与历史版本完全一致。
   */
  private readonly publicDetails?: Record<string, unknown>;

  constructor(code: AuthErrorCode, detail?: string, publicDetails?: Record<string, unknown>) {
    super(detail === undefined ? MESSAGE_BY_CODE[code] : `${MESSAGE_BY_CODE[code]}：${detail}`);
    this.name = 'AuthError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    if (publicDetails !== undefined) {
      this.publicDetails = publicDetails;
    }
  }

  /** 对外响应体（不含任何内部细节）。 */
  toBody(): { error: { code: AuthErrorCode; message: string; [key: string]: unknown } } {
    return {
      error: {
        code: this.code,
        message: MESSAGE_BY_CODE[this.code],
        ...(this.publicDetails ?? {}),
      },
    };
  }
}

/** 判断任意异常是否为 AuthError。 */
export function isAuthError(error: unknown): error is AuthError {
  return error instanceof AuthError;
}
