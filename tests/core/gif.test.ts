import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectGifBytes, isGifSignature } from '../../src/core/gif';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../fixtures/gifs');

function loadFixture(filename: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(fixturesDir, filename)));
}

function buildMinimalGif(options: {
  signature?: 'GIF87a' | 'GIF89a';
  width?: number;
  height?: number;
  extraBlocks?: number[];
  includeImage?: boolean;
  includeTrailer?: boolean;
}): Uint8Array {
  const sig = options.signature ?? 'GIF89a';
  const w = options.width ?? 2;
  const h = options.height ?? 2;
  const out: number[] = [];

  for (const ch of sig) {
    out.push(ch.charCodeAt(0));
  }
  // LSD: 2-color GCT (0x80)
  out.push(w & 0xff, (w >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff, 0x80, 0x00, 0x00);
  // GCT: 2 colors (6 bytes)
  out.push(255, 255, 255, 0, 0, 0);

  if (options.extraBlocks) {
    out.push(...options.extraBlocks);
  }

  if (options.includeImage !== false) {
    // 2x2 image at (0, 0)
    out.push(0x2c, 0, 0, 0, 0, w & 0xff, (w >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff, 0x00);
    // minCodeSize=2, dummy 2-byte LZW block, terminator
    out.push(0x02, 0x02, 0x44, 0x01, 0x00);
  }

  if (options.includeTrailer !== false) {
    out.push(0x3b);
  }

  return new Uint8Array(out);
}

describe('core/gif - fixtures', () => {
  it('01-basic-opaque-860x480.gif를 정상 불투명 GIF로 판별한다', () => {
    const result = inspectGifBytes(loadFixture('01-basic-opaque-860x480.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.signature).toBe('GIF89a');
    expect(result.width).toBe(860);
    expect(result.height).toBe(480);
    expect(result.frameCount).toBe(2);
    expect(result.loopCount).toBe(0);
    expect(result.frames.map((f) => f.delayCs)).toEqual([50, 50]);
    expect(result.transparencyIssue).toBeNull();
  });

  it('02-variable-delay-loop2-860x480.gif의 가변 지연과 반복 횟수를 읽는다', () => {
    const result = inspectGifBytes(loadFixture('02-variable-delay-loop2-860x480.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.frameCount).toBe(3);
    expect(result.loopCount).toBe(2);
    expect(result.frames.map((f) => f.delayCs)).toEqual([20, 80, 40]);
    expect(result.transparencyIssue).toBeNull();
  });

  it('03-delta-optimized-opaque-860x480.gif(프레임 2+ 투명 플래그)를 불투명으로 허용한다', () => {
    const result = inspectGifBytes(loadFixture('03-delta-optimized-opaque-860x480.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.frameCount).toBe(3);
    expect(result.frames[0]?.transparentColorFlag).toBe(false);
    expect(result.frames[1]?.transparentColorFlag).toBe(true);
    expect(result.frames[2]?.transparentColorFlag).toBe(true);
    expect(result.transparencyIssue).toBeNull();
  });

  it('04-transparent-frame0-860x480.gif를 first-frame-transparent-flag로 차단한다', () => {
    const result = inspectGifBytes(loadFixture('04-transparent-frame0-860x480.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.transparencyIssue).toBe('first-frame-transparent-flag');
  });

  it('05-transparent-partial-frame0-860x480.gif를 partial-first-frame으로 차단한다', () => {
    const result = inspectGifBytes(loadFixture('05-transparent-partial-frame0-860x480.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.transparencyIssue).toBe('partial-first-frame');
  });

  it('06-transparent-disposal2-860x480.gif를 disposal2-background-exposure로 차단한다', () => {
    const result = inspectGifBytes(loadFixture('06-transparent-disposal2-860x480.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.transparencyIssue).toBe('disposal2-background-exposure');
  });

  it('07-scaled-ratio-opaque-1000x560.gif의 치수와 불투명 상태를 읽는다', () => {
    const result = inspectGifBytes(loadFixture('07-scaled-ratio-opaque-1000x560.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.width).toBe(1000);
    expect(result.height).toBe(560);
    expect(result.frameCount).toBe(2);
    expect(result.frames.map((f) => f.delayCs)).toEqual([40, 40]);
    expect(result.transparencyIssue).toBeNull();
  });

  it('08-tall-banner-opaque-860x1080.gif의 4프레임과 치수를 읽는다', () => {
    const result = inspectGifBytes(loadFixture('08-tall-banner-opaque-860x1080.gif'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.width).toBe(860);
    expect(result.height).toBe(1080);
    expect(result.frameCount).toBe(4);
    expect(result.loopCount).toBe(0);
    expect(result.frames.map((f) => f.delayCs)).toEqual([30, 30, 30, 30]);
    expect(result.transparencyIssue).toBeNull();
  });
});

describe('core/gif - edge cases and errors', () => {
  it('PNG·JPEG 시그니처를 invalid-signature로 판별한다', () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpgHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    expect(isGifSignature(pngHeader)).toBeNull();
    expect(isGifSignature(jpgHeader)).toBeNull();
    expect(inspectGifBytes(pngHeader)).toMatchObject({ ok: false, error: 'invalid-signature' });
    expect(inspectGifBytes(jpgHeader)).toMatchObject({ ok: false, error: 'invalid-signature' });
  });

  it('잘린 GIF 바이트를 truncated로 판별한다', () => {
    const valid = loadFixture('01-basic-opaque-860x480.gif');
    const truncated = valid.slice(0, valid.length - 10);
    expect(inspectGifBytes(truncated)).toMatchObject({ ok: false, error: 'truncated' });
    expect(inspectGifBytes(valid.slice(0, 10))).toMatchObject({ ok: false, error: 'truncated' });
  });

  it('0 이하 치수를 invalid-dimensions로 판별한다', () => {
    const zeroDim = buildMinimalGif({ width: 0, height: 10 });
    expect(inspectGifBytes(zeroDim)).toMatchObject({ ok: false, error: 'invalid-dimensions' });
  });

  it('프레임이 없는 GIF를 no-frames로 판별한다', () => {
    const noFrames = buildMinimalGif({ includeImage: false });
    expect(inspectGifBytes(noFrames)).toMatchObject({ ok: false, error: 'no-frames' });
  });

  it('주석 확장(0xFE), 일반 텍스트 확장(0x01), GIF87a를 올바르게 건너뛰고 판별한다', () => {
    const commentBlock = [0x21, 0xfe, 5, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00];
    const plainTextBlock = [
      0x21, 0x01, 12,
      0, 0, 0, 0, 2, 0, 2, 0, 1, 1, 0, 1,
      2, 0x41, 0x42, 0x00,
    ];
    const gif = buildMinimalGif({
      signature: 'GIF87a',
      extraBlocks: [...commentBlock, ...plainTextBlock],
    });
    const result = inspectGifBytes(gif);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.signature).toBe('GIF87a');
    expect(result.frameCount).toBe(1);
    expect(result.transparencyIssue).toBeNull();
  });
});
