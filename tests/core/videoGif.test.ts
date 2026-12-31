import { describe, expect, it } from 'vitest';
import { inspectGifBytes } from '../../src/core/gif';
import { decodeGif } from '../../src/core/gifResize';
import { encodeVideoGif } from '../../src/core/videoGif';

const W = 40;
const H = 20;

/** 파란 배경 위에서 흰 사각형이 움직이는 화면 */
function scene(boxX: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const inBox = x >= boxX && x < boxX + 6 && y >= 4 && y < 10;
      px.set(inBox ? [255, 255, 255, 255] : [0, 0, 200, 255], (y * W + x) * 4);
    }
  }
  return px;
}

describe('encodeVideoGif', () => {
  it('replays exactly what the video showed while storing only changed areas', async () => {
    const shots: Uint8ClampedArray[] = [];
    const bytes = await encodeVideoGif({
      width: W,
      height: H,
      duration: 1,
      fps: 5,
      getFrame: async (t) => {
        const shot = scene(Math.floor(t * 5) * 4);
        shots.push(shot);
        return shot;
      },
    });
    const info = inspectGifBytes(bytes);
    if (!info.ok) throw new Error(info.detail);
    expect([info.width, info.height, info.loopCount, info.frameCount]).toEqual([W, H, 0, 5]);
    expect(info.frames.reduce((sum, f) => sum + f.delayCs, 0)).toBe(100);
    expect(info.frames[1]).toMatchObject({ left: 0, top: 4, width: 10, height: 6 });
    decodeGif(bytes).frames.forEach((frame, i) => {
      expect(Buffer.from(frame.rgba).equals(Buffer.from(shots[i]!))).toBe(true);
    });
  });

  it('keeps the total length and merges frames that do not change', async () => {
    const bytes = await encodeVideoGif({
      width: W,
      height: H,
      duration: 2,
      getFrame: async (t) => scene(t < 1 ? 0 : 20),
    });
    const info = inspectGifBytes(bytes);
    if (!info.ok) throw new Error(info.detail);
    expect(info.frameCount).toBe(2);
    expect(info.frames.reduce((sum, f) => sum + f.delayCs, 0)).toBe(200);
  });

  it('draws the layers above the video on every frame', async () => {
    const overlay = new Uint8ClampedArray(W * H * 4);
    overlay.set([255, 0, 0, 255], 0);
    const bytes = await encodeVideoGif({
      width: W,
      height: H,
      duration: 0.4,
      fps: 5,
      overlayRgba: overlay,
      getFrame: async (t) => scene(t < 0.2 ? 0 : 10),
    });
    for (const frame of decodeGif(bytes).frames) {
      expect([...frame.rgba.slice(0, 4)]).toEqual([255, 0, 0, 255]);
    }
  });

  it('stops when the file outgrows the budget or progress throws', async () => {
    const base = { width: W, height: H, duration: 2, getFrame: async (t: number) => scene(Math.floor(t * 15)) };
    await expect(encodeVideoGif({ ...base, maxBytes: 100 })).rejects.toThrow('용량');
    await expect(
      encodeVideoGif({ ...base, onProgress: (i) => { if (i === 3) throw new Error('stop'); } }),
    ).rejects.toThrow('stop');
  });
});
