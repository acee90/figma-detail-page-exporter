import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeImagePlacement,
  decodeGif,
  drawRgbaFrame,
  resizeGifBytes,
  type ImageMatrix,
} from '../../src/core';

const base = {
  imageTransform: null,
  imageWidth: 1000,
  imageHeight: 1000,
  outputWidth: 800,
  outputHeight: 400,
};

/** 2×2 이미지: 빨강 초록 / 파랑 흰색 */
const quad = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
const draw = (w: number, h: number, m: ImageMatrix | null) => {
  const out = drawRgbaFrame(quad, 2, 2, w, h, m);
  return (x: number, y: number) => Array.from(out.slice((y * w + x) * 4, (y * w + x) * 4 + 4));
};

describe('computeImagePlacement', () => {
  it('centers and crops FILL', () => {
    expect(computeImagePlacement({ ...base, scaleMode: 'FILL' })).toEqual({
      matrix: [800, 0, 0, 800, 0, -200],
      coversOutput: true,
    });
  });

  it('letterboxes FIT', () => {
    expect(computeImagePlacement({ ...base, scaleMode: 'FIT' })).toEqual({
      matrix: [400, 0, 0, 400, 200, 0],
      coversOutput: false,
    });
  });

  it('ignores sub-pixel ratio rounding', () => {
    for (const scaleMode of ['FILL', 'FIT']) {
      expect(
        computeImagePlacement({
          ...base, scaleMode, imageHeight: 560, outputWidth: 860, outputHeight: 482,
        }),
      ).toEqual({ matrix: null, coversOutput: true });
    }
  });

  it('inverts the CROP transform (layer → image)', () => {
    // 이미지 오른쪽 아래 1/4만 보이게 자른 경우
    expect(
      computeImagePlacement({
        ...base, scaleMode: 'CROP', imageTransform: [[0.5, 0, 0.5], [0, 0.5, 0.5]],
      }),
    ).toEqual({ matrix: [1600, 0, 0, 800, -800, -400], coversOutput: true });
  });

  it('needs a background when the crop box extends past the image', () => {
    const p = computeImagePlacement({
      ...base, scaleMode: 'CROP', imageTransform: [[1, 0, 0], [0, 2, -0.5]],
    });
    expect(p).toEqual({ matrix: [800, 0, 0, 200, 0, 100], coversOutput: false });
  });

  it('handles flipped and rotated crops', () => {
    const flip = computeImagePlacement({
      ...base, scaleMode: 'CROP', outputWidth: 4, outputHeight: 4, imageTransform: [[-1, 0, 1], [0, 1, 0]],
    });
    expect(flip.coversOutput).toBe(true);
    expect(draw(4, 4, flip.matrix)(0, 0)).toEqual([0, 255, 0, 255]);

    // 레이어 (x, y) → 이미지 (y, 1 - x): 왼쪽 위에 이미지 왼쪽 아래가 온다
    const rot = computeImagePlacement({
      ...base, scaleMode: 'CROP', outputWidth: 4, outputHeight: 4, imageTransform: [[0, 1, 0], [-1, 0, 1]],
    });
    expect(rot.coversOutput).toBe(true);
    const at = draw(4, 4, rot.matrix);
    expect(at(0, 0)).toEqual([0, 0, 255, 255]);
    expect(at(3, 0)).toEqual([255, 0, 0, 255]);
  });
});

describe('resizeGifBytes with imageMatrix', () => {
  const gif = new Uint8Array(
    fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/gifs/01-basic-opaque-860x480.gif')),
  );

  it('crops to the layer size and keeps frames and delays', () => {
    const src = decodeGif(gif);
    const out = decodeGif(
      resizeGifBytes(gif, 860, { targetHeight: 240, imageMatrix: [860, 0, 0, 480, 0, -120] }),
    );
    expect([out.width, out.height]).toEqual([860, 240]);
    expect(out.frames.map((f) => f.delayCs)).toEqual(src.frames.map((f) => f.delayCs));
    const from = (120 * 860 + 430) * 4;
    const to = 430 * 4;
    for (let i = 0; i < 3; i += 1) {
      expect(Math.abs(out.frames[0]!.rgba[to + i]! - src.frames[0]!.rgba[from + i]!)).toBeLessThan(12);
    }
  });

  it('shows the background in letterbox areas', () => {
    const bg = new Uint8ClampedArray(860 * 600 * 4).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0));
    const out = decodeGif(
      resizeGifBytes(gif, 860, { targetHeight: 600, imageMatrix: [860, 0, 0, 480, 0, 60], backgroundRgba: bg }),
    );
    expect(Array.from(out.frames[0]!.rgba.slice(0, 3))).toEqual([255, 0, 0]);
  });

  it('keeps original bytes when nothing changes', () => {
    expect(resizeGifBytes(gif, 860, { targetHeight: 480, imageMatrix: null })).toBe(gif);
  });
});
