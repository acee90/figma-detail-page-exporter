import {
  buildExportPlan,
  buildStoreZipParts,
  computeResizedGifDimensions,
  crc32,
  getVerifiedMaxJpegHeight,
  inspectGifBytes,
  MAX_ZIP_TOTAL_BYTES,
  padRgbaRows,
  resizeGifBytesAsync,
  resizeRgbaBilinear,
  sanitizeZipFilename,
  type AnalyzedImageFill,
  type ExportJobRequestItem,
  type ExportPlan,
  type ExportPlanItem,
  type FrameResizerFn,
  type GifInspectionResult,
  type ClippedGif,
  type GifClipMode,
  type GifPlacementInput,
  type ResizeGifOptions,
  type MainToUiMessage,
  type SelectionReport,
  type StaticExportFormat,
  type StoreZipEntry,
  type UiToMainMessage,
} from '../core';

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
const fillsCount = document.getElementById('fills-count') as HTMLSpanElement;
const fillsList = document.getElementById('fills-list') as HTMLUListElement;

const copyDebugBtn = document.getElementById('copy-debug-btn') as HTMLButtonElement;
const saveDebugBtn = document.getElementById('save-debug-btn') as HTMLButtonElement;
const debugStatus = document.getElementById('debug-status') as HTMLDivElement;

const exportBtn = document.getElementById('export-btn') as HTMLButtonElement;
const progressBox = document.getElementById('progress-box') as HTMLDivElement;
const progressLabel = document.getElementById('progress-label') as HTMLSpanElement;
const progressCount = document.getElementById('progress-count') as HTMLSpanElement;
const progressFill = document.getElementById('progress-fill') as HTMLDivElement;
const cancelExportBtn = document.getElementById('cancel-export-btn') as HTMLButtonElement;

const downloadRow = document.getElementById('download-row') as HTMLDivElement;
const downloadZipBtn = document.getElementById('download-zip-btn') as HTMLButtonElement;
const resetExportBtn = document.getElementById('reset-export-btn') as HTMLButtonElement;

const selectionHint = document.getElementById('selection-hint') as HTMLParagraphElement;
const staleWarning = document.getElementById('stale-warning') as HTMLDivElement;
const exportStatus = document.getElementById('export-status') as HTMLDivElement;

const issuesBox = document.getElementById('issues-box') as HTMLElement;
const issuesList = document.getElementById('issues-list') as HTMLUListElement;
const reportBar = document.getElementById('report-bar') as HTMLDivElement;
const copyReportBtn = document.getElementById('copy-report-btn') as HTMLButtonElement;

const warningsSection = document.getElementById('warnings-section') as HTMLElement;
const warningsToggleBtn = document.getElementById('warnings-toggle-btn') as HTMLButtonElement;
const warningsChevron = document.getElementById('warnings-chevron') as unknown as SVGSVGElement;
const warningsCount = document.getElementById('warnings-count') as HTMLSpanElement;
const warningsContent = document.getElementById('warnings-content') as HTMLDivElement;
const warningsList = document.getElementById('warnings-list') as HTMLUListElement;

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
  bytes: Uint8Array;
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

let currentReport: SelectionReport | null = null;
let currentPlan: ExportPlan | null = null;
let uiPhase: ExportUiPhase = 'idle';
let activeJobId: string | null = null;
let activeJobPlan: ExportPlan | null = null;
let activeJobEntries = new Map<number, StoreZipEntry>();
let activeJobTotalBytes = 0;
let readyZipUrl: string | null = null;
let readyZipFilename = 'export.zip';
let exportNotice: { tone: 'ok' | 'warn' | 'err'; text: string } | null = null;
let pendingManualTargetKey: string | null = null;
let activeDebugBlobUrl: string | null = null;
let settingsOpen = false;
let previewOpen = false;
let warningsOpen = false;
let lastRequestedHeight = 0;

const manualMatches = new Map<string, ManualGifMatch>();
const gifClipModes = new Map<string, GifClipMode>();
const debugLogs: DebugLogEntry[] = [];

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
    return resizeRgbaBilinear;
  }

  return (srcRgba, srcW, srcH, dstW, dstH) => {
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
    dstCtx.drawImage(srcCanvas, 0, 0, srcW, srcH, 0, 0, dstW, dstH);

    return dstCtx.getImageData(0, 0, dstW, dstH).data;
  };
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function decodePngToRgba(
  pngBytes: Uint8Array,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const blob = new Blob([pngBytes as unknown as BlobPart], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D 캔버스 컨텍스트를 생성하지 못했습니다.');
    }
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      rgba: imgData.data,
      width: bitmap.width,
      height: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}

function buildCompactReportText(): string {
  const lines: string[] = [
    '[Figma Export+ 오류 리포트]',
    `시각: ${new Date().toISOString()}`,
    `프레임: ${currentReport?.frameName ?? '-'} (${formatNum(currentReport?.frameWidth ?? 0)}×${formatNum(currentReport?.frameHeight ?? 0)} px)`,
    `설정: ${readScaleOption()}x / ${readStaticFormatOption()} / GIF분할=${splitGifsCheckbox.checked ? 'ON' : 'OFF'}`,
  ];

  if (exportNotice && exportNotice.tone === 'err') {
    lines.push(`실행 오류: ${exportNotice.text}`);
  }

  const errors = currentPlan?.errors ?? [];
  if (errors.length > 0) {
    lines.push(`차단 에러 (${errors.length}건):`);
    for (const err of errors.slice(0, 10)) {
      lines.push(`- [${err.code}] ${err.message}`);
    }
  }

  const warnings = currentPlan?.warnings ?? [];
  if (warnings.length > 0) {
    lines.push(`참고 안내: ${warnings.length}건`);
  }

  const recent = debugLogs.slice(-5);
  if (recent.length > 0) {
    lines.push('최근 로그:');
    for (const log of recent) {
      lines.push(`- ${log.time} ${log.event}${log.detail ? ` ${JSON.stringify(log.detail)}` : ''}`);
    }
  }

  return lines.join('\n');
}

function showDebugNotice(tone: 'ok' | 'warn' | 'err', text: string): void {
  debugStatus.className = `notice notice-${tone}`;
  debugStatus.classList.remove('hidden');
  debugStatus.textContent = text;
  requestAutoResize();
}

function buildDebugSnapshotJson(): string {
  const manualSummary = Array.from(manualMatches.values()).map((m) => ({
    sourceKey: m.sourceKey,
    imageHash: m.imageHash,
    fileName: m.fileName,
    byteLength: m.bytes.byteLength,
    confirmed: m.confirmed,
    inspection: m.inspection,
  }));

  const payload = {
    exportedAt: new Date().toISOString(),
    pluginVersion: '0.2.0',
    uiPhase,
    options: {
      scale: readScaleOption(),
      staticFormat: readStaticFormatOption(),
      splitGifs: splitGifsCheckbox.checked,
      maxStaticHeightEnabled: maxHeightEnabled.checked,
      maxStaticHeightValue: readMaxStaticHeightOption(),
    },
    selectionReport: currentReport,
    exportPlan: currentPlan,
    manualMatches: manualSummary,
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

function resetExportState(notice: { tone: 'ok' | 'warn' | 'err'; text: string } | null = null): void {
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

function croppedGifHeight(gifFrameHeight: number, scale: number): number {
  return Math.max(1, Math.round(gifFrameHeight * scale));
}

function getGifCropOptions(
  item: ExportPlan['items'][number] | undefined,
  scale: number,
): Pick<ResizeGifOptions, 'sourceCrop' | 'targetHeight'> {
  return item?.kind === 'gif' && item.sourceCrop
    ? { sourceCrop: item.sourceCrop, targetHeight: croppedGifHeight(item.gifFrameHeight, scale) }
    : {};
}

function computePlanForCurrentReport(): ExportPlan | null {
  const report = currentReport;
  if (!report || report.status !== 'ok') {
    return null;
  }

  const gifCandidates: GifPlacementInput[] = [];
  const unconfirmedManualSourceKeys: string[] = [];

  for (const fill of report.fills) {
    const manual = manualMatches.get(fill.sourceKey);
    const shouldIncludeAsGif =
      manual !== undefined ||
      fill.detectedFormat === 'GIF' ||
      fill.readError !== null;

    if (!shouldIncludeAsGif) {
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
      cropTransform: fill.cropTransform,
      clipMode: gifClipModes.get(fill.sourceKey) ?? 'visible',
      hasMultipleImageFills: fill.hasMultipleImageFills,
      hasVisibleFillAboveGif: fill.hasVisibleFillAboveGif,
      scaleMode: fill.scaleMode,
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
    unsupportedImageStrokeNodes: report.unsupportedImageStrokeNodes,
    maxStaticHeight: readMaxStaticHeightOption(),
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
    const resized = item.sourceCrop
      ? { width: plan.outputWidth, height: croppedGifHeight(item.gifFrameHeight, plan.scale) }
      : computeResizedGifDimensions(item.gifWidth, item.gifHeight, plan.outputWidth);
    const dimText =
      item.sourceCrop || item.gifWidth !== plan.outputWidth
        ? `${formatNum(item.gifWidth)}×${formatNum(item.gifHeight)} → ${formatNum(resized.width)}×${formatNum(resized.height)} px`
        : `${formatNum(resized.width)}×${formatNum(resized.height)} px`;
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
  manualBtn.textContent = manual ? '변경' : 'GIF 지정';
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
    exportBtn.classList.remove('hidden');
    exportBtn.disabled = true;
    exportBtn.textContent = 'Export';
    progressBox.classList.add('hidden');
    downloadRow.classList.add('hidden');

    selectionHint.classList.remove('hidden');
    selectionHint.textContent = report?.message ?? '상세페이지 프레임을 하나 선택하세요.';
    staleWarning.classList.add('hidden');
    exportStatus.classList.add('hidden');
    issuesBox.classList.add('hidden');
    reportBar.classList.add('hidden');
    warningsSection.classList.add('hidden');
    previewSection.classList.add('hidden');
    manualFillsSection.classList.add('hidden');
    limitHelper.textContent = '';
    requestAutoResize();
    return;
  }

  currentPlan = computePlanForCurrentReport();
  selectionHint.classList.add('hidden');

  const verifiedLimit = getVerifiedMaxJpegHeight(report.frameWidth ?? 0, readScaleOption());
  if (verifiedLimit > 0) {
    limitHelper.textContent = maxHeightEnabled.checked
      ? `정적 구간을 입력 높이 단위로 분할합니다 (최대 ${verifiedLimit.toLocaleString('en-US')} px).`
      : `필요할 때만 켜세요 (현재 폭 자동 상한 ${verifiedLimit.toLocaleString('en-US')} px).`;
  } else {
    limitHelper.textContent = '선택한 배율의 출력 폭이 최대 한도(16,000 px)를 초과합니다.';
  }

  if (report.stale) {
    staleWarning.classList.remove('hidden');
    staleWarning.textContent = '레이어가 변경되었습니다. 우측 상단 새로고침(↻)을 누른 뒤 내보내세요.';
  } else {
    staleWarning.classList.add('hidden');
  }

  // Primary Export button / Progress / Download state
  exportBtn.classList.toggle('hidden', isPreparing || isReady);
  progressBox.classList.toggle('hidden', !isPreparing);
  downloadRow.classList.toggle('hidden', !isReady);

  const frameLabel = report.frameName ?? 'Frame';
  exportBtn.textContent = `Export ${frameLabel}`;
  exportBtn.disabled = isPreparing || report.stale || !currentPlan || !currentPlan.canExport;
  downloadZipBtn.textContent = `Download ${readyZipFilename}`;

  if (exportNotice) {
    exportStatus.classList.remove('hidden');
    exportStatus.className = `notice notice-${exportNotice.tone}`;
    exportStatus.textContent = exportNotice.text;
  } else {
    exportStatus.classList.add('hidden');
  }

  // Blocking errors (always visible) & Warnings (1-depth collapsible)
  const errors = currentPlan?.errors ?? [];
  const importantWarnings = (currentPlan?.warnings ?? []).filter(
    (w) => w.code !== 'gif-size-mismatch' && w.code !== 'gif-clipped-vertically',
  );

  const renderIssueItem = (issue: (typeof errors)[number]): HTMLLIElement => {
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
        pickBtn.textContent = '로컬 GIF 지정';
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

  if (errors.length > 0) {
    issuesBox.classList.remove('hidden');
    issuesList.replaceChildren();
    for (const issue of errors) {
      issuesList.appendChild(renderIssueItem(issue));
    }
  } else {
    issuesBox.classList.add('hidden');
  }

  const hasErrorBanner = errors.length > 0 || exportNotice?.tone === 'err';
  reportBar.classList.toggle('hidden', !hasErrorBanner);

  const clippedGifs = currentPlan?.clippedGifs ?? [];
  clippedSection.classList.toggle('hidden', clippedGifs.length === 0);
  clippedList.replaceChildren(...clippedGifs.map(renderClippedGif));

  if (importantWarnings.length > 0) {
    warningsSection.classList.remove('hidden');
    warningsCount.textContent = `${importantWarnings.length}건`;
    warningsToggleBtn.setAttribute('aria-expanded', String(warningsOpen));
    warningsChevron.classList.toggle('is-open', warningsOpen);
    warningsContent.classList.toggle('hidden', !warningsOpen);
    warningsList.replaceChildren();
    for (const warn of importantWarnings) {
      warningsList.appendChild(renderIssueItem(warn));
    }
  } else {
    warningsSection.classList.add('hidden');
  }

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
  readyZipFilename = plan.zipFilename;
  uiPhase = 'preparing';
  exportNotice = null;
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

      if (item.hasOverlay || item.hasTransparency) {
        // Main thread will render overlay/background PNGs and send export-item-ready.
        continue;
      }

      try {
        const resized = await resizeGifBytesAsync(manual.bytes, plan.outputWidth, {
          ...getGifCropOptions(item, plan.scale),
          resizeFrame: frameResizer,
          onProgress: async (frameIdx, totalFrames) => {
            progressLabel.textContent = `GIF 너비 맞춤: ${item.filename} (${frameIdx}/${totalFrames})`;
            await yieldFrame();
          },
        });
        if (activeJobId !== jobId) {
          return;
        }
        activeJobTotalBytes += resized.bytes.byteLength;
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
          data: resized.bytes,
          crc32: crc32(resized.bytes),
        });
      } catch (err) {
        resetExportState({
          tone: 'err',
          text: `GIF 리사이즈 오류(${item.filename}): ${err instanceof Error ? err.message : String(err)}`,
        });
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
          hasTransparency: item.hasTransparency,
        },
  );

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
      let sourceGifBytes = msg.bytes;
      if (sourceGifBytes.byteLength === 0) {
        if (planItem && planItem.kind === 'gif' && planItem.sourceKind === 'manual') {
          const manual = manualMatches.get(planItem.sourceKey);
          if (!manual) {
            throw new Error(`직접 지정된 GIF(${msg.filename}) 데이터를 찾을 수 없습니다.`);
          }
          sourceGifBytes = manual.bytes;
        }
      }

      const overlayDecoded = msg.overlayPng ? await decodePngToRgba(msg.overlayPng) : null;
      const bgDecoded = msg.backgroundPng ? await decodePngToRgba(msg.backgroundPng) : null;

      const cropOptions = getGifCropOptions(planItem, plan.scale);
      // The PNGs cover only the visible slice; line them up when the whole clipped GIF is exported.
      if (planItem?.kind === 'gif' && planItem.gifFrameHeight > planItem.height && cropOptions.targetHeight) {
        const offsetY = Math.round(planItem.sliceOffsetY * plan.scale);
        for (const [png, fillByte] of [[overlayDecoded, 0], [bgDecoded, 255]] as const) {
          if (png) {
            png.rgba = padRgbaRows(png.rgba, png.width, cropOptions.targetHeight, offsetY, fillByte);
            png.height = cropOptions.targetHeight;
          }
        }
      }

      const frameResizer = createCanvasFrameResizer();
      const resized = await resizeGifBytesAsync(sourceGifBytes, plan.outputWidth, {
        ...cropOptions,
        resizeFrame: frameResizer,
        backgroundRgba: bgDecoded?.rgba,
        overlayRgba: overlayDecoded?.rgba,
        overlayWidth: overlayDecoded?.width,
        overlayHeight: overlayDecoded?.height,
        onProgress: async (frameIdx, totalFrames) => {
          if (activeJobId !== jobId) return;
          const verb = overlayDecoded || bgDecoded ? 'GIF 합성·리사이즈' : 'GIF 너비 맞춤';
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
      postToMain({ type: 'cancel-export', jobId });
      cancelExportBtn.disabled = false;
      resetExportState({
        tone: 'err',
        text: `GIF 너비 맞춤 실패(${msg.filename}): ${err instanceof Error ? err.message : String(err)}`,
      });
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
reanalyzeBtn.addEventListener('click', () => {
  if (uiPhase === 'preparing') return;
  resetExportState();
  postToMain({ type: 'analyze-selection' });
});

moreSettingsBtn.addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  renderAll();
});

previewToggleBtn.addEventListener('click', () => {
  previewOpen = !previewOpen;
  renderAll();
});

warningsToggleBtn.addEventListener('click', () => {
  warningsOpen = !warningsOpen;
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

maxHeightEnabled.addEventListener('change', () => {
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

maxHeightInput.addEventListener('input', () => {
  if (uiPhase === 'ready-to-download') resetExportState();
  renderAll();
});

exportBtn.addEventListener('click', () => {
  void startExportJob();
});

cancelExportBtn.addEventListener('click', () => {
  if (!activeJobId) return;
  const cancellingId = activeJobId;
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

copyReportBtn.addEventListener('click', async () => {
  const text = buildCompactReportText();
  const ok = await copyTextToClipboard(text);
  const prev = copyReportBtn.textContent;
  copyReportBtn.textContent = ok ? '복사됨 ✓' : '복사 실패';
  setTimeout(() => {
    copyReportBtn.textContent = prev || '리포트 복사';
  }, 2000);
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

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const inspection = inspectGifBytes(bytes);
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
    inspection,
    confirmed: false,
  });

  settingsOpen = true;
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
    case 'selection-report':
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
          resetExportState({ tone: 'warn', text: msg.reason });
        } else {
          exportNotice = { tone: 'warn', text: msg.reason };
        }
        renderAll();
      }
      break;

    case 'export-progress': {
      if (msg.jobId !== activeJobId || !activeJobPlan) return;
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
        });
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
      resetExportState({ tone: 'err', text: `${prefix}${msg.message}` });
      renderAll();
      break;
    }

    case 'error':
      recordDebugLog('main-error', msg.message);
      showDebugNotice('err', `오류: ${msg.message}`);
      break;
  }
});

postToMain({ type: 'ready' });
