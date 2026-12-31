import {
  isGifSignature,
  type ExportJobRequestItem,
  type MainToUiMessage,
  type SavedSettings,
  type SelectionReport,
  type UiToMainMessage,
} from '../core';
import {
  analyzeFrameScene,
  collectMotionLayers,
  computeFrameSnapshotHash,
  readMotion,
} from './analyzer';
import { createT01Fixtures } from './fixtures';
import {
  cleanupActiveTempNodesSync,
  cleanupOrphanTempNodes,
  createJpegRenderSession,
  isExportRootNode,
  isTempExportNode,
  type JpegRenderSession,
} from './renderer';

function postToUi(message: MainToUiMessage): void {
  figma.ui.postMessage(message);
}

function errorDetails(err: unknown): { message: string; stack?: string } {
  if (!(err instanceof Error)) {
    return { message: String(err) };
  }
  return { message: err.message, ...(err.stack ? { stack: err.stack } : {}) };
}

function postError(err: unknown): void {
  postToUi({ type: 'error', ...errorDetails(err) });
}

const SETTINGS_KEY = 'settings';

async function loadSettings(): Promise<void> {
  try {
    const saved = (await figma.clientStorage.getAsync(SETTINGS_KEY)) as Partial<SavedSettings> | undefined;
    if (typeof saved?.maxHeightEnabled === 'boolean' && typeof saved.maxHeight === 'string') {
      postToUi({
        type: 'settings-loaded',
        settings: { maxHeightEnabled: saved.maxHeightEnabled, maxHeight: saved.maxHeight },
      });
    }
  } catch {
    // 저장된 설정을 읽지 못해도 기본값으로 계속 쓸 수 있다.
  }
}

let activeAnalysisId = 0;
let analyzedFrameId: string | null = null;
let analyzedPage: PageNode | null = null;
let notifiedStaleForCurrentAnalysis = false;
let cleanedOrphanCount = 0;

let isExporting = false;
let activeExportJobId: string | null = null;
const cancelledJobIds = new Set<string>();

interface PendingAck {
  jobId: string;
  index: number;
  resolve: () => void;
}
let pendingAck: PendingAck | null = null;

function resolvePendingAckIfMatch(jobId: string, index?: number): void {
  if (!pendingAck || pendingAck.jobId !== jobId) {
    return;
  }
  if (index !== undefined && pendingAck.index !== index) {
    return;
  }
  const resolve = pendingAck.resolve;
  pendingAck = null;
  resolve();
}

function waitForItemAck(jobId: string, index: number): Promise<void> {
  if (cancelledJobIds.has(jobId)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    pendingAck = { jobId, index, resolve };
  });
}

function isJobCancelled(jobId: string): boolean {
  return cancelledJobIds.has(jobId) || activeExportJobId !== jobId;
}

function handlePageNodeChange(event: NodeChangeEvent): void {
  if (isExporting || !analyzedFrameId || notifiedStaleForCurrentAnalysis) {
    return;
  }
  const hasRelevantChange = event.nodeChanges.some((change) => {
    const node = change.type === 'DELETE' ? change.node : change.node;
    if (isTempExportNode(node as BaseNode)) {
      return false;
    }
    return true;
  });
  if (!hasRelevantChange) {
    return;
  }
  notifiedStaleForCurrentAnalysis = true;
  postToUi({
    type: 'analysis-stale',
    frameId: analyzedFrameId,
    reason: '문서 레이어 또는 속성이 변경되었습니다. 다시 분석한 뒤 내보내세요.',
  });
}

function detachPageListener(): void {
  if (analyzedPage) {
    try {
      analyzedPage.off('nodechange', handlePageNodeChange);
    } catch {
      // Ignore if page was already removed.
    }
    analyzedPage = null;
  }
}

function attachPageListener(page: PageNode): void {
  if (analyzedPage && analyzedPage.id === page.id) {
    return;
  }
  detachPageListener();
  analyzedPage = page;
  page.on('nodechange', handlePageNodeChange);
}

function makeNonOkReport(
  analysisId: number,
  status: 'empty' | 'multiple' | 'not-frame',
  message: string,
  selectedNodeType: string | null,
): SelectionReport {
  return {
    analysisId,
    snapshotHash: null,
    status,
    message,
    selectedNodeType,
    frameId: null,
    frameName: null,
    frameWidth: null,
    frameHeight: null,
    frameCanvasX: null,
    frameCanvasY: null,
    hasFractionalCanvasOrigin: false,
    isRootAxisAligned: true,
    fills: [],
    motionLayers: [],
    isRootAnimated: false,
    mixedFillNodeNames: [],
    unsupportedImageStrokeNodes: [],
    layers: [],
    cutGuides: { sectionEdges: [], content: [] },
    stale: false,
    cleanedTempNodes: cleanedOrphanCount,
  };
}

async function analyzeSelection(): Promise<void> {
  const analysisId = ++activeAnalysisId;
  const page = figma.currentPage;
  cleanedOrphanCount += cleanupOrphanTempNodes(page);
  const selection = page.selection;

  if (selection.length === 0) {
    analyzedFrameId = null;
    notifiedStaleForCurrentAnalysis = false;
    detachPageListener();
    postToUi({
      type: 'selection-report',
      report: makeNonOkReport(analysisId, 'empty', '캔버스에서 상세페이지 프레임을 하나 선택하세요.', null),
    });
    return;
  }

  if (selection.length > 1) {
    analyzedFrameId = null;
    notifiedStaleForCurrentAnalysis = false;
    detachPageListener();
    postToUi({
      type: 'selection-report',
      report: makeNonOkReport(analysisId, 'multiple', '여러 개가 선택되어 있습니다. 상세페이지 프레임 하나만 선택하세요.', null),
    });
    return;
  }

  const node = selection[0];
  if (!node || !isExportRootNode(node)) {
    analyzedFrameId = null;
    notifiedStaleForCurrentAnalysis = false;
    detachPageListener();
    postToUi({
      type: 'selection-report',
      report: makeNonOkReport(
        analysisId,
        'not-frame',
        node?.type === 'GROUP' || node?.type === 'SECTION'
          ? `${node.type === 'GROUP' ? '그룹' : '섹션'}은 바로 내보낼 수 없습니다. 안에 있는 프레임을 선택하거나 프레임으로 감싸 주세요.`
          : '프레임, 오토 레이아웃, 컴포넌트 또는 인스턴스를 하나 선택하세요.',
        node?.type ?? null,
      ),
    });
    return;
  }

  postToUi({ type: 'analysis-started' });

  const canvasX = node.absoluteTransform[0][2];
  const canvasY = node.absoluteTransform[1][2];
  const hasFractionalCanvasOrigin =
    Math.abs(canvasX - Math.round(canvasX)) > 1e-4 ||
    Math.abs(canvasY - Math.round(canvasY)) > 1e-4;

  const sceneAnalysis = await analyzeFrameScene(node);
  if (analysisId !== activeAnalysisId) {
    return;
  }

  const snapshotHash = computeFrameSnapshotHash(node);
  analyzedFrameId = node.id;
  notifiedStaleForCurrentAnalysis = false;
  attachPageListener(page);

  const gifCount = sceneAnalysis.fills.filter((f) => f.detectedFormat === 'GIF').length;
  const report: SelectionReport = {
    analysisId,
    snapshotHash,
    status: 'ok',
    message:
      sceneAnalysis.fills.length > 0
        ? `이미지 채우기 ${sceneAnalysis.fills.length}건(자동 감지 GIF ${gifCount}건)을 분석했습니다.`
        : '가시 이미지 채우기가 없는 정적 프레임입니다. 전체 프레임을 JPG 1장으로 내보낼 수 있습니다.',
    selectedNodeType: node.type,
    frameId: node.id,
    frameName: node.name,
    frameWidth: node.width,
    frameHeight: node.height,
    frameCanvasX: canvasX,
    frameCanvasY: canvasY,
    hasFractionalCanvasOrigin,
    isRootAxisAligned: sceneAnalysis.isRootAxisAligned,
    fills: sceneAnalysis.fills,
    motionLayers: collectMotionLayers(node),
    isRootAnimated: readMotion(node) !== null,
    mixedFillNodeNames: sceneAnalysis.mixedFillNodeNames,
    unsupportedImageStrokeNodes: sceneAnalysis.unsupportedImageStrokeNodes,
    layers: sceneAnalysis.layers,
    cutGuides: sceneAnalysis.cutGuides,
    stale: false,
    cleanedTempNodes: cleanedOrphanCount,
  };

  postToUi({ type: 'selection-report', report });
}

async function runSequentialExport(
  msg: Extract<UiToMainMessage, { type: 'start-export' }>,
): Promise<void> {
  const {
    jobId,
    frameId,
    expectedSnapshotHash,
    frameWidth,
    frameHeight,
    scale,
    staticFormat,
    items,
  } = msg;

  if (isExporting) {
    postToUi({
      type: 'export-failed',
      jobId,
      message: '이미 다른 내보내기 작업이 진행 중입니다.',
    });
    return;
  }

  isExporting = true;
  activeExportJobId = jobId;
  let session: JpegRenderSession | null = null;

  try {
    const targetNode = await figma.getNodeByIdAsync(frameId);
    if (!targetNode || targetNode.removed || !isExportRootNode(targetNode)) {
      postToUi({
        type: 'export-failed',
        jobId,
        stale: true,
        message: '선택한 상세페이지 프레임을 찾을 수 없습니다. 다시 분석해 주세요.',
      });
      return;
    }

    const currentSnapshotHash = computeFrameSnapshotHash(targetNode);
    if (currentSnapshotHash !== expectedSnapshotHash) {
      notifiedStaleForCurrentAnalysis = true;
      postToUi({
        type: 'export-failed',
        jobId,
        stale: true,
        message: '문서가 변경되어 분석 결과가 최신이 아닙니다. 다시 분석한 뒤 내보내세요.',
      });
      await analyzeSelection();
      return;
    }

    if (isJobCancelled(jobId)) {
      postToUi({ type: 'export-cancelled', jobId });
      return;
    }

    const needsRenderSession = items.some(
      (item: ExportJobRequestItem) =>
        item.kind === 'jpeg' ||
        item.sourceKind === 'motion' ||
        item.hasOverlay ||
        item.needsBackground,
    );
    if (needsRenderSession) {
      postToUi({
        type: 'export-progress',
        jobId,
        currentIndex: 0,
        total: items.length,
        filename: items[0]?.filename ?? '',
        stage: 'preparing',
      });
      session = await createJpegRenderSession(
        targetNode,
        jobId,
        frameWidth,
        frameHeight,
        scale,
        staticFormat,
      );
    }

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item) {
        continue;
      }

      if (isJobCancelled(jobId)) {
        postToUi({ type: 'export-cancelled', jobId });
        return;
      }

      if (item.kind === 'gif') {
        let bytes: Uint8Array = new Uint8Array(0);
        if (item.sourceKind === 'motion') {
          if (!session) {
            throw new Error('애니메이션 렌더 세션이 초기화되지 않았습니다.');
          }
          postToUi({
            type: 'export-progress',
            jobId,
            currentIndex: i + 1,
            total: items.length,
            filename: item.filename,
            stage: 'rendering-motion',
          });
          bytes = await session.renderMotionGif(item.top, item.bottom);
        } else if (item.sourceKind === 'auto') {
          postToUi({
            type: 'export-progress',
            jobId,
            currentIndex: i + 1,
            total: items.length,
            filename: item.filename,
            stage: 'reading-gif',
          });

          const image = figma.getImageByHash(item.imageHash);
          if (!image) {
            postToUi({
              type: 'export-failed',
              jobId,
              filename: item.filename,
              message: `“${item.nodeName}”의 GIF 이미지를 읽을 수 없습니다(getImageByHash null). 원본 파일을 직접 지정하세요.`,
            });
            return;
          }

          bytes = await image.getBytesAsync();
          if (isJobCancelled(jobId)) {
            postToUi({ type: 'export-cancelled', jobId });
            return;
          }

          if (!isGifSignature(bytes)) {
            postToUi({
              type: 'export-failed',
              jobId,
              filename: item.filename,
              message: `“${item.nodeName}”에서 추출한 바이트가 GIF 시그니처가 아닙니다. 원본 파일을 직접 지정하세요.`,
            });
            return;
          }
        } else if (!item.hasOverlay && !item.needsBackground) {
          // UI already holds the validated manual GIF bytes and no Figma layer compositing is needed.
          continue;
        }

        let overlayPng: Uint8Array | undefined;
        let backgroundPng: Uint8Array | undefined;
        if (session && item.hasOverlay) {
          overlayPng = await session.renderGifOverlay(item.top, item.bottom, item.nodeId);
        }
        if (session && item.needsBackground) {
          backgroundPng = await session.renderGifBackground(item.top, item.bottom, item.nodeId);
        }
        if (isJobCancelled(jobId)) {
          postToUi({ type: 'export-cancelled', jobId });
          return;
        }

        postToUi({
          type: 'export-item-ready',
          jobId,
          index: item.index,
          filename: item.filename,
          kind: 'gif',
          width: frameWidth,
          height: item.bottom - item.top,
          bytes,
          ...(overlayPng ? { overlayPng } : {}),
          ...(backgroundPng ? { backgroundPng } : {}),
        });
        await waitForItemAck(jobId, item.index);
      } else {
        if (!session) {
          throw new Error('JPEG 렌더 세션이 초기화되지 않았습니다.');
        }

        postToUi({
          type: 'export-progress',
          jobId,
          currentIndex: i + 1,
          total: items.length,
          filename: item.filename,
          stage: 'rendering',
        });

        const bytes = await session.renderSegment(item.top, item.bottom);
        if (isJobCancelled(jobId)) {
          postToUi({ type: 'export-cancelled', jobId });
          return;
        }

        postToUi({
          type: 'export-item-ready',
          jobId,
          index: item.index,
          filename: item.filename,
          kind: 'jpeg',
          width: item.width,
          height: item.height,
          bytes,
        });
        await waitForItemAck(jobId, item.index);
      }

      if (isJobCancelled(jobId)) {
        postToUi({ type: 'export-cancelled', jobId });
        return;
      }
    }

    postToUi({ type: 'export-complete', jobId });
  } catch (err) {
    if (isJobCancelled(jobId)) {
      postToUi({ type: 'export-cancelled', jobId });
      return;
    }
    postToUi({
      type: 'export-failed',
      jobId,
      ...errorDetails(err),
    });
  } finally {
    session?.dispose();
    cleanupActiveTempNodesSync();
    resolvePendingAckIfMatch(jobId);
    if (activeExportJobId === jobId) {
      activeExportJobId = null;
    }
    isExporting = false;
  }
}

cleanedOrphanCount = cleanupOrphanTempNodes(figma.currentPage);

figma.showUI(__html__, {
  width: 300,
  height: 220,
  themeColors: true,
});

figma.on('selectionchange', () => {
  if (isExporting) {
    return;
  }
  analyzeSelection().catch(postError);
});

figma.on('close', () => {
  if (activeExportJobId) {
    cancelledJobIds.add(activeExportJobId);
    resolvePendingAckIfMatch(activeExportJobId);
  }
  detachPageListener();
  cleanupActiveTempNodesSync();
});

figma.ui.onmessage = async (rawMsg: unknown) => {
  const msg = rawMsg as UiToMainMessage | null;
  if (!msg || typeof msg !== 'object') {
    return;
  }

  try {
    switch (msg.type) {
      case 'ready':
        postToUi({ type: 'env-info', editorType: figma.editorType, apiVersion: figma.apiVersion });
        await loadSettings();
        await analyzeSelection();
        break;
      case 'save-settings':
        await figma.clientStorage.setAsync(SETTINGS_KEY, msg.settings).catch(() => undefined);
        break;
      case 'analyze-selection':
        await analyzeSelection();
        break;
      case 'focus-node': {
        const target = await figma.getNodeByIdAsync(msg.nodeId);
        if (target && !target.removed && 'absoluteBoundingBox' in target) {
          figma.viewport.scrollAndZoomIntoView([target as SceneNode]);
        }
        break;
      }
      case 'resize-ui': {
        const w = Math.max(260, Math.min(480, Math.round(msg.width)));
        const h = Math.max(150, Math.min(680, Math.round(msg.height)));
        figma.ui.resize(w, h);
        break;
      }
      case 'create-t01-fixtures': {
        const created = await createT01Fixtures();
        postToUi({
          type: 'fixtures-created',
          pageName: created.pageName,
          frames: created.frames,
          warnings: created.warnings,
        });
        await analyzeSelection();
        break;
      }
      case 'request-image-bytes': {
        try {
          const img = figma.getImageByHash(msg.imageHash);
          if (!img) {
            postToUi({
              type: 'image-bytes-response',
              imageHash: msg.imageHash,
              nodeName: msg.nodeName,
              bytes: null,
              error: 'figma.getImageByHash()가 null을 반환했습니다.',
            });
            return;
          }
          const bytes = await img.getBytesAsync();
          postToUi({
            type: 'image-bytes-response',
            imageHash: msg.imageHash,
            nodeName: msg.nodeName,
            bytes,
            error: null,
          });
        } catch (err) {
          postToUi({
            type: 'image-bytes-response',
            imageHash: msg.imageHash,
            nodeName: msg.nodeName,
            bytes: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        break;
      }
      case 'start-export':
        await runSequentialExport(msg);
        break;
      case 'export-item-ack':
        resolvePendingAckIfMatch(msg.jobId, msg.index);
        break;
      case 'cancel-export':
        cancelledJobIds.add(msg.jobId);
        resolvePendingAckIfMatch(msg.jobId);
        break;
    }
  } catch (err) {
    postError(err);
  }
};
