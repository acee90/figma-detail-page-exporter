import { describe, expect, it } from 'vitest';
import {
  buildBugReport,
  redactNames,
  buildExportPlan,
  type AnalyzedImageFill,
  type BugReportData,
  type SelectionReport,
} from '../../src/core';

const base: BugReportData = {
  note: '',
  environment: {},
  options: { splitGifs: true },
  failure: null,
  selection: null,
  plan: null,
  lastExport: null,
  manualMatches: [],
  logs: [],
};

function selection(overrides: Partial<SelectionReport>): SelectionReport {
  return { frameName: '비밀 프레임', fills: [], layers: [], ...overrides } as SelectionReport;
}

function fill(sourceKey: string, detectedFormat: string): AnalyzedImageFill {
  return {
    sourceKey,
    nodeType: 'RECTANGLE',
    detectedFormat,
    localTop: 100,
    localBottom: 200,
    readError: null,
  } as AnalyzedImageFill;
}

describe('redactNames', () => {
  it('removes frame, layer and file names from fields and messages', () => {
    const out = JSON.stringify(
      redactNames({
        frameName: '신상품 상세',
        zipFilename: '신상품 상세.zip',
        fills: [{ nodeName: '띠', occludingLayerNames: ['할인가 배지'] }],
        manualMatches: [{ fileName: 'secret-launch.gif' }],
        errors: [{ message: '“띠”의 GIF 오류' }, { message: '“띠” 위의 레이어(가, 나)를 합성' }],
        failure: { message: 'cannot read 신상품 상세 / secret-launch.gif' },
      }),
    );
    for (const secret of ['신상품', '“띠”', '할인가', 'secret-launch', '가, 나']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('GIF 오류');
  });
});

describe('buildBugReport', () => {
  it('saves valid JSON with the note, failure message and stack', () => {
    const report = JSON.parse(
      buildBugReport({
        ...base,
        note: ' 위가 잘림 ',
        failure: { time: 't', message: 'boom', stack: 'Error: boom\n at render' },
      }),
    );
    expect(report).toMatchObject({ note: '위가 잘림', error: 'boom', cuts: [], blockedBy: [] });
    expect(report.failure.stack).toContain('at render');
  });

  it('explains height cuts and flags files whose size differs from the plan', () => {
    const plan = buildExportPlan({
      frameName: 'f',
      frameWidth: 860,
      frameHeight: 2500,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: 2000,
    });
    const files = [
      { filename: 'export-01.jpg', width: 860, height: 2000, bytes: 1 },
      { filename: 'export-02.jpg', width: 860, height: 499, bytes: 1 },
    ];
    const report = buildBugReport({ ...base, plan, lastExport: { plan, files } });
    expect(report).toContain(
      'export-01.jpg Y 0~2000 | user-max-height 2000 at limit | 레이어 기준 860×2000 / 실제 860×2000"',
    );
    expect(report).toContain('frame-end | 레이어 기준 860×500 / 실제 860×499 ⚠ 크기 다름');
  });

  it('explains why media layers were not split', () => {
    const report = buildBugReport({
      ...base,
      selection: selection({
        fills: [fill('1:1:0', 'PNG'), fill('3:3:0', 'VIDEO')],
        layers: [
          { id: '2:2', type: 'FRAME', depth: 1, left: 0, top: 0, right: 860, bottom: 480, fills: ['VIDEO'] },
        ],
      }),
    });
    expect(report).toContain('RECTANGLE 1:1:0 Y 100~200 | not-gif PNG');
    expect(report).toContain('RECTANGLE 3:3:0 Y 100~200 | video-no-source');
    expect(report).toContain('FRAME 2:2 Y 0~480 | video-unsupported');
    expect(report).not.toContain('비밀 프레임');
  });
});
