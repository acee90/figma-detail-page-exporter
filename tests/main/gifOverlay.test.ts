import { describe, expect, it } from 'vitest';
import { boxesVisiblyOverlap } from '../../src/main/analyzer';
import { hideKeepingLayout } from '../../src/main/renderer';

describe('boxesVisiblyOverlap', () => {
  const gif = { left: 0, top: 24484.86328125, right: 860, bottom: 24787.583282470703 };

  it('ignores the rounding overlap between stacked sections', () => {
    const next = { left: 0, top: 24787.58203125, right: 860, bottom: 26835.6 };
    expect(boxesVisiblyOverlap(gif, next)).toBe(false);
  });

  it('keeps layers that really cover the GIF', () => {
    expect(boxesVisiblyOverlap(gif, { left: 100, top: 24787, right: 300, bottom: 24900 })).toBe(true);
  });
});

describe('hideKeepingLayout', () => {
  it('hides with opacity so auto layout keeps the space, then restores it', () => {
    const node = { visible: true, opacity: 0.6, isMask: false } as unknown as FrameNode;
    const restore = hideKeepingLayout(node);
    expect(node).toMatchObject({ visible: true, opacity: 0 });
    restore();
    expect(node.opacity).toBe(0.6);
  });

  it('leaves masks alone', () => {
    const mask = { visible: true, opacity: 1, isMask: true } as unknown as RectangleNode;
    hideKeepingLayout(mask);
    expect(mask.opacity).toBe(1);
  });
});
