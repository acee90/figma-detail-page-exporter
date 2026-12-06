import {
  buildStoreZipParts,
  crc32,
  sanitizeZipFilename,
  type AnalyzedImageFill,
  type GifTransparencyIssue,
  type MainToUiMessage,
  type SelectionReport,
  type UiToMainMessage,
} from '../core';

const reanalyzeBtn = document.getElementById('reanalyze-btn') as HTMLButtonElement;
const createFixturesBtn = document.getElementById('create-fixtures-btn') as HTMLButtonElement;
const selectionBadge = document.getElementById('selection-badge') as HTMLSpanElement;
const selectionMessage = document.getElementById('selection-message') as HTMLParagraphElement;
const frameMeta = document.getElementById('frame-meta') as HTMLDListElement;
const metaName = document.getElementById('meta-name') as HTMLElement;
const metaSize = document.getElementById('meta-size') as HTMLElement;
const metaOrigin = document.getElementById('meta-origin') as HTMLElement;
const metaZip = document.getElementById('meta-zip') as HTMLElement;
const mixedWarning = document.getElementById('mixed-warning') as HTMLParagraphElement;
const fillsCount = document.getElementById('fills-count') as HTMLSpanElement;
const fillsEmpty = document.getElementById('fills-empty') as HTMLDivElement;
const fillsList = document.getElementById('fills-list') as HTMLUListElement;
const fixturesStatus = document.getElementById('fixtures-status') as HTMLDivElement;

interface HashResultState {
  byteLength: number;
  sha256: string;
  bytes: Uint8Array;
  nodeName: string;
}

let currentReport: SelectionReport | null = null;
const hashResults = new Map<string, HashResultState>();
const pendingHashRequests = new Set<string>();
let activeBlobUrl: string | null = null;

function postToMain(msg: UiToMainMessage): void {
  parent.postMessage({ pluginMessage: msg }, '*');
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function describeTransparencyIssue(issue: GifTransparencyIssue): string {
  switch (issue) {
    case 'partial-first-frame':
      return '투명 판정: 첫 프레임이 논리 화면 전체를 덮지 않음';
    case 'first-frame-transparent-flag':
      return '투명 판정: 첫 프레임 GCE 투명 플래그 설정됨';
    case 'disposal2-background-exposure':
      return '투명 판정: disposal=2 이후 프레임이 배경을 완전히 덮지 않음';
  }
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += (view[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function triggerZipDownload(fill: AnalyzedImageFill, bytes: Uint8Array): void {
  if (activeBlobUrl) {
    URL.revokeObjectURL(activeBlobUrl);
    activeBlobUrl = null;
  }

  const ext = fill.detectedFormat === 'GIF' ? 'gif' : fill.detectedFormat === 'PNG' ? 'png' : 'jpg';
  const entryName = `export-01.${ext}`;
  const entryCrc = crc32(bytes);
  const parts = buildStoreZipParts([{ name: entryName, data: bytes, crc32: entryCrc }]);
  const blob = new Blob(parts as unknown as BlobPart[], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  activeBlobUrl = url;

  const zipName = sanitizeZipFilename(currentReport?.frameName ?? fill.nodeName);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = zipName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  setTimeout(() => {
    if (activeBlobUrl === url) {
      URL.revokeObjectURL(url);
      activeBlobUrl = null;
    }
  }, 15_000);
}

function renderFillRow(fill: AnalyzedImageFill): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'fill-item';

  const top = document.createElement('div');
  top.className = 'fill-top';

  const title = document.createElement('span');
  title.className = 'fill-name';
  title.textContent = `${fill.nodeName} (${fill.nodeType}, fill #${fill.fillIndex})`;

  const badge = document.createElement('span');
  badge.className = 'badge';
  if (fill.readError) {
    badge.classList.add('badge-err');
    badge.textContent = '읽기 실패';
  } else if (fill.detectedFormat === 'GIF' && fill.gifInspection) {
    if (!fill.gifInspection.ok) {
      badge.classList.add('badge-err');
      badge.textContent = `GIF 오류 (${fill.gifInspection.error})`;
    } else if (fill.gifInspection.transparencyIssue) {
      badge.classList.add('badge-err');
      badge.textContent = '투명 GIF';
    } else {
      badge.classList.add('badge-ok');
      badge.textContent = `${fill.gifInspection.signature} · 통과`;
    }
  } else {
    badge.classList.add('badge-neutral');
    badge.textContent = fill.detectedFormat ?? 'UNKNOWN';
  }

  top.appendChild(title);
  top.appendChild(badge);
  li.appendChild(top);

  const meta = document.createElement('div');
  meta.className = 'fill-meta';
  meta.textContent = `표시 ${formatNum(fill.layerWidth)}×${formatNum(fill.layerHeight)} px · Y=[${formatNum(fill.localTop)}, ${formatNum(fill.localBottom)}) · ${fill.scaleMode}`;
  li.appendChild(meta);

  const detail = document.createElement('div');
  detail.className = 'fill-detail';
  if (fill.readError) {
    detail.textContent = `오류: ${fill.readError}`;
  } else if (fill.gifInspection) {
    if (!fill.gifInspection.ok) {
      detail.textContent = fill.gifInspection.detail;
    } else {
      const g = fill.gifInspection;
      const loopLabel = g.loopCount === null ? '반복 미지정' : g.loopCount === 0 ? '무한 반복' : `${g.loopCount}회 반복`;
      const transparencyLabel = g.transparencyIssue
        ? describeTransparencyIssue(g.transparencyIssue)
        : '불투명 컨테이너 통과 (델타 최적화 허용)';
      detail.textContent = `원본 ${g.width}×${g.height} px · ${g.frameCount}프레임 · ${loopLabel} · ${transparencyLabel}`;
    }
  } else {
    detail.textContent = `정적 이미지 형식(${fill.detectedFormat ?? 'UNKNOWN'})`;
  }
  li.appendChild(detail);

  if (!fill.readError) {
    const actions = document.createElement('div');
    actions.className = 'fill-actions';

    const hashBtn = document.createElement('button');
    hashBtn.type = 'button';
    hashBtn.className = 'btn btn-small';
    const isPending = pendingHashRequests.has(fill.imageHash);
    hashBtn.disabled = isPending;
    hashBtn.textContent = isPending ? 'SHA-256 계산 중...' : 'SHA-256 확인';
    hashBtn.addEventListener('click', () => {
      pendingHashRequests.add(fill.imageHash);
      renderReport();
      postToMain({
        type: 'request-image-bytes',
        imageHash: fill.imageHash,
        nodeName: fill.nodeName,
      });
    });
    actions.appendChild(hashBtn);

    const cachedHash = hashResults.get(fill.imageHash);
    if (cachedHash) {
      const zipBtn = document.createElement('button');
      zipBtn.type = 'button';
      zipBtn.className = 'btn btn-small btn-primary';
      zipBtn.textContent = 'STORE ZIP 다운로드';
      zipBtn.addEventListener('click', () => {
        triggerZipDownload(fill, cachedHash.bytes);
      });
      actions.appendChild(zipBtn);
    }

    li.appendChild(actions);

    if (cachedHash) {
      const hashBox = document.createElement('div');
      hashBox.className = 'hash-box';
      hashBox.textContent = `length=${cachedHash.byteLength.toLocaleString('en-US')} bytes\nsha256=${cachedHash.sha256}`;
      li.appendChild(hashBox);
    }
  }

  return li;
}

function renderReport(): void {
  const report = currentReport;
  if (!report) {
    return;
  }

  selectionMessage.textContent = report.message;

  if (report.status !== 'ok') {
    selectionBadge.className = 'badge badge-warn';
    selectionBadge.textContent =
      report.status === 'empty'
        ? '선택 없음'
        : report.status === 'multiple'
          ? '다중 선택'
          : `미지원(${report.selectedNodeType ?? '?'})`;
    frameMeta.classList.add('hidden');
    mixedWarning.classList.add('hidden');
    fillsCount.textContent = '0건';
    fillsList.replaceChildren();
    fillsEmpty.classList.remove('hidden');
    return;
  }

  selectionBadge.className = 'badge badge-ok';
  selectionBadge.textContent = 'FRAME 선택됨';
  frameMeta.classList.remove('hidden');

  metaName.textContent = report.frameName ?? '-';
  metaSize.textContent = `${formatNum(report.frameWidth ?? 0)} × ${formatNum(report.frameHeight ?? 0)}`;
  const xStr = formatNum(report.frameCanvasX ?? 0);
  const yStr = formatNum(report.frameCanvasY ?? 0);
  metaOrigin.textContent = report.hasFractionalCanvasOrigin
    ? `(${xStr}, ${yStr}) · 소수점 좌표`
    : `(${xStr}, ${yStr}) · 정수 좌표`;
  metaZip.textContent = sanitizeZipFilename(report.frameName ?? '');

  if (report.mixedFillNodeNames.length > 0) {
    mixedWarning.classList.remove('hidden');
    mixedWarning.textContent = `figma.mixed 채우기 레이어 감지: ${report.mixedFillNodeNames.join(', ')}`;
  } else {
    mixedWarning.classList.add('hidden');
  }

  fillsCount.textContent = `${report.fills.length}건`;
  fillsList.replaceChildren();
  if (report.fills.length === 0) {
    fillsEmpty.classList.remove('hidden');
    fillsEmpty.textContent = '선택한 프레임 안에 가시 IMAGE 채우기가 없습니다.';
  } else {
    fillsEmpty.classList.add('hidden');
    for (const fill of report.fills) {
      fillsList.appendChild(renderFillRow(fill));
    }
  }
}

reanalyzeBtn.addEventListener('click', () => {
  postToMain({ type: 'analyze-selection' });
});

createFixturesBtn.addEventListener('click', () => {
  createFixturesBtn.disabled = true;
  fixturesStatus.className = 'fixtures-status notice-warn';
  fixturesStatus.classList.remove('hidden');
  fixturesStatus.textContent = 'T01 검증용 프레임 6종을 생성하는 중입니다...';
  postToMain({ type: 'create-t01-fixtures' });
});

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data?.pluginMessage as MainToUiMessage | undefined;
  if (!msg) {
    return;
  }

  switch (msg.type) {
    case 'selection-report':
      currentReport = msg.report;
      renderReport();
      break;
    case 'image-bytes-response': {
      pendingHashRequests.delete(msg.imageHash);
      if (msg.error || !msg.bytes) {
        fixturesStatus.className = 'fixtures-status notice-err';
        fixturesStatus.classList.remove('hidden');
        fixturesStatus.textContent = `바이트 읽기 실패 (${msg.nodeName}): ${msg.error ?? '알 수 없는 오류'}`;
        renderReport();
        return;
      }
      const rawBytes = msg.bytes;
      void computeSha256Hex(rawBytes).then((sha256) => {
        hashResults.set(msg.imageHash, {
          byteLength: rawBytes.byteLength,
          sha256,
          bytes: rawBytes,
          nodeName: msg.nodeName,
        });
        renderReport();
      });
      break;
    }
    case 'fixtures-created': {
      createFixturesBtn.disabled = false;
      fixturesStatus.className =
        msg.warnings.length > 0 ? 'fixtures-status notice-warn' : 'fixtures-status notice-ok';
      fixturesStatus.classList.remove('hidden');
      fixturesStatus.replaceChildren();

      const summary = document.createElement('div');
      summary.textContent = `페이지 "${msg.pageName}"에 ${msg.frames.length}개 검증 프레임을 생성했습니다.`;
      fixturesStatus.appendChild(summary);

      const list = document.createElement('ul');
      list.className = 'fixtures-list';
      for (const name of msg.frames) {
        const item = document.createElement('li');
        item.textContent = name;
        list.appendChild(item);
      }
      fixturesStatus.appendChild(list);

      for (const warning of msg.warnings) {
        const warnEl = document.createElement('div');
        warnEl.textContent = `참고: ${warning}`;
        fixturesStatus.appendChild(warnEl);
      }
      break;
    }
    case 'error':
      createFixturesBtn.disabled = false;
      fixturesStatus.className = 'fixtures-status notice-err';
      fixturesStatus.classList.remove('hidden');
      fixturesStatus.textContent = `오류: ${msg.message}`;
      break;
  }
});

postToMain({ type: 'ready' });
