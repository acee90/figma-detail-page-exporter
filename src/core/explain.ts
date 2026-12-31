import type { SelectionReport } from './messages';
import type { ExportPlan } from './planner';

export interface ExportedFile {
  filename: string;
  /** 실제 파일 헤더에서 읽은 크기 */
  width: number | null;
  height: number | null;
  bytes: number;
}

function range(top: number, bottom: number): string {
  const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  return `Y ${fmt(top)}~${fmt(bottom)}`;
}

/**
 * 자른 위치마다 이유를 설명한다. 이유 코드는 planner.ts의 분기와 대응한다.
 */
export function explainCuts(plan: ExportPlan, files: readonly ExportedFile[]): string[] {
  return plan.items.map((item, i) => {
    const next = plan.items[i + 1];
    let reason: string;
    if (item.kind === 'gif') {
      reason = `gif-layer ${item.sourceKey} (원본 ${item.gifWidth}×${item.gifHeight}, ${item.sourceKind}${item.hasOverlay ? ', overlay' : ''}${item.needsBackground ? ', background' : ''})`;
    } else if (!next) {
      reason = 'frame-end';
    } else if (item.cutKind === 'video') {
      reason = 'video-edge';
    } else if (next.kind === 'gif') {
      reason = `before-gif ${next.sourceKey}`;
    } else {
      const byUser =
        plan.userMaxStaticHeight !== null && plan.userMaxStaticHeight <= plan.verifiedMaxJpegHeight;
      reason = `${byUser ? 'user-max-height' : 'renderer-max-height'} ${plan.effectiveMaxJpegHeight} at ${item.cutKind ?? 'unknown'}`;
    }

    const expectedHeight =
      item.kind === 'gif' ? item.outputHeight : Math.round(item.height * plan.scale);
    const expected = `${plan.outputWidth}×${expectedHeight}`;
    const file = files.find((f) => f.filename === item.filename);
    const actual = file ? `${file.width ?? '?'}×${file.height ?? '?'}` : null;
    const size = actual ? `레이어 기준 ${expected} / 실제 ${actual}` : `레이어 기준 ${expected}`;
    const mismatch = actual && actual !== expected ? ' ⚠ 크기 다름' : '';
    return `${item.filename} ${range(item.top, item.bottom)} | ${reason} | ${size}${mismatch}`;
  });
}

/**
 * 별도 구간으로 잘리지 않은 이미지·영상 레이어와 그 이유.
 */
export function explainUnsplitMedia(
  selection: SelectionReport,
  plan: ExportPlan | null,
  splitGifs: boolean,
): string[] {
  const lines: string[] = [];
  const splitKeys = new Set(
    (plan?.items ?? []).flatMap((item) => (item.kind === 'gif' ? [item.sourceKey] : [])),
  );

  for (const fill of selection.fills) {
    if (splitKeys.has(fill.sourceKey)) continue;
    const codes = (plan?.errors ?? [])
      .filter((e) => e.sourceKey === fill.sourceKey)
      .map((e) => e.code);
    let reason: string;
    if (codes.length > 0) reason = `blocked ${codes.join(', ')}`;
    else if (fill.readError !== null) reason = 'read-error';
    else if (fill.detectedFormat === 'VIDEO') reason = 'video-no-source';
    else if (fill.detectedFormat !== 'GIF') reason = `not-gif ${fill.detectedFormat ?? 'UNKNOWN'}`;
    else if (!fill.visibleBox) reason = 'fully-clipped';
    else if (!splitGifs) reason = 'split-gifs-off';
    else reason = 'blocked-by-other-errors';
    lines.push(
      `${fill.nodeType} ${fill.sourceKey} ${range(fill.localTop, fill.localBottom)} | ${reason}`,
    );
  }

  for (const layer of selection.layers) {
    let reason: string | null = null;
    const isListed = selection.fills.some((f) => f.nodeId === layer.id);
    if (layer.fills.includes('VIDEO') && !isListed) reason = 'video-unsupported';
    else if (layer.fills.includes('MIXED')) reason = 'mixed-fills-skipped';
    else if (layer.depth === 0 && layer.fills.includes('IMAGE')) reason = 'root-fill-skipped';
    if (reason) lines.push(`${layer.type} ${layer.id} ${range(layer.top, layer.bottom)} | ${reason}`);
  }
  return lines;
}
