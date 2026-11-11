'use client';

/**
 * C1-B-D-C-E：Work 级 Story Bible 只读查看。
 *
 * - 只调用 `fetchStoryBible*`，不直接 fetch、不消费 unknown JSON；
 * - manifest / versions / selected manifest / nodes 各自独立单调序号 +
 *   AbortController，旧响应不得覆盖新选择；
 * - 不提供编辑、保存、恢复、撤销、diff 或自动 revision。
 */

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  fetchStoryBible,
  fetchStoryBibleNodes,
  fetchStoryBibleVersion,
  fetchStoryBibleVersions,
  formatDateTime,
  messageOf,
  type StoryBibleManifest,
  type StoryBibleNode,
  type StoryBibleVersion,
} from '@/lib/api';
import {
  STORY_BIBLE_READ_ONLY_NOTICE,
  formatStoryBibleMetadata,
  invalidateStoryBibleDownstreamRequests,
  isStaleStoryBibleResponse,
  isStoryBibleMissingError,
  storyBibleDigestPrefix,
  storyBibleNodeTypeLabel,
  storyBibleNodesDisplayState,
  storyBibleNodesInServerOrder,
  storyBibleParentText,
  storyBibleSelectedVersionText,
  storyBibleSourceItems,
  storyBibleVersionDetailState,
  storyBibleVersionOptionText,
  storyBibleVersionText,
  storyBibleVersionsNotice,
  storyBibleVersionsState,
  type StoryBibleDownstreamState,
} from '@/lib/novel-story-bible-view';
import { handleSessionError } from '@/lib/session-errors';
import { logoutAndRedirect, useRequireSession } from '@/lib/use-session';

const BODY_STYLE = { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } as const;

export default function StoryBiblePage(): React.ReactElement {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const { state, refreshSession } = useRequireSession({ role: 'author' });
  const workId = params.id;

  const [manifest, setManifest] = useState<StoryBibleManifest | null>(null);
  const [manifestLoading, setManifestLoading] = useState(true);
  const [manifestError, setManifestError] = useState('');
  const [missing, setMissing] = useState(false);

  const [versions, setVersions] = useState<readonly StoryBibleVersion[]>([]);

  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [selectedManifest, setSelectedManifest] = useState<StoryBibleVersion | null>(null);

  const [nodes, setNodes] = useState<readonly StoryBibleNode[]>([]);

  const [downstream, setDownstream] = useState<StoryBibleDownstreamState>({
    versionsLoading: true,
    selectedManifestLoading: false,
    nodesLoading: false,
    versionsFailed: false,
    selectedManifestError: '',
    nodesError: '',
  });
  const {
    versionsLoading,
    selectedManifestLoading,
    nodesLoading,
    versionsFailed,
    selectedManifestError,
    nodesError,
  } = downstream;

  const manifestSeqRef = useRef(0);
  const versionsSeqRef = useRef(0);
  const selectedSeqRef = useRef(0);
  const nodesSeqRef = useRef(0);
  const manifestControllerRef = useRef<AbortController | null>(null);
  const versionsControllerRef = useRef<AbortController | null>(null);
  const selectedControllerRef = useRef<AbortController | null>(null);
  const nodesControllerRef = useRef<AbortController | null>(null);

  const loadNodes = useCallback(
    async (versionNo: number): Promise<void> => {
      nodesSeqRef.current += 1;
      const seq = nodesSeqRef.current;
      nodesControllerRef.current?.abort();
      const controller = new AbortController();
      nodesControllerRef.current = controller;
      setNodes([]);
      setDownstream((previous) => ({
        ...previous,
        nodesLoading: true,
        nodesError: '',
      }));
      try {
        const result = await fetchStoryBibleNodes(workId, versionNo, {
          signal: controller.signal,
        });
        if (isStaleStoryBibleResponse(seq, nodesSeqRef.current)) {
          return;
        }
        setNodes(storyBibleNodesInServerOrder(result.nodes));
      } catch (caught) {
        if (isStaleStoryBibleResponse(seq, nodesSeqRef.current)) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        setDownstream((previous) => ({
          ...previous,
          nodesError: messageOf(caught),
        }));
      } finally {
        if (!isStaleStoryBibleResponse(seq, nodesSeqRef.current)) {
          setDownstream((previous) => ({ ...previous, nodesLoading: false }));
        }
      }
    },
    [workId, router],
  );

  const loadVersion = useCallback(
    async (versionNo: number): Promise<void> => {
      selectedSeqRef.current += 1;
      const seq = selectedSeqRef.current;
      selectedControllerRef.current?.abort();
      const controller = new AbortController();
      selectedControllerRef.current = controller;
      setSelectedManifest(null);
      setDownstream((previous) => ({
        ...previous,
        selectedManifestLoading: true,
        selectedManifestError: '',
      }));
      try {
        const version = await fetchStoryBibleVersion(workId, versionNo, {
          signal: controller.signal,
        });
        if (isStaleStoryBibleResponse(seq, selectedSeqRef.current)) {
          return;
        }
        setSelectedManifest(version);
      } catch (caught) {
        if (isStaleStoryBibleResponse(seq, selectedSeqRef.current)) {
          return;
        }
        if (handleSessionError(caught, router)) {
          return;
        }
        setDownstream((previous) => ({
          ...previous,
          selectedManifestError: messageOf(caught),
        }));
      } finally {
        if (!isStaleStoryBibleResponse(seq, selectedSeqRef.current)) {
          setDownstream((previous) => ({ ...previous, selectedManifestLoading: false }));
        }
      }
    },
    [workId, router],
  );

  const loadVersions = useCallback(async (): Promise<void> => {
    versionsSeqRef.current += 1;
    const seq = versionsSeqRef.current;
    versionsControllerRef.current?.abort();
    const controller = new AbortController();
    versionsControllerRef.current = controller;
    setDownstream((previous) => ({
      ...previous,
      versionsLoading: true,
      versionsFailed: false,
    }));
    try {
      const list = await fetchStoryBibleVersions(workId, { signal: controller.signal });
      if (isStaleStoryBibleResponse(seq, versionsSeqRef.current)) {
        return;
      }
      setVersions(list);
      setDownstream((previous) => ({ ...previous, versionsFailed: false }));
    } catch (caught) {
      if (isStaleStoryBibleResponse(seq, versionsSeqRef.current)) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      setVersions([]);
      setDownstream((previous) => ({ ...previous, versionsFailed: true }));
    } finally {
      if (!isStaleStoryBibleResponse(seq, versionsSeqRef.current)) {
        setDownstream((previous) => ({ ...previous, versionsLoading: false }));
      }
    }
  }, [workId, router]);

  const loadManifest = useCallback(async (): Promise<void> => {
    manifestSeqRef.current += 1;
    const seq = manifestSeqRef.current;
    manifestControllerRef.current?.abort();
    const controller = new AbortController();
    manifestControllerRef.current = controller;
    // 刷新 manifest 时作废所有下游在途请求，避免旧版本响应晚到后覆盖新选择。
    versionsSeqRef.current += 1;
    versionsControllerRef.current?.abort();
    selectedSeqRef.current += 1;
    selectedControllerRef.current?.abort();
    nodesSeqRef.current += 1;
    nodesControllerRef.current?.abort();
    // abort 不是失败：三路 loading 立即归零并清掉局部错误，避免旧请求 finally 被
    // stale 跳过后留下永久 spinner；已展示的数据保留，仅 404 分支显式清空。
    setDownstream((previous) => invalidateStoryBibleDownstreamRequests(previous));
    setManifestLoading(true);
    setManifestError('');
    try {
      const detail = await fetchStoryBible(workId, { signal: controller.signal });
      if (isStaleStoryBibleResponse(seq, manifestSeqRef.current)) {
        return;
      }
      setManifest(detail);
      setMissing(false);
      setSelectedVersion(detail.currentVersion);
      setSelectedManifest(detail.version);
      setDownstream((previous) => ({
        ...previous,
        selectedManifestLoading: false,
        selectedManifestError: '',
      }));
      void refreshSession();
      void loadVersions();
      void loadNodes(detail.currentVersion);
    } catch (caught) {
      if (isStaleStoryBibleResponse(seq, manifestSeqRef.current)) {
        return;
      }
      if (handleSessionError(caught, router)) {
        return;
      }
      if (isStoryBibleMissingError(caught)) {
        setMissing(true);
        setManifest(null);
        setSelectedVersion(null);
        setSelectedManifest(null);
        setNodes([]);
        setVersions([]);
        setDownstream((previous) => invalidateStoryBibleDownstreamRequests(previous));
        return;
      }
      setManifestError(messageOf(caught));
    } finally {
      if (!isStaleStoryBibleResponse(seq, manifestSeqRef.current)) {
        setManifestLoading(false);
      }
    }
  }, [workId, router, refreshSession, loadVersions, loadNodes]);

  useEffect(() => {
    if (state.status !== 'ready') {
      return;
    }
    void loadManifest();
    return () => {
      manifestSeqRef.current += 1;
      versionsSeqRef.current += 1;
      selectedSeqRef.current += 1;
      nodesSeqRef.current += 1;
      manifestControllerRef.current?.abort();
      versionsControllerRef.current?.abort();
      selectedControllerRef.current?.abort();
      nodesControllerRef.current?.abort();
    };
  }, [state.status, loadManifest]);

  const handleSelectVersion = (value: string): void => {
    const versionNo = Number(value);
    if (!Number.isSafeInteger(versionNo) || versionNo < 1) {
      return;
    }
    if (versionNo === selectedVersion) {
      return;
    }
    setSelectedVersion(versionNo);
    void loadVersion(versionNo);
    void loadNodes(versionNo);
  };

  const handleRefresh = (): void => {
    void loadManifest();
  };

  const versionsState = storyBibleVersionsState(versions.length, versionsFailed, versionsLoading);
  const versionOptions =
    versions.length > 0
      ? versions.map((version) => version.versionNo)
      : manifest === null
        ? []
        : [manifest.currentVersion];

  const activeVersion =
    selectedManifest ??
    (manifest !== null && selectedVersion === manifest.currentVersion ? manifest.version : null);

  // loading 已归零但 activeVersion 仍为空时只能判定为不可用，不能当作仍在读取。
  const versionDetailState = storyBibleVersionDetailState(
    activeVersion !== null,
    selectedManifestLoading,
    selectedManifestError !== '',
  );
  const nodesState = storyBibleNodesDisplayState(nodesLoading, nodesError !== '', nodes.length);

  if (state.status === 'loading') {
    return (
      <main className="page">
        <p className="hint" role="status">
          正在加载…
        </p>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="toolbar">
        <div>
          <Link href={`/works/${workId}`} className="back-link" data-testid="back-to-work">
            ← 返回作品
          </Link>
          <h1>
            Story Bible
            {manifest === null ? '' : ` · 版本 v${manifest.currentVersion}`}
          </h1>
        </div>
        <div>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleRefresh}
            disabled={manifestLoading}
            data-testid="story-bible-refresh"
          >
            刷新
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void logoutAndRedirect(router)}
            data-testid="logout"
          >
            退出登录
          </button>
        </div>
      </div>

      <p className="hint" data-testid="story-bible-readonly">
        {STORY_BIBLE_READ_ONLY_NOTICE}
      </p>

      {missing ? (
        <div className="card" data-testid="story-bible-missing">
          <h2>尚未生成故事设定集</h2>
          <p className="hint">该作品尚未生成故事设定集。</p>
          <Link href={`/works/${workId}`} className="btn-secondary">
            返回作品
          </Link>
        </div>
      ) : null}

      {manifestError === '' ? null : (
        <div className="card">
          <p className="alert alert--error" role="alert" data-testid="story-bible-error">
            {manifestError}
          </p>
          <p className="hint">请稍后重试，或返回作品页。</p>
        </div>
      )}

      {manifestLoading && manifest === null ? (
        <p className="hint" role="status">
          正在读取故事设定集…
        </p>
      ) : null}

      {manifest === null || missing ? null : (
        <>
          <div className="card">
            <h2>版本信息</h2>
            <dl className="kv">
              <dt>当前版本</dt>
              <dd data-testid="story-bible-current-version">v{manifest.currentVersion}</dd>
              <dt>查看版本</dt>
              <dd data-testid="story-bible-selected-version">
                {selectedVersion === null
                  ? '—'
                  : storyBibleSelectedVersionText(selectedVersion, manifest.currentVersion)}
              </dd>
              <dt>更新时间</dt>
              <dd>{formatDateTime(manifest.updatedAt)}</dd>
              <dt>来源摘要</dt>
              <dd>
                {versionDetailState === 'loading' ? (
                  <span className="hint" role="status">
                    正在读取版本信息…
                  </span>
                ) : versionDetailState === 'unavailable' ? (
                  <span className="hint" data-testid="story-bible-version-unavailable">
                    版本信息暂不可用
                  </span>
                ) : activeVersion === null ? null : (
                  <>
                    <code data-testid="story-bible-digest">
                      {storyBibleDigestPrefix(activeVersion.sourceDigest)}
                    </code>
                    <details>
                      <summary className="hint">查看完整摘要</summary>
                      <code style={{ wordBreak: 'break-all' }}>{activeVersion.sourceDigest}</code>
                    </details>
                  </>
                )}
              </dd>
              <dt>来源</dt>
              <dd>
                {versionDetailState === 'loading' ? (
                  <span className="hint" role="status">
                    正在读取版本信息…
                  </span>
                ) : versionDetailState === 'unavailable' ? (
                  <span className="hint" data-testid="story-bible-sources-unavailable">
                    版本信息暂不可用
                  </span>
                ) : activeVersion === null ? null : (
                  <ul className="kv-list" data-testid="story-bible-sources">
                    {storyBibleSourceItems(activeVersion.sources).map((item) => (
                      <li key={item.key}>
                        <strong>{item.label}</strong>
                        <span className="hint"> {item.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </dl>
            {selectedManifestError === '' ? null : (
              <p
                className="alert alert--error"
                role="alert"
                data-testid="story-bible-version-error"
              >
                {selectedManifestError}
              </p>
            )}
            {versionDetailState === 'unavailable' && selectedVersion !== null ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void loadVersion(selectedVersion)}
              >
                重试读取版本
              </button>
            ) : null}
          </div>

          <div className="card">
            <h2>版本历史</h2>
            {versionOptions.length === 0 ? (
              <p className="hint">暂无可用版本。</p>
            ) : (
              <label className="hint">
                选择版本{' '}
                <select
                  value={selectedVersion ?? manifest.currentVersion}
                  onChange={(event) => handleSelectVersion(event.target.value)}
                  disabled={versionsFailed}
                  data-testid="story-bible-version-select"
                >
                  {versionOptions.map((versionNo) => (
                    <option key={versionNo} value={versionNo}>
                      {storyBibleVersionOptionText(versionNo, manifest.currentVersion)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {versionsState === 'ready' ? (
              <p className="hint">
                {storyBibleVersionText(manifest.currentVersion, manifest.currentVersion)}
                ；历史版本共 {Math.max(versions.length - 1, 0)} 个。
              </p>
            ) : (
              <p
                className={versionsState === 'unavailable' ? 'alert alert--error' : 'hint'}
                role={versionsState === 'loading' ? 'status' : undefined}
                data-testid="story-bible-versions-notice"
              >
                {storyBibleVersionsNotice(versionsState)}
              </p>
            )}
            {versionsState === 'unavailable' ? (
              <button type="button" className="btn-secondary" onClick={() => void loadVersions()}>
                重试版本列表
              </button>
            ) : null}
          </div>

          <div className="card">
            <h2>节点（{nodes.length}）</h2>
            {nodesState === 'loading' ? (
              <p className="hint" role="status">
                正在读取节点…
              </p>
            ) : null}
            {nodesState === 'unavailable' ? (
              <>
                <p className="hint" data-testid="story-bible-nodes-unavailable">
                  节点暂不可用
                </p>
                {nodesError === '' ? null : (
                  <p
                    className="alert alert--error"
                    role="alert"
                    data-testid="story-bible-nodes-error"
                  >
                    {nodesError}
                  </p>
                )}
                {selectedVersion === null ? null : (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void loadNodes(selectedVersion)}
                  >
                    重试读取节点
                  </button>
                )}
              </>
            ) : null}
            {nodes.map((item) => (
              <article
                key={item.nodeId}
                className="card card--inner"
                data-testid="story-bible-node"
              >
                <h3>
                  {storyBibleNodeTypeLabel(item.nodeType)} · {item.title}
                </h3>
                <dl className="kv">
                  <dt>类型</dt>
                  <dd>
                    {storyBibleNodeTypeLabel(item.nodeType)}
                    <span className="hint">（{item.nodeType}）</span>
                  </dd>
                  <dt>Key</dt>
                  <dd>
                    <code>{item.nodeKey}</code>
                  </dd>
                  <dt>父节点</dt>
                  <dd>{storyBibleParentText(item.parentKey)}</dd>
                  <dt>排序</dt>
                  <dd>{item.ordinal}</dd>
                  <dt>标题</dt>
                  <dd>{item.title}</dd>
                  <dt>正文</dt>
                  <dd>
                    <p style={BODY_STYLE}>{item.body}</p>
                  </dd>
                  <dt>Metadata</dt>
                  <dd>
                    <pre style={{ ...BODY_STYLE, margin: 0 }}>
                      {formatStoryBibleMetadata(item.metadata)}
                    </pre>
                  </dd>
                  <dt>创建时间</dt>
                  <dd>{formatDateTime(item.createdAt)}</dd>
                </dl>
              </article>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
