'use client';

/**
 * 动态问答页（C1-A）+ 故事创意候选确认（C1-B-A3）+ 世界观候选确认（C1-B-B1-B2）
 * + 人物候选确认（C1-B-B2-C）+ Plot 候选确认（C1-B-B3-C）
 * + 全书 / 分卷 / 章节大纲候选确认（C1-B-C-E）。
 *
 * 行为边界：
 * - 轮询节奏 1s → 2s → 5s；页面隐藏时暂停，重新可见时立即刷新并重置退避；
 * - run / Concept / World / Characters / Plot / Master / Volume / Chapter 使用**各自独立的
 *   单调序号 + AbortController**：旧响应晚返回不得覆盖新 run / 新 revision / 新候选；
 * - 回答 / 决策提交使用服务端 `version` 与 `revisionNo` 乐观并发：
 *   冲突只提示并重新拉取，不用本地输入覆盖服务端状态；
 * - 决策按钮只在 run `waiting_approval` + 候选 `pending_approval` 时出现；
 *   同一候选的批准 / 退回复用一个 in-flight ref，双击只发一个请求；
 * - 问题 / 选项 / 候选内容全部按纯文本渲染，不使用 `dangerouslySetInnerHTML`；
 * - 不把目标、回答、候选、runId 之外的内部字段写入 URL / localStorage。
 */

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import {
  ApiError,
  cancelNovelRun,
  decideChapterOutlineArtifact,
  decideCharactersArtifact,
  decideConceptArtifact,
  decideMasterOutlineArtifact,
  decidePlotArtifact,
  decideVolumeOutlineArtifact,
  decideWorldArtifact,
  fetchChapterOutlineArtifact,
  fetchCharactersArtifact,
  fetchConceptArtifact,
  fetchMasterOutlineArtifact,
  fetchNovelRun,
  fetchNovelRunWorkBinding,
  fetchPlotArtifact,
  fetchVolumeOutlineArtifact,
  fetchWorks,
  fetchWorldArtifact,
  formatDateTime,
  initializeNovelRunWork,
  messageOf,
  submitNovelRunAnswer,
  type ChapterCharactersArtifact,
  type ChapterCharactersDecisionValue,
  type ChapterConceptArtifact,
  type ChapterConceptDecisionValue,
  type ChapterOutlineArtifact,
  type ChapterPlotArtifact,
  type ChapterPlotDecisionValue,
  type ChapterWorldArtifact,
  type ChapterWorldDecisionValue,
  type MasterOutlineArtifact,
  type NovelRunView,
  type NovelRunWorkBinding,
  type OutlineDecisionValue,
  type VolumeOutlineArtifact,
  type WorkSummary,
} from '@/lib/api';
import {
  CHARACTERS_WAITING_NOTICE,
  canDecideCharactersArtifact,
  characterRoleLabel,
  characterSecretText,
  charactersDecisionNotice,
  charactersStatusLabel,
  charactersStatusNotice,
  charactersVersionText,
  charactersWorldProvenanceText,
  isCharactersDecisionConflict,
  isCharactersMissingError,
  isStaleCharactersResponse,
  matchesApprovedWorld,
  resolveRelationshipTargetName,
  shouldLoadCharactersArtifact,
} from '@/lib/novel-characters-view';
import {
  canDecideConceptArtifact,
  conceptDecisionNotice,
  conceptStatusLabel,
  conceptStatusNotice,
  conceptVersionText,
  isConceptDecisionConflict,
  isConceptMissingError,
  isStaleResponse,
} from '@/lib/novel-concept-view';
import {
  WORLD_WAITING_NOTICE,
  canDecideWorldArtifact,
  isStaleWorldResponse,
  isWorldDecisionConflict,
  isWorldMissingError,
  shouldLoadWorldArtifact,
  worldDecisionNotice,
  worldStatusLabel,
  worldStatusNotice,
  worldVersionText,
} from '@/lib/novel-world-view';
import {
  PLOT_WAITING_NOTICE,
  canDecidePlotArtifact,
  isPlotDecisionConflict,
  isPlotMissingError,
  isStalePlotResponse,
  matchesApprovedCharacters,
  plotCharactersProvenanceText,
  plotDecisionNotice,
  plotStatusLabel,
  plotStatusNotice,
  plotVersionText,
  resolvePlotCharacterName,
  shouldLoadPlotArtifact,
  sortPlotTurningPoints,
} from '@/lib/novel-plot-view';
import {
  canDecideOutlineArtifact,
  chapterOutlineDecisionNotice,
  chapterOutlineProvenanceText,
  chapterOutlineStatusLabel,
  chapterOutlineStatusNotice,
  isOutlineDecisionConflict,
  isOutlineMissingError,
  isStaleOutlineResponse,
  masterOutlineDecisionNotice,
  masterOutlineProvenanceText,
  masterOutlineStatusLabel,
  masterOutlineStatusNotice,
  matchesApprovedMaster,
  matchesApprovedPlot,
  matchesApprovedVolume,
  outlineVersionText,
  resolveOutlineCharacterName,
  shouldLoadChapterOutline,
  shouldLoadMasterOutline,
  shouldLoadVolumeOutline,
  sortChapterOutlineScenes,
  sortChapterOutlineVolumes,
  sortMasterOutlineActs,
  sortVolumeOutlineVolumes,
  volumeOutlineDecisionNotice,
  volumeOutlineProvenanceText,
  volumeOutlineStatusLabel,
  volumeOutlineStatusNotice,
} from '@/lib/novel-outline-view';
import {
  canCancelNovelRun,
  isPageHidden,
  isTerminalNovelStatus,
  nextNovelPollDelay,
  novelStatusLabel,
  novelStatusNotice,
  shouldPollNovelRun,
} from '@/lib/novel-run-view';
import { handleSessionError } from '@/lib/session-errors';
import { useRequireSession } from '@/lib/use-session';
import {
  NOVEL_BINDING_READ_ERROR,
  NOVEL_BINDING_WAITING_NOTICE,
  NOVEL_BINDING_WORKS_EMPTY,
  NOVEL_BINDING_WORKS_ERROR,
  canInitializeNovelBinding,
  isNovelBindingMissingError,
  novelBindingArtifactText,
  novelBindingBoundAtText,
  novelBindingErrorText,
  novelBindingRevisionText,
  novelBindingWorkTitle,
  resolveNovelBindingAreaState,
} from '@/lib/novel-binding-view';

const MAX_ANSWER_LENGTH = 2000;
/** 候选 / 问题统一按纯文本渲染：保留换行，长串在窄屏允许断行。 */
const PLAIN_TEXT_STYLE: React.CSSProperties = {
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
};

export default function NovelRunPage(): React.ReactElement {
  const router = useRouter();
  const params = useParams<{ runId: string }>();
  const runId = params.runId;
  const { state } = useRequireSession({ role: 'author' });

  const [run, setRun] = useState<NovelRunView | null>(null);
  const [loadError, setLoadError] = useState('');
  /** 回答 / 决策 / 冲突后自增：重启轮询循环并立即重读 run + artifact。 */
  const [pollNonce, setPollNonce] = useState(0);

  const [concept, setConcept] = useState<ChapterConceptArtifact | null>(null);
  const [conceptLoading, setConceptLoading] = useState(true);
  const [conceptError, setConceptError] = useState('');
  const conceptLoadedRef = useRef(false);

  const [world, setWorld] = useState<ChapterWorldArtifact | null>(null);
  const [worldLoading, setWorldLoading] = useState(false);
  const [worldError, setWorldError] = useState('');
  const worldLoadedRef = useRef(false);

  const [characters, setCharacters] = useState<ChapterCharactersArtifact | null>(null);
  const [charactersLoading, setCharactersLoading] = useState(false);
  const [charactersError, setCharactersError] = useState('');
  const charactersLoadedRef = useRef(false);

  const [plot, setPlot] = useState<ChapterPlotArtifact | null>(null);
  const [plotLoading, setPlotLoading] = useState(false);
  const [plotError, setPlotError] = useState('');
  const plotLoadedRef = useRef(false);

  const [master, setMaster] = useState<MasterOutlineArtifact | null>(null);
  const [masterLoading, setMasterLoading] = useState(false);
  const [masterError, setMasterError] = useState('');
  const masterLoadedRef = useRef(false);

  const [volume, setVolume] = useState<VolumeOutlineArtifact | null>(null);
  const [volumeLoading, setVolumeLoading] = useState(false);
  const [volumeError, setVolumeError] = useState('');
  const volumeLoadedRef = useRef(false);

  const [chapter, setChapter] = useState<ChapterOutlineArtifact | null>(null);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [chapterError, setChapterError] = useState('');
  const chapterLoadedRef = useRef(false);

  const [deciding, setDeciding] = useState<ChapterConceptDecisionValue | null>(null);
  const [decisionError, setDecisionError] = useState('');
  const decisionInFlightRef = useRef(false);

  const [worldDeciding, setWorldDeciding] = useState<ChapterWorldDecisionValue | null>(null);
  const [worldDecisionError, setWorldDecisionError] = useState('');
  const worldDecisionInFlightRef = useRef(false);

  const [charactersDeciding, setCharactersDeciding] =
    useState<ChapterCharactersDecisionValue | null>(null);
  const [charactersDecisionError, setCharactersDecisionError] = useState('');
  const charactersDecisionInFlightRef = useRef(false);

  const [plotDeciding, setPlotDeciding] = useState<ChapterPlotDecisionValue | null>(null);
  const [plotDecisionError, setPlotDecisionError] = useState('');
  const plotDecisionInFlightRef = useRef(false);

  const [masterDeciding, setMasterDeciding] = useState<OutlineDecisionValue | null>(null);
  const [masterDecisionError, setMasterDecisionError] = useState('');
  const masterDecisionInFlightRef = useRef(false);

  const [volumeDeciding, setVolumeDeciding] = useState<OutlineDecisionValue | null>(null);
  const [volumeDecisionError, setVolumeDecisionError] = useState('');
  const volumeDecisionInFlightRef = useRef(false);

  const [chapterDeciding, setChapterDeciding] = useState<OutlineDecisionValue | null>(null);
  const [chapterDecisionError, setChapterDecisionError] = useState('');
  const chapterDecisionInFlightRef = useRef(false);

  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [notice, setNotice] = useState('');
  const submitInFlightRef = useRef(false);

  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const cancelInFlightRef = useRef(false);

  useEffect(() => {
    if (state.status !== 'ready') {
      return;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let runController: AbortController | null = null;
    let artifactController: AbortController | null = null;
    let worldController: AbortController | null = null;
    let charactersController: AbortController | null = null;
    let plotController: AbortController | null = null;
    let masterController: AbortController | null = null;
    let volumeController: AbortController | null = null;
    let chapterController: AbortController | null = null;
    let attempt = 0;
    /** run 请求序号。 */
    let seq = 0;
    /** artifact 请求序号：与 run 独立，旧 artifact 响应不能覆盖新 run。 */
    let artifactSeq = 0;
    /** World 请求序号：与 run / Concept 独立，旧 World 响应不能覆盖新候选。 */
    let worldSeq = 0;
    /** Characters 请求序号：与前三者独立，旧 Characters 响应不能覆盖新候选。 */
    let charactersSeq = 0;
    /** Plot 请求序号：与 run / Concept / World / Characters 独立。 */
    let plotSeq = 0;
    /** Master / Volume / Chapter 请求序号：与全部上游独立。 */
    let masterSeq = 0;
    let volumeSeq = 0;
    let chapterSeq = 0;

    const invalidateWorld = (): void => {
      worldController?.abort();
      worldSeq += 1;
    };

    const invalidateCharacters = (): void => {
      charactersController?.abort();
      charactersSeq += 1;
    };

    const invalidatePlot = (): void => {
      plotController?.abort();
      plotSeq += 1;
    };

    const invalidateMaster = (): void => {
      masterController?.abort();
      masterSeq += 1;
    };

    const invalidateVolume = (): void => {
      volumeController?.abort();
      volumeSeq += 1;
    };

    const invalidateChapter = (): void => {
      chapterController?.abort();
      chapterSeq += 1;
    };

    const clearChapterState = (): void => {
      setChapterLoading(false);
      setChapter(null);
      setChapterError('');
    };

    const clearVolumeAndBelow = (): void => {
      invalidateVolume();
      setVolumeLoading(false);
      setVolume(null);
      setVolumeError('');
      invalidateChapter();
      clearChapterState();
    };

    /** 上游未批准 / 缺失时作废全部下游候选，不用旧内容填充。 */
    const clearOutlines = (): void => {
      invalidateMaster();
      setMasterLoading(false);
      setMaster(null);
      setMasterError('');
      clearVolumeAndBelow();
    };

    /**
     * 八路序号统一判定：自身序号 + 全部上游序号任一被替换，响应整体丢弃。
     */
    const staleOutlineChain = (pairs: readonly (readonly [number, number])[]): boolean =>
      disposed || pairs.some(([atRead, current]) => isStaleOutlineResponse(atRead, current));

    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleNext = (): void => {
      // 隐藏时不排新 timer：恢复可见由 visibilitychange 立即补一次并重置退避。
      if (isPageHidden()) {
        return;
      }
      timer = setTimeout(() => {
        attempt += 1;
        void tick();
      }, nextNovelPollDelay(attempt));
    };

    const readWorld = async (
      runSeq: number,
      artifactSeqAtRead: number,
      conceptView: ChapterConceptArtifact,
    ): Promise<void> => {
      if (isPageHidden()) {
        return;
      }
      worldController?.abort();
      const currentWorld = ++worldSeq;
      worldController = new AbortController();
      if (!worldLoadedRef.current) {
        setWorldLoading(true);
      }
      try {
        const artifact = await fetchWorldArtifact(runId, {
          signal: worldController.signal,
        });
        // 三重序号判定：World 自身序号、run 序号、Concept 序号任一被替换都整体丢弃。
        if (
          disposed ||
          isStaleWorldResponse(currentWorld, worldSeq) ||
          isStaleResponse(runSeq, seq) ||
          isStaleResponse(artifactSeqAtRead, artifactSeq)
        ) {
          return;
        }
        // World 必须依赖当前展示的已批准 Concept 版本，不能展示旧依赖的候选。
        if (
          artifact.conceptArtifactId !== conceptView.artifactId ||
          artifact.conceptRevisionNo !== conceptView.revisionNo
        ) {
          return;
        }
        setWorld(artifact);
        setWorldError('');
        worldLoadedRef.current = true;
        setWorldLoading(false);
        if (shouldLoadCharactersArtifact(artifact.status)) {
          void readCharacters(runSeq, artifactSeqAtRead, currentWorld, artifact);
        } else {
          // 世界观未批准：作废在途人物 / Plot 请求，不用旧候选填充。
          invalidateCharacters();
          setCharactersLoading(false);
          setCharacters(null);
          setCharactersError('');
          invalidatePlot();
          setPlotLoading(false);
          setPlot(null);
          setPlotError('');
          clearOutlines();
        }
      } catch (error) {
        if (
          disposed ||
          isStaleWorldResponse(currentWorld, worldSeq) ||
          isStaleResponse(runSeq, seq) ||
          isStaleResponse(artifactSeqAtRead, artifactSeq)
        ) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        worldLoadedRef.current = true;
        setWorldLoading(false);
        if (isWorldMissingError(error)) {
          setWorld(null);
          setWorldError('');
          invalidateCharacters();
          setCharactersLoading(false);
          setCharacters(null);
          setCharactersError('');
          invalidatePlot();
          setPlotLoading(false);
          setPlot(null);
          setPlotError('');
          clearOutlines();
          return;
        }
        // 读取失败不清空已有候选：保留上一次成功内容，只显示局部错误。
        setWorldError(messageOf(error));
      }
    };

    const readCharacters = async (
      runSeq: number,
      artifactSeqAtRead: number,
      worldSeqAtRead: number,
      worldView: ChapterWorldArtifact,
    ): Promise<void> => {
      if (isPageHidden()) {
        return;
      }
      charactersController?.abort();
      const currentCharacters = ++charactersSeq;
      charactersController = new AbortController();
      if (!charactersLoadedRef.current) {
        setCharactersLoading(true);
      }
      try {
        const artifact = await fetchCharactersArtifact(runId, {
          signal: charactersController.signal,
        });
        // 四重序号判定：Characters、run、Concept、World 任一被替换都整体丢弃。
        if (
          disposed ||
          isStaleCharactersResponse(currentCharacters, charactersSeq) ||
          isStaleResponse(runSeq, seq) ||
          isStaleResponse(artifactSeqAtRead, artifactSeq) ||
          isStaleCharactersResponse(worldSeqAtRead, worldSeq)
        ) {
          return;
        }
        // Characters 必须依赖当前展示的已批准 World 版本，不能展示旧依赖的候选。
        if (!matchesApprovedWorld(artifact, worldView)) {
          return;
        }
        setCharacters(artifact);
        setCharactersError('');
        charactersLoadedRef.current = true;
        setCharactersLoading(false);
        if (shouldLoadPlotArtifact(artifact.status)) {
          void readPlot(runSeq, artifactSeqAtRead, worldSeqAtRead, currentCharacters, artifact);
        } else {
          // 人物未批准：作废在途 Plot 请求，不用旧候选填充。
          invalidatePlot();
          setPlotLoading(false);
          setPlot(null);
          setPlotError('');
          clearOutlines();
        }
      } catch (error) {
        if (
          disposed ||
          isStaleCharactersResponse(currentCharacters, charactersSeq) ||
          isStaleResponse(runSeq, seq) ||
          isStaleResponse(artifactSeqAtRead, artifactSeq) ||
          isStaleCharactersResponse(worldSeqAtRead, worldSeq)
        ) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        charactersLoadedRef.current = true;
        setCharactersLoading(false);
        if (isCharactersMissingError(error)) {
          setCharacters(null);
          setCharactersError('');
          invalidatePlot();
          setPlotLoading(false);
          setPlot(null);
          setPlotError('');
          clearOutlines();
          return;
        }
        // 读取失败不清空已加载角色候选：保留上一次成功内容，只显示局部错误。
        setCharactersError(messageOf(error));
      }
    };

    const readPlot = async (
      runSeq: number,
      artifactSeqAtRead: number,
      worldSeqAtRead: number,
      charactersSeqAtRead: number,
      charactersView: ChapterCharactersArtifact,
    ): Promise<void> => {
      if (isPageHidden()) {
        return;
      }
      plotController?.abort();
      const currentPlot = ++plotSeq;
      plotController = new AbortController();
      if (!plotLoadedRef.current) {
        setPlotLoading(true);
      }
      try {
        const artifact = await fetchPlotArtifact(runId, {
          approvedCharacterKeys: charactersView.content.characters.map(
            (character) => character.characterKey,
          ),
          signal: plotController.signal,
        });
        // 五路序号判定：Plot、run、Concept、World、Characters 任一被替换都整体丢弃。
        if (
          disposed ||
          isStalePlotResponse(currentPlot, plotSeq) ||
          isStaleResponse(runSeq, seq) ||
          isStaleResponse(artifactSeqAtRead, artifactSeq) ||
          isStalePlotResponse(worldSeqAtRead, worldSeq) ||
          isStalePlotResponse(charactersSeqAtRead, charactersSeq)
        ) {
          return;
        }
        // Plot 必须依赖当前展示的已批准 Characters 版本，不能展示旧依赖的候选。
        if (!matchesApprovedCharacters(artifact, charactersView)) {
          return;
        }
        setPlot(artifact);
        setPlotError('');
        plotLoadedRef.current = true;
        setPlotLoading(false);
        if (shouldLoadMasterOutline(artifact.status)) {
          // 只有已批准 Plot 才触发全书结构读取：依赖链在这里显式推进。
          void readMaster(
            runSeq,
            artifactSeqAtRead,
            worldSeqAtRead,
            charactersSeqAtRead,
            currentPlot,
            artifact,
            charactersView.content.characters.map((character) => character.characterKey),
          );
        } else {
          // Plot 未批准：作废全部下游大纲候选。
          clearOutlines();
        }
      } catch (error) {
        if (
          disposed ||
          isStalePlotResponse(currentPlot, plotSeq) ||
          isStaleResponse(runSeq, seq) ||
          isStaleResponse(artifactSeqAtRead, artifactSeq) ||
          isStalePlotResponse(worldSeqAtRead, worldSeq) ||
          isStalePlotResponse(charactersSeqAtRead, charactersSeq)
        ) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        plotLoadedRef.current = true;
        setPlotLoading(false);
        if (isPlotMissingError(error)) {
          setPlot(null);
          setPlotError('');
          clearOutlines();
          return;
        }
        // 读取失败不清空已加载 Plot 候选：保留上一次成功内容，只显示局部错误。
        setPlotError(messageOf(error));
      }
    };

    const readMaster = async (
      runSeq: number,
      artifactSeqAtRead: number,
      worldSeqAtRead: number,
      charactersSeqAtRead: number,
      plotSeqAtRead: number,
      plotView: ChapterPlotArtifact,
      approvedCharacterKeys: readonly string[],
    ): Promise<void> => {
      if (isPageHidden()) {
        return;
      }
      masterController?.abort();
      const currentMaster = ++masterSeq;
      masterController = new AbortController();
      if (!masterLoadedRef.current) {
        setMasterLoading(true);
      }
      const stale = (): boolean =>
        staleOutlineChain([
          [currentMaster, masterSeq],
          [runSeq, seq],
          [artifactSeqAtRead, artifactSeq],
          [worldSeqAtRead, worldSeq],
          [charactersSeqAtRead, charactersSeq],
          [plotSeqAtRead, plotSeq],
        ]);
      try {
        const artifact = await fetchMasterOutlineArtifact(runId, {
          approvedCharacterKeys,
          signal: masterController.signal,
        });
        if (stale()) {
          return;
        }
        // 全书结构必须依赖当前展示的已批准 Plot，旧依赖的候选一律不展示。
        if (!matchesApprovedPlot(artifact, plotView)) {
          setMasterLoading(false);
          setMaster(null);
          setMasterError('');
          clearVolumeAndBelow();
          return;
        }
        setMaster(artifact);
        setMasterError('');
        masterLoadedRef.current = true;
        setMasterLoading(false);
        if (shouldLoadVolumeOutline(artifact.status)) {
          void readVolume(
            runSeq,
            artifactSeqAtRead,
            worldSeqAtRead,
            charactersSeqAtRead,
            plotSeqAtRead,
            currentMaster,
            artifact,
            approvedCharacterKeys,
          );
        } else {
          // 全书结构未批准：作废分卷 / 章节候选。
          invalidateVolume();
          setVolumeLoading(false);
          setVolume(null);
          setVolumeError('');
          invalidateChapter();
          clearChapterState();
        }
      } catch (error) {
        if (stale()) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        masterLoadedRef.current = true;
        setMasterLoading(false);
        if (isOutlineMissingError(error)) {
          setMaster(null);
          setMasterError('');
          clearVolumeAndBelow();
          return;
        }
        // 读取失败不清空已加载候选：保留上一次成功内容，只显示局部错误。
        setMasterError(messageOf(error));
      }
    };

    const readVolume = async (
      runSeq: number,
      artifactSeqAtRead: number,
      worldSeqAtRead: number,
      charactersSeqAtRead: number,
      plotSeqAtRead: number,
      masterSeqAtRead: number,
      masterView: MasterOutlineArtifact,
      approvedCharacterKeys: readonly string[],
    ): Promise<void> => {
      if (isPageHidden()) {
        return;
      }
      volumeController?.abort();
      const currentVolume = ++volumeSeq;
      volumeController = new AbortController();
      if (!volumeLoadedRef.current) {
        setVolumeLoading(true);
      }
      const stale = (): boolean =>
        staleOutlineChain([
          [currentVolume, volumeSeq],
          [runSeq, seq],
          [artifactSeqAtRead, artifactSeq],
          [worldSeqAtRead, worldSeq],
          [charactersSeqAtRead, charactersSeq],
          [plotSeqAtRead, plotSeq],
          [masterSeqAtRead, masterSeq],
        ]);
      try {
        const artifact = await fetchVolumeOutlineArtifact(runId, {
          approvedCharacterKeys,
          signal: volumeController.signal,
        });
        if (stale()) {
          return;
        }
        if (!matchesApprovedMaster(artifact, masterView)) {
          setVolumeLoading(false);
          setVolume(null);
          setVolumeError('');
          invalidateChapter();
          clearChapterState();
          return;
        }
        setVolume(artifact);
        setVolumeError('');
        volumeLoadedRef.current = true;
        setVolumeLoading(false);
        if (shouldLoadChapterOutline(artifact.status)) {
          void readChapter(
            runSeq,
            artifactSeqAtRead,
            worldSeqAtRead,
            charactersSeqAtRead,
            plotSeqAtRead,
            masterSeqAtRead,
            currentVolume,
            artifact,
            approvedCharacterKeys,
          );
        } else {
          // 分卷结构未批准：作废章节候选。
          invalidateChapter();
          clearChapterState();
        }
      } catch (error) {
        if (stale()) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        volumeLoadedRef.current = true;
        setVolumeLoading(false);
        if (isOutlineMissingError(error)) {
          setVolume(null);
          setVolumeError('');
          invalidateChapter();
          clearChapterState();
          return;
        }
        setVolumeError(messageOf(error));
      }
    };

    const readChapter = async (
      runSeq: number,
      artifactSeqAtRead: number,
      worldSeqAtRead: number,
      charactersSeqAtRead: number,
      plotSeqAtRead: number,
      masterSeqAtRead: number,
      volumeSeqAtRead: number,
      volumeView: VolumeOutlineArtifact,
      approvedCharacterKeys: readonly string[],
    ): Promise<void> => {
      if (isPageHidden()) {
        return;
      }
      chapterController?.abort();
      const currentChapter = ++chapterSeq;
      chapterController = new AbortController();
      if (!chapterLoadedRef.current) {
        setChapterLoading(true);
      }
      const stale = (): boolean =>
        staleOutlineChain([
          [currentChapter, chapterSeq],
          [runSeq, seq],
          [artifactSeqAtRead, artifactSeq],
          [worldSeqAtRead, worldSeq],
          [charactersSeqAtRead, charactersSeq],
          [plotSeqAtRead, plotSeq],
          [masterSeqAtRead, masterSeq],
          [volumeSeqAtRead, volumeSeq],
        ]);
      try {
        const artifact = await fetchChapterOutlineArtifact(runId, {
          approvedCharacterKeys,
          approvedVolumeOrdinals: volumeView.content.volumes.map((item) => item.ordinal),
          signal: chapterController.signal,
        });
        if (stale()) {
          return;
        }
        if (!matchesApprovedVolume(artifact, volumeView)) {
          setChapterLoading(false);
          setChapter(null);
          setChapterError('');
          return;
        }
        setChapter(artifact);
        setChapterError('');
        chapterLoadedRef.current = true;
        setChapterLoading(false);
      } catch (error) {
        if (stale()) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        chapterLoadedRef.current = true;
        setChapterLoading(false);
        if (isOutlineMissingError(error)) {
          setChapter(null);
          setChapterError('');
          return;
        }
        setChapterError(messageOf(error));
      }
    };

    const readArtifact = async (runSeq: number): Promise<void> => {
      artifactController?.abort();
      const currentArtifact = ++artifactSeq;
      artifactController = new AbortController();
      if (!conceptLoadedRef.current) {
        setConceptLoading(true);
      }
      try {
        const artifact = await fetchConceptArtifact(runId, {
          signal: artifactController.signal,
        });
        // 双重序号判定：artifact 序号换了、或 run 已经进入下一轮，都整体丢弃。
        if (
          disposed ||
          isStaleResponse(currentArtifact, artifactSeq) ||
          isStaleResponse(runSeq, seq)
        ) {
          return;
        }
        setConcept(artifact);
        setConceptError('');
        conceptLoadedRef.current = true;
        setConceptLoading(false);
        if (shouldLoadWorldArtifact(artifact.status)) {
          void readWorld(runSeq, currentArtifact, artifact);
        } else {
          // 未到世界观阶段：作废任何在途 World / Characters 请求，不用旧候选填充。
          invalidateWorld();
          setWorldLoading(false);
          invalidateCharacters();
          setCharactersLoading(false);
          setCharacters(null);
          setCharactersError('');
          invalidatePlot();
          setPlotLoading(false);
          setPlot(null);
          setPlotError('');
          clearOutlines();
        }
      } catch (error) {
        if (disposed || isStaleResponse(currentArtifact, artifactSeq)) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        conceptLoadedRef.current = true;
        setConceptLoading(false);
        if (isConceptMissingError(error)) {
          setConcept(null);
          setConceptError('');
          invalidateWorld();
          setWorldLoading(false);
          invalidateCharacters();
          setCharactersLoading(false);
          setCharacters(null);
          setCharactersError('');
          invalidatePlot();
          setPlotLoading(false);
          setPlot(null);
          setPlotError('');
          clearOutlines();
          return;
        }
        // 读取失败不清空已有候选：保留上一次成功内容，只显示局部错误。
        setConceptError(messageOf(error));
      }
    };

    const tick = async (): Promise<void> => {
      clearTimer();
      // 初始 tick 与每次 timer 触发前都检查可见性；隐藏时不发起请求。
      if (isPageHidden()) {
        return;
      }
      runController?.abort();
      artifactController?.abort();
      invalidateWorld();
      invalidateCharacters();
      invalidatePlot();
      invalidateMaster();
      invalidateVolume();
      invalidateChapter();
      const current = ++seq;
      // 新一轮 run 读取开始即作废旧 artifact 在途请求。
      artifactSeq += 1;
      runController = new AbortController();
      try {
        const view = await fetchNovelRun(runId, { signal: runController.signal });
        if (disposed || isStaleResponse(current, seq)) {
          return;
        }
        setRun(view);
        setLoadError('');
        // 在途 run 返回时页面已隐藏：不发 artifact 请求、不排下一次 timer。
        if (isPageHidden()) {
          return;
        }
        void readArtifact(current);
        if (shouldPollNovelRun(view.status)) {
          scheduleNext();
        }
      } catch (error) {
        if (disposed || isStaleResponse(current, seq)) {
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (handleSessionError(error, router)) {
          return;
        }
        setLoadError(messageOf(error));
        scheduleNext();
      }
    };

    const onVisibility = (): void => {
      if (isPageHidden()) {
        clearTimer();
        return;
      }
      // 恢复可见：立即拉取一次（run + concept + world + characters + plot + 三级大纲），
      // 并重置 1s → 2s → 5s 退避。
      attempt = 0;
      void tick();
    };

    void tick();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      seq += 1;
      artifactSeq += 1;
      worldSeq += 1;
      charactersSeq += 1;
      plotSeq += 1;
      masterSeq += 1;
      volumeSeq += 1;
      chapterSeq += 1;
      runController?.abort();
      artifactController?.abort();
      worldController?.abort();
      charactersController?.abort();
      plotController?.abort();
      masterController?.abort();
      volumeController?.abort();
      chapterController?.abort();
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [state.status, runId, pollNonce, router]);

  const handleSubmit = async (): Promise<void> => {
    if (run === null || submitting || submitInFlightRef.current) {
      return;
    }
    const text = answer.trim();
    if (text === '') {
      setSubmitError('请先填写回答');
      return;
    }
    if (text.length > MAX_ANSWER_LENGTH) {
      setSubmitError(`回答不能超过 ${MAX_ANSWER_LENGTH} 个字符`);
      return;
    }

    submitInFlightRef.current = true;
    setSubmitting(true);
    setSubmitError('');
    try {
      const view = await submitNovelRunAnswer(runId, {
        expectedVersion: run.version,
        answer: text,
      });
      setRun(view);
      setAnswer('');
      setNotice('回答已提交，等待 Coordinator 处理。');
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      if (
        error instanceof ApiError &&
        (error.code === 'NOVEL_RUN_VERSION_CONFLICT' ||
          error.code === 'NOVEL_RUN_ANSWER_CONFLICT' ||
          error.code === 'NOVEL_RUN_INVALID_STATE')
      ) {
        // 冲突不覆盖当前状态：重新拉取服务端版本，由服务端成为唯一事实源。
        setSubmitError(messageOf(error));
        setPollNonce((value) => value + 1);
      } else {
        setSubmitError(messageOf(error));
      }
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDecision = async (decision: ChapterConceptDecisionValue): Promise<void> => {
    if (run === null || concept === null || deciding !== null || decisionInFlightRef.current) {
      return;
    }
    if (!canDecideConceptArtifact(run.status, concept)) {
      return;
    }

    decisionInFlightRef.current = true;
    setDeciding(decision);
    setDecisionError('');
    setNotice('');
    try {
      const result = await decideConceptArtifact(runId, concept.artifactId, {
        expectedVersion: run.version,
        revisionNo: concept.revisionNo,
        decision,
      });
      // 只更新状态 / 决定字段，不覆盖其它候选内容；随后由轮询重读服务端事实。
      setConcept((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(conceptDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setDecisionError(messageOf(error));
      if (isConceptDecisionConflict(error)) {
        // 409 / stale：提示后重新读取 run + artifact，由服务端版本重新决定。
        setPollNonce((value) => value + 1);
      }
    } finally {
      decisionInFlightRef.current = false;
      setDeciding(null);
    }
  };

  const handleWorldDecision = async (decision: ChapterWorldDecisionValue): Promise<void> => {
    if (
      run === null ||
      world === null ||
      worldDeciding !== null ||
      worldDecisionInFlightRef.current
    ) {
      return;
    }
    if (!canDecideWorldArtifact(run.status, world)) {
      return;
    }

    worldDecisionInFlightRef.current = true;
    setWorldDeciding(decision);
    setWorldDecisionError('');
    setNotice('');
    try {
      const result = await decideWorldArtifact(runId, world.artifactId, {
        expectedVersion: run.version,
        revisionNo: world.revisionNo,
        decision,
      });
      // 只更新状态 / 决定字段，不覆盖其它候选内容；随后由轮询重读服务端事实。
      setWorld((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(worldDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setWorldDecisionError(messageOf(error));
      if (isWorldDecisionConflict(error)) {
        // 409 / stale：提示后重新读取 run + concept + world，由服务端版本重新决定。
        setPollNonce((value) => value + 1);
      }
    } finally {
      worldDecisionInFlightRef.current = false;
      setWorldDeciding(null);
    }
  };

  const handleCharactersDecision = async (
    decision: ChapterCharactersDecisionValue,
  ): Promise<void> => {
    if (
      run === null ||
      characters === null ||
      charactersDeciding !== null ||
      charactersDecisionInFlightRef.current
    ) {
      return;
    }
    if (!canDecideCharactersArtifact(run.status, characters)) {
      return;
    }

    charactersDecisionInFlightRef.current = true;
    setCharactersDeciding(decision);
    setCharactersDecisionError('');
    setNotice('');
    try {
      const result = await decideCharactersArtifact(runId, characters.artifactId, {
        expectedVersion: run.version,
        revisionNo: characters.revisionNo,
        decision,
      });
      // 只更新状态 / 决定字段，不覆盖其它候选内容；随后由轮询重读服务端事实。
      setCharacters((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(charactersDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setCharactersDecisionError(messageOf(error));
      if (isCharactersDecisionConflict(error)) {
        // 409 / stale：提示后重新读取 run + concept + world + characters。
        setPollNonce((value) => value + 1);
      }
    } finally {
      charactersDecisionInFlightRef.current = false;
      setCharactersDeciding(null);
    }
  };

  const handlePlotDecision = async (decision: ChapterPlotDecisionValue): Promise<void> => {
    if (run === null || plot === null || plotDeciding !== null || plotDecisionInFlightRef.current) {
      return;
    }
    if (!canDecidePlotArtifact(run.status, plot)) {
      return;
    }

    plotDecisionInFlightRef.current = true;
    setPlotDeciding(decision);
    setPlotDecisionError('');
    setNotice('');
    try {
      const result = await decidePlotArtifact(runId, plot.artifactId, {
        expectedVersion: run.version,
        revisionNo: plot.revisionNo,
        decision,
      });
      // 只更新状态 / 决定字段，不覆盖其它候选内容；随后由轮询重读服务端事实。
      setPlot((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(plotDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setPlotDecisionError(messageOf(error));
      if (isPlotDecisionConflict(error)) {
        // 409 / stale：提示后重新读取 run + concept + world + characters + plot。
        setPollNonce((value) => value + 1);
      }
    } finally {
      plotDecisionInFlightRef.current = false;
      setPlotDeciding(null);
    }
  };

  const handleMasterOutlineDecision = async (decision: OutlineDecisionValue): Promise<void> => {
    if (
      run === null ||
      master === null ||
      masterDeciding !== null ||
      masterDecisionInFlightRef.current
    ) {
      return;
    }
    if (!canDecideOutlineArtifact(run.status, master)) {
      return;
    }

    masterDecisionInFlightRef.current = true;
    setMasterDeciding(decision);
    setMasterDecisionError('');
    setNotice('');
    try {
      const result = await decideMasterOutlineArtifact(runId, master.artifactId, {
        expectedVersion: run.version,
        revisionNo: master.revisionNo,
        decision,
      });
      setMaster((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(masterOutlineDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setMasterDecisionError(messageOf(error));
      if (isOutlineDecisionConflict(error)) {
        setPollNonce((value) => value + 1);
      }
    } finally {
      masterDecisionInFlightRef.current = false;
      setMasterDeciding(null);
    }
  };

  const handleVolumeOutlineDecision = async (decision: OutlineDecisionValue): Promise<void> => {
    if (
      run === null ||
      volume === null ||
      volumeDeciding !== null ||
      volumeDecisionInFlightRef.current
    ) {
      return;
    }
    if (!canDecideOutlineArtifact(run.status, volume)) {
      return;
    }

    volumeDecisionInFlightRef.current = true;
    setVolumeDeciding(decision);
    setVolumeDecisionError('');
    setNotice('');
    try {
      const result = await decideVolumeOutlineArtifact(runId, volume.artifactId, {
        expectedVersion: run.version,
        revisionNo: volume.revisionNo,
        decision,
      });
      setVolume((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(volumeOutlineDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setVolumeDecisionError(messageOf(error));
      if (isOutlineDecisionConflict(error)) {
        setPollNonce((value) => value + 1);
      }
    } finally {
      volumeDecisionInFlightRef.current = false;
      setVolumeDeciding(null);
    }
  };

  const handleChapterOutlineDecision = async (decision: OutlineDecisionValue): Promise<void> => {
    if (
      run === null ||
      chapter === null ||
      chapterDeciding !== null ||
      chapterDecisionInFlightRef.current
    ) {
      return;
    }
    if (!canDecideOutlineArtifact(run.status, chapter)) {
      return;
    }

    chapterDecisionInFlightRef.current = true;
    setChapterDeciding(decision);
    setChapterDecisionError('');
    setNotice('');
    try {
      const result = await decideChapterOutlineArtifact(runId, chapter.artifactId, {
        expectedVersion: run.version,
        revisionNo: chapter.revisionNo,
        decision,
      });
      setChapter((current) =>
        current === null
          ? current
          : {
              ...current,
              status: result.status,
              decision: { value: result.decision, decidedAt: result.decidedAt },
            },
      );
      setNotice(chapterOutlineDecisionNotice(decision));
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setChapterDecisionError(messageOf(error));
      if (isOutlineDecisionConflict(error)) {
        setPollNonce((value) => value + 1);
      }
    } finally {
      chapterDecisionInFlightRef.current = false;
      setChapterDeciding(null);
    }
  };

  const handleCancel = async (): Promise<void> => {
    if (run === null || cancelling || cancelInFlightRef.current) {
      return;
    }
    cancelInFlightRef.current = true;
    setCancelling(true);
    setCancelError('');
    try {
      const view = await cancelNovelRun(runId);
      setRun(view);
      setNotice('已取消本轮创作准备。');
      setPollNonce((value) => value + 1);
    } catch (error) {
      if (handleSessionError(error, router)) {
        return;
      }
      setCancelError(messageOf(error));
    } finally {
      cancelInFlightRef.current = false;
      setCancelling(false);
    }
  };

  if (state.status === 'loading') {
    return (
      <main className="page">
        <p className="hint" role="status">
          正在加载…
        </p>
      </main>
    );
  }

  const waiting = run !== null && run.status === 'waiting_user';
  const terminal = run !== null && isTerminalNovelStatus(run.status);
  const canCancel = run !== null && canCancelNovelRun(run.status);
  const canDecide =
    run !== null && concept !== null && canDecideConceptArtifact(run.status, concept);
  const conceptApproved = concept !== null && shouldLoadWorldArtifact(concept.status);
  const canDecideWorld =
    run !== null && world !== null && canDecideWorldArtifact(run.status, world);
  const worldApproved = world !== null && shouldLoadCharactersArtifact(world.status);
  const canDecideCharacters =
    run !== null && characters !== null && canDecideCharactersArtifact(run.status, characters);
  const charactersApproved = characters !== null && shouldLoadPlotArtifact(characters.status);
  const canDecidePlot = run !== null && plot !== null && canDecidePlotArtifact(run.status, plot);
  const plotApproved = plot !== null && shouldLoadMasterOutline(plot.status);
  const canDecideMaster =
    run !== null && master !== null && canDecideOutlineArtifact(run.status, master);
  const masterApproved = master !== null && shouldLoadVolumeOutline(master.status);
  const canDecideVolume =
    run !== null && volume !== null && canDecideOutlineArtifact(run.status, volume);
  const volumeApproved = volume !== null && shouldLoadChapterOutline(volume.status);
  const canDecideChapter =
    run !== null && chapter !== null && canDecideOutlineArtifact(run.status, chapter);

  return (
    <main className="page">
      <div className="toolbar">
        <div>
          <Link href="/workspace" className="back-link" data-testid="back-to-workspace">
            ← 返回工作台
          </Link>
          <h1 data-testid="novel-run-heading">写新小说</h1>
          <p className="subtitle" data-testid="novel-run-status">
            {run === null ? '' : novelStatusLabel(run.status)}
          </p>
        </div>
        {canCancel ? (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              void handleCancel();
            }}
            disabled={cancelling}
            data-testid="novel-cancel"
          >
            {cancelling ? '取消中…' : '取消本轮'}
          </button>
        ) : null}
      </div>

      {loadError === '' ? null : (
        <p className="error" role="alert" data-testid="novel-load-error">
          {loadError}
        </p>
      )}
      {cancelError === '' ? null : (
        <p className="error" role="alert" data-testid="novel-cancel-error">
          {cancelError}
        </p>
      )}
      {notice === '' ? null : (
        <p className="hint" role="status" data-testid="novel-notice">
          {notice}
        </p>
      )}

      {run === null ? null : (
        <>
          <div className="card" data-testid="novel-goal-card">
            <h2>当前目标</h2>
            <p data-testid="novel-current-goal">{run.currentGoal}</p>
            {run.decisionSummary === '' ? null : (
              <p className="hint" data-testid="novel-decision-summary">
                {run.decisionSummary}
              </p>
            )}
            <p className="hint">
              已进行 {run.stepCount} 步 · 更新于 {formatDateTime(run.updatedAt)}
            </p>
            <p className="hint">{novelStatusNotice(run.status)}</p>
          </div>

          <section className="card" data-testid="novel-concept-card">
            <h2>故事创意候选</h2>
            {conceptLoading ? (
              <p className="hint" role="status" data-testid="novel-concept-loading">
                正在读取故事创意候选…
              </p>
            ) : null}

            {conceptError === '' ? null : (
              <>
                <p className="error" role="alert" data-testid="novel-concept-error">
                  {conceptError}
                </p>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setPollNonce((value) => value + 1);
                  }}
                  data-testid="novel-concept-retry"
                >
                  重新读取
                </button>
              </>
            )}

            {concept === null ? (
              conceptLoading || conceptError !== '' ? null : (
                <p className="hint" data-testid="novel-concept-empty">
                  还没有故事创意候选
                </p>
              )
            ) : (
              <div data-testid="novel-concept-detail">
                <p data-testid="novel-concept-status">{conceptStatusLabel(concept.status)}</p>
                <p className="hint" data-testid="novel-concept-status-notice">
                  {conceptStatusNotice(concept.status)}
                </p>

                <div data-testid="novel-concept-titles">
                  <h3>标题建议</h3>
                  <ul>
                    {concept.content.titleSuggestions.map((title, index) => (
                      <li key={`${index}-${title}`} style={PLAIN_TEXT_STYLE}>
                        {title}
                      </li>
                    ))}
                  </ul>
                </div>

                <p>
                  <strong>一句话 hook：</strong>
                  <span data-testid="novel-concept-logline" style={PLAIN_TEXT_STYLE}>
                    {concept.content.logline}
                  </span>
                </p>
                <p>
                  <strong>核心冲突：</strong>
                  <span data-testid="novel-concept-core-conflict" style={PLAIN_TEXT_STYLE}>
                    {concept.content.coreConflict}
                  </span>
                </p>
                <p>
                  <strong>目标读者：</strong>
                  <span data-testid="novel-concept-target-audience" style={PLAIN_TEXT_STYLE}>
                    {concept.content.targetAudience}
                  </span>
                </p>
                <p>
                  <strong>叙事基调：</strong>
                  <span data-testid="novel-concept-tone" style={PLAIN_TEXT_STYLE}>
                    {concept.content.tone}
                  </span>
                </p>

                <div data-testid="novel-concept-selling-points">
                  <h3>卖点</h3>
                  <ul>
                    {concept.content.sellingPoints.map((point, index) => (
                      <li key={`${index}-${point}`} style={PLAIN_TEXT_STYLE}>
                        {point}
                      </li>
                    ))}
                  </ul>
                </div>

                <div data-testid="novel-concept-themes">
                  <h3>主题</h3>
                  <ul>
                    {concept.content.themes.map((theme, index) => (
                      <li key={`${index}-${theme}`} style={PLAIN_TEXT_STYLE}>
                        {theme}
                      </li>
                    ))}
                  </ul>
                </div>

                <p>
                  <strong>阅读承诺：</strong>
                  <span data-testid="novel-concept-story-promise" style={PLAIN_TEXT_STYLE}>
                    {concept.content.storyPromise}
                  </span>
                </p>

                <div data-testid="novel-concept-open-questions">
                  <h3>开放问题</h3>
                  {concept.content.openQuestions.length === 0 ? (
                    <p className="hint">这一版没有待决定的问题。</p>
                  ) : (
                    <ul>
                      {concept.content.openQuestions.map((question, index) => (
                        <li key={`${index}-${question}`} style={PLAIN_TEXT_STYLE}>
                          {question}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <p className="hint" data-testid="novel-concept-version">
                  {conceptVersionText(concept)}
                </p>
                {concept.decision === null ? null : (
                  <p className="hint" data-testid="novel-concept-decided-at">
                    决定于 {formatDateTime(concept.decision.decidedAt)}
                  </p>
                )}

                {canDecide ? (
                  <div className="toolbar">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void handleDecision('approved');
                      }}
                      disabled={deciding !== null}
                      data-testid="novel-concept-approve"
                    >
                      {deciding === 'approved' ? '提交中…' : '批准这个方向'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        void handleDecision('rejected');
                      }}
                      disabled={deciding !== null}
                      data-testid="novel-concept-reject"
                    >
                      {deciding === 'rejected' ? '提交中…' : '退回重做'}
                    </button>
                  </div>
                ) : null}

                {decisionError === '' ? null : (
                  <p className="error" role="alert" data-testid="novel-concept-decision-error">
                    {decisionError}
                  </p>
                )}
              </div>
            )}
          </section>

          {concept !== null && !conceptApproved ? (
            <p className="hint" role="status" data-testid="novel-world-waiting">
              {WORLD_WAITING_NOTICE}
            </p>
          ) : null}

          {conceptApproved ? (
            <section className="card" data-testid="novel-world-card">
              <h2>世界观候选</h2>
              {worldLoading ? (
                <p className="hint" role="status" data-testid="novel-world-loading">
                  正在读取世界观候选…
                </p>
              ) : null}

              {worldError === '' ? null : (
                <>
                  <p className="error" role="alert" data-testid="novel-world-error">
                    {worldError}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPollNonce((value) => value + 1);
                    }}
                    data-testid="novel-world-retry"
                  >
                    重新读取
                  </button>
                </>
              )}

              {world === null ? (
                worldLoading || worldError !== '' ? null : (
                  <p className="hint" data-testid="novel-world-empty">
                    还没有世界观候选
                  </p>
                )
              ) : (
                <div data-testid="novel-world-detail">
                  <p data-testid="novel-world-status">{worldStatusLabel(world.status)}</p>
                  <p className="hint" data-testid="novel-world-status-notice">
                    {worldStatusNotice(world.status)}
                  </p>

                  <p>
                    <strong>世界总览：</strong>
                    <span data-testid="novel-world-overview" style={PLAIN_TEXT_STYLE}>
                      {world.content.overview}
                    </span>
                  </p>

                  <div data-testid="novel-world-core-rules">
                    <h3>核心规则</h3>
                    <ul>
                      {world.content.coreRules.map((rule, index) => (
                        <li key={`${index}-${rule}`} style={PLAIN_TEXT_STYLE}>
                          {rule}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div data-testid="novel-world-locations">
                    <h3>关键地点</h3>
                    <ul>
                      {world.content.locations.map((location, index) => (
                        <li key={`${index}-${location}`} style={PLAIN_TEXT_STYLE}>
                          {location}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div data-testid="novel-world-factions">
                    <h3>势力</h3>
                    <ul>
                      {world.content.factions.map((faction, index) => (
                        <li key={`${index}-${faction}`} style={PLAIN_TEXT_STYLE}>
                          {faction}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <p>
                    <strong>历史：</strong>
                    <span data-testid="novel-world-history" style={PLAIN_TEXT_STYLE}>
                      {world.content.history}
                    </span>
                  </p>

                  <div data-testid="novel-world-constraints">
                    <h3>限制与代价</h3>
                    <ul>
                      {world.content.constraints.map((constraint, index) => (
                        <li key={`${index}-${constraint}`} style={PLAIN_TEXT_STYLE}>
                          {constraint}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div data-testid="novel-world-open-questions">
                    <h3>待作者判断的问题</h3>
                    {world.content.openQuestions.length === 0 ? (
                      <p className="hint">这一版没有待决定的问题。</p>
                    ) : (
                      <ul>
                        {world.content.openQuestions.map((question, index) => (
                          <li key={`${index}-${question}`} style={PLAIN_TEXT_STYLE}>
                            {question}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <p className="hint" data-testid="novel-world-version">
                    {worldVersionText(world)}
                  </p>
                  {world.decision === null ? null : (
                    <p className="hint" data-testid="novel-world-decided-at">
                      决定于 {formatDateTime(world.decision.decidedAt)}
                    </p>
                  )}
                  {world.status === 'pending_approval' && !canDecideWorld ? (
                    <p className="hint" data-testid="novel-world-awaiting-run">
                      世界观候选已就绪，等待创作流程进入确认阶段。
                    </p>
                  ) : null}

                  {canDecideWorld ? (
                    <div className="toolbar">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleWorldDecision('approved');
                        }}
                        disabled={worldDeciding !== null}
                        data-testid="novel-world-approve"
                      >
                        {worldDeciding === 'approved' ? '提交中…' : '批准这套世界观'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          void handleWorldDecision('rejected');
                        }}
                        disabled={worldDeciding !== null}
                        data-testid="novel-world-reject"
                      >
                        {worldDeciding === 'rejected' ? '提交中…' : '退回重做'}
                      </button>
                    </div>
                  ) : null}

                  {worldDecisionError === '' ? null : (
                    <p className="error" role="alert" data-testid="novel-world-decision-error">
                      {worldDecisionError}
                    </p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          {conceptApproved && !worldApproved ? (
            <p className="hint" role="status" data-testid="novel-characters-waiting">
              {CHARACTERS_WAITING_NOTICE}
            </p>
          ) : null}

          {worldApproved ? (
            <section className="card" data-testid="novel-characters-card">
              <h2>人物候选</h2>
              {charactersLoading ? (
                <p className="hint" role="status" data-testid="novel-characters-loading">
                  正在读取人物候选…
                </p>
              ) : null}

              {charactersError === '' ? null : (
                <>
                  <p className="error" role="alert" data-testid="novel-characters-error">
                    {charactersError}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPollNonce((value) => value + 1);
                    }}
                    data-testid="novel-characters-retry"
                  >
                    重新读取
                  </button>
                </>
              )}

              {characters === null ? (
                charactersLoading || charactersError !== '' ? null : (
                  <p className="hint" data-testid="novel-characters-empty">
                    还没有人物候选
                  </p>
                )
              ) : (
                <div data-testid="novel-characters-detail">
                  <p data-testid="novel-characters-status">
                    {charactersStatusLabel(characters.status)}
                  </p>
                  <p className="hint" data-testid="novel-characters-status-notice">
                    {charactersStatusNotice(characters.status)}
                  </p>
                  <p className="hint" data-testid="novel-characters-world-provenance">
                    {charactersWorldProvenanceText(characters)}
                  </p>

                  <div data-testid="novel-characters-list">
                    {characters.content.characters.map((character) => (
                      <article
                        key={character.characterKey}
                        className="card"
                        data-testid="novel-character-card"
                      >
                        <div className="toolbar">
                          <h3 style={PLAIN_TEXT_STYLE} data-testid="novel-character-name">
                            {character.name}
                          </h3>
                          <span className="badge" data-testid="novel-character-role">
                            {characterRoleLabel(character.role)}
                          </span>
                        </div>
                        <p className="hint" data-testid="novel-character-key">
                          {character.characterKey}
                        </p>

                        <p>
                          <strong>身份：</strong>
                          <span data-testid="novel-character-identity" style={PLAIN_TEXT_STYLE}>
                            {character.identity}
                          </span>
                        </p>
                        <p>
                          <strong>外貌：</strong>
                          <span data-testid="novel-character-appearance" style={PLAIN_TEXT_STYLE}>
                            {character.appearance}
                          </span>
                        </p>

                        <div data-testid="novel-character-personality">
                          <strong>性格：</strong>
                          <ul>
                            {character.personality.map((trait, index) => (
                              <li key={`${index}-${trait}`} style={PLAIN_TEXT_STYLE}>
                                {trait}
                              </li>
                            ))}
                          </ul>
                        </div>

                        <p>
                          <strong>核心目标：</strong>
                          <span data-testid="novel-character-core-goal" style={PLAIN_TEXT_STYLE}>
                            {character.coreGoal}
                          </span>
                        </p>
                        <p>
                          <strong>动机：</strong>
                          <span data-testid="novel-character-motivation" style={PLAIN_TEXT_STYLE}>
                            {character.motivation}
                          </span>
                        </p>
                        <p>
                          <strong>内心冲突：</strong>
                          <span
                            data-testid="novel-character-inner-conflict"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {character.innerConflict}
                          </span>
                        </p>
                        <p>
                          <strong>故事内秘密：</strong>
                          <span data-testid="novel-character-secret" style={PLAIN_TEXT_STYLE}>
                            {characterSecretText(character.secret)}
                          </span>
                        </p>
                        <p>
                          <strong>成长弧线：</strong>
                          <span data-testid="novel-character-growth-arc" style={PLAIN_TEXT_STYLE}>
                            {character.growthArc}
                          </span>
                        </p>

                        <div data-testid="novel-character-relationships">
                          <strong>关系：</strong>
                          <ul>
                            {character.relationships.map((relationship, index) => (
                              <li
                                key={`${index}-${relationship.targetKey}`}
                                style={PLAIN_TEXT_STYLE}
                                data-testid="novel-character-relationship"
                              >
                                <strong data-testid="novel-character-relationship-target">
                                  {resolveRelationshipTargetName(
                                    relationship.targetKey,
                                    characters.content.characters,
                                  )}
                                </strong>
                                <span>
                                  ：{relationship.relation}（{relationship.tension}）
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </article>
                    ))}
                  </div>

                  <p className="hint" data-testid="novel-characters-version">
                    {charactersVersionText(characters)}
                  </p>
                  {characters.decision === null ? null : (
                    <p className="hint" data-testid="novel-characters-decided-at">
                      决定于 {formatDateTime(characters.decision.decidedAt)}
                    </p>
                  )}
                  {characters.status === 'pending_approval' && !canDecideCharacters ? (
                    <p className="hint" data-testid="novel-characters-awaiting-run">
                      人物候选已就绪，等待创作流程进入确认阶段。
                    </p>
                  ) : null}

                  {canDecideCharacters ? (
                    <div className="toolbar">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleCharactersDecision('approved');
                        }}
                        disabled={charactersDeciding !== null}
                        data-testid="novel-characters-approve"
                      >
                        {charactersDeciding === 'approved' ? '提交中…' : '批准这些人物'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          void handleCharactersDecision('rejected');
                        }}
                        disabled={charactersDeciding !== null}
                        data-testid="novel-characters-reject"
                      >
                        {charactersDeciding === 'rejected' ? '提交中…' : '退回重做'}
                      </button>
                    </div>
                  ) : null}

                  {charactersDecisionError === '' ? null : (
                    <p className="error" role="alert" data-testid="novel-characters-decision-error">
                      {charactersDecisionError}
                    </p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          {worldApproved && !charactersApproved ? (
            <p className="hint" role="status" data-testid="novel-plot-waiting">
              {PLOT_WAITING_NOTICE}
            </p>
          ) : null}

          {charactersApproved ? (
            <section className="card" data-testid="novel-plot-card">
              <h2>Plot 候选</h2>
              {plotLoading ? (
                <p className="hint" role="status" data-testid="novel-plot-loading">
                  正在读取 Plot 候选…
                </p>
              ) : null}

              {plotError === '' ? null : (
                <>
                  <p className="error" role="alert" data-testid="novel-plot-error">
                    {plotError}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPollNonce((value) => value + 1);
                    }}
                    data-testid="novel-plot-retry"
                  >
                    重新读取
                  </button>
                </>
              )}

              {plot === null ? (
                plotLoading || plotError !== '' ? null : (
                  <p className="hint" data-testid="novel-plot-empty">
                    还没有 Plot 候选
                  </p>
                )
              ) : (
                <div data-testid="novel-plot-detail">
                  <p data-testid="novel-plot-status">{plotStatusLabel(plot.status)}</p>
                  <p className="hint" data-testid="novel-plot-status-notice">
                    {plotStatusNotice(plot.status)}
                  </p>
                  <p className="hint" data-testid="novel-plot-characters-provenance">
                    {plotCharactersProvenanceText(plot)}
                  </p>

                  <p>
                    <strong>故事前提：</strong>
                    <span data-testid="novel-plot-premise" style={PLAIN_TEXT_STYLE}>
                      {plot.content.premise}
                    </span>
                  </p>
                  <p>
                    <strong>核心冲突：</strong>
                    <span data-testid="novel-plot-central-conflict" style={PLAIN_TEXT_STYLE}>
                      {plot.content.centralConflict}
                    </span>
                  </p>
                  <p>
                    <strong>赌注：</strong>
                    <span data-testid="novel-plot-stakes" style={PLAIN_TEXT_STYLE}>
                      {plot.content.stakes}
                    </span>
                  </p>

                  <div data-testid="novel-plot-turning-points">
                    <strong>转折点：</strong>
                    {sortPlotTurningPoints(plot.content.turningPoints).map((point) => (
                      <article
                        key={point.ordinal}
                        className="card"
                        data-testid="novel-plot-turning-point"
                      >
                        <p className="hint" data-testid="novel-plot-turning-ordinal">
                          第 {point.ordinal} 个转折
                        </p>
                        <h3 data-testid="novel-plot-turning-title" style={PLAIN_TEXT_STYLE}>
                          {point.title}
                        </h3>
                        <p data-testid="novel-plot-turning-description" style={PLAIN_TEXT_STYLE}>
                          {point.description}
                        </p>
                        <p>
                          <strong>预期改变：</strong>
                          <span data-testid="novel-plot-turning-change" style={PLAIN_TEXT_STYLE}>
                            {point.intendedChange}
                          </span>
                        </p>
                        <p className="hint" data-testid="novel-plot-turning-characters">
                          {point.characterKeys
                            .map((key) =>
                              resolvePlotCharacterName(
                                key,
                                characters === null ? [] : characters.content.characters,
                              ),
                            )
                            .join('、')}
                        </p>
                      </article>
                    ))}
                  </div>

                  <p>
                    <strong>高潮：</strong>
                    <span data-testid="novel-plot-climax" style={PLAIN_TEXT_STYLE}>
                      {plot.content.climax}
                    </span>
                  </p>
                  <p>
                    <strong>收束：</strong>
                    <span data-testid="novel-plot-resolution" style={PLAIN_TEXT_STYLE}>
                      {plot.content.resolution}
                    </span>
                  </p>

                  <div data-testid="novel-plot-subplots">
                    <strong>支线：</strong>
                    {plot.content.subplots.length === 0 ? (
                      <p className="hint" data-testid="novel-plot-subplots-empty">
                        没有支线候选
                      </p>
                    ) : (
                      plot.content.subplots.map((subplot, index) => (
                        <article
                          key={`${index}-${subplot.title}`}
                          className="card"
                          data-testid="novel-plot-subplot"
                        >
                          <h3 data-testid="novel-plot-subplot-title" style={PLAIN_TEXT_STYLE}>
                            {subplot.title}
                          </h3>
                          <p data-testid="novel-plot-subplot-description" style={PLAIN_TEXT_STYLE}>
                            {subplot.description}
                          </p>
                          <p>
                            <strong>回收方式：</strong>
                            <span data-testid="novel-plot-subplot-payoff" style={PLAIN_TEXT_STYLE}>
                              {subplot.payoff}
                            </span>
                          </p>
                          <p className="hint" data-testid="novel-plot-subplot-characters">
                            {subplot.characterKeys
                              .map((key) =>
                                resolvePlotCharacterName(
                                  key,
                                  characters === null ? [] : characters.content.characters,
                                ),
                              )
                              .join('、')}
                          </p>
                        </article>
                      ))
                    )}
                  </div>

                  <div data-testid="novel-plot-foreshadowing">
                    <strong>伏笔：</strong>
                    {plot.content.foreshadowing.length === 0 ? (
                      <p className="hint" data-testid="novel-plot-foreshadowing-empty">
                        没有伏笔候选
                      </p>
                    ) : (
                      plot.content.foreshadowing.map((item, index) => (
                        <article
                          key={`${index}-${item.label}`}
                          className="card"
                          data-testid="novel-plot-foreshadowing-item"
                        >
                          <h3 data-testid="novel-plot-foreshadowing-label" style={PLAIN_TEXT_STYLE}>
                            {item.label}
                          </h3>
                          <p data-testid="novel-plot-foreshadowing-setup" style={PLAIN_TEXT_STYLE}>
                            {item.setupHint}
                          </p>
                          <p>
                            <strong>计划回收：</strong>
                            <span
                              data-testid="novel-plot-foreshadowing-payoff"
                              style={PLAIN_TEXT_STYLE}
                            >
                              {item.plannedPayoff}
                            </span>
                          </p>
                        </article>
                      ))
                    )}
                  </div>

                  <div data-testid="novel-plot-open-questions">
                    <strong>待解答问题：</strong>
                    {plot.content.openQuestions.length === 0 ? (
                      <p className="hint" data-testid="novel-plot-open-questions-empty">
                        没有待解答问题
                      </p>
                    ) : (
                      <ul>
                        {plot.content.openQuestions.map((question, index) => (
                          <li
                            key={`${index}-${question}`}
                            data-testid="novel-plot-open-question"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {question}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <p className="hint" data-testid="novel-plot-version">
                    {plotVersionText(plot)}
                  </p>
                  {plot.decision === null ? null : (
                    <p className="hint" data-testid="novel-plot-decided-at">
                      决定于 {formatDateTime(plot.decision.decidedAt)}
                    </p>
                  )}
                  {plot.status === 'pending_approval' && !canDecidePlot ? (
                    <p className="hint" data-testid="novel-plot-awaiting-run">
                      Plot 候选已就绪，等待创作流程进入确认阶段。
                    </p>
                  ) : null}

                  {canDecidePlot ? (
                    <div className="toolbar">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handlePlotDecision('approved');
                        }}
                        disabled={plotDeciding !== null}
                        data-testid="novel-plot-approve"
                      >
                        {plotDeciding === 'approved' ? '提交中…' : '批准这版 Plot'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          void handlePlotDecision('rejected');
                        }}
                        disabled={plotDeciding !== null}
                        data-testid="novel-plot-reject"
                      >
                        {plotDeciding === 'rejected' ? '提交中…' : '退回重做'}
                      </button>
                    </div>
                  ) : null}

                  {plotDecisionError === '' ? null : (
                    <p className="error" role="alert" data-testid="novel-plot-decision-error">
                      {plotDecisionError}
                    </p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          {plotApproved ? (
            <section className="card" data-testid="novel-master-outline-card">
              <h2>全书结构候选</h2>
              {masterLoading ? (
                <p className="hint" role="status" data-testid="novel-master-outline-loading">
                  正在读取全书结构候选…
                </p>
              ) : null}

              {masterError === '' ? null : (
                <>
                  <p className="error" role="alert" data-testid="novel-master-outline-error">
                    {masterError}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPollNonce((value) => value + 1);
                    }}
                    data-testid="novel-master-outline-retry"
                  >
                    重新读取
                  </button>
                </>
              )}

              {master === null ? (
                masterLoading || masterError !== '' ? null : (
                  <p className="hint" data-testid="novel-master-outline-empty">
                    还没有全书结构候选
                  </p>
                )
              ) : (
                <div data-testid="novel-master-outline-detail">
                  <p data-testid="novel-master-outline-status">
                    {masterOutlineStatusLabel(master.status)}
                  </p>
                  <p className="hint" data-testid="novel-master-outline-status-notice">
                    {masterOutlineStatusNotice(master.status)}
                  </p>
                  <p className="hint" data-testid="novel-master-outline-provenance">
                    {masterOutlineProvenanceText(master)}
                  </p>

                  <p>
                    <strong>书名：</strong>
                    <span data-testid="novel-master-outline-title" style={PLAIN_TEXT_STYLE}>
                      {master.content.title}
                    </span>
                  </p>
                  <p>
                    <strong>一句话简介：</strong>
                    <span data-testid="novel-master-outline-logline" style={PLAIN_TEXT_STYLE}>
                      {master.content.logline}
                    </span>
                  </p>

                  <div data-testid="novel-master-outline-themes">
                    <strong>主题：</strong>
                    {master.content.themes.map((theme, index) => (
                      <p
                        key={`${index}-${theme}`}
                        className="hint"
                        data-testid="novel-master-outline-theme"
                        style={PLAIN_TEXT_STYLE}
                      >
                        {theme}
                      </p>
                    ))}
                  </div>

                  <p>
                    <strong>核心问题：</strong>
                    <span
                      data-testid="novel-master-outline-central-question"
                      style={PLAIN_TEXT_STYLE}
                    >
                      {master.content.centralQuestion}
                    </span>
                  </p>

                  <div data-testid="novel-master-outline-character-arcs">
                    <strong>人物弧光：</strong>
                    {master.content.characterArcs.map((arc) => (
                      <article
                        key={arc.characterKey}
                        className="card"
                        data-testid="novel-master-outline-character-arc"
                      >
                        <h3
                          data-testid="novel-master-outline-arc-character"
                          style={PLAIN_TEXT_STYLE}
                        >
                          {resolveOutlineCharacterName(
                            arc.characterKey,
                            characters === null ? [] : characters.content.characters,
                          )}
                        </h3>
                        <p>
                          <strong>起点：</strong>
                          <span
                            data-testid="novel-master-outline-arc-starting"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {arc.startingState}
                          </span>
                        </p>
                        <p>
                          <strong>欲望：</strong>
                          <span
                            data-testid="novel-master-outline-arc-desire"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {arc.desire}
                          </span>
                        </p>
                        <p>
                          <strong>转折：</strong>
                          <span
                            data-testid="novel-master-outline-arc-turning"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {arc.turningPoint}
                          </span>
                        </p>
                        <p>
                          <strong>终点：</strong>
                          <span
                            data-testid="novel-master-outline-arc-ending"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {arc.endingState}
                          </span>
                        </p>
                      </article>
                    ))}
                  </div>

                  <div data-testid="novel-master-outline-acts">
                    <strong>幕结构：</strong>
                    {sortMasterOutlineActs(master.content.acts).map((act) => (
                      <article
                        key={act.ordinal}
                        className="card"
                        data-testid="novel-master-outline-act"
                      >
                        <p className="hint" data-testid="novel-master-outline-act-ordinal">
                          第 {act.ordinal} 幕
                        </p>
                        <h3 data-testid="novel-master-outline-act-title" style={PLAIN_TEXT_STYLE}>
                          {act.title}
                        </h3>
                        <p>
                          <strong>目的：</strong>
                          <span
                            data-testid="novel-master-outline-act-purpose"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {act.purpose}
                          </span>
                        </p>
                        <p>
                          <strong>冲突：</strong>
                          <span
                            data-testid="novel-master-outline-act-conflict"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {act.conflict}
                          </span>
                        </p>
                        <p>
                          <strong>转折：</strong>
                          <span
                            data-testid="novel-master-outline-act-turning"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {act.turningPoint}
                          </span>
                        </p>
                        <p>
                          <strong>结果：</strong>
                          <span
                            data-testid="novel-master-outline-act-outcome"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {act.outcome}
                          </span>
                        </p>
                      </article>
                    ))}
                  </div>

                  <p>
                    <strong>结局：</strong>
                    <span data-testid="novel-master-outline-ending" style={PLAIN_TEXT_STYLE}>
                      {master.content.ending}
                    </span>
                  </p>

                  <div data-testid="novel-master-outline-open-questions">
                    <strong>待解答问题：</strong>
                    {master.content.openQuestions.length === 0 ? (
                      <p className="hint" data-testid="novel-master-outline-open-questions-empty">
                        没有待解答问题
                      </p>
                    ) : (
                      <ul>
                        {master.content.openQuestions.map((question, index) => (
                          <li
                            key={`${index}-${question}`}
                            data-testid="novel-master-outline-open-question"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {question}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <p className="hint" data-testid="novel-master-outline-version">
                    {outlineVersionText(master)}
                  </p>
                  {master.decision === null ? null : (
                    <p className="hint" data-testid="novel-master-outline-decided-at">
                      决定于 {formatDateTime(master.decision.decidedAt)}
                    </p>
                  )}
                  {master.status === 'pending_approval' && !canDecideMaster ? (
                    <p className="hint" data-testid="novel-master-outline-awaiting-run">
                      全书结构候选已就绪，等待创作流程进入确认阶段。
                    </p>
                  ) : null}

                  {canDecideMaster ? (
                    <div className="toolbar">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleMasterOutlineDecision('approved');
                        }}
                        disabled={masterDeciding !== null}
                        data-testid="novel-master-outline-approve"
                      >
                        {masterDeciding === 'approved' ? '提交中…' : '批准这版全书结构'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          void handleMasterOutlineDecision('rejected');
                        }}
                        disabled={masterDeciding !== null}
                        data-testid="novel-master-outline-reject"
                      >
                        {masterDeciding === 'rejected' ? '提交中…' : '退回重做'}
                      </button>
                    </div>
                  ) : null}

                  {masterDecisionError === '' ? null : (
                    <p
                      className="error"
                      role="alert"
                      data-testid="novel-master-outline-decision-error"
                    >
                      {masterDecisionError}
                    </p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          {masterApproved ? (
            <section className="card" data-testid="novel-volume-outline-card">
              <h2>分卷结构候选</h2>
              {volumeLoading ? (
                <p className="hint" role="status" data-testid="novel-volume-outline-loading">
                  正在读取分卷结构候选…
                </p>
              ) : null}

              {volumeError === '' ? null : (
                <>
                  <p className="error" role="alert" data-testid="novel-volume-outline-error">
                    {volumeError}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPollNonce((value) => value + 1);
                    }}
                    data-testid="novel-volume-outline-retry"
                  >
                    重新读取
                  </button>
                </>
              )}

              {volume === null ? (
                volumeLoading || volumeError !== '' ? null : (
                  <p className="hint" data-testid="novel-volume-outline-empty">
                    还没有分卷结构候选
                  </p>
                )
              ) : (
                <div data-testid="novel-volume-outline-detail">
                  <p data-testid="novel-volume-outline-status">
                    {volumeOutlineStatusLabel(volume.status)}
                  </p>
                  <p className="hint" data-testid="novel-volume-outline-status-notice">
                    {volumeOutlineStatusNotice(volume.status)}
                  </p>
                  <p className="hint" data-testid="novel-volume-outline-provenance">
                    {volumeOutlineProvenanceText(volume)}
                  </p>

                  <p>
                    <strong>总体概览：</strong>
                    <span data-testid="novel-volume-outline-overview" style={PLAIN_TEXT_STYLE}>
                      {volume.content.overview}
                    </span>
                  </p>

                  <div data-testid="novel-volume-outline-volumes">
                    <strong>分卷：</strong>
                    {sortVolumeOutlineVolumes(volume.content.volumes).map((item) => (
                      <article
                        key={item.ordinal}
                        className="card"
                        data-testid="novel-volume-outline-volume"
                      >
                        <p className="hint" data-testid="novel-volume-outline-volume-ordinal">
                          第 {item.ordinal} 卷
                        </p>
                        <h3
                          data-testid="novel-volume-outline-volume-title"
                          style={PLAIN_TEXT_STYLE}
                        >
                          {item.title}
                        </h3>
                        <p>
                          <strong>目的：</strong>
                          <span
                            data-testid="novel-volume-outline-volume-purpose"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {item.purpose}
                          </span>
                        </p>
                        <p>
                          <strong>核心冲突：</strong>
                          <span
                            data-testid="novel-volume-outline-volume-conflict"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {item.coreConflict}
                          </span>
                        </p>
                        <p>
                          <strong>升级：</strong>
                          <span
                            data-testid="novel-volume-outline-volume-escalation"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {item.escalation}
                          </span>
                        </p>
                        <p>
                          <strong>高潮：</strong>
                          <span
                            data-testid="novel-volume-outline-volume-climax"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {item.climax}
                          </span>
                        </p>
                        <p>
                          <strong>结果：</strong>
                          <span
                            data-testid="novel-volume-outline-volume-outcome"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {item.outcome}
                          </span>
                        </p>
                        <p className="hint" data-testid="novel-volume-outline-volume-characters">
                          {item.characterKeys
                            .map((key) =>
                              resolveOutlineCharacterName(
                                key,
                                characters === null ? [] : characters.content.characters,
                              ),
                            )
                            .join('、')}
                        </p>
                      </article>
                    ))}
                  </div>

                  <div data-testid="novel-volume-outline-open-questions">
                    <strong>待解答问题：</strong>
                    {volume.content.openQuestions.length === 0 ? (
                      <p className="hint" data-testid="novel-volume-outline-open-questions-empty">
                        没有待解答问题
                      </p>
                    ) : (
                      <ul>
                        {volume.content.openQuestions.map((question, index) => (
                          <li
                            key={`${index}-${question}`}
                            data-testid="novel-volume-outline-open-question"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {question}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <p className="hint" data-testid="novel-volume-outline-version">
                    {outlineVersionText(volume)}
                  </p>
                  {volume.decision === null ? null : (
                    <p className="hint" data-testid="novel-volume-outline-decided-at">
                      决定于 {formatDateTime(volume.decision.decidedAt)}
                    </p>
                  )}
                  {volume.status === 'pending_approval' && !canDecideVolume ? (
                    <p className="hint" data-testid="novel-volume-outline-awaiting-run">
                      分卷结构候选已就绪，等待创作流程进入确认阶段。
                    </p>
                  ) : null}

                  {canDecideVolume ? (
                    <div className="toolbar">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleVolumeOutlineDecision('approved');
                        }}
                        disabled={volumeDeciding !== null}
                        data-testid="novel-volume-outline-approve"
                      >
                        {volumeDeciding === 'approved' ? '提交中…' : '批准这版分卷结构'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          void handleVolumeOutlineDecision('rejected');
                        }}
                        disabled={volumeDeciding !== null}
                        data-testid="novel-volume-outline-reject"
                      >
                        {volumeDeciding === 'rejected' ? '提交中…' : '退回重做'}
                      </button>
                    </div>
                  ) : null}

                  {volumeDecisionError === '' ? null : (
                    <p
                      className="error"
                      role="alert"
                      data-testid="novel-volume-outline-decision-error"
                    >
                      {volumeDecisionError}
                    </p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          {volumeApproved ? (
            <section className="card" data-testid="novel-chapter-outline-card">
              <h2>章节结构候选</h2>
              {chapterLoading ? (
                <p className="hint" role="status" data-testid="novel-chapter-outline-loading">
                  正在读取章节结构候选…
                </p>
              ) : null}

              {chapterError === '' ? null : (
                <>
                  <p className="error" role="alert" data-testid="novel-chapter-outline-error">
                    {chapterError}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPollNonce((value) => value + 1);
                    }}
                    data-testid="novel-chapter-outline-retry"
                  >
                    重新读取
                  </button>
                </>
              )}

              {chapter === null ? (
                chapterLoading || chapterError !== '' ? null : (
                  <p className="hint" data-testid="novel-chapter-outline-empty">
                    还没有章节结构候选
                  </p>
                )
              ) : (
                <div data-testid="novel-chapter-outline-detail">
                  <p data-testid="novel-chapter-outline-status">
                    {chapterOutlineStatusLabel(chapter.status)}
                  </p>
                  <p className="hint" data-testid="novel-chapter-outline-status-notice">
                    {chapterOutlineStatusNotice(chapter.status)}
                  </p>
                  <p className="hint" data-testid="novel-chapter-outline-provenance">
                    {chapterOutlineProvenanceText(chapter)}
                  </p>

                  <p>
                    <strong>总体概览：</strong>
                    <span data-testid="novel-chapter-outline-overview" style={PLAIN_TEXT_STYLE}>
                      {chapter.content.overview}
                    </span>
                  </p>

                  <div data-testid="novel-chapter-outline-volumes">
                    <strong>章节：</strong>
                    {sortChapterOutlineVolumes(chapter.content.volumes).map((volumeItem) => (
                      <section
                        key={volumeItem.volumeOrdinal}
                        className="card"
                        data-testid="novel-chapter-outline-volume"
                      >
                        <h3 data-testid="novel-chapter-outline-volume-ordinal">
                          第 {volumeItem.volumeOrdinal} 卷
                        </h3>
                        <div data-testid="novel-chapter-outline-chapters">
                          {volumeItem.chapters.map((item) => (
                            <article
                              key={item.chapterNo}
                              className="card"
                              data-testid="novel-chapter-outline-chapter"
                            >
                              <p className="hint" data-testid="novel-chapter-outline-chapter-no">
                                第 {item.chapterNo} 章
                              </p>
                              <h4
                                data-testid="novel-chapter-outline-chapter-title"
                                style={PLAIN_TEXT_STYLE}
                              >
                                {item.title}
                              </h4>
                              <p>
                                <strong>目标：</strong>
                                <span
                                  data-testid="novel-chapter-outline-chapter-goal"
                                  style={PLAIN_TEXT_STYLE}
                                >
                                  {item.goal}
                                </span>
                              </p>
                              <p>
                                <strong>核心冲突：</strong>
                                <span
                                  data-testid="novel-chapter-outline-chapter-conflict"
                                  style={PLAIN_TEXT_STYLE}
                                >
                                  {item.coreConflict}
                                </span>
                              </p>
                              <p>
                                <strong>结果：</strong>
                                <span
                                  data-testid="novel-chapter-outline-chapter-outcome"
                                  style={PLAIN_TEXT_STYLE}
                                >
                                  {item.outcome}
                                </span>
                              </p>
                              <div data-testid="novel-chapter-outline-scenes">
                                {sortChapterOutlineScenes(item.scenes).map((scene) => (
                                  <div
                                    key={scene.ordinal}
                                    className="card"
                                    data-testid="novel-chapter-outline-scene"
                                  >
                                    <p
                                      className="hint"
                                      data-testid="novel-chapter-outline-scene-ordinal"
                                    >
                                      场景 {scene.ordinal}
                                    </p>
                                    <p>
                                      <strong>目标：</strong>
                                      <span
                                        data-testid="novel-chapter-outline-scene-goal"
                                        style={PLAIN_TEXT_STYLE}
                                      >
                                        {scene.goal}
                                      </span>
                                    </p>
                                    <p>
                                      <strong>冲突：</strong>
                                      <span
                                        data-testid="novel-chapter-outline-scene-conflict"
                                        style={PLAIN_TEXT_STYLE}
                                      >
                                        {scene.conflict}
                                      </span>
                                    </p>
                                    <p>
                                      <strong>结果：</strong>
                                      <span
                                        data-testid="novel-chapter-outline-scene-outcome"
                                        style={PLAIN_TEXT_STYLE}
                                      >
                                        {scene.outcome}
                                      </span>
                                    </p>
                                  </div>
                                ))}
                              </div>
                              <div data-testid="novel-chapter-outline-foreshadowing">
                                <strong>伏笔：</strong>
                                {item.foreshadowing.length === 0 ? (
                                  <p
                                    className="hint"
                                    data-testid="novel-chapter-outline-foreshadowing-empty"
                                  >
                                    没有伏笔
                                  </p>
                                ) : (
                                  item.foreshadowing.map((entry, index) => (
                                    <p
                                      key={`${index}-${entry}`}
                                      data-testid="novel-chapter-outline-foreshadowing-item"
                                      style={PLAIN_TEXT_STYLE}
                                    >
                                      {entry}
                                    </p>
                                  ))
                                )}
                              </div>
                              <p
                                className="hint"
                                data-testid="novel-chapter-outline-chapter-characters"
                              >
                                {item.characterKeys
                                  .map((key) =>
                                    resolveOutlineCharacterName(
                                      key,
                                      characters === null ? [] : characters.content.characters,
                                    ),
                                  )
                                  .join('、')}
                              </p>
                            </article>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>

                  <div data-testid="novel-chapter-outline-open-questions">
                    <strong>待解答问题：</strong>
                    {chapter.content.openQuestions.length === 0 ? (
                      <p className="hint" data-testid="novel-chapter-outline-open-questions-empty">
                        没有待解答问题
                      </p>
                    ) : (
                      <ul>
                        {chapter.content.openQuestions.map((question, index) => (
                          <li
                            key={`${index}-${question}`}
                            data-testid="novel-chapter-outline-open-question"
                            style={PLAIN_TEXT_STYLE}
                          >
                            {question}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <p className="hint" data-testid="novel-chapter-outline-version">
                    {outlineVersionText(chapter)}
                  </p>
                  {chapter.decision === null ? null : (
                    <p className="hint" data-testid="novel-chapter-outline-decided-at">
                      决定于 {formatDateTime(chapter.decision.decidedAt)}
                    </p>
                  )}
                  {chapter.status === 'pending_approval' && !canDecideChapter ? (
                    <p className="hint" data-testid="novel-chapter-outline-awaiting-run">
                      章节结构候选已就绪，等待创作流程进入确认阶段。
                    </p>
                  ) : null}

                  {canDecideChapter ? (
                    <div className="toolbar">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleChapterOutlineDecision('approved');
                        }}
                        disabled={chapterDeciding !== null}
                        data-testid="novel-chapter-outline-approve"
                      >
                        {chapterDeciding === 'approved' ? '提交中…' : '批准这版章节结构'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          void handleChapterOutlineDecision('rejected');
                        }}
                        disabled={chapterDeciding !== null}
                        data-testid="novel-chapter-outline-reject"
                      >
                        {chapterDeciding === 'rejected' ? '提交中…' : '退回重做'}
                      </button>
                    </div>
                  ) : null}

                  {chapterDecisionError === '' ? null : (
                    <p
                      className="error"
                      role="alert"
                      data-testid="novel-chapter-outline-decision-error"
                    >
                      {chapterDecisionError}
                    </p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          {waiting ? (
            <div className="card" data-testid="novel-question-card">
              <h2>需要你的回答</h2>
              <p data-testid="novel-question" style={PLAIN_TEXT_STYLE}>
                {run.question ?? ''}
              </p>
              {run.options.length === 0 ? null : (
                <div className="toolbar" data-testid="novel-options">
                  {run.options.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setAnswer(option);
                        setSubmitError('');
                      }}
                      disabled={submitting}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              )}
              <label className="hint" htmlFor="novel-answer">
                你的回答（纯文本）
              </label>
              <textarea
                id="novel-answer"
                className="input"
                rows={4}
                maxLength={MAX_ANSWER_LENGTH}
                value={answer}
                onChange={(event) => {
                  setAnswer(event.target.value);
                  setSubmitError('');
                }}
                disabled={submitting}
                data-testid="novel-answer"
              />
              {submitError === '' ? null : (
                <p className="error" role="alert" data-testid="novel-submit-error">
                  {submitError}
                </p>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void handleSubmit();
                }}
                disabled={submitting || answer.trim() === ''}
                data-testid="novel-submit"
              >
                {submitting ? '提交中…' : '提交回答'}
              </button>
            </div>
          ) : null}

          {run.status === 'queued' || run.status === 'running' ? (
            <p className="hint" role="status" data-testid="novel-progress">
              {novelStatusNotice(run.status)}
            </p>
          ) : null}

          {run.status === 'waiting_approval' ? (
            <p className="hint" role="status" data-testid="novel-approval-progress">
              {novelStatusNotice(run.status)}
            </p>
          ) : null}

          {terminal ? (
            <div className="card" data-testid="novel-terminal-card">
              <h2>{novelStatusLabel(run.status)}</h2>
              <p>{novelStatusNotice(run.status)}</p>
            </div>
          ) : null}

          <NovelBindingSection runId={runId} runCompleted={run.status === 'completed'} />
        </>
      )}
    </main>
  );
}

interface NovelBindingSectionProps {
  readonly runId: string;
  readonly runCompleted: boolean;
}

/**
 * Work 绑定与 Story Bible 初始化区（C1-B-D-D-D-C）。
 *
 * 只读 binding + Work 列表；初始化走现有 client。binding 用独立
 * AbortController + 单调序号，迟到响应不覆盖新状态；初始化用单独 in-flight
 * ref，重复点击只发一个请求，卸载后不再写状态。
 */
function NovelBindingSection({
  runId,
  runCompleted,
}: NovelBindingSectionProps): React.ReactElement {
  const router = useRouter();

  const [binding, setBinding] = useState<NovelRunWorkBinding | null>(null);
  const [bindingLoading, setBindingLoading] = useState(runCompleted);
  const [bindingFailed, setBindingFailed] = useState(false);
  const [bindingError, setBindingError] = useState('');
  const [works, setWorks] = useState<WorkSummary[] | null>(null);
  const [worksError, setWorksError] = useState('');
  const [selectedWorkId, setSelectedWorkId] = useState('');
  const [initializing, setInitializing] = useState(false);
  const [initError, setInitError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  const bindingSeqRef = useRef(0);
  const bindingControllerRef = useRef<AbortController | null>(null);
  const initInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bindingControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    bindingSeqRef.current += 1;
    const seq = bindingSeqRef.current;
    bindingControllerRef.current?.abort();

    if (!runCompleted) {
      setBinding(null);
      setBindingLoading(false);
      setBindingFailed(false);
      setBindingError('');
      setWorks(null);
      setWorksError('');
      setSelectedWorkId('');
      return;
    }

    let disposed = false;
    const controller = new AbortController();
    bindingControllerRef.current = controller;
    setBindingLoading(true);
    setBindingFailed(false);
    setBindingError('');
    setWorksError('');

    void (async () => {
      const [bindingResult, worksResult] = await Promise.allSettled([
        fetchNovelRunWorkBinding(runId, { signal: controller.signal }),
        fetchWorks(),
      ]);
      // 单调序号 + 卸载标记：cleanup / runId 变化 / 手动重试后的迟到响应整体丢弃。
      if (disposed || seq !== bindingSeqRef.current || !mountedRef.current) {
        return;
      }

      setBindingLoading(false);

      if (bindingResult.status === 'fulfilled') {
        setBinding(bindingResult.value);
        setBindingFailed(false);
        setBindingError('');
      } else if (
        bindingResult.reason instanceof Error &&
        bindingResult.reason.name === 'AbortError'
      ) {
        return;
      } else if (isNovelBindingMissingError(bindingResult.reason)) {
        // 404 只在稳定码命中时视为“未绑定”，不是红色错误。
        setBinding(null);
        setBindingFailed(false);
        setBindingError('');
      } else if (!handleSessionError(bindingResult.reason, router)) {
        setBinding(null);
        setBindingFailed(true);
        setBindingError(NOVEL_BINDING_READ_ERROR);
      } else {
        return;
      }

      if (worksResult.status === 'fulfilled') {
        setWorks(worksResult.value);
        setWorksError('');
      } else if (!handleSessionError(worksResult.reason, router)) {
        // 列表读取失败保留已有列表，不用空数组伪造。
        setWorksError(NOVEL_BINDING_WORKS_ERROR);
      }
    })();

    return () => {
      disposed = true;
      controller.abort();
    };
  }, [runCompleted, runId, reloadNonce, router]);

  const bound = binding !== null;
  const areaState = resolveNovelBindingAreaState({
    runCompleted,
    loading: bindingLoading,
    bound,
    failed: bindingFailed,
  });
  const canInitialize = canInitializeNovelBinding({
    runCompleted,
    bound,
    loading: bindingLoading,
    inFlight: initializing,
    selectedWorkId,
    works,
  });

  const handleInitialize = async (): Promise<void> => {
    if (initInFlightRef.current || !canInitialize) {
      return;
    }
    initInFlightRef.current = true;
    setInitializing(true);
    setInitError('');
    try {
      await initializeNovelRunWork(runId, selectedWorkId);
      if (!mountedRef.current) {
        return;
      }
      // 201 / 200 成功后重读 binding：新摘要与 Story Bible 入口由同一读取路径产出。
      setReloadNonce((value) => value + 1);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      if (handleSessionError(error, router)) {
        return;
      }
      // 稳定错误固定文案；保留当前选择、作品列表与已有绑定摘要。
      setInitError(novelBindingErrorText(error));
    } finally {
      initInFlightRef.current = false;
      if (mountedRef.current) {
        setInitializing(false);
      }
    }
  };

  return (
    <section className="card" data-testid="novel-binding-card">
      <h2>绑定作品与故事圣经</h2>

      {areaState === 'waiting' ? (
        <p className="hint" role="status" data-testid="novel-binding-waiting">
          {NOVEL_BINDING_WAITING_NOTICE}
        </p>
      ) : null}

      {areaState === 'loading' ? (
        <p className="hint" role="status" data-testid="novel-binding-loading">
          正在读取绑定状态…
        </p>
      ) : null}

      {areaState === 'unavailable' ? (
        <div>
          <p className="error" role="alert" data-testid="novel-binding-error">
            {bindingError === '' ? NOVEL_BINDING_READ_ERROR : bindingError}
          </p>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setReloadNonce((value) => value + 1);
            }}
            data-testid="novel-binding-retry"
          >
            重新读取
          </button>
        </div>
      ) : null}

      {areaState === 'bound' && binding !== null ? (
        <div data-testid="novel-binding-summary">
          <p data-testid="novel-binding-work">
            作品：{novelBindingWorkTitle(works, binding.workId)}
          </p>
          <p className="hint" data-testid="novel-binding-artifact">
            {novelBindingArtifactText(binding)}
          </p>
          <p className="hint" data-testid="novel-binding-revision">
            {novelBindingRevisionText(binding)}
          </p>
          <p className="hint" data-testid="novel-binding-bound-at">
            {novelBindingBoundAtText(binding.boundAt)}
          </p>
          <Link
            className="btn-secondary"
            href={`/works/${binding.workId}/story-bible`}
            data-testid="novel-binding-story-bible"
          >
            打开故事圣经
          </Link>
        </div>
      ) : null}

      {areaState === 'unbound' ? (
        <div data-testid="novel-binding-unbound">
          {worksError === '' ? null : (
            <div>
              <p className="error" role="alert" data-testid="novel-binding-works-error">
                {worksError}
              </p>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setReloadNonce((value) => value + 1);
                }}
                data-testid="novel-binding-works-retry"
              >
                重新读取
              </button>
            </div>
          )}

          {worksError !== '' ? null : works === null ? (
            <p className="hint" role="status" data-testid="novel-binding-works-loading">
              正在读取作品列表…
            </p>
          ) : works.length === 0 ? (
            <p className="hint" data-testid="novel-binding-works-empty">
              {NOVEL_BINDING_WORKS_EMPTY}
            </p>
          ) : (
            <div>
              <label className="hint" htmlFor="novel-binding-work-select">
                选择作品
              </label>
              <select
                id="novel-binding-work-select"
                className="input"
                value={selectedWorkId}
                onChange={(event) => {
                  setSelectedWorkId(event.target.value);
                  setInitError('');
                }}
                disabled={initializing}
                data-testid="novel-binding-work-select"
              >
                <option value="">请选择作品</option>
                {works.map((work) => (
                  <option key={work.id} value={work.id}>
                    {novelBindingWorkTitle([work], work.id)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void handleInitialize();
                }}
                disabled={!canInitialize}
                data-testid="novel-binding-initialize"
              >
                {initializing ? '初始化中…' : '绑定并初始化故事圣经'}
              </button>
            </div>
          )}

          {initError === '' ? null : (
            <p className="error" role="alert" data-testid="novel-binding-init-error">
              {initError}
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}
