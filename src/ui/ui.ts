import {
  buildExportPlan,
  buildStoreZipParts,
  drawRgbaFrame,
  encodeVideoGif,
  crc32,
  getActionableWarnings,
  getExportGuide,
  getVerifiedMaxJpegHeight,
  buildBugReport,
  inspectGifBytes,
  PLUGIN_VERSION,
  readImageDimensions,
  type BugReportData,
  type BugReportFailure,
  MAX_ZIP_TOTAL_BYTES,
  padRgbaRows,
  resizeGifBytesAsync,
  sanitizeZipFilename,
  type AnalysisState,
  type AnalyzedImageFill,
  type ExportJobRequestItem,
  type ExportPlan,
  type ExportPlanItem,
  type FrameResizerFn,
  type GifInspectionResult,
  type ClippedGif,
  type GifClipMode,
  type GifPlacementInput,
  type MainToUiMessage,
  type SelectionReport,
  type StaticExportFormat,
  type StoreZipEntry,
  type UiToMainMessage,
  type VideoStillInput,
} from '../core';
import {
  createVideoFrameReader,
  isVideoFile,
  readVideoSource,
  videoAsInspection,
  type VideoSource,
} from './video';

const appEl = document.getElementById('app') as HTMLElement;
const gifModePill = document.getElementById('gif-mode-pill') as HTMLSpanElement;
const reanalyzeBtn = document.getElementById('reanalyze-btn') as HTMLButtonElement;

const scaleSelect = document.getElementById('scale-select') as HTMLSelectElement;
const formatSelect = document.getElementById('format-select') as HTMLSelectElement;
const moreSettingsBtn = document.getElementById('more-settings-btn') as HTMLButtonElement;
const moreSettingsPanel = document.getElementById('more-settings-panel') as HTMLElement;

const splitGifsCheckbox = document.getElementById('split-gifs-checkbox') as HTMLInputElement;
const maxHeightEnabled = document.getElementById('max-height-enabled') as HTMLInputElement;
const maxHeightInput = document.getElementById('max-height-input') as HTMLInputElement;
const limitHelper = document.getElementById('limit-helper') as HTMLParagraphElement;

const manualFillsSection = document.getElementById('manual-fills-section') as HTMLDivElement;
const fillsToggleBtn = document.getElementById('fills-toggle-btn') as HTMLButtonElement;
const fillsChevron = document.getElementById('fills-chevron') as unknown as SVGSVGElement;
const fillsContent = document.getElementById('fills-content') as HTMLDivElement;
const fillsCount = document.getElementById('fills-count') as HTMLSpanElement;
const fillsList = document.getElementById('fills-list') as HTMLUListElement;

const copyDebugBtn = document.getElementById('copy-debug-btn') as HTMLButtonElement;
const saveDebugBtn = document.getElementById('save-debug-btn') as HTMLButtonElement;
const debugStatus = document.getElementById('debug-status') as HTMLDivElement;

const exportBtn = document.getElementById('export-btn') as HTMLButtonElement;
const exportSpinner = document.getElementById('export-spinner') as HTMLSpanElement;
const exportLabel = document.getElementById('export-label') as HTMLSpanElement;
const exportGuide = document.getElementById('export-guide') as HTMLDivElement;
const exportGuideText = document.getElementById('export-guide-text') as HTMLSpanElement;
const guideReanalyzeBtn = document.getElementById('guide-reanalyze-btn') as HTMLButtonElement;
const srStatus = document.getElementById('sr-status') as HTMLSpanElement;
const progressBox = document.getElementById('progress-box') as HTMLDivElement;
const progressLabel = document.getElementById('progress-label') as HTMLSpanElement;
const progressCount = document.getElementById('progress-count') as HTMLSpanElement;
const progressFill = document.getElementById('progress-fill') as HTMLDivElement;
const cancelExportBtn = document.getElementById('cancel-export-btn') as HTMLButtonElement;

const downloadRow = document.getElementById('download-row') as HTMLDivElement;
const downloadZipBtn = document.getElementById('download-zip-btn') as HTMLButtonElement;
const resetExportBtn = document.getElementById('reset-export-btn') as HTMLButtonElement;

const exportStatus = document.getElementById('export-status') as HTMLDivElement;

const issuesBox = document.getElementById('issues-box') as HTMLElement;
const issuesList = document.getElementById('issues-list') as HTMLUListElement;
const reportBar = document.getElementById('report-bar') as HTMLDivElement;
const saveReportBtn = document.getElementById('save-report-btn') as HTMLButtonElement;
const reportStatus = document.getElementById('report-status') as HTMLParagraphElement;
const reportNote = document.getElementById('report-note') as HTMLInputElement;

const previewSection = document.getElementById('preview-section') as HTMLElement;
const previewToggleBtn = document.getElementById('preview-toggle-btn') as HTMLButtonElement;
const previewChevron = document.getElementById('preview-chevron') as unknown as SVGSVGElement;
const previewSummary = document.getElementById('preview-summary') as HTMLSpanElement;
const previewContent = document.getElementById('preview-content') as HTMLDivElement;
const planEmpty = document.getElementById('plan-empty') as HTMLDivElement;
const planList = document.getElementById('plan-list') as HTMLUListElement;

const clippedSection = document.getElementById('clipped-section') as HTMLElement;
const clippedList = document.getElementById('clipped-list') as HTMLUListElement;
const manualGifFileInput = document.getElementById('manual-gif-file-input') as HTMLInputElement;

interface ManualGifMatch {
  sourceKey: string;
  imageHash: string;
  fileName: string;
  /** 영상이면 비어 있고 video를 쓴다. */
  bytes: Uint8Array;
  video: VideoSource | null;
  inspection: GifInspectionResult;
  confirmed: boolean;
}

interface DebugLogEntry {
  time: string;
  event: string;
  detail?: unknown;
}

type ExportUiPhase = 'idle' | 'review' | 'preparing' | 'ready-to-download';

const MAX_DEBUG_LOGS = 50;
const PLUGIN_WIDTH = 300;

let analysisState: AnalysisState = 'loading';
let currentReport: SelectionReport | null = null;
let currentPlan: ExportPlan | null = null;
let uiPhase: ExportUiPhase = 'idle';
let activeJobId: string | null = null;
let activeJobPlan: ExportPlan | null = null;
let activeJobEntries = new Map<number, StoreZipEntry>();
let activeJobTotalBytes = 0;
/** false면 아직 UI에서만 변환 중이라 main에 취소를 맡길 수 없다. */
let mainExportStarted = false;
let readyZipUrl: string | null = null;
let readyZipFilename = 'export.zip';
let exportNotice: { tone: 'ok' | 'warn' | 'err'; text: string } | null = null;
let pendingManualTargetKey: string | null = null;
let activeDebugBlobUrl: string | null = null;
let settingsOpen = false;
let previewOpen = false;
let manualFillsOpen = false;
let lastRequestedHeight = 0;

const manualMatches = new Map<string, ManualGifMatch>();
const gifClipModes = new Map<string, GifClipMode>();
const debugLogs: DebugLogEntry[] = [];
let lastFailure: BugReportFailure | null = null;
let lastProgress: BugReportFailure['progress'];
let lastExport: BugReportData['lastExport'] = null;
let figmaEnv: { editorType?: string; apiVersion?: string } = {};

function recordDebugLog(event: string, detail?: unknown): void {
  debugLogs.push({
    time: new Date().toISOString(),
    event,
    ...(detail !== undefined ? { detail } : {}),
  });
  if (debugLogs.length > MAX_DEBUG_LOGS) {
    debugLogs.shift();
  }
}

function postToMain(msg: UiToMainMessage): void {
  parent.postMessage({ pluginMessage: msg }, '*');
}

function requestAutoResize(): void {
  const height = Math.max(150, Math.min(680, Math.ceil(appEl.getBoundingClientRect().height) + 2));
  if (Math.abs(height - lastRequestedHeight) >= 2) {
    lastRequestedHeight = height;
    postToMain({ type: 'resize-ui', width: PLUGIN_WIDTH, height });
  }
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1);
}

function readScaleOption(): number {
  const val = Number(scaleSelect.value);
  return Number.isFinite(val) && val > 0 ? val : 1;
}

function readStaticFormatOption(): StaticExportFormat {
  return formatSelect.value === 'PNG' ? 'PNG' : 'JPG';
}

function readMaxStaticHeightOption(): number | null {
  if (!maxHeightEnabled.checked) {
    return null;
  }
  const parsed = Number(maxHeightInput.value);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.floor(parsed);
}

function createCanvasFrameResizer(): FrameResizerFn {
  const srcCanvas = document.createElement('canvas');
  const dstCanvas = document.createElement('canvas');
  const srcCtx = srcCanvas.getContext('2d');
  const dstCtx = dstCanvas.getContext('2d');

  if (!srcCtx || !dstCtx) {
    return drawRgbaFrame;
  }

  return (srcRgba, srcW, srcH, dstW, dstH, matrix) => {
    if (srcCanvas.width !== srcW || srcCanvas.height !== srcH) {
      srcCanvas.width = srcW;
      srcCanvas.height = srcH;
    }
    if (dstCanvas.width !== dstW || dstCanvas.height !== dstH) {
      dstCanvas.width = dstW;
      dstCanvas.height = dstH;
    }

    const srcImageData = srcCtx.createImageData(srcW, srcH);
    srcImageData.data.set(srcRgba);
    srcCtx.putImageData(srcImageData, 0, 0);

    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.clearRect(0, 0, dstW, dstH);
    const [a, b, c, d, e, f] = matrix ?? [dstW, 0, 0, dstH, 0, 0];
    dstCtx.setTransform(a / srcW, b / srcW, c / srcH, d / srcH, e, f);
    dstCtx.drawImage(srcCanvas, 0, 0);
    dstCtx.setTransform(1, 0, 0, 1, 0, 0);

    return dstCtx.getImageData(0, 0, dstW, dstH).data;
  };
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function decodePngToRgba(
  pngBytes: Uint8Array,
  width: number,
  height: number,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const blob = new Blob([pngBytes as unknown as BlobPart], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    // Figma 렌더 크기는 반올림으로 1px 다를 수 있어 GIF 출력 크기에 맞춘다.
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D 캔버스 컨텍스트를 생성하지 못했습니다.');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      rgba: imgData.data,
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
}

function recordFailure(message: string, stack?: string): void {
  lastFailure = {
    time: new Date().toISOString(),
    message,
    ...(stack ? { stack } : {}),
    ...(lastProgress ? { progress: lastProgress } : {}),
  };
  recordDebugLog('failure', { message });
}

function errorStack(err: unknown): string | undefined {
  return err instanceof Error ? err.stack : undefined;
}

function collectManualSummary() {
  return Array.from(manualMatches.values()).map((m) => ({
    sourceKey: m.sourceKey,
    imageHash: m.imageHash,
    fileName: m.fileName,
    byteLength: m.video?.blob.size ?? m.bytes.byteLength,
    videoDuration: m.video?.duration ?? null,
    confirmed: m.confirmed,
    inspection: m.inspection,
  }));
}

function collectOptions() {
  return {
    scale: readScaleOption(),
    staticFormat: readStaticFormatOption(),
    splitGifs: splitGifsCheckbox.checked,
    maxStaticHeightEnabled: maxHeightEnabled.checked,
    maxStaticHeightValue: readMaxStaticHeightOption(),
  };
}

function buildReportText(): string {
  return buildBugReport({
    note: reportNote.value,
    environment: { ...figmaEnv, userAgent: navigator.userAgent, uiPhase },
    options: collectOptions(),
    failure: lastFailure,
    selection: currentReport,
    plan: currentPlan,
    lastExport,
    manualMatches: collectManualSummary(),
    logs: debugLogs,
  });
}

function saveBugReport(): void {
  const url = URL.createObjectURL(new Blob([buildReportText()], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  // 파일을 다른 사람에게 보내므로 프레임 이름을 파일명에 넣지 않는다.
  anchor.download = `export-plus-report-${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);

  reportStatus.textContent = '플러그인 페이지의 지원 연락처로 보내 주세요.';
  requestAutoResize();
}

function showDebugNotice(tone: 'ok' | 'warn' | 'err', text: string): void {
  debugStatus.className = `notice notice-${tone}`;
  debugStatus.classList.remove('hidden');
  debugStatus.textContent = text;
  requestAutoResize();
}

function buildDebugSnapshotJson(): string {
  const payload = {
    exportedAt: new Date().toISOString(),
    pluginVersion: PLUGIN_VERSION,
    environment: { ...figmaEnv, userAgent: navigator.userAgent },
    failure: lastFailure,
    uiPhase,
    options: collectOptions(),
    selectionReport: currentReport,
    exportPlan: currentPlan,
    manualMatches: collectManualSummary(),
    recentLogs: debugLogs,
  };

  return JSON.stringify(payload, null, 2);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below inside sandboxed iframe.
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

function revokeReadyZip(): void {
  if (readyZipUrl) {
    URL.revokeObjectURL(readyZipUrl);
    readyZipUrl = null;
  }
  activeJobEntries.clear();
  activeJobTotalBytes = 0;
  activeJobPlan = null;
}

function resetExportState(notice: { tone: 'ok' | 'warn' | 'err'; text: string } | null = null, stack?: string): void {
  if (notice?.tone === 'err') {
    recordFailure(notice.text, stack);
  }
  revokeReadyZip();
  activeJobId = null;
  exportNotice = notice;
  uiPhase = currentReport?.status === 'ok' ? 'review' : 'idle';
}

function triggerReadyZipDownload(): void {
  if (!readyZipUrl) {
    return;
  }
  const anchor = document.createElement('a');
  anchor.href = readyZipUrl;
  anchor.download = readyZipFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function pruneInvalidManualMatches(report: SelectionReport): void {
  if (report.status !== 'ok') {
    manualMatches.clear();
    gifClipModes.clear();
    return;
  }
  const byKey = new Map(report.fills.map((f) => [f.sourceKey, f]));
  for (const [key, match] of [...manualMatches.entries()]) {
    const fill = byKey.get(key);
    if (!fill || fill.imageHash !== match.imageHash) {
      manualMatches.delete(key);
    }
  }
}

function computePlanForCurrentReport(): ExportPlan | null {
  const report = currentReport;
  if (!report || report.status !== 'ok') {
    return null;
  }

  const gifCandidates: GifPlacementInput[] = [];
  const unconfirmedManualSourceKeys: string[] = [];
  const videoStills: VideoStillInput[] = [];

  for (const fill of report.fills) {
    const manual = manualMatches.get(fill.sourceKey);
    const shouldIncludeAsGif =
      manual !== undefined ||
      fill.detectedFormat === 'GIF' ||
      fill.readError !== null;

    if (!shouldIncludeAsGif) {
      if (fill.detectedFormat === 'VIDEO') {
        videoStills.push({
          sourceKey: fill.sourceKey,
          nodeId: fill.nodeId,
          nodeName: fill.nodeName,
          visibleBox: fill.visibleBox,
        });
      }
      continue;
    }

    if (manual && !manual.confirmed) {
      unconfirmedManualSourceKeys.push(fill.sourceKey);
    }

    gifCandidates.push({
      sourceKey: fill.sourceKey,
      nodeId: fill.nodeId,
      nodeName: fill.nodeName,
      nodeType: fill.nodeType,
      fillIndex: fill.fillIndex,
      imageHash: fill.imageHash,
      sourceKind: manual ? 'manual' : 'auto',
      manualFileName: manual ? manual.fileName : null,
      hasNonAxisAlignedTransform: fill.hasNonAxisAlignedTransform,
      localLeft: fill.localLeft,
      localTop: fill.localTop,
      localRight: fill.localRight,
      localBottom: fill.localBottom,
      isSupportedNodeType: fill.isSupportedNodeType,
      hasVisibleChildren: fill.hasVisibleChildren,
      hasCornerRadius: fill.hasCornerRadius,
      hasVisibleStroke: fill.hasVisibleStroke,
      hasVisibleEffects: fill.hasVisibleEffects,
      hasUnsupportedBlendOrOpacity: fill.hasUnsupportedBlendOrOpacity,
      hasMaskIssue: fill.hasMaskIssue,
      visibleBox: fill.visibleBox,
      clipMode: gifClipModes.get(fill.sourceKey) ?? 'visible',
      hasMultipleImageFills: fill.hasMultipleImageFills,
      hasVisibleFillAboveGif: fill.hasVisibleFillAboveGif,
      scaleMode: fill.scaleMode,
      imageTransform: fill.imageTransform,
      hasImageRotationOrFilters: fill.hasImageRotationOrFilters,
      hasUnsupportedImageStroke: fill.hasUnsupportedImageStroke,
      occludingLayerNames: fill.occludingLayerNames,
      gifInspection: manual ? manual.inspection : fill.gifInspection,
      readError: manual ? null : fill.readError,
    });
  }

  return buildExportPlan({
    frameName: report.frameName ?? 'export',
    frameWidth: report.frameWidth ?? 0,
    frameHeight: report.frameHeight ?? 0,
    isRootAxisAligned: report.isRootAxisAligned,
    gifCandidates,
    motionLayers: report.motionLayers,
    isRootAnimated: report.isRootAnimated,
    videoStills,
    unsupportedImageStrokeNodes: report.unsupportedImageStrokeNodes,
    maxStaticHeight: readMaxStaticHeightOption(),
    cutGuides: report.cutGuides,
    unconfirmedManualSourceKeys,
    scale: readScaleOption(),
    staticFormat: readStaticFormatOption(),
    splitGifs: splitGifsCheckbox.checked,
  });
}

function openManualGifPicker(sourceKey: string): void {
  pendingManualTargetKey = sourceKey;
  manualGifFileInput.value = '';
  manualGifFileInput.click();
}

function renderPlanRow(item: ExportPlanItem, plan: ExportPlan): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'plan-item';

  const top = document.createElement('div');
  top.className = 'plan-top';

  const filename = document.createElement('span');
  filename.className = 'plan-filename';
  filename.textContent = item.filename;

  const badge = document.createElement('span');
  badge.className =
    item.kind === 'gif' ? 'plan-badge plan-badge-gif' : 'plan-badge plan-badge-static';
  badge.textContent = item.kind === 'gif' ? 'GIF' : plan.staticFormat;

  top.appendChild(filename);
  top.appendChild(badge);
  li.appendChild(top);

  const meta = document.createElement('div');
  meta.className = 'plan-meta';

  if (item.kind === 'gif') {
    const outText = `${formatNum(plan.outputWidth)}×${formatNum(item.outputHeight)} px`;
    const dimText =
      item.gifWidth !== plan.outputWidth || item.gifHeight !== item.outputHeight
        ? `${formatNum(item.gifWidth)}×${formatNum(item.gifHeight)} → ${outText}`
        : outText;
    meta.textContent = `${dimText} · ${item.nodeName}`;
  } else {
    const outW = plan.outputWidth;
    const outH = Math.max(1, Math.round(item.height * plan.scale));
    meta.textContent = `${formatNum(outW)}×${formatNum(outH)} px · Y ${formatNum(item.top)}–${formatNum(item.bottom)}`;
  }
  li.appendChild(meta);

  return li;
}

function renderClippedGif(clipped: ClippedGif): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'issue-item issue-warn';

  const text = document.createElement('div');
  text.textContent = `“${clipped.nodeName}”이 상위 프레임에 잘려 있습니다 (위 ${clipped.clippedTop.toFixed(1)} px, 아래 ${clipped.clippedBottom.toFixed(1)} px).`;
  li.appendChild(text);

  const options: ReadonlyArray<readonly [GifClipMode, string]> = [
    ['visible', `보이는 영역만 (높이 ${formatNum(clipped.visibleHeight)} px) · Figma 화면과 동일`],
    ['full', `GIF 전체 (높이 ${formatNum(clipped.fullHeight)} px) · 가려진 부분까지 포함, 페이지가 길어짐`],
  ];
  for (const [mode, labelText] of options) {
    const label = document.createElement('label');
    label.className = 'clipped-option';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = `clip-mode-${clipped.sourceKey}`;
    radio.checked = clipped.mode === mode;
    radio.disabled = uiPhase === 'preparing';
    radio.addEventListener('change', () => {
      gifClipModes.set(clipped.sourceKey, mode);
      if (uiPhase === 'ready-to-download') {
        resetExportState();
      }
      renderAll();
    });
    const span = document.createElement('span');
    span.textContent = labelText;
    label.append(radio, span);
    li.appendChild(label);
  }

  const actions = document.createElement('div');
  actions.className = 'issue-actions';
  const locBtn = document.createElement('button');
  locBtn.type = 'button';
  locBtn.className = 'btn-mini';
  locBtn.textContent = '위치 보기';
  locBtn.addEventListener('click', () => {
    postToMain({ type: 'focus-node', nodeId: clipped.nodeId });
  });
  actions.appendChild(locBtn);
  li.appendChild(actions);
  return li;
}

function renderFillRow(fill: AnalyzedImageFill): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'fill-item';

  const manual = manualMatches.get(fill.sourceKey);

  const top = document.createElement('div');
  top.className = 'fill-top';

  const title = document.createElement('span');
  title.className = 'fill-name';
  title.textContent = fill.nodeName;

  const badge = document.createElement('span');
  badge.className =
    manual && manual.confirmed
      ? 'plan-badge plan-badge-gif'
      : fill.detectedFormat === 'GIF'
        ? 'plan-badge plan-badge-gif'
        : 'plan-badge plan-badge-static';
  badge.textContent = manual
    ? manual.confirmed
      ? '지정됨'
      : '확인 필요'
    : (fill.detectedFormat ?? 'IMG');

  top.appendChild(title);
  top.appendChild(badge);
  li.appendChild(top);

  if (manual && manual.inspection.ok && !manual.inspection.transparencyIssue) {
    const confirmBox = document.createElement('label');
    confirmBox.className = 'manual-confirm-box';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = manual.confirmed;
    cb.disabled = uiPhase === 'preparing';
    cb.addEventListener('change', () => {
      manual.confirmed = cb.checked;
      if (uiPhase === 'ready-to-download') {
        resetExportState();
      }
      renderAll();
    });
    const text = document.createElement('span');
    text.textContent = `${manual.fileName} (${manual.inspection.width}×${manual.inspection.height}) 적용 확인`;
    confirmBox.appendChild(cb);
    confirmBox.appendChild(text);
    li.appendChild(confirmBox);
  }

  const actions = document.createElement('div');
  actions.className = 'fill-actions';

  const focusBtn = document.createElement('button');
  focusBtn.type = 'button';
  focusBtn.className = 'btn-mini';
  focusBtn.textContent = '위치';
  focusBtn.addEventListener('click', () => {
    postToMain({ type: 'focus-node', nodeId: fill.nodeId });
  });
  actions.appendChild(focusBtn);

  const manualBtn = document.createElement('button');
  manualBtn.type = 'button';
  manualBtn.className = 'btn-mini';
  manualBtn.disabled = uiPhase === 'preparing';
  manualBtn.textContent = manual ? '변경' : fill.detectedFormat === 'VIDEO' ? 'MP4 지정' : 'GIF 지정';
  manualBtn.addEventListener('click', () => {
    openManualGifPicker(fill.sourceKey);
  });
  actions.appendChild(manualBtn);

  if (manual) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn-mini';
    clearBtn.disabled = uiPhase === 'preparing';
    clearBtn.textContent = '해제';
    clearBtn.addEventListener('click', () => {
      manualMatches.delete(fill.sourceKey);
      if (uiPhase === 'ready-to-download') {
        resetExportState();
      }
      renderAll();
    });
    actions.appendChild(clearBtn);
  }

  li.appendChild(actions);
  return li;
}

function renderExportButton(): void {
  const isLoading = analysisState === 'loading';
  const isPreparing = uiPhase === 'preparing';
  const isReady = uiPhase === 'ready-to-download';
  const guide = getExportGuide(analysisState, currentReport, currentPlan);
  const showButton = !isPreparing && !isReady;
  const frameName = currentReport?.status === 'ok' ? currentReport.frameName : null;

  appEl.setAttribute('aria-busy', String(isLoading));
  exportBtn.classList.toggle('hidden', !showButton);
  exportBtn.classList.toggle('is-loading', isLoading);
  exportBtn.disabled = !showButton || isLoading || guide !== null;
  exportSpinner.classList.toggle('hidden', !isLoading);
  exportLabel.textContent = isLoading
    ? '프레임 분석 중…'
    : frameName
      ? `Export ${frameName}`
      : 'Export';

  exportGuide.classList.toggle('hidden', !showButton || !guide);
  exportGuideText.textContent = guide?.message ?? '';
  guideReanalyzeBtn.classList.toggle('hidden', !guide?.canReanalyze);

  const announcement = !showButton ? '' : isLoading ? '프레임 분석 중' : (guide?.message ?? '');
  if (srStatus.textContent !== announcement) {
    srStatus.textContent = announcement;
  }
}

function renderAll(): void {
  const report = currentReport;
  const isPreparing = uiPhase === 'preparing';
  const isReady = uiPhase === 'ready-to-download';

  gifModePill.classList.toggle('is-off', !splitGifsCheckbox.checked);
  gifModePill.textContent = splitGifsCheckbox.checked ? 'GIF+' : 'STATIC';

  scaleSelect.disabled = isPreparing;
  formatSelect.disabled = isPreparing;
  splitGifsCheckbox.disabled = isPreparing;
  maxHeightEnabled.disabled = isPreparing;
  maxHeightInput.disabled = isPreparing || !maxHeightEnabled.checked;
  reanalyzeBtn.disabled = isPreparing;

  moreSettingsPanel.classList.toggle('hidden', !settingsOpen);
  moreSettingsBtn.classList.toggle('is-active', settingsOpen);
  moreSettingsBtn.setAttribute('aria-expanded', String(settingsOpen));

  if (!report || report.status !== 'ok') {
    currentPlan = null;
    renderExportButton();
    progressBox.classList.add('hidden');
    downloadRow.classList.add('hidden');

    exportStatus.classList.toggle('hidden', exportNotice?.tone !== 'err');
    if (exportNotice?.tone === 'err') {
      exportStatus.className = 'notice notice-err';
      exportStatus.textContent = exportNotice.text;
    }
    issuesBox.classList.add('hidden');
    clippedSection.classList.add('hidden');
    reportBar.classList.toggle('hidden', !lastFailure);
    previewSection.classList.add('hidden');
    manualFillsSection.classList.add('hidden');
    limitHelper.textContent = '';
    requestAutoResize();
    return;
  }

  currentPlan = computePlanForCurrentReport();

  const verifiedLimit = getVerifiedMaxJpegHeight(report.frameWidth ?? 0, readScaleOption());
  if (verifiedLimit > 0) {
    const requested = readMaxStaticHeightOption();
    limitHelper.textContent = requested !== null
      ? requested > verifiedLimit
        ? `한 장은 최대 ${verifiedLimit.toLocaleString('en-US')} px까지 가능해 그 안에서 나눕니다.`
        : `입력 높이를 넘지 않게 섹션 경계에서 나눕니다 (최대 ${verifiedLimit.toLocaleString('en-US')} px).`
      : `필요할 때만 켜세요 (현재 폭 자동 상한 ${verifiedLimit.toLocaleString('en-US')} px).`;
  } else {
    limitHelper.textContent = '선택한 배율의 출력 폭이 최대 한도(16,000 px)를 초과합니다.';
  }

  // Primary Export button / Progress / Download state
  renderExportButton();
  progressBox.classList.toggle('hidden', !isPreparing);
  downloadRow.classList.toggle('hidden', !isReady);

  downloadZipBtn.textContent = `Download ${readyZipFilename}`;

  if (exportNotice) {
    exportStatus.classList.remove('hidden');
    exportStatus.className = `notice notice-${exportNotice.tone}`;
    exportStatus.textContent = exportNotice.text;
  } else {
    exportStatus.classList.add('hidden');
  }

  // 사용자가 할 일이 있는 항목만 보여준다. 내보내기를 막는 오류가 먼저다.
  const issues = currentPlan
    ? [...currentPlan.errors, ...getActionableWarnings(currentPlan)]
    : [];

  const renderIssueItem = (issue: (typeof issues)[number]): HTMLLIElement => {
    const li = document.createElement('li');
    li.className = `issue-item ${issue.severity === 'error' ? 'issue-err' : 'issue-warn'}`;

    const text = document.createElement('div');
    text.textContent = issue.message;
    li.appendChild(text);

    if (issue.nodeId || issue.canManualMatch) {
      const actionRow = document.createElement('div');
      actionRow.className = 'issue-actions';
      if (issue.nodeId) {
        const locBtn = document.createElement('button');
        locBtn.type = 'button';
        locBtn.className = 'btn-mini';
        locBtn.textContent = '위치 보기';
        const targetId = issue.nodeId;
        locBtn.addEventListener('click', () => {
          postToMain({ type: 'focus-node', nodeId: targetId });
        });
        actionRow.appendChild(locBtn);
      }
      if (issue.canManualMatch && issue.sourceKey) {
        const pickBtn = document.createElement('button');
        pickBtn.type = 'button';
        pickBtn.className = 'btn-mini';
        pickBtn.textContent = issue.code === 'video-needs-source' ? '원본 MP4 지정' : '로컬 GIF 지정';
        const targetKey = issue.sourceKey;
        pickBtn.addEventListener('click', () => {
          openManualGifPicker(targetKey);
        });
        actionRow.appendChild(pickBtn);
      }
      li.appendChild(actionRow);
    }

    return li;
  };

  if (issues.length > 0) {
    issuesBox.classList.remove('hidden');
    issuesList.replaceChildren();
    for (const issue of issues) {
      issuesList.appendChild(renderIssueItem(issue));
    }
  } else {
    issuesBox.classList.add('hidden');
  }

  const clippedGifs = currentPlan?.clippedGifs ?? [];
  clippedSection.classList.toggle('hidden', clippedGifs.length === 0);
  clippedList.replaceChildren(...clippedGifs.map(renderClippedGif));

  // 오류 없이 끝나도 잘못 잘릴 수 있으므로 항상 제보할 수 있게 한다.
  reportBar.classList.remove('hidden');


  // "> Preview" disclosure section
  previewSection.classList.remove('hidden');
  previewToggleBtn.setAttribute('aria-expanded', String(previewOpen));
  previewChevron.classList.toggle('is-open', previewOpen);
  previewContent.classList.toggle('hidden', !previewOpen);

  if (currentPlan && currentPlan.canExport) {
    const gifCount = currentPlan.items.filter((i) => i.kind === 'gif').length;
    const gifText = gifCount > 0 ? ` · GIF ${gifCount}` : '';
    previewSummary.textContent = `${currentPlan.items.length} files${gifText} · ${formatNum(currentPlan.outputWidth)}w`;
    planEmpty.classList.add('hidden');
    planList.replaceChildren();
    for (const item of currentPlan.items) {
      planList.appendChild(renderPlanRow(item, currentPlan));
    }
  } else {
    previewSummary.textContent = '확인 필요';
    planEmpty.classList.remove('hidden');
    planList.replaceChildren();
  }

  // Manual fills inside settings panel
  if (report.fills.length > 0) {
    manualFillsSection.classList.remove('hidden');
    fillsToggleBtn.setAttribute('aria-expanded', String(manualFillsOpen));
    fillsChevron.classList.toggle('is-open', manualFillsOpen);
    fillsContent.classList.toggle('hidden', !manualFillsOpen);
    fillsCount.textContent = String(report.fills.length);
    fillsList.replaceChildren();
    for (const fill of report.fills) {
      fillsList.appendChild(renderFillRow(fill));
    }
  } else {
    manualFillsSection.classList.add('hidden');
  }

  requestAutoResize();
}

class JobStoppedError extends Error {}

/** 직접 지정한 영상을 출력 크기의 GIF로 바꾼다. 작업이 취소되면 JobStoppedError를 던진다. */
async function convertVideo(
  source: VideoSource,
  item: Extract<ExportPlanItem, { kind: 'gif' }>,
  outputWidth: number,
  jobId: string,
  layers: { backgroundRgba?: Uint8ClampedArray; overlayRgba?: Uint8ClampedArray } = {},
): Promise<Uint8Array> {
  const reader = await createVideoFrameReader(
    source,
    outputWidth,
    item.outputHeight,
    item.imageMatrix,
  );
  try {
    const bytes = await encodeVideoGif({
      width: outputWidth,
      height: item.outputHeight,
      duration: source.duration,
      getFrame: reader.getFrame,
      ...layers,
      maxBytes: MAX_ZIP_TOTAL_BYTES - activeJobTotalBytes,
      onProgress: async (frameIdx, totalFrames) => {
        if (activeJobId !== jobId) throw new JobStoppedError();
        progressLabel.textContent = `영상을 GIF로 변환: ${item.filename} (${frameIdx}/${totalFrames})`;
        await yieldFrame();
      },
    });
    recordDebugLog('video-converted', { filename: item.filename, bytes: bytes.byteLength });
    return bytes;
  } finally {
    reader.close();
  }
}

async function startExportJob(): Promise<void> {
  const report = currentReport;
  const plan = currentPlan;
  if (
    !report ||
    report.status !== 'ok' ||
    !report.frameId ||
    !report.snapshotHash ||
    !plan ||
    !plan.canExport
  ) {
    return;
  }

  revokeReadyZip();
  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  activeJobId = jobId;
  activeJobPlan = plan;
  mainExportStarted = false;
  readyZipFilename = plan.zipFilename;
  uiPhase = 'preparing';
  exportNotice = null;
  lastFailure = null;
  lastProgress = undefined;
  lastExport = null;
  recordDebugLog('export-start', {
    jobId,
    itemCount: plan.items.length,
    outputWidth: plan.outputWidth,
    scale: plan.scale,
    staticFormat: plan.staticFormat,
    zipFilename: plan.zipFilename,
  });

  progressLabel.textContent = '내보내기 준비 중...';
  progressCount.textContent = `0 / ${plan.items.length}`;
  progressFill.style.width = '0%';
  renderAll();

  const frameResizer = createCanvasFrameResizer();

  for (const item of plan.items) {
    if (activeJobId !== jobId) {
      return;
    }
    if (item.kind === 'gif' && item.sourceKind === 'manual') {
      const manual = manualMatches.get(item.sourceKey);
      if (!manual || !manual.confirmed) {
        resetExportState({
          tone: 'err',
          text: `“${item.nodeName}”의 직접 지정 GIF가 확인되지 않았습니다.`,
        });
        renderAll();
        return;
      }

      if (item.hasOverlay || item.needsBackground) {
        // Main thread will render overlay/background PNGs and send export-item-ready.
        continue;
      }

      try {
        const outputBytes = manual.video
          ? await convertVideo(manual.video, item, plan.outputWidth, jobId)
          : (
              await resizeGifBytesAsync(manual.bytes, plan.outputWidth, {
                targetHeight: item.outputHeight,
                imageMatrix: item.imageMatrix,
                resizeFrame: frameResizer,
                onProgress: async (frameIdx, totalFrames) => {
                  if (activeJobId !== jobId) throw new JobStoppedError();
                  progressLabel.textContent = `GIF 크기 맞춤: ${item.filename} (${frameIdx}/${totalFrames})`;
                  await yieldFrame();
                },
              })
            ).bytes;
        if (activeJobId !== jobId) {
          return;
        }
        activeJobTotalBytes += outputBytes.byteLength;
        if (activeJobTotalBytes > MAX_ZIP_TOTAL_BYTES) {
          resetExportState({
            tone: 'err',
            text: '총 출력 용량이 안전한 ZIP 메모리 예산을 초과해 작업을 중단했습니다.',
          });
          renderAll();
          return;
        }
        activeJobEntries.set(item.index, {
          name: item.filename,
          data: outputBytes,
          crc32: crc32(outputBytes),
        });
      } catch (err) {
        if (err instanceof JobStoppedError || activeJobId !== jobId) return;
        resetExportState({
          tone: 'err',
          text: `GIF 변환 오류(${item.filename}): ${err instanceof Error ? err.message : String(err)}`,
        }, errorStack(err));
        renderAll();
        return;
      }
    }
  }

  if (activeJobId !== jobId) {
    return;
  }

  const requestItems: ExportJobRequestItem[] = plan.items.map((item) =>
    item.kind === 'jpeg'
      ? {
          kind: 'jpeg',
          index: item.index,
          filename: item.filename,
          top: item.top,
          bottom: item.bottom,
          width: item.width,
          height: item.height,
        }
      : {
          kind: 'gif',
          index: item.index,
          filename: item.filename,
          sourceKey: item.sourceKey,
          imageHash: item.imageHash,
          nodeId: item.nodeId,
          nodeName: item.nodeName,
          sourceKind: item.sourceKind,
          top: item.top,
          bottom: item.bottom,
          hasOverlay: item.hasOverlay,
          needsBackground: item.needsBackground,
        },
  );

  mainExportStarted = true;
  postToMain({
    type: 'start-export',
    jobId,
    analysisId: report.analysisId,
    frameId: report.frameId,
    expectedSnapshotHash: report.snapshotHash,
    frameWidth: plan.frameWidth,
    frameHeight: plan.frameHeight,
    scale: plan.scale,
    staticFormat: plan.staticFormat,
    items: requestItems,
  });
}

async function handleExportItemReady(
  msg: Extract<MainToUiMessage, { type: 'export-item-ready' }>,
): Promise<void> {
  if (msg.jobId !== activeJobId || !activeJobPlan) {
    return;
  }

  const jobId = msg.jobId;
  const plan = activeJobPlan;
  let finalBytes = msg.bytes;

  if (msg.kind === 'gif') {
    try {
      const planItem = plan.items.find((it) => it.index === msg.index);
      if (!planItem || planItem.kind !== 'gif') {
        throw new Error(`분할 목록에서 ${msg.filename}을 찾을 수 없습니다.`);
      }
      let sourceGifBytes = msg.bytes;
      let sourceVideo: VideoSource | null = null;
      if (sourceGifBytes.byteLength === 0) {
        if (planItem.sourceKind === 'manual') {
          const manual = manualMatches.get(planItem.sourceKey);
          if (!manual) {
            throw new Error(`직접 지정된 GIF(${msg.filename}) 데이터를 찾을 수 없습니다.`);
          }
          sourceGifBytes = manual.bytes;
          sourceVideo = manual.video;
        }
      }

      const outH = planItem.outputHeight;
      const sliceH = Math.max(1, Math.round(planItem.height * plan.scale));
      const overlayDecoded = msg.overlayPng
        ? await decodePngToRgba(msg.overlayPng, plan.outputWidth, sliceH)
        : null;
      const bgDecoded = msg.backgroundPng
        ? await decodePngToRgba(msg.backgroundPng, plan.outputWidth, sliceH)
        : null;

      // PNG는 보이는 구간만 담는다. 잘린 GIF를 전체로 내보낼 때는 제자리에 맞춘다.
      if (outH > sliceH) {
        for (const [png, fillByte] of [[overlayDecoded, 0], [bgDecoded, 255]] as const) {
          if (png) {
            png.rgba = padRgbaRows(png.rgba, png.width, outH, planItem.sliceOffsetY, fillByte);
            png.height = outH;
          }
        }
      }

      const resized = sourceVideo
        ? {
            bytes: await convertVideo(sourceVideo, planItem, plan.outputWidth, jobId, {
              backgroundRgba: bgDecoded?.rgba,
              overlayRgba: overlayDecoded?.rgba,
            }),
            resized: false,
            width: plan.outputWidth,
            height: outH,
          }
        : await resizeGifBytesAsync(sourceGifBytes, plan.outputWidth, {
        targetHeight: outH,
        imageMatrix: planItem.imageMatrix,
        resizeFrame: createCanvasFrameResizer(),
        backgroundRgba: bgDecoded?.rgba,
        overlayRgba: overlayDecoded?.rgba,
        overlayWidth: overlayDecoded?.width,
        overlayHeight: overlayDecoded?.height,
        onProgress: async (frameIdx, totalFrames) => {
          if (activeJobId !== jobId) return;
          const verb = overlayDecoded || bgDecoded ? 'GIF 합성·리사이즈' : 'GIF 크기 맞춤';
          progressLabel.textContent = `${verb}: ${msg.filename} (${frameIdx}/${totalFrames})`;
          await yieldFrame();
        },
      });
      if (activeJobId !== jobId) {
        return;
      }
      finalBytes = resized.bytes;
      if (resized.resized) {
        recordDebugLog('gif-resized', {
          filename: msg.filename,
          width: resized.width,
          height: resized.height,
          bytes: resized.bytes.byteLength,
        });
      }
    } catch (err) {
      if (err instanceof JobStoppedError || activeJobId !== jobId) return;
      postToMain({ type: 'cancel-export', jobId });
      cancelExportBtn.disabled = false;
      resetExportState({
        tone: 'err',
        text: `GIF 크기 맞춤 실패(${msg.filename}): ${err instanceof Error ? err.message : String(err)}`,
      }, errorStack(err));
      renderAll();
      return;
    }
  }

  if (activeJobId !== jobId) {
    return;
  }

  activeJobTotalBytes += finalBytes.byteLength;
  if (activeJobTotalBytes > MAX_ZIP_TOTAL_BYTES) {
    postToMain({ type: 'cancel-export', jobId });
    cancelExportBtn.disabled = false;
    recordDebugLog('export-budget-exceeded', { totalBytes: activeJobTotalBytes });
    resetExportState({
      tone: 'err',
      text: '총 출력 용량이 안전한 ZIP 메모리 예산을 초과해 작업을 중단했습니다.',
    });
    renderAll();
    return;
  }

  activeJobEntries.set(msg.index, {
    name: msg.filename,
    data: finalBytes,
    crc32: crc32(finalBytes),
  });
  postToMain({
    type: 'export-item-ack',
    jobId,
    index: msg.index,
  });
}

// Event Listeners
function requestReanalysis(): void {
  if (uiPhase === 'preparing') return;
  resetExportState();
  analysisState = 'loading';
  renderAll();
  postToMain({ type: 'analyze-selection' });
}

reanalyzeBtn.addEventListener('click', requestReanalysis);
guideReanalyzeBtn.addEventListener('click', requestReanalysis);

moreSettingsBtn.addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  renderAll();
});

previewToggleBtn.addEventListener('click', () => {
  previewOpen = !previewOpen;
  renderAll();
});

fillsToggleBtn.addEventListener('click', () => {
  manualFillsOpen = !manualFillsOpen;
  renderAll();
});

scaleSelect.addEventListener('change', () => {
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

formatSelect.addEventListener('change', () => {
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

splitGifsCheckbox.addEventListener('change', () => {
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

function saveSettings(): void {
  postToMain({
    type: 'save-settings',
    settings: { maxHeightEnabled: maxHeightEnabled.checked, maxHeight: maxHeightInput.value },
  });
}

maxHeightEnabled.addEventListener('change', () => {
  saveSettings();
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

maxHeightInput.addEventListener('input', () => {
  saveSettings();
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

exportBtn.addEventListener('click', () => {
  void startExportJob();
});

cancelExportBtn.addEventListener('click', () => {
  if (!activeJobId) return;
  const cancellingId = activeJobId;
  if (!mainExportStarted) {
    recordDebugLog('export-cancelled', { jobId: cancellingId });
    resetExportState({ tone: 'warn', text: '내보내기를 취소했습니다.' });
    renderAll();
    return;
  }
  progressLabel.textContent = '취소하는 중...';
  cancelExportBtn.disabled = true;
  postToMain({ type: 'cancel-export', jobId: cancellingId });
});

downloadZipBtn.addEventListener('click', () => {
  triggerReadyZipDownload();
});

resetExportBtn.addEventListener('click', () => {
  resetExportState();
  renderAll();
});

saveReportBtn.addEventListener('click', saveBugReport);

window.addEventListener('error', (event) => {
  // ResizeObserver 루프 경고는 동작에 영향이 없다.
  if (event.message.includes('ResizeObserver')) return;
  recordFailure(event.message, errorStack(event.error));
  reportBar.classList.remove('hidden');
});

window.addEventListener('unhandledrejection', (event) => {
  const reason: unknown = event.reason;
  recordFailure(reason instanceof Error ? reason.message : String(reason), errorStack(reason));
  reportBar.classList.remove('hidden');
});

copyDebugBtn.addEventListener('click', async () => {
  const json = buildDebugSnapshotJson();
  const ok = await copyTextToClipboard(json);
  if (ok) {
    showDebugNotice('ok', '디버그 JSON을 복사했습니다.');
  } else {
    showDebugNotice('warn', '복사에 실패했습니다. JSON 저장을 이용해 주세요.');
  }
});

saveDebugBtn.addEventListener('click', () => {
  if (activeDebugBlobUrl) {
    URL.revokeObjectURL(activeDebugBlobUrl);
    activeDebugBlobUrl = null;
  }
  const json = buildDebugSnapshotJson();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  activeDebugBlobUrl = url;

  const base = sanitizeZipFilename(currentReport?.frameName ?? 'debug').replace(/\.zip$/i, '');
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${base}-debug.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  showDebugNotice('ok', `${base}-debug.json 저장 완료`);
  setTimeout(() => {
    if (activeDebugBlobUrl === url) {
      URL.revokeObjectURL(url);
      activeDebugBlobUrl = null;
    }
  }, 15_000);
});

manualGifFileInput.addEventListener('change', async () => {
  const targetKey = pendingManualTargetKey;
  pendingManualTargetKey = null;
  const file = manualGifFileInput.files?.[0];
  if (!targetKey || !file || !currentReport) {
    return;
  }

  const fill = currentReport.fills.find((f) => f.sourceKey === targetKey);
  if (!fill) return;

  let bytes: Uint8Array = new Uint8Array(0);
  let video: VideoSource | null = null;
  let inspection: GifInspectionResult;
  if (isVideoFile(file)) {
    try {
      video = await readVideoSource(file);
    } catch (err) {
      exportNotice = {
        tone: 'err',
        text: `${file.name}: ${err instanceof Error ? err.message : String(err)}`,
      };
      recordDebugLog('manual-video-failed', { type: file.type, message: String(err) });
      renderAll();
      return;
    }
    inspection = videoAsInspection(video);
  } else {
    bytes = new Uint8Array(await file.arrayBuffer());
    inspection = inspectGifBytes(bytes);
  }
  exportNotice = null;
  recordDebugLog('manual-gif-selected', {
    sourceKey: targetKey,
    fileName: file.name,
    ok: inspection.ok,
  });

  manualMatches.set(targetKey, {
    sourceKey: targetKey,
    imageHash: fill.imageHash,
    fileName: file.name,
    bytes,
    video,
    inspection,
    confirmed: false,
  });

  // 고른 파일의 ‘적용 확인’이 바로 보이도록 펼친다.
  settingsOpen = true;
  manualFillsOpen = true;
  if (uiPhase === 'ready-to-download') {
    resetExportState();
  }
  renderAll();
});

window.addEventListener('beforeunload', () => {
  revokeReadyZip();
  if (activeDebugBlobUrl) {
    URL.revokeObjectURL(activeDebugBlobUrl);
    activeDebugBlobUrl = null;
  }
});

if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => {
    requestAutoResize();
  });
  ro.observe(appEl);
}

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data?.pluginMessage as MainToUiMessage | undefined;
  if (!msg) return;

  switch (msg.type) {
    case 'settings-loaded':
      maxHeightEnabled.checked = msg.settings.maxHeightEnabled;
      maxHeightInput.value = msg.settings.maxHeight;
      renderAll();
      break;

    case 'analysis-started':
      analysisState = 'loading';
      renderAll();
      break;

    case 'selection-report':
      analysisState = 'done';
      if (msg.report.frameId !== currentReport?.frameId) {
        lastExport = null;
        lastFailure = null;
      }
      currentReport = msg.report;
      recordDebugLog('selection-report', {
        status: msg.report.status,
        frameName: msg.report.frameName,
        fillCount: msg.report.fills.length,
        motionLayerCount: msg.report.motionLayers.length,
        cleanedTempNodes: msg.report.cleanedTempNodes,
      });
      pruneInvalidManualMatches(msg.report);
      if (uiPhase === 'preparing' && activeJobId) {
        postToMain({ type: 'cancel-export', jobId: activeJobId });
      }
      resetExportState(null);
      renderAll();
      break;

    case 'analysis-stale':
      recordDebugLog('analysis-stale', { frameId: msg.frameId, reason: msg.reason });
      if (currentReport && currentReport.frameId === msg.frameId) {
        currentReport = { ...currentReport, stale: true };
        if (uiPhase === 'ready-to-download') {
          resetExportState();
        }
        renderAll();
      }
      break;

    case 'export-progress': {
      if (msg.jobId !== activeJobId || !activeJobPlan) return;
      lastProgress = { stage: msg.stage, filename: msg.filename, index: msg.currentIndex, total: msg.total };
      const total = Math.max(1, msg.total);
      const pct = Math.min(100, Math.round((msg.currentIndex / total) * 100));
      const stageText =
        msg.stage === 'preparing'
          ? '이미지 준비 중...'
          : msg.stage === 'reading-gif'
            ? `GIF 추출 중: ${msg.filename}`
            : msg.stage === 'rendering-motion'
              ? `애니메이션을 GIF로 변환 중: ${msg.filename}`
            : `${activeJobPlan.staticFormat} 생성 중: ${msg.filename}`;
      progressLabel.textContent = stageText;
      progressCount.textContent = `${msg.currentIndex} / ${msg.total}`;
      progressFill.style.width = `${pct}%`;
      break;
    }

    case 'export-item-ready':
      void handleExportItemReady(msg);
      break;

    case 'export-complete': {
      if (msg.jobId !== activeJobId || !activeJobPlan) return;
      const plan = activeJobPlan;
      const orderedEntries: StoreZipEntry[] = [];
      for (const item of plan.items) {
        const entry = activeJobEntries.get(item.index);
        if (!entry) {
          cancelExportBtn.disabled = false;
          recordDebugLog('export-missing-entry', { filename: item.filename });
          resetExportState({
            tone: 'err',
            text: `출력 파일 누락(${item.filename})으로 ZIP을 생성하지 못했습니다.`,
          });
          renderAll();
          return;
        }
        orderedEntries.push(entry);
      }

      try {
        const parts = buildStoreZipParts(orderedEntries);
        const blob = new Blob(parts as unknown as BlobPart[], { type: 'application/zip' });
        readyZipFilename = plan.zipFilename;
        readyZipUrl = URL.createObjectURL(blob);
        lastExport = {
          plan,
          files: orderedEntries.map((entry) => ({
            filename: entry.name,
            ...(readImageDimensions(entry.data) ?? { width: null, height: null }),
            bytes: entry.data.byteLength,
          })),
        };
        activeJobId = null;
        activeJobPlan = null;
        cancelExportBtn.disabled = false;
        uiPhase = 'ready-to-download';
        recordDebugLog('export-complete', {
          zipFilename: readyZipFilename,
          entries: orderedEntries.length,
          totalBytes: activeJobTotalBytes,
        });
        exportNotice = {
          tone: 'ok',
          text: `${orderedEntries.length}개 파일 (${formatNum(plan.outputWidth)}px) 저장 완료`,
        };
        renderAll();
        triggerReadyZipDownload();
      } catch (err) {
        cancelExportBtn.disabled = false;
        recordDebugLog('zip-assembly-error', String(err));
        resetExportState({
          tone: 'err',
          text: `ZIP 조립 오류: ${err instanceof Error ? err.message : String(err)}`,
        }, errorStack(err));
        renderAll();
      }
      break;
    }

    case 'export-cancelled': {
      if (msg.jobId !== activeJobId) return;
      cancelExportBtn.disabled = false;
      recordDebugLog('export-cancelled', { jobId: msg.jobId });
      resetExportState({ tone: 'warn', text: '내보내기를 취소했습니다.' });
      renderAll();
      break;
    }

    case 'export-failed': {
      if (msg.jobId !== activeJobId) return;
      cancelExportBtn.disabled = false;
      if (msg.stale && currentReport) {
        currentReport = { ...currentReport, stale: true };
      }
      recordDebugLog('export-failed', {
        filename: msg.filename,
        message: msg.message,
        stale: msg.stale,
      });
      const prefix = msg.filename ? `[${msg.filename}] ` : '';
      resetExportState({ tone: 'err', text: `${prefix}${msg.message}` }, msg.stack);
      renderAll();
      break;
    }

    case 'env-info':
      figmaEnv = { editorType: msg.editorType, apiVersion: msg.apiVersion };
      break;

    case 'error':
      if (analysisState === 'loading') analysisState = 'failed';
      recordFailure(msg.message, msg.stack);
      exportNotice = { tone: 'err', text: `오류: ${msg.message}` };
      renderAll();
      break;
  }
});

renderAll();
postToMain({ type: 'ready' });
