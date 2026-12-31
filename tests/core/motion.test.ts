import { describe, expect, it } from 'vitest';
import {
  buildMotionIntervals,
  expandBoxByMotion,
  hasMotionKeyframes,
  type MotionLayer,
} from '../../src/core/motion';
import { buildExportPlan } from '../../src/core/planner';

const box = (top: number, bottom: number) => ({ left: 0, top, right: 860, bottom });
const binding = (
  base: unknown,
  values: unknown[],
  keyframeOperation: 'SET' | 'OFFSET' | 'SCALE' = 'SET',
) => ({
  baseValue: { value: base },
  tracks: [{ keyframeOperation, keyframes: values.map((value) => ({ value: { value } })) }],
});
const layer = (
  name: string,
  motion: [number, number],
  section: [number, number] | null = null,
): MotionLayer => ({
  nodeId: name,
  nodeName: name,
  motionBox: box(...motion),
  sectionBox: section ? box(...section) : null,
});

describe('hasMotionKeyframes', () => {
  it('finds property, paint and effect keyframes and ignores empty maps', () => {
    expect(hasMotionKeyframes({})).toBe(false);
    expect(hasMotionKeyframes(undefined)).toBe(false);
    expect(hasMotionKeyframes({ fills: {}, OPACITY: binding(1, []) })).toBe(false);
    expect(hasMotionKeyframes({ OPACITY: binding(1, [0, 1]) })).toBe(true);
    expect(hasMotionKeyframes({ fills: { 0: binding(null, [{ r: 1 }]) } })).toBe(true);
    expect(hasMotionKeyframes({ effects: { 0: { RADIUS: binding(0, [4]) } } })).toBe(true);
  });
});

describe('expandBoxByMotion', () => {
  it('covers vertical movement for SET and OFFSET tracks', () => {
    expect(expandBoxByMotion(box(100, 200), { TRANSLATION_Y: binding(0, [40, 0]) })).toEqual(
      box(100, 240),
    );
    expect(
      expandBoxByMotion(box(100, 200), { TRANSLATION_XY: binding({ x: 0, y: 0 }, [{ x: 9, y: -30 }], 'OFFSET') }),
    ).toEqual(box(70, 200));
  });

  it('reads translation keyframes as offsets even when the base value is the layer position', () => {
    // 실제 파일: baseValue는 부모 안의 위치(515), 키프레임은 제자리 기준 이동량(-52)이었다.
    expect(expandBoxByMotion(box(515, 589), { TRANSLATION_Y: binding(515, [-52]) })).toEqual(box(463, 589));
  });

  it('covers scaling and leaves the box alone for opacity', () => {
    expect(expandBoxByMotion(box(100, 200), { SCALE_Y: binding(1, [1, 1.5]) })).toEqual(box(75, 225));
    expect(expandBoxByMotion(box(100, 200), { OPACITY: binding(1, [0, 1]) })).toEqual(box(100, 200));
  });
});

describe('buildMotionIntervals', () => {
  it('uses whole sections and merges layers that share one', () => {
    const { intervals } = buildMotionIntervals(
      [layer('a', [150, 200], [100, 500]), layer('b', [300, 350], [100, 500]), layer('c', [700, 750])],
      1000,
      [],
    );
    expect(intervals.map((i) => [i.top, i.bottom, i.nodeNames])).toEqual([
      [100, 500, ['a', 'b']],
      [700, 750, ['c']],
    ]);
  });

  it('shrinks to the animated part next to an image GIF and skips real collisions', () => {
    const { intervals, skipped } = buildMotionIntervals(
      [layer('title', [110, 150], [100, 500]), layer('over', [250, 260], [100, 500])],
      1000,
      [{ top: 200, bottom: 400 }],
    );
    expect(intervals.map((i) => [i.top, i.bottom])).toEqual([[110, 150]]);
    expect(skipped.map((s) => s.nodeId)).toEqual(['over']);
  });

  it('clamps to the frame', () => {
    const { intervals } = buildMotionIntervals([layer('a', [-50, 40]), layer('b', [990, 1200])], 1000, []);
    expect(intervals.map((i) => [i.top, i.bottom])).toEqual([[0, 40], [990, 1000]]);
  });
});

describe('buildExportPlan with motion layers', () => {
  const input = {
    frameName: 'motion',
    frameWidth: 860,
    frameHeight: 5000,
    isRootAxisAligned: true,
    gifCandidates: [],
    maxStaticHeight: null,
    motionLayers: [layer('hero', [1100, 1200], [1000, 1600])],
  };

  it('cuts the animated section out as a GIF', () => {
    const plan = buildExportPlan({ ...input, scale: 2 });
    expect(plan.canExport).toBe(true);
    expect(plan.items.map((i) => [i.filename, i.top, i.bottom])).toEqual([
      ['export-01.jpg', 0, 1000],
      ['export-02.gif', 1000, 1600],
      ['export-03.jpg', 1600, 5000],
    ]);
    expect(plan.items[1]).toMatchObject({ sourceKind: 'motion', gifWidth: 1720, gifHeight: 1200 });
  });

  it('exports statically when splitting is off', () => {
    const plan = buildExportPlan({ ...input, splitGifs: false });
    expect(plan.items.map((i) => i.kind)).toEqual(['jpeg']);
  });

  it('warns when the slice exceeds the Figma GIF limit', () => {
    const plan = buildExportPlan({ ...input, scale: 4 });
    expect(plan.canExport).toBe(true);
    expect(plan.warnings.map((w) => w.code)).toContain('motion-exceeds-gif-limit');
  });
});
