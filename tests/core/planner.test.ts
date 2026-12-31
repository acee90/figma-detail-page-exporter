import { describe, expect, it } from 'vitest';
import type { GifInspectionResult } from '../../src/core/gif';
import {
  buildExportPlan,
  computeGifSourceCrop,
  getVerifiedMaxJpegHeight,
  type GifPlacementInput,
} from '../../src/core/planner';

function okGif(width = 860, height = 480): GifInspectionResult {
  return {
    ok: true,
    signature: 'GIF89a',
    width,
    height,
    frameCount: 2,
    loopCount: 0,
    frames: [
      {
        index: 0,
        left: 0,
        top: 0,
        width,
        height,
        disposalMethod: 0,
        transparentColorFlag: false,
        transparentColorIndex: 0,
        delayCs: 10,
      },
      {
        index: 1,
        left: 0,
        top: 0,
        width,
        height,
        disposalMethod: 0,
        transparentColorFlag: true,
        transparentColorIndex: 0,
        delayCs: 10,
      },
    ],
    transparencyIssue: null,
  };
}

function makeCandidate(overrides: Partial<GifPlacementInput> = {}): GifPlacementInput {
  const gifWidth =
    overrides.gifInspection && overrides.gifInspection.ok ? overrides.gifInspection.width : 860;
  const gifHeight =
    overrides.gifInspection && overrides.gifInspection.ok ? overrides.gifInspection.height : 480;
  const localTop = overrides.localTop ?? 4000;
  const localBottom = overrides.localBottom ?? localTop + gifHeight;

  return {
    sourceKey: overrides.sourceKey ?? 'node-1:0',
    nodeId: overrides.nodeId ?? 'node-1',
    nodeName: overrides.nodeName ?? 'GIF_슬롯_01',
    nodeType: overrides.nodeType ?? 'RECTANGLE',
    fillIndex: overrides.fillIndex ?? 0,
    imageHash: overrides.imageHash ?? 'hash-1',
    sourceKind: overrides.sourceKind ?? 'auto',
    manualFileName: overrides.manualFileName ?? null,
    hasNonAxisAlignedTransform: overrides.hasNonAxisAlignedTransform ?? false,
    localLeft: overrides.localLeft ?? 0,
    localTop,
    localRight: overrides.localRight ?? gifWidth,
    localBottom,
    isSupportedNodeType: overrides.isSupportedNodeType ?? true,
    hasVisibleChildren: overrides.hasVisibleChildren ?? false,
    hasCornerRadius: overrides.hasCornerRadius ?? false,
    hasVisibleStroke: overrides.hasVisibleStroke ?? false,
    hasVisibleEffects: overrides.hasVisibleEffects ?? false,
    hasUnsupportedBlendOrOpacity: overrides.hasUnsupportedBlendOrOpacity ?? false,
    hasMaskIssue: overrides.hasMaskIssue ?? false,
    visibleBox:
      overrides.visibleBox === undefined
        ? {
            left: overrides.localLeft ?? 0,
            top: localTop,
            right: overrides.localRight ?? gifWidth,
            bottom: localBottom,
          }
        : overrides.visibleBox,
    cropTransform: overrides.cropTransform ?? null,
    clipMode: overrides.clipMode,
    hasMultipleImageFills: overrides.hasMultipleImageFills ?? false,
    hasVisibleFillAboveGif: overrides.hasVisibleFillAboveGif ?? false,
    scaleMode: overrides.scaleMode ?? 'FILL',
    hasImageRotationOrFilters: overrides.hasImageRotationOrFilters ?? false,
    hasUnsupportedImageStroke: overrides.hasUnsupportedImageStroke ?? false,
    occludingLayerNames: overrides.occludingLayerNames ?? [],
    gifInspection: overrides.gifInspection === undefined ? okGif(gifWidth, gifHeight) : overrides.gifInspection,
    readError: overrides.readError === undefined ? null : overrides.readError,
  };
}

describe('buildExportPlan', () => {
  it('plans a single JPEG when there are no GIFs', () => {
    const plan = buildExportPlan({
      frameName: '정적 상세: 테스트',
      frameWidth: 860,
      frameHeight: 5000,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
    expect(plan.zipFilename).toBe('정적 상세_ 테스트.zip');
    expect(plan.items).toEqual([
      {
        kind: 'jpeg',
        index: 1,
        filename: 'export-01.jpg',
        width: 860,
        height: 5000,
        top: 0,
        bottom: 5000,
        warnings: [],
        autoSplitByLimit: false,
      },
    ]);
  });

  it('plans baseline 860x12000 frame with one GIF at Y=4000', () => {
    const plan = buildExportPlan({
      frameName: '01_기준_상세페이지_860x12000',
      frameWidth: 860,
      frameHeight: 12000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ localTop: 4000, localBottom: 4480 })],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
    expect(plan.errors).toEqual([]);
    expect(plan.items.map((i) => ({ filename: i.filename, kind: i.kind, top: i.top, bottom: i.bottom }))).toEqual([
      { filename: 'export-01.jpg', kind: 'jpeg', top: 0, bottom: 4000 },
      { filename: 'export-02.gif', kind: 'gif', top: 4000, bottom: 4480 },
      { filename: 'export-03.jpg', kind: 'jpeg', top: 4480, bottom: 12000 },
    ]);
  });

  it('handles touching GIFs, top/bottom edge GIFs, and GIF-only frames without empty JPEGs', () => {
    const plan = buildExportPlan({
      frameName: 'GIF_Only',
      frameWidth: 860,
      frameHeight: 960,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({ sourceKey: 'g2', nodeId: 'g2', nodeName: 'G2', localTop: 480, localBottom: 960 }),
        makeCandidate({ sourceKey: 'g1', nodeId: 'g1', nodeName: 'G1', localTop: 0, localBottom: 480 }),
      ],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
    expect(plan.items.map((i) => ({ filename: i.filename, kind: i.kind, node: i.kind === 'gif' ? i.nodeName : '' }))).toEqual([
      { filename: 'export-01.gif', kind: 'gif', node: 'G1' },
      { filename: 'export-02.gif', kind: 'gif', node: 'G2' },
    ]);
  });

  it('blocks overlapping GIF Y intervals', () => {
    const plan = buildExportPlan({
      frameName: 'overlap',
      frameWidth: 860,
      frameHeight: 3000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({ sourceKey: 'g1', nodeId: 'g1', nodeName: 'G1', localTop: 100, localBottom: 580 }),
        makeCandidate({ sourceKey: 'g2', nodeId: 'g2', nodeName: 'G2', localTop: 500, localBottom: 980 }),
      ],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(false);
    expect(plan.errors.some((e) => e.code === 'gif-overlapping-y')).toBe(true);
  });

  it('allows full-width CROP and size differences with warnings, and blocks narrow width', () => {
    const scaledPlan = buildExportPlan({
      frameName: 'scaled',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({
          gifInspection: okGif(1000, 500),
          scaleMode: 'CROP',
          localLeft: 0,
          localRight: 860,
          localTop: 200.4,
          localBottom: 631.4,
        }),
      ],
      maxStaticHeight: null,
    });

    expect(scaledPlan.canExport).toBe(true);
    expect(scaledPlan.warnings.some((w) => w.code === 'gif-size-mismatch')).toBe(true);
    expect(scaledPlan.warnings.some((w) => w.code === 'gif-crop-mode')).toBe(true);
    expect(scaledPlan.warnings.some((w) => w.code === 'gif-fractional-vertical-rounded')).toBe(true);
    expect(scaledPlan.items[1]?.top).toBe(200);
    expect(scaledPlan.items[1]?.bottom).toBe(631);

    // Narrow placement is still blocked
    const narrowPlan = buildExportPlan({
      frameName: 'narrow',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({
          gifInspection: okGif(600, 480),
          localLeft: 130,
          localRight: 730,
          localTop: 200,
          localBottom: 680,
        }),
      ],
      maxStaticHeight: null,
    });
    expect(narrowPlan.canExport).toBe(false);
    expect(narrowPlan.errors.some((e) => e.code === 'gif-not-full-width')).toBe(true);
  });

  it('blocks TILE mode, childless/children FRAME rules, masks, and fill stacking; allows occluded GIF with overlay warning', () => {
    const plan = buildExportPlan({
      frameName: 'blockers',
      frameWidth: 860,
      frameHeight: 3000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({
          scaleMode: 'TILE',
          localTop: 100,
          localBottom: 580,
          hasMaskIssue: true,
          hasVisibleFillAboveGif: true,
          hasVisibleChildren: true,
          occludingLayerNames: ['오버레이_배지'],
        }),
      ],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(false);
    const errCodes = new Set(plan.errors.map((e) => e.code));
    expect(errCodes.has('gif-unsupported-scale-mode')).toBe(true);
    expect(errCodes.has('gif-mask')).toBe(true);
    expect(errCodes.has('gif-fill-above')).toBe(true);
    expect(errCodes.has('gif-unsupported-node-type')).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'gif-occluded-by-foreground')).toBe(true);
  });

  it('allows occluded GIF and marks hasOverlay=true for automatic compositing', () => {
    const plan = buildExportPlan({
      frameName: 'occluded-ok',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({
          localTop: 500,
          localBottom: 980,
          occludingLayerNames: ['print', 'Vector'],
        }),
      ],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'gif-occluded-by-foreground')).toBe(true);
    const gifItem = plan.items.find((i) => i.kind === 'gif');
    expect(gifItem && gifItem.kind === 'gif' ? gifItem.hasOverlay : false).toBe(true);
  });

  it('allows childless FRAME with cornerRadius=0 and [SOLID, IMAGE] fill order', () => {
    const plan = buildExportPlan({
      frameName: 'frame-gif-solid-below',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({
          nodeType: 'FRAME',
          isSupportedNodeType: true,
          hasVisibleChildren: false,
          hasCornerRadius: false,
          hasVisibleFillAboveGif: false,
          localTop: 500,
          localBottom: 980,
        }),
      ],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
  });

  it('allows transparent GIF with warning and blocks read failures with manual match hint', () => {
    const transparentGif = okGif(860, 480);
    if (transparentGif.ok) {
      transparentGif.transparencyIssue = 'disposal2-background-exposure';
    }

    const p1 = buildExportPlan({
      frameName: 'transparent',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ gifInspection: transparentGif, localTop: 500, localBottom: 980 })],
      maxStaticHeight: null,
    });
    expect(p1.canExport).toBe(true);
    expect(p1.warnings.some((w) => w.code === 'gif-transparent')).toBe(true);
    const gifItem = p1.items.find((i) => i.kind === 'gif');
    expect(gifItem && gifItem.kind === 'gif' ? gifItem.hasTransparency : false).toBe(true);

    const p2 = buildExportPlan({
      frameName: 'read-fail',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ gifInspection: null, readError: 'timeout' })],
      maxStaticHeight: null,
    });
    expect(p2.canExport).toBe(false);
    expect(p2.errors[0]?.canManualMatch).toBe(true);
  });

  it('splits long static spans at effectiveLimit and switches to 3-digit numbering at 100+ files', () => {
    const verified = getVerifiedMaxJpegHeight(860);
    expect(verified).toBe(16000);

    // 1) Auto-split when user maxStaticHeight is null and static span > 16,000
    const autoSplitPlan = buildExportPlan({
      frameName: 'long-auto',
      frameWidth: 860,
      frameHeight: 35000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ localTop: 20000, localBottom: 20480 })],
      maxStaticHeight: null,
    });
    expect(autoSplitPlan.canExport).toBe(true);
    expect(autoSplitPlan.autoSplitOccurred).toBe(true);
    expect(autoSplitPlan.items.map((i) => ({ f: i.filename, k: i.kind, h: i.height }))).toEqual([
      { f: 'export-01.jpg', k: 'jpeg', h: 16000 },
      { f: 'export-02.jpg', k: 'jpeg', h: 4000 },
      { f: 'export-03.gif', k: 'gif', h: 480 },
      { f: 'export-04.jpg', k: 'jpeg', h: 14520 },
    ]);

    // 2) User maxStaticHeight larger than verified limit is capped with warning
    const cappedPlan = buildExportPlan({
      frameName: 'capped',
      frameWidth: 860,
      frameHeight: 20000,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: 25000,
    });
    expect(cappedPlan.canExport).toBe(true);
    expect(cappedPlan.effectiveMaxJpegHeight).toBe(16000);
    expect(cappedPlan.warnings.some((w) => w.code === 'max-static-height-capped')).toBe(true);

    // 3) 99 -> 100 files digit padding transition
    const plan99 = buildExportPlan({
      frameName: 'n99',
      frameWidth: 860,
      frameHeight: 9900,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: 100,
    });
    expect(plan99.items.length).toBe(99);
    expect(plan99.items[0]?.filename).toBe('export-01.jpg');
    expect(plan99.items[98]?.filename).toBe('export-99.jpg');

    const plan100 = buildExportPlan({
      frameName: '///...',
      frameWidth: 860,
      frameHeight: 10000,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: 100,
    });
    expect(plan100.zipFilename).toBe('___.zip');
    expect(plan100.items.length).toBe(100);
    expect(plan100.items[0]?.filename).toBe('export-001.jpg');
    expect(plan100.items[99]?.filename).toBe('export-100.jpg');
  });

  it('supports scale, PNG staticFormat, and disabling GIF splitting', () => {
    const plan2xPng = buildExportPlan({
      frameName: 'DB_01',
      frameWidth: 860,
      frameHeight: 3000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ localTop: 1000, localBottom: 1480 })],
      maxStaticHeight: null,
      scale: 2,
      staticFormat: 'PNG',
      splitGifs: true,
    });

    expect(plan2xPng.canExport).toBe(true);
    expect(plan2xPng.outputWidth).toBe(1720);
    expect(plan2xPng.staticFormat).toBe('PNG');
    expect(plan2xPng.items.map((i) => i.filename)).toEqual([
      'export-01.png',
      'export-02.gif',
      'export-03.png',
    ]);
    // 860px GIF into 1720px output triggers resize notice
    expect(plan2xPng.warnings.some((w) => w.code === 'gif-size-mismatch')).toBe(true);

    const noSplitPlan = buildExportPlan({
      frameName: 'DB_01',
      frameWidth: 860,
      frameHeight: 3000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ localTop: 1000, localBottom: 1480 })],
      maxStaticHeight: null,
      scale: 1,
      staticFormat: 'JPG',
      splitGifs: false,
    });

    expect(noSplitPlan.canExport).toBe(true);
    expect(noSplitPlan.items.map((i) => i.filename)).toEqual(['export-01.jpg']);
  });

  it('rounds fractional root frame dimensions with a warning instead of blocking', () => {
    const plan = buildExportPlan({
      frameName: 'fractional-root',
      frameWidth: 860,
      frameHeight: 88588.234375,
      isRootAxisAligned: true,
      gifCandidates: [],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
    expect(plan.frameHeight).toBe(88588);
    expect(plan.warnings.some((w) => w.code === 'root-fractional-dimensions-rounded')).toBe(true);
  });

  it('allows sub-pixel horizontal offsets within 0.5px of full width', () => {
    const plan = buildExportPlan({
      frameName: 'subpixel-x',
      frameWidth: 860,
      frameHeight: 2000,
      isRootAxisAligned: true,
      gifCandidates: [
        makeCandidate({
          localLeft: -0.02,
          localRight: 860.03,
          localTop: 500,
          localBottom: 980,
        }),
      ],
      maxStaticHeight: null,
    });

    expect(plan.canExport).toBe(true);
  });
});

describe('GIFs clipped by ancestors', () => {
  const planWith = (overrides: Partial<GifPlacementInput>) =>
    buildExportPlan({
      frameName: 'clip',
      frameWidth: 860,
      frameHeight: 12000,
      isRootAxisAligned: true,
      gifCandidates: [makeCandidate({ localTop: 4000, localBottom: 4480, ...overrides })],
      maxStaticHeight: null,
    });
  const box = (top: number, bottom: number, left = 0, right = 860) => ({ left, top, right, bottom });

  it('ignores sub-pixel clipping without cropping', () => {
    const plan = planWith({ visibleBox: box(4000, 4479.5) });
    expect(plan.canExport).toBe(true);
    expect(plan.items[1]).toMatchObject({ kind: 'gif', top: 4000, bottom: 4480, sourceCrop: null });
    expect(plan.clippedGifs).toEqual([]);
  });

  it('exports only the visible part of a vertically clipped GIF', () => {
    const plan = planWith({ visibleBox: box(4030, 4400) });
    expect(plan.canExport).toBe(true);
    expect(plan.items.map((i) => [i.kind, i.top, i.bottom])).toEqual([
      ['jpeg', 0, 4030],
      ['gif', 4030, 4400],
      ['jpeg', 4400, 12000],
    ]);
    expect(plan.items[1]).toMatchObject({
      sourceCrop: { x: 0, y: 30, width: 860, height: 370 },
      hasTransparency: false,
    });
    expect(plan.warnings.map((w) => w.code)).toContain('gif-clipped-vertically');
  });

  it('exports the whole GIF when chosen, without moving surrounding slices', () => {
    const plan = planWith({ visibleBox: box(4030, 4400), clipMode: 'full' });
    expect(plan.canExport).toBe(true);
    expect(plan.items[1]).toMatchObject({
      top: 4030,
      bottom: 4400,
      sourceCrop: { x: 0, y: 0, width: 860, height: 480 },
      gifFrameHeight: 480,
      sliceOffsetY: 30,
    });
    expect(plan.clippedGifs).toMatchObject([
      { mode: 'full', clippedTop: 30, clippedBottom: 80, visibleHeight: 370, fullHeight: 480 },
    ]);
  });

  it('still blocks horizontal clipping', () => {
    const plan = planWith({ visibleBox: box(4000, 4480, 20, 860) });
    expect(plan.errors.map((e) => e.code)).toEqual(['gif-clipped-by-ancestor']);
  });

  it('treats a fully hidden GIF as static content', () => {
    const plan = planWith({ visibleBox: null });
    expect(plan.canExport).toBe(true);
    expect(plan.items.map((i) => i.kind)).toEqual(['jpeg']);
  });

  it('maps FILL, FIT and CROP fills back to GIF pixels', () => {
    const visible = box(0, 100, 0, 200);
    // FILL: 200x200 GIF in a 200x120 layer is centre-cropped by 40 px at each end.
    expect(computeGifSourceCrop(box(0, 120, 0, 200), visible, 200, 200, 'FILL', null)).toEqual({
      x: 0, y: 40, width: 200, height: 100,
    });
    // FIT: a 200x100 GIF in a 200x200 layer is letterboxed by 50 px.
    expect(computeGifSourceCrop(box(0, 200, 0, 200), visible, 200, 100, 'FIT', null)).toEqual({
      x: 0, y: -50, width: 200, height: 100,
    });
    expect(
      computeGifSourceCrop(box(0, 200, 0, 200), visible, 400, 400, 'CROP', {
        scaleX: 0.5, scaleY: 0.5, offsetX: 0.25, offsetY: 0.1,
      }),
    ).toEqual({ x: 100, y: 40, width: 200, height: 100 });
  });

  it('blocks a clipped CROP fill whose transform is unsupported', () => {
    const plan = planWith({ visibleBox: box(4000, 4400), scaleMode: 'CROP' });
    expect(plan.errors.map((e) => e.code)).toEqual(['gif-clipped-by-ancestor']);
  });
});
