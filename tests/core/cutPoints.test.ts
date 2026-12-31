import { describe, expect, it } from 'vitest';
import { findCutPoint, type CutGuides } from '../../src/core/cutPoints';
import { buildExportPlan } from '../../src/core/planner';

const guides = (
  edges: Array<[number, number]>,
  content: Array<[number, number]> = [],
): CutGuides => ({ sectionEdges: edges.map(([y, depth]) => ({ y, depth })), content });

describe('findCutPoint', () => {
  it('cuts at the lowest section edge within the limit', () => {
    const g = guides([[13063.3, 1], [15487.3, 1], [17777.3, 1]], [[15918.28, 16130.28]]);
    expect(findCutPoint(0, 16000, g)).toEqual({ y: 15487, kind: 'section' });
  });

  it('prefers an outer section over a lower inner row, and uses inner sections when needed', () => {
    expect(findCutPoint(0, 1000, guides([[700, 1], [900, 2]]))).toEqual({ y: 700, kind: 'section' });
    // 바깥 경계가 한도의 절반보다 앞이면 안쪽 섹션을 쓴다.
    expect(findCutPoint(0, 1000, guides([[200, 1], [900, 2]]))).toEqual({ y: 900, kind: 'section' });
  });

  it('skips section edges that a layer really crosses, but tolerates 1px overlap', () => {
    expect(findCutPoint(0, 1000, guides([[600, 1], [900, 1]], [[850, 950]])).y).toBe(600);
    expect(findCutPoint(0, 1000, guides([[900, 1]], [[899, 980], [700, 901]])).y).toBe(900);
  });

  it('falls back to a gap above the crossed layers', () => {
    // 1000에 걸린 레이어의 위쪽(880)에는 다른 레이어(700~890)가 걸리므로 700까지 올라간다.
    expect(findCutPoint(0, 1000, guides([], [[880.5, 1100], [700.2, 890]]))).toEqual({
      y: 700,
      kind: 'layer-gap',
    });
    expect(findCutPoint(0, 1000, guides([], [[100, 990]]))).toEqual({ y: 1000, kind: 'layer-gap' });
  });

  it('cuts at the limit when there is no usable place, and never makes a sliver', () => {
    expect(findCutPoint(0, 1000, undefined)).toEqual({ y: 1000, kind: 'limit' });
    expect(findCutPoint(0, 1000, guides([[5, 1]], [[20, 1010]]))).toEqual({ y: 1000, kind: 'limit' });
  });

  it('ignores layers taller than the limit', () => {
    expect(findCutPoint(0, 1000, guides([[800, 1]], [[0, 5000]]))).toEqual({ y: 800, kind: 'section' });
  });
});

describe('buildExportPlan with cut guides', () => {
  it('covers the whole frame and respects a user limit', () => {
    const plan = buildExportPlan({
      frameName: 'p',
      frameWidth: 860,
      frameHeight: 5000,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: 2000,
      cutGuides: guides([[0, 1], [1700, 1], [3500, 1], [5000, 1]]),
    });
    expect(plan.canExport).toBe(true);
    expect(plan.items.map((i) => [i.top, i.bottom, i.kind === 'jpeg' && i.cutKind])).toEqual([
      [0, 1700, 'section'],
      [1700, 3500, 'section'],
      [3500, 5000, null],
    ]);
  });
});
