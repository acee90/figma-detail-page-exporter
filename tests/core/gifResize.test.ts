import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectGifBytes } from '../../src/core/gif';
import {
  computeResizedGifDimensions,
  decodeGif,
  padRgbaRows,
  resizeGifBytes,
  resizeGifBytesAsync,
} from '../../src/core/gifResize';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../fixtures/gifs');

function loadFixture(filename: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(fixturesDir, filename)));
}

describe('core/gifResize', () => {
  it('returns original bytes untouched when width already matches targetWidth', () => {
    const original = loadFixture('01-basic-opaque-860x480.gif');
    const result = resizeGifBytes(original, 860);
    expect(result).toBe(original);
  });

  it('downscales 1000x560 GIF to 860px width while preserving frames, delays, loopCount, and opacity', () => {
    const original = loadFixture('07-scaled-ratio-opaque-1000x560.gif');
    const expectedDims = computeResizedGifDimensions(1000, 560, 860);
    expect(expectedDims).toEqual({ width: 860, height: 482 });

    const resized = resizeGifBytes(original, 860);
    expect(resized).not.toBe(original);

    const inspected = inspectGifBytes(resized);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    expect(inspected.signature).toBe('GIF89a');
    expect(inspected.width).toBe(860);
    expect(inspected.height).toBe(482);
    expect(inspected.frameCount).toBe(2);
    expect(inspected.frames.map((f) => f.delayCs)).toEqual([40, 40]);
    expect(inspected.transparencyIssue).toBeNull();
  });

  it('upscales and preserves variable delays and loopCount=2', async () => {
    const original = loadFixture('02-variable-delay-loop2-860x480.gif');
    const progressCalls: Array<[number, number]> = [];
    const result = await resizeGifBytesAsync(original, 1000, {
      onProgress: (cur, total) => {
        progressCalls.push([cur, total]);
      },
    });

    expect(result.resized).toBe(true);
    expect(result.width).toBe(1000);
    expect(result.height).toBe(558);
    expect(progressCalls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);

    const inspected = inspectGifBytes(result.bytes);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.width).toBe(1000);
    expect(inspected.height).toBe(558);
    expect(inspected.frameCount).toBe(3);
    expect(inspected.loopCount).toBe(2);
    expect(inspected.frames.map((f) => f.delayCs)).toEqual([20, 80, 40]);
    expect(inspected.transparencyIssue).toBeNull();
  });

  it('composites delta-optimized GIF frames correctly before resizing', () => {
    const original = loadFixture('03-delta-optimized-opaque-860x480.gif');
    const origDecoded = decodeGif(original);
    expect(origDecoded.frames.length).toBe(3);

    const resized = resizeGifBytes(original, 430);
    const resizedDecoded = decodeGif(resized);
    expect(resizedDecoded.width).toBe(430);
    expect(resizedDecoded.height).toBe(240);
    expect(resizedDecoded.frames.length).toBe(3);

    // Every resized frame should be fully opaque (alpha = 255)
    for (const frame of resizedDecoded.frames) {
      expect(frame.rgba.length).toBe(430 * 240 * 4);
      expect(frame.rgba[3]).toBe(255);
      expect(frame.rgba[frame.rgba.length - 1]).toBe(255);
    }
  });

  it('composites transparent GIF onto background and foreground overlay into an opaque GIF', () => {
    const transparentGif = loadFixture('04-transparent-frame0-860x480.gif');
    const bgRgba = new Uint8ClampedArray(860 * 480 * 4);
    const ovRgba = new Uint8ClampedArray(860 * 480 * 4);

    // Solid blue background
    for (let i = 0; i < 860 * 480; i += 1) {
      const p = i * 4;
      bgRgba[p] = 0;
      bgRgba[p + 1] = 0;
      bgRgba[p + 2] = 255;
      bgRgba[p + 3] = 255;
    }

    // Semi-transparent red overlay at top-left pixel (0,0)
    ovRgba[0] = 255;
    ovRgba[1] = 0;
    ovRgba[2] = 0;
    ovRgba[3] = 255;

    const out = resizeGifBytes(transparentGif, 860, {
      backgroundRgba: bgRgba,
      overlayRgba: ovRgba,
      overlayWidth: 860,
      overlayHeight: 480,
    });

    const inspected = inspectGifBytes(out);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.width).toBe(860);
    expect(inspected.height).toBe(480);
    expect(inspected.transparencyIssue).toBeNull();

    const decoded = decodeGif(out);
    // Top-left pixel should be red from overlay
    expect(decoded.frames[0]?.rgba[0]).toBeGreaterThan(200);
    expect(decoded.frames[0]?.rgba[2]).toBeLessThan(50);
  });
});

describe('sourceCrop', () => {
  const original = loadFixture('01-basic-opaque-860x480.gif');

  it('keeps only the requested rows on every frame, with timing intact', async () => {
    const sourceCrop = { x: 0, y: 100, width: 860, height: 200 };
    const out = resizeGifBytes(original, 860, { sourceCrop, targetHeight: 200 });
    const asyncOut = await resizeGifBytesAsync(original, 860, { sourceCrop, targetHeight: 200 });
    expect(asyncOut.bytes).toEqual(out);

    const before = decodeGif(original);
    const after = decodeGif(out);
    expect([after.width, after.height, after.loopCount]).toEqual([860, 200, before.loopCount]);
    expect(after.frames.map((f) => f.delayCs)).toEqual(before.frames.map((f) => f.delayCs));
    after.frames.forEach((frame, i) => {
      const expected = before.frames[i]!.rgba.subarray(100 * 860 * 4, 300 * 860 * 4);
      let maxDiff = 0;
      for (let p = 0; p < expected.length; p += 1) {
        maxDiff = Math.max(maxDiff, Math.abs(expected[p]! - frame.rgba[p]!));
      }
      expect(maxDiff).toBeLessThanOrEqual(8);
    });
  });

  it('fills areas outside the GIF with the background', () => {
    const out = decodeGif(
      resizeGifBytes(original, 860, {
        sourceCrop: { x: 0, y: -10, width: 860, height: 50 },
        targetHeight: 50,
      }),
    );
    expect(Array.from(out.frames[0]!.rgba.subarray(0, 4))).toEqual([255, 255, 255, 255]);
  });
});

describe('padRgbaRows', () => {
  it('offsets rows and clamps rows that do not fit', () => {
    const src = new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(padRgbaRows(src, 1, 3, 1, 0))).toEqual([0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(padRgbaRows(src, 1, 2, 1, 255))).toEqual([255, 255, 255, 255, 1, 2, 3, 4]);
  });
});
