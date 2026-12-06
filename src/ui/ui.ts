import {
  buildExportPlan,
  buildStoreZipParts,
  crc32,
  getVerifiedMaxJpegHeight,
  inspectGifBytes,
  MAX_ZIP_TOTAL_BYTES,
  sanitizeZipFilename,
  type AnalyzedImageFill,
  type ExportJobRequestItem,
  type ExportPlan,
  type ExportPlanItem,
  type GifInspectionResult,
  type GifPlacementInput,
  type MainToUiMessage,
  type SelectionReport,
  type StoreZipEntry,
  type UiToMainMessage,
} from '../core';

const reanalyzeBtn = document.getElementById('reanalyze-btn') as HTMLButtonElement;
const selectionBadge = document.getElementById('selection-badge') as HTMLSpanElement;
const selectionMessage = document.getElementById('selection-message') as HTMLParagraphElement;
const frameMeta = document.getElementById('frame-meta') as HTMLDListElement;
const metaName = document.getElementById('meta-name') as HTMLElement;
const metaSize = document.getElementById('meta-size') as HTMLElement;
const metaZip = document.getElementById('meta-zip') as HTMLElement;
const staleWarning = document.getElementById('stale-warning') as HTMLParagraphElement;
const mixedWarning = document.getElementById('mixed-warning') as HTMLParagraphElement;

const exportControlsCard = document.getElementById('export-controls-card') as HTMLElement;
const planSummaryBadge = document.getElementById('plan-summary-badge') as HTMLSpanElement;
const maxHeightEnabled = document.getElementById('max-height-enabled') as HTMLInputElement;
const maxHeightInput = document.getElementById('max-height-input') as HTMLInputElement;
const limitHelper = document.getElementById('limit-helper') as HTMLParagraphElement;
const progressBox = document.getElementById('progress-box') as HTMLDivElement;
const progressLabel = document.getElementById('progress-label') as HTMLSpanElement;
const progressCount = document.getElementById('progress-count') as HTMLSpanElement;
const progressFill = document.getElementById('progress-fill') as HTMLDivElement;
const prepareZipBtn = document.getElementById('prepare-zip-btn') as HTMLButtonElement;
const cancelExportBtn = document.getElementById('cancel-export-btn') as HTMLButtonElement;
const downloadZipBtn = document.getElementById('download-zip-btn') as HTMLButtonElement;
const resetExportBtn = document.getElementById('reset-export-btn') as HTMLButtonElement;
const exportStatus = document.getElementById('export-status') as HTMLDivElement;

const issuesCard = document.getElementById('issues-card') as HTMLElement;
const issuesBadge = document.getElementById('issues-badge') as HTMLSpanElement;
const issuesList = document.getElementById('issues-list') as HTMLUListElement;

const planCard = document.getElementById('plan-card') as HTMLElement;
const planCount = document.getElementById('plan-count') as HTMLSpanElement;
const planEmpty = document.getElementById('plan-empty') as HTMLDivElement;
const planList = document.getElementById('plan-list') as HTMLUListElement;

const manualFillsDetails = document.getElementById('manual-fills-details') as HTMLDetailsElement;
const fillsCount = document.getElementById('fills-count') as HTMLSpanElement;
const fillsList = document.getElementById('fills-list') as HTMLUListElement;

const copyDebugBtn = document.getElementById('copy-debug-btn') as HTMLButtonElement;
const saveDebugBtn = document.getElementById('save-debug-btn') as HTMLButtonElement;
const debugStatus = document.getElementById('debug-status') as HTMLDivElement;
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

const manualMatches = new Map<string, ManualGifMatch>();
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

function formatNum(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2);
}

function showDebugNotice(tone: 'ok' | 'warn' | 'err', text: string): void {
  debugStatus.className = `notice notice-${tone}`;
  debugStatus.classList.remove('hidden');
  debugStatus.textContent = text;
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
    pluginVersion: '0.1.0',
    uiPhase,
    options: {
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
      isClippedByAncestor: fill.isClippedByAncestor,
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
    unsupportedImageStrokeNodes: report.unsupportedImageStrokeNodes,
    maxStaticHeight: readMaxStaticHeightOption(),
    unconfirmedManualSourceKeys,
  });
}

function openManualGifPicker(sourceKey: string): void {
  pendingManualTargetKey = sourceKey;
  manualGifFileInput.value = '';
  manualGifFileInput.click();
}

function renderPlanRow(item: ExportPlanItem): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'plan-item';

  const top = document.createElement('div');
  top.className = 'plan-top';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'plan-title-group';

  const filename = document.createElement('span');
  filename.className = 'plan-filename';
  filename.textContent = item.filename;

  const formatBadge = document.createElement('span');
  formatBadge.className = item.kind === 'gif' ? 'badge badge-ok' : 'badge badge-neutral';
  formatBadge.textContent = item.kind === 'gif' ? 'GIF' : 'JPG';

  titleGroup.appendChild(filename);
  titleGroup.appendChild(formatBadge);
  top.appendChild(titleGroup);

  if (item.kind === 'gif') {
    const sourceBadge = document.createElement('span');
    sourceBadge.className = item.sourceKind === 'manual' ? 'badge badge-warn' : 'badge badge-ok';
    sourceBadge.textContent =
      item.sourceKind === 'manual' ? '직접 지정' : '자동 감지';
    top.appendChild(sourceBadge);
  }

  li.appendChild(top);

  const meta = document.createElement('div');
  meta.className = 'plan-meta';
  const baseMeta = `${formatNum(item.width)}×${formatNum(item.height)} px · Y ${formatNum(item.top)}–${formatNum(item.bottom)}`;
  meta.textContent =
    item.kind === 'gif'
      ? `${baseMeta} · ${item.nodeName}${item.manualFileName ? ` (${item.manualFileName})` : ''}`
      : baseMeta;
  li.appendChild(meta);

  for (const warn of item.warnings) {
    const warnEl = document.createElement('div');
    warnEl.className = 'plan-warn';
    warnEl.textContent = warn;
    li.appendChild(warnEl);
  }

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
  badge.className = 'badge';
  if (manual) {
    if (!manual.inspection.ok || manual.inspection.transparencyIssue) {
      badge.classList.add('badge-err');
      badge.textContent = '직접 지정 오류';
    } else if (!manual.confirmed) {
      badge.classList.add('badge-warn');
      badge.textContent = '확인 필요';
    } else {
      badge.classList.add('badge-ok');
      badge.textContent = '직접 지정됨';
    }
  } else if (fill.detectedFormat === 'GIF') {
    badge.classList.add('badge-ok');
    badge.textContent = 'GIF';
  } else {
    badge.classList.add('badge-neutral');
    badge.textContent = fill.detectedFormat ?? '이미지';
  }

  top.appendChild(title);
  top.appendChild(badge);
  li.appendChild(top);

  const meta = document.createElement('div');
  meta.className = 'fill-meta';
  meta.textContent = `${formatNum(fill.layerWidth)}×${formatNum(fill.layerHeight)} px · Y ${formatNum(fill.localTop)}–${formatNum(fill.localBottom)}`;
  li.appendChild(meta);

  if (manual && manual.inspection.ok && !manual.inspection.transparencyIssue) {
    const confirmBox = document.createElement('label');
    confirmBox.className = 'manual-confirm-box checkbox-label';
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
    text.textContent = `“${fill.nodeName}”에 ${manual.fileName} (${manual.inspection.width}×${manual.inspection.height} px) 적용 확인`;
    confirmBox.appendChild(cb);
    confirmBox.appendChild(text);
    li.appendChild(confirmBox);
  }

  const actions = document.createElement('div');
  actions.className = 'fill-actions';

  const focusBtn = document.createElement('button');
  focusBtn.type = 'button';
  focusBtn.className = 'btn btn-small';
  focusBtn.textContent = '위치 보기';
  focusBtn.addEventListener('click', () => {
    postToMain({ type: 'focus-node', nodeId: fill.nodeId });
  });
  actions.appendChild(focusBtn);

  const manualBtn = document.createElement('button');
  manualBtn.type = 'button';
  manualBtn.className = 'btn btn-small';
  manualBtn.disabled = uiPhase === 'preparing';
  manualBtn.textContent = manual ? '다른 GIF 지정' : '로컬 GIF 지정';
  manualBtn.addEventListener('click', () => {
    openManualGifPicker(fill.sourceKey);
  });
  actions.appendChild(manualBtn);

  if (manual) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-small';
    clearBtn.disabled = uiPhase === 'preparing';
    clearBtn.textContent = '지정 해제';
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
  if (!report) {
    return;
  }

  selectionMessage.textContent = report.message;

  if (report.status !== 'ok') {
    currentPlan = null;
    selectionBadge.className = 'badge badge-warn';
    selectionBadge.textContent =
      report.status === 'empty'
        ? '선택 없음'
        : report.status === 'multiple'
          ? '다중 선택'
          : '프레임 아님';
    frameMeta.classList.add('hidden');
    staleWarning.classList.add('hidden');
    mixedWarning.classList.add('hidden');
    exportControlsCard.classList.add('hidden');
    issuesCard.classList.add('hidden');
    planCard.classList.add('hidden');
    manualFillsDetails.classList.add('hidden');
    return;
  }

  currentPlan = computePlanForCurrentReport();

  selectionBadge.className = report.stale ? 'badge badge-warn' : 'badge badge-ok';
  selectionBadge.textContent = report.stale ? '재분석 필요' : '준비됨';
  frameMeta.classList.remove('hidden');

  metaName.textContent = report.frameName ?? '-';
  metaSize.textContent = `${formatNum(report.frameWidth ?? 0)} × ${formatNum(report.frameHeight ?? 0)}`;
  metaZip.textContent = currentPlan?.zipFilename ?? sanitizeZipFilename(report.frameName ?? '');

  if (report.stale) {
    staleWarning.classList.remove('hidden');
    staleWarning.textContent =
      '문서가 변경되었습니다. 상단 “다시 분석”을 누른 뒤 내보내세요.';
  } else {
    staleWarning.classList.add('hidden');
  }

  if (report.mixedFillNodeNames.length > 0) {
    mixedWarning.classList.remove('hidden');
    mixedWarning.textContent = `일부 복합 채우기 레이어가 감지되었습니다: ${report.mixedFillNodeNames.join(', ')}`;
  } else {
    mixedWarning.classList.add('hidden');
  }

  exportControlsCard.classList.remove('hidden');
  const verifiedLimit = getVerifiedMaxJpegHeight(report.frameWidth ?? 0);
  const isPreparing = uiPhase === 'preparing';
  const isReady = uiPhase === 'ready-to-download';

  maxHeightEnabled.disabled = isPreparing;
  maxHeightInput.disabled = isPreparing || !maxHeightEnabled.checked;
  reanalyzeBtn.disabled = isPreparing;

  if (verifiedLimit > 0) {
    limitHelper.textContent = maxHeightEnabled.checked
      ? `입력 높이 기준으로 긴 JPG 구간을 자동 분할합니다 (최대 ${verifiedLimit.toLocaleString('en-US')} px).`
      : `필요할 때만 켜세요. 매우 긴 JPG 구간(${verifiedLimit.toLocaleString('en-US')} px 초과)은 자동으로 분할됩니다.`;
  } else {
    limitHelper.textContent = '현재 프레임 크기는 지원 가능한 최대 폭을 초과합니다.';
  }

  if (currentPlan && currentPlan.canExport) {
    planSummaryBadge.className =
      currentPlan.warnings.length > 0 ? 'badge badge-warn' : 'badge badge-ok';
    planSummaryBadge.textContent = `${currentPlan.items.length}개 파일`;
  } else {
    planSummaryBadge.className = 'badge badge-err';
    planSummaryBadge.textContent = '확인 필요';
  }

  progressBox.classList.toggle('hidden', !isPreparing);
  prepareZipBtn.classList.toggle('hidden', isPreparing || isReady);
  cancelExportBtn.classList.toggle('hidden', !isPreparing);
  downloadZipBtn.classList.toggle('hidden', !isReady);
  resetExportBtn.classList.toggle('hidden', !isReady);

  prepareZipBtn.disabled =
    isPreparing || report.stale || !currentPlan || !currentPlan.canExport;
  downloadZipBtn.textContent = `ZIP 다운로드 (${readyZipFilename})`;

  if (exportNotice) {
    exportStatus.classList.remove('hidden');
    exportStatus.className = `notice notice-${exportNotice.tone}`;
    exportStatus.textContent = exportNotice.text;
  } else {
    exportStatus.classList.add('hidden');
  }

  const allIssues = [
    ...(currentPlan?.errors ?? []),
    ...(currentPlan?.warnings ?? []),
  ];
  if (allIssues.length > 0) {
    issuesCard.classList.remove('hidden');
    const errCount = currentPlan?.errors.length ?? 0;
    const warnCount = currentPlan?.warnings.length ?? 0;
    issuesBadge.className = errCount > 0 ? 'badge badge-err' : 'badge badge-warn';
    issuesBadge.textContent =
      errCount > 0 && warnCount > 0
        ? `오류 ${errCount} · 참고 ${warnCount}`
        : errCount > 0
          ? `오류 ${errCount}건`
          : `참고 ${warnCount}건`;

    issuesList.replaceChildren();
    for (const issue of allIssues) {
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
          locBtn.className = 'btn btn-small';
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
          pickBtn.className = 'btn btn-small';
          pickBtn.textContent = '로컬 GIF 지정';
          const targetKey = issue.sourceKey;
          pickBtn.addEventListener('click', () => {
            openManualGifPicker(targetKey);
          });
          actionRow.appendChild(pickBtn);
        }
        li.appendChild(actionRow);
      }

      issuesList.appendChild(li);
    }
  } else {
    issuesCard.classList.add('hidden');
  }

  planCard.classList.remove('hidden');
  if (!currentPlan || !currentPlan.canExport) {
    planCount.className = 'badge badge-err';
    planCount.textContent = '차단됨';
    planEmpty.classList.remove('hidden');
    planList.replaceChildren();
  } else {
    planCount.className = 'badge badge-ok';
    planCount.textContent = `${currentPlan.items.length}개`;
    planEmpty.classList.add('hidden');
    planList.replaceChildren();
    for (const item of currentPlan.items) {
      planList.appendChild(renderPlanRow(item));
    }
  }

  if (report.fills.length > 0) {
    manualFillsDetails.classList.remove('hidden');
    fillsCount.textContent = `${report.fills.length}건`;
    fillsList.replaceChildren();
    for (const fill of report.fills) {
      fillsList.appendChild(renderFillRow(fill));
    }
  } else {
    manualFillsDetails.classList.add('hidden');
  }
}

function startExportJob(): void {
  const report = currentReport;
  const plan = currentPlan;
  if (!report || report.status !== 'ok' || !report.frameId || !report.snapshotHash || !plan || !plan.canExport) {
    return;
  }

  revokeReadyZip();
  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  activeJobId = jobId;
  activeJobPlan = plan;
  readyZipFilename = plan.zipFilename;
  uiPhase = 'preparing';
  exportNotice = null;
  recordDebugLog('export-start', { jobId, itemCount: plan.items.length, zipFilename: plan.zipFilename });

  for (const item of plan.items) {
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
      activeJobTotalBytes += manual.bytes.byteLength;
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
        data: manual.bytes,
        crc32: crc32(manual.bytes),
      });
    }
  }

  progressLabel.textContent = '내보내기 준비 중...';
  progressCount.textContent = `0 / ${plan.items.length}`;
  progressFill.style.width = '0%';
  renderAll();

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
          nodeName: item.nodeName,
          sourceKind: item.sourceKind,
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
    items: requestItems,
  });
}

reanalyzeBtn.addEventListener('click', () => {
  if (uiPhase === 'preparing') {
    return;
  }
  resetExportState();
  postToMain({ type: 'analyze-selection' });
});

maxHeightEnabled.addEventListener('change', () => {
  if (uiPhase === 'ready-to-download') {
    resetExportState();
  }
  renderAll();
});

maxHeightInput.addEventListener('input', () => {
  if (uiPhase === 'ready-to-download') {
    resetExportState();
  }
  renderAll();
});

prepareZipBtn.addEventListener('click', () => {
  startExportJob();
});

cancelExportBtn.addEventListener('click', () => {
  if (!activeJobId) {
    return;
  }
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

copyDebugBtn.addEventListener('click', async () => {
  const json = buildDebugSnapshotJson();
  const ok = await copyTextToClipboard(json);
  if (ok) {
    showDebugNotice('ok', '디버그 정보(JSON)를 클립보드에 복사했습니다.');
  } else {
    showDebugNotice('warn', '클립보드 복사에 실패했습니다. “JSON 저장” 버튼을 이용해 주세요.');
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

  showDebugNotice('ok', `${base}-debug.json 파일을 저장했습니다.`);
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
  if (!fill) {
    return;
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const inspection = inspectGifBytes(bytes);
  recordDebugLog('manual-gif-selected', { sourceKey: targetKey, fileName: file.name, ok: inspection.ok });

  manualMatches.set(targetKey, {
    sourceKey: targetKey,
    imageHash: fill.imageHash,
    fileName: file.name,
    bytes,
    inspection,
    confirmed: false,
  });

  manualFillsDetails.open = true;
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

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data?.pluginMessage as MainToUiMessage | undefined;
  if (!msg) {
    return;
  }

  switch (msg.type) {
    case 'selection-report':
      currentReport = msg.report;
      recordDebugLog('selection-report', {
        status: msg.report.status,
        frameName: msg.report.frameName,
        fillCount: msg.report.fills.length,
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
      if (msg.jobId !== activeJobId || !activeJobPlan) {
        return;
      }
      const total = Math.max(1, msg.total);
      const pct = Math.min(100, Math.round((msg.currentIndex / total) * 100));
      const stageText =
        msg.stage === 'preparing'
          ? '이미지 준비 중...'
          : msg.stage === 'reading-gif'
            ? `GIF 추출 중: ${msg.filename}`
            : `JPG 생성 중: ${msg.filename}`;
      progressLabel.textContent = stageText;
      progressCount.textContent = `${msg.currentIndex} / ${msg.total}`;
      progressFill.style.width = `${pct}%`;
      break;
    }

    case 'export-item-ready': {
      if (msg.jobId !== activeJobId || !activeJobPlan) {
        return;
      }
      activeJobTotalBytes += msg.bytes.byteLength;
      if (activeJobTotalBytes > MAX_ZIP_TOTAL_BYTES) {
        const failedJobId = msg.jobId;
        postToMain({ type: 'cancel-export', jobId: failedJobId });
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
        data: msg.bytes,
        crc32: crc32(msg.bytes),
      });
      postToMain({
        type: 'export-item-ack',
        jobId: msg.jobId,
        index: msg.index,
      });
      break;
    }

    case 'export-complete': {
      if (msg.jobId !== activeJobId || !activeJobPlan) {
        return;
      }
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
          text: `${orderedEntries.length}개 파일(${readyZipFilename})이 준비되었습니다.`,
        };
        renderAll();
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
      if (msg.jobId !== activeJobId) {
        return;
      }
      cancelExportBtn.disabled = false;
      recordDebugLog('export-cancelled', { jobId: msg.jobId });
      resetExportState({
        tone: 'warn',
        text: '내보내기를 취소했습니다.',
      });
      renderAll();
      break;
    }

    case 'export-failed': {
      if (msg.jobId !== activeJobId) {
        return;
      }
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
      resetExportState({
        tone: 'err',
        text: `${prefix}${msg.message}`,
      });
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
