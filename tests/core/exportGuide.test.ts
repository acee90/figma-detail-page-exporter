import { describe, expect, it } from 'vitest';
import {
  buildExportPlan,
  getActionableWarnings,
  getExportGuide,
  type PlanIssue,
  type SelectionReport,
} from '../../src/core';

function report(patch: Partial<SelectionReport> = {}): SelectionReport {
  return {
    analysisId: 1,
    snapshotHash: 'h',
    status: 'ok',
    message: '',
    selectedNodeType: 'FRAME',
    frameId: '1:1',
    frameName: '상세',
    frameWidth: 860,
    frameHeight: 2000,
    frameCanvasX: 0,
    frameCanvasY: 0,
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
    cleanedTempNodes: 0,
    ...patch,
  };
}

function plan(maxStaticHeight: number | null = null) {
  return buildExportPlan({
    frameName: '상세',
    frameWidth: 860,
    frameHeight: 2000,
    isRootAxisAligned: true,
    gifCandidates: [],
    maxStaticHeight,
  });
}

describe('getExportGuide', () => {
  it('stays silent while loading and when export is possible', () => {
    expect(getExportGuide('loading', null, null)).toBeNull();
    expect(getExportGuide('done', report(), plan())).toBeNull();
  });

  it('offers re-analysis when analysis failed or the frame changed', () => {
    expect(getExportGuide('failed', report(), plan())?.canReanalyze).toBe(true);
    expect(getExportGuide('done', report({ stale: true }), plan())?.canReanalyze).toBe(true);
  });

  it('passes the selection message through', () => {
    const guide = getExportGuide('done', report({ status: 'multiple', message: '하나만' }), null);
    expect(guide).toEqual({ message: '하나만', canReanalyze: false });
  });

  it('counts blocking errors', () => {
    expect(getExportGuide('done', report(), plan(0))?.message).toContain('1건');
  });
});

describe('getActionableWarnings', () => {
  it('hides auto-handled warnings but keeps unknown ones', () => {
    const warn = (code: string): PlanIssue => ({
      severity: 'warning', code, nodeId: null, nodeName: null, sourceKey: null, message: code,
    });
    const codes = ['gif-transparent', 'gif-occluded-by-foreground', 'brand-new'];
    const visible = getActionableWarnings({ ...plan(), warnings: codes.map(warn) });
    expect(visible.map((w) => w.code)).toEqual(['brand-new']);
  });
});
