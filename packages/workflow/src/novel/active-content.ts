/**
 * 纯文本主动内容扫描（C1-C-A-REV-01）。
 *
 * 目标：
 * - 把「HTML / slash 分隔属性 / 注释 / javascript: 伪协议」与「Markdown / SQL /
 *   Prisma / 路径 / shell / tool / prompt / model」拆成可复用的纯函数；
 * - 所有 Agent 的字符串输出都走同一套规则，避免各写一份弱正则；
 * - 规则只做判定，不回显原文、不抛错，调用方决定错误码与路径。
 *
 * 边界：
 * - 无任何依赖、无 IO、无随机数 / 时钟；
 * - `UNSAFE_ACTIVE_CONTENT_PATTERNS` 与 Story Bible 既有规则逐条等价，
 *   只收紧、不放松；
 * - `UNSAFE_PLAIN_TEXT_PATTERNS` 是 Agent 输出额外需要的指令 / 稿件 / 密钥规则。
 */

/** 主动内容：HTML 标签、slash 分隔属性、注释与伪协议。 */
export const UNSAFE_ACTIVE_CONTENT_PATTERNS: readonly RegExp[] = [
  // HTML 注释
  /<!--/,
  // 标准标签：<script>、</script>、<img src=x onerror=...>、<br/>
  /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\/?>/i,
  // slash 分隔属性：<svg/onload=...>、<a/href=...>
  /<[a-z][a-z0-9-]*\/[a-z][^>]*>/i,
  // javascript: 伪协议（允许字符间空白）
  /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i,
];

/** 普通文本中的指令 / 稿件 / 密钥标记（Agent 输出额外需要）。 */
export const UNSAFE_PLAIN_TEXT_PATTERNS: readonly RegExp[] = [
  // Markdown 标题或代码围栏
  /^[ \t]*#{1,6}[ \t]/m,
  /```/,
  // SQL
  /\b(?:select|insert|update|delete|drop|alter|truncate)\b[^\n]{0,80}\b(?:from|into|table|set|where)\b/i,
  // Prisma / 原始查询
  /\bprisma\.|\$queryRaw|\$executeRaw/i,
  // 文件路径
  /(?:^|[\s"'（(])(?:[A-Za-z]:[\\/]|\\\\|\.\.\/|\/(?:etc|proc|tmp|var|home)\/)/,
  // shell 片段
  /\$\(|`|\|\||&&|\brm\s+-rf\b|\bsudo\b/,
  // tool 名 / 下一步 / 数据库写入意图
  /\bnovel\.[a-z][a-z0-9._-]*|artifact\.request_approval|(?:concept|world|characters|plot|outline\.\w+)\.generate/i,
  /下一步(?:工具|动作)|调用工具|执行工具|写入数据库|写数据库|正式写入|提交到数据库/,
  // 密钥 / 会话材料
  /\bapi[\s_-]?key\b|\bcookie\b|\bbearer\s+[a-z0-9._-]+/i,
  // 正文 / 对白稿 / Story Bible / 大纲替代稿
  /以下是正文|正文如下|正文片段|章节正文|正文草稿|正文候选|完整对白|对白稿|台词稿/i,
  /\bstory\s+bible\b|故事圣经/i,
  /分卷大纲|全书分卷结构|替代分卷|替代章节大纲|章节大纲替代|volume\s+outline/i,
  /\b(?:prompt|provider|model)\b/i,
];

/** 是否包含主动内容（HTML / slash 属性 / 注释 / javascript:）。 */
export function containsUnsafeActiveContent(value: string): boolean {
  return UNSAFE_ACTIVE_CONTENT_PATTERNS.some((pattern) => pattern.test(value));
}

/** 是否包含主动内容或普通文本禁止标记。 */
export function containsUnsafePlainText(value: string): boolean {
  return (
    containsUnsafeActiveContent(value) ||
    UNSAFE_PLAIN_TEXT_PATTERNS.some((pattern) => pattern.test(value))
  );
}
