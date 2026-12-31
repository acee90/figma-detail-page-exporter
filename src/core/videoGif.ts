import { ByteWriter, compositeRgbaFrame, quantizeFrame, writeGifHeader, writeLzwEncoded } from './gifResize';

/** Figma의 GIF 내보내기 기본값과 같다. */
export const VIDEO_GIF_FPS = 15;
/** 이만큼 이하의 색 차이는 압축 잡음으로 보고 앞 프레임 픽셀을 그대로 둔다. */
const UNCHANGED_TOLERANCE = 4;
const TRANSPARENT_INDEX = 255;

export interface EncodeVideoGifOptions {
  width: number;
  height: number;
  /** 영상 길이(초) */
  duration: number;
  fps?: number;
  /** 주어진 시각(초)의 화면을 출력 크기로 그려 돌려준다. */
  getFrame: (timeSec: number) => Promise<Uint8ClampedArray>;
  backgroundRgba?: Uint8ClampedArray;
  overlayRgba?: Uint8ClampedArray;
  maxBytes?: number;
  onProgress?: (frameIndex: number, totalFrames: number) => void | Promise<void>;
}

interface PendingFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  skip: Uint8Array;
  delayCs: number;
}

function writeDeltaFrame(writer: ByteWriter, frame: PendingFrame): void {
  const { palette, indices } = quantizeFrame(
    frame.rgba,
    frame.width * frame.height,
    TRANSPARENT_INDEX,
    frame.skip,
  );
  writer.writeByte(0x21);
  writer.writeByte(0xf9);
  writer.writeByte(4);
  writer.writeByte(0x05); // disposal 1(유지) + 투명 색 사용
  writer.writeU16(Math.min(0xffff, frame.delayCs));
  writer.writeByte(TRANSPARENT_INDEX);
  writer.writeByte(0);

  writer.writeByte(0x2c);
  writer.writeU16(frame.left);
  writer.writeU16(frame.top);
  writer.writeU16(frame.width);
  writer.writeU16(frame.height);
  writer.writeByte(0x87);
  writer.writeBytes(palette);
  writeLzwEncoded(writer, indices, 8);
}

/** 화면에 남아 있는 그림(shown)과 달라진 부분만 담은 프레임. 달라진 곳이 없으면 null이다. */
function diffFrame(
  shown: Uint8ClampedArray | null,
  next: Uint8ClampedArray,
  width: number,
  height: number,
): Omit<PendingFrame, 'delayCs'> | null {
  if (!shown) {
    return { left: 0, top: 0, width, height, rgba: next, skip: new Uint8Array(width * height) };
  }
  const changed = new Uint8Array(width * height);
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0, i = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, i += 1) {
      const p = i * 4;
      if (
        Math.abs(next[p]! - shown[p]!) > UNCHANGED_TOLERANCE ||
        Math.abs(next[p + 1]! - shown[p + 1]!) > UNCHANGED_TOLERANCE ||
        Math.abs(next[p + 2]! - shown[p + 2]!) > UNCHANGED_TOLERANCE
      ) {
        changed[i] = 1;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        bottom = y;
      }
    }
  }
  if (bottom < 0) return null;

  const w = right - left + 1;
  const h = bottom - top + 1;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const skip = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const from = (top + y) * width + left;
    rgba.set(next.subarray(from * 4, (from + w) * 4), y * w * 4);
    for (let x = 0; x < w; x += 1) {
      skip[y * w + x] = changed[from + x] ? 0 : 1;
    }
  }
  return { left, top, width: w, height: h, rgba, skip };
}

/**
 * 영상 화면을 일정한 간격으로 받아 무한 반복 GIF로 만든다. 달라진 픽셀만 저장해 용량을 줄인다.
 */
export async function encodeVideoGif(options: EncodeVideoGifOptions): Promise<Uint8Array> {
  const { width, height, duration, maxBytes = Infinity } = options;
  const fps = options.fps ?? VIDEO_GIF_FPS;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('영상 길이를 읽을 수 없습니다.');
  }
  const total = Math.max(1, Math.round(duration * fps));
  const writer = new ByteWriter();
  writeGifHeader(writer, width, height, 0);

  let shown: Uint8ClampedArray | null = null;
  let pending: PendingFrame | null = null;
  for (let i = 0; i < total; i += 1) {
    await options.onProgress?.(i + 1, total);
    // 원본 프레임이 바뀌는 순간을 피해 구간 앞쪽을 읽는다.
    const raw = await options.getFrame(Math.min(duration, (i + 0.25) / fps));
    const frame = compositeRgbaFrame(raw, width, height, {
      backgroundRgba: options.backgroundRgba,
      overlayRgba: options.overlayRgba,
    });
    // GIF 지연 시간은 1/100초 단위라 누적 시각을 반올림해야 전체 길이가 밀리지 않는다.
    const delayCs = Math.round(((i + 1) * 100) / fps) - Math.round((i * 100) / fps);
    const diff = diffFrame(shown, frame, width, height);
    if (!diff) {
      pending!.delayCs += delayCs;
      continue;
    }
    if (pending) {
      writeDeltaFrame(writer, pending);
      if (writer.length > maxBytes) {
        throw new Error('GIF 용량이 너무 큽니다. 영상을 짧게 자르거나 배율을 낮추세요.');
      }
    }
    pending = { ...diff, delayCs };
    // 그대로 둔 픽셀은 예전 값을 기준으로 남겨야 작은 변화가 쌓일 때 놓치지 않는다.
    if (!shown) {
      shown = frame.slice();
    } else {
      for (let y = 0; y < diff.height; y += 1) {
        for (let x = 0; x < diff.width; x += 1) {
          const from = (y * diff.width + x) * 4;
          if (diff.skip[y * diff.width + x]) continue;
          const to = ((diff.top + y) * width + diff.left + x) * 4;
          shown[to] = diff.rgba[from]!;
          shown[to + 1] = diff.rgba[from + 1]!;
          shown[to + 2] = diff.rgba[from + 2]!;
        }
      }
    }
  }
  if (pending) writeDeltaFrame(writer, pending);
  writer.writeByte(0x3b);
  return writer.toUint8Array();
}
