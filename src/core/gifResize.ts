import { inspectGifBytes } from './gif';
import type { ImageMatrix } from './imagePlacement';

export interface DecodedGifFrame {
  rgba: Uint8ClampedArray;
  delayCs: number;
}

export interface DecodedGif {
  width: number;
  height: number;
  loopCount: number | null;
  frames: DecodedGifFrame[];
}

export type FrameResizerFn = (
  srcRgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  matrix?: ImageMatrix | null,
) => Uint8ClampedArray;

export interface ResizeGifOptions {
  targetHeight?: number;
  /** 이미지를 출력 영역의 어디에 그릴지. 없으면 전체를 채운다. */
  imageMatrix?: ImageMatrix | null;
  resizeFrame?: FrameResizerFn;
  forceReencode?: boolean;
  backgroundRgba?: Uint8ClampedArray;
  overlayRgba?: Uint8ClampedArray;
  overlayWidth?: number;
  overlayHeight?: number;
  onProgress?: (frameIndex: number, totalFrames: number) => void | Promise<void>;
}

function u8(bytes: Uint8Array, offset: number): number {
  return bytes[offset] ?? 0;
}

function u16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function asciiEquals(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (offset + expected.length > bytes.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (u8(bytes, offset + i) !== expected.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function skipSubBlocks(bytes: Uint8Array, startOffset: number): number {
  let offset = startOffset;
  while (offset < bytes.length) {
    const blockSize = u8(bytes, offset);
    offset += 1;
    if (blockSize === 0) {
      return offset;
    }
    offset += blockSize;
  }
  return bytes.length;
}

function decodeLzw(
  bytes: Uint8Array,
  startOffset: number,
  expectedPixels: number,
): { indices: Uint8Array; nextOffset: number } {
  const minCodeSize = u8(bytes, startOffset);
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  // Gather all sub-block data bytes first for fast bit reading
  let scanOffset = startOffset + 1;
  let totalDataBytes = 0;
  while (scanOffset < bytes.length) {
    const size = u8(bytes, scanOffset);
    scanOffset += 1;
    if (size === 0) {
      break;
    }
    totalDataBytes += size;
    scanOffset += size;
  }
  const nextOffset = scanOffset;

  const data = new Uint8Array(totalDataBytes);
  let writePos = 0;
  let readOffset = startOffset + 1;
  while (readOffset < nextOffset - 1) {
    const size = u8(bytes, readOffset);
    readOffset += 1;
    if (size === 0) {
      break;
    }
    const end = Math.min(readOffset + size, bytes.length);
    data.set(bytes.subarray(readOffset, end), writePos);
    writePos += end - readOffset;
    readOffset = end;
  }

  const out = new Uint8Array(expectedPixels);
  let outPos = 0;

  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const pixelStack = new Uint8Array(4097);

  let codeSize = minCodeSize + 1;
  let codeMask = (1 << codeSize) - 1;
  let nextCode = eoiCode + 1;

  const reset = (): void => {
    codeSize = minCodeSize + 1;
    codeMask = (1 << codeSize) - 1;
    nextCode = eoiCode + 1;
  };

  for (let i = 0; i < clearCode; i += 1) {
    prefix[i] = -1;
    suffix[i] = i;
  }

  let bitBuf = 0;
  let bitCount = 0;
  let bytePos = 0;

  const readCode = (): number => {
    while (bitCount < codeSize) {
      if (bytePos >= data.length) {
        return eoiCode;
      }
      bitBuf |= (data[bytePos] ?? 0) << bitCount;
      bytePos += 1;
      bitCount += 8;
    }
    const code = bitBuf & codeMask;
    bitBuf >>>= codeSize;
    bitCount -= codeSize;
    return code;
  };

  let prevCode = -1;
  let firstChar = 0;

  while (outPos < expectedPixels) {
    const code = readCode();
    if (code === eoiCode) {
      break;
    }
    if (code === clearCode) {
      reset();
      prevCode = -1;
      continue;
    }

    if (prevCode === -1) {
      if (code < clearCode) {
        out[outPos] = code;
        outPos += 1;
        prevCode = code;
        firstChar = code;
      }
      continue;
    }

    let inCode = code;
    let stackTop = 0;

    if (code >= nextCode) {
      pixelStack[stackTop] = firstChar;
      stackTop += 1;
      inCode = prevCode;
    }

    while (inCode >= clearCode && stackTop < 4096) {
      pixelStack[stackTop] = suffix[inCode] ?? 0;
      stackTop += 1;
      inCode = prefix[inCode] ?? 0;
    }

    firstChar = suffix[inCode] ?? 0;
    pixelStack[stackTop] = firstChar;
    stackTop += 1;

    if (nextCode < 4096) {
      prefix[nextCode] = prevCode;
      suffix[nextCode] = firstChar;
      nextCode += 1;
      if (nextCode === 1 << codeSize && codeSize < 12) {
        codeSize += 1;
        codeMask = (1 << codeSize) - 1;
      }
    }

    prevCode = code;

    while (stackTop > 0 && outPos < expectedPixels) {
      stackTop -= 1;
      out[outPos] = pixelStack[stackTop] ?? 0;
      outPos += 1;
    }
  }

  return { indices: out, nextOffset };
}

function deinterlace(indices: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  const starts = [0, 4, 2, 1];
  const steps = [8, 8, 4, 2];
  let srcRow = 0;

  for (let pass = 0; pass < 4; pass += 1) {
    const start = starts[pass] ?? 0;
    const step = steps[pass] ?? 1;
    for (let y = start; y < height; y += step) {
      const srcOffset = srcRow * width;
      const dstOffset = y * width;
      out.set(indices.subarray(srcOffset, srcOffset + width), dstOffset);
      srcRow += 1;
    }
  }
  return out;
}

/**
 * Decodes an animated GIF into full-canvas RGBA composited frames.
 */
export function decodeGif(bytes: Uint8Array): DecodedGif {
  const info = inspectGifBytes(bytes);
  if (!info.ok) {
    throw new Error(`GIF 디코딩 실패: ${info.detail}`);
  }

  const width = u16(bytes, 6);
  const height = u16(bytes, 8);
  const lsdPacked = u8(bytes, 10);
  const bgColorIndex = u8(bytes, 11);
  const hasGct = (lsdPacked & 0x80) !== 0;
  const gctColors = hasGct ? 1 << ((lsdPacked & 0x07) + 1) : 0;
  const gctOffset = 13;
  const gct = hasGct ? bytes.subarray(gctOffset, gctOffset + gctColors * 3) : null;

  let offset = gctOffset + gctColors * 3;
  let loopCount: number | null = null;

  let pendingDisposal = 0;
  let pendingTransparentFlag = false;
  let pendingTransparentIndex = 0;
  let pendingDelayCs = 10;

  const canvas = new Uint8ClampedArray(width * height * 4);

  const frames: DecodedGifFrame[] = [];

  while (offset < bytes.length) {
    const introducer = u8(bytes, offset);
    offset += 1;

    if (introducer === 0x3b) {
      break;
    }

    if (introducer === 0x21) {
      const label = u8(bytes, offset);
      offset += 1;

      if (label === 0xf9) {
        const gcePacked = u8(bytes, offset + 1);
        pendingDisposal = (gcePacked >> 2) & 0x07;
        pendingTransparentFlag = (gcePacked & 0x01) !== 0;
        pendingDelayCs = u16(bytes, offset + 2);
        pendingTransparentIndex = u8(bytes, offset + 4);
        offset += 6;
        continue;
      }

      if (label === 0xff) {
        const appBlockSize = u8(bytes, offset);
        offset += 1;
        const isNetscape =
          appBlockSize === 11 &&
          (asciiEquals(bytes, offset, 'NETSCAPE2.0') ||
            asciiEquals(bytes, offset, 'ANIMEXTS1.0'));
        offset += appBlockSize;
        if (isNetscape && offset < bytes.length) {
          const firstSubSize = u8(bytes, offset);
          if (firstSubSize >= 3 && u8(bytes, offset + 1) === 0x01) {
            loopCount = u16(bytes, offset + 2);
          }
        }
        offset = skipSubBlocks(bytes, offset);
        continue;
      }

      if (label === 0xfe) {
        offset = skipSubBlocks(bytes, offset);
        continue;
      }

      const extHeaderSize = u8(bytes, offset);
      offset += 1 + extHeaderSize;
      offset = skipSubBlocks(bytes, offset);
      continue;
    }

    if (introducer === 0x2c) {
      const left = u16(bytes, offset);
      const top = u16(bytes, offset + 2);
      const frameW = u16(bytes, offset + 4);
      const frameH = u16(bytes, offset + 6);
      const imgPacked = u8(bytes, offset + 8);
      offset += 9;

      const hasLct = (imgPacked & 0x80) !== 0;
      const interlaced = (imgPacked & 0x40) !== 0;
      const lctColors = hasLct ? 1 << ((imgPacked & 0x07) + 1) : 0;
      const palette = hasLct ? bytes.subarray(offset, offset + lctColors * 3) : gct;
      if (hasLct) {
        offset += lctColors * 3;
      }

      const decoded = decodeLzw(bytes, offset, frameW * frameH);
      offset = decoded.nextOffset;
      const indices = interlaced
        ? deinterlace(decoded.indices, frameW, frameH)
        : decoded.indices;

      const previousCanvas = pendingDisposal === 3 ? new Uint8ClampedArray(canvas) : null;

      if (palette) {
        const maxPaletteIdx = Math.floor(palette.length / 3) - 1;
        for (let fy = 0; fy < frameH; fy += 1) {
          const cy = top + fy;
          if (cy >= height) continue;
          const rowSrc = fy * frameW;
          const rowDst = cy * width;
          for (let fx = 0; fx < frameW; fx += 1) {
            const idx = indices[rowSrc + fx] ?? 0;
            if (pendingTransparentFlag && idx === pendingTransparentIndex) {
              continue;
            }
            const cx = left + fx;
            if (cx >= width) continue;
            const palIdx = idx <= maxPaletteIdx ? idx : 0;
            const dst = (rowDst + cx) * 4;
            canvas[dst] = palette[palIdx * 3] ?? 0;
            canvas[dst + 1] = palette[palIdx * 3 + 1] ?? 0;
            canvas[dst + 2] = palette[palIdx * 3 + 2] ?? 0;
            canvas[dst + 3] = 255;
          }
        }
      }

      frames.push({
        rgba: new Uint8ClampedArray(canvas),
        delayCs: pendingDelayCs,
      });

      if (pendingDisposal === 2) {
        for (let fy = 0; fy < frameH; fy += 1) {
          const cy = top + fy;
          if (cy >= height) continue;
          const rowDst = cy * width;
          for (let fx = 0; fx < frameW; fx += 1) {
            const cx = left + fx;
            if (cx >= width) continue;
            const dst = (rowDst + cx) * 4;
            canvas[dst] = 0;
            canvas[dst + 1] = 0;
            canvas[dst + 2] = 0;
            canvas[dst + 3] = 0;
          }
        }
      } else if (pendingDisposal === 3 && previousCanvas) {
        canvas.set(previousCanvas);
      }

      pendingDisposal = 0;
      pendingTransparentFlag = false;
      pendingTransparentIndex = 0;
      pendingDelayCs = 10;
    }
  }

  return { width, height, loopCount, frames };
}

/**
 * Pure-JS bilinear / box-average RGBA frame resizer (used in Node/tests or fallback).
 */
export function resizeRgbaBilinear(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8ClampedArray(src);
  }

  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  // Box-average when downscaling significantly, bilinear otherwise
  if (scaleX > 1.5 || scaleY > 1.5) {
    for (let dy = 0; dy < dstH; dy += 1) {
      const sy0 = Math.floor(dy * scaleY);
      const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((dy + 1) * scaleY)));
      for (let dx = 0; dx < dstW; dx += 1) {
        const sx0 = Math.floor(dx * scaleX);
        const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((dx + 1) * scaleX)));
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let count = 0;
        for (let sy = sy0; sy < sy1; sy += 1) {
          const rowOffset = sy * srcW;
          for (let sx = sx0; sx < sx1; sx += 1) {
            const p = (rowOffset + sx) * 4;
            const alpha = src[p + 3] ?? 0;
            r += (src[p] ?? 0) * alpha;
            g += (src[p + 1] ?? 0) * alpha;
            b += (src[p + 2] ?? 0) * alpha;
            a += alpha;
            count += 1;
          }
        }
        const dp = (dy * dstW + dx) * 4;
        if (a > 0) {
          dst[dp] = Math.round(r / a);
          dst[dp + 1] = Math.round(g / a);
          dst[dp + 2] = Math.round(b / a);
          dst[dp + 3] = Math.round(a / count);
        } else {
          dst[dp] = 0;
          dst[dp + 1] = 0;
          dst[dp + 2] = 0;
          dst[dp + 3] = 0;
        }
      }
    }
    return dst;
  }

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy = Math.max(0, Math.min(srcH - 1, (dy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx = Math.max(0, Math.min(srcW - 1, (dx + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const p00 = (row0 + x0) * 4;
      const p10 = (row0 + x1) * 4;
      const p01 = (row1 + x0) * 4;
      const p11 = (row1 + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const dp = (dy * dstW + dx) * 4;
      dst[dp] = Math.round(
        (src[p00] ?? 0) * w00 +
          (src[p10] ?? 0) * w10 +
          (src[p01] ?? 0) * w01 +
          (src[p11] ?? 0) * w11,
      );
      dst[dp + 1] = Math.round(
        (src[p00 + 1] ?? 0) * w00 +
          (src[p10 + 1] ?? 0) * w10 +
          (src[p01 + 1] ?? 0) * w01 +
          (src[p11 + 1] ?? 0) * w11,
      );
      dst[dp + 2] = Math.round(
        (src[p00 + 2] ?? 0) * w00 +
          (src[p10 + 2] ?? 0) * w10 +
          (src[p01 + 2] ?? 0) * w01 +
          (src[p11 + 2] ?? 0) * w11,
      );
      dst[dp + 3] = Math.round(
        (src[p00 + 3] ?? 0) * w00 +
          (src[p10 + 3] ?? 0) * w10 +
          (src[p01 + 3] ?? 0) * w01 +
          (src[p11 + 3] ?? 0) * w11,
      );
    }
  }

  return dst;
}

interface ColorBucket {
  r: number;
  g: number;
  b: number;
  count: number;
  key: number;
}

interface ColorBox {
  items: ColorBucket[];
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  totalCount: number;
}

function makeColorBox(items: ColorBucket[]): ColorBox {
  let rMin = 255;
  let rMax = 0;
  let gMin = 255;
  let gMax = 0;
  let bMin = 255;
  let bMax = 0;
  let totalCount = 0;

  for (const item of items) {
    if (item.r < rMin) rMin = item.r;
    if (item.r > rMax) rMax = item.r;
    if (item.g < gMin) gMin = item.g;
    if (item.g > gMax) gMax = item.g;
    if (item.b < bMin) bMin = item.b;
    if (item.b > bMax) bMax = item.b;
    totalCount += item.count;
  }

  return { items, rMin, rMax, gMin, gMax, bMin, bMax, totalCount };
}

/**
 * Quantizes an RGBA frame into up to 256 RGB colors using median-cut on a 5-5-5 histogram
 * and returns the 256-entry palette (768 bytes) + pixel index array.
 */
export function quantizeFrame(
  rgba: Uint8ClampedArray,
  pixelCount: number,
  maxColors = 256,
  /** 1인 픽셀은 색을 세지 않고 maxColors 번호(투명)로 남긴다. */
  skip?: Uint8Array,
): { palette: Uint8Array; indices: Uint8Array } {
  const hist = new Uint32Array(32768);
  const sumR = new Uint32Array(32768);
  const sumG = new Uint32Array(32768);
  const sumB = new Uint32Array(32768);

  for (let i = 0; i < pixelCount; i += 1) {
    if (skip?.[i]) continue;
    const p = i * 4;
    const r = rgba[p] ?? 0;
    const g = rgba[p + 1] ?? 0;
    const b = rgba[p + 2] ?? 0;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    hist[key] = (hist[key] ?? 0) + 1;
    sumR[key] = (sumR[key] ?? 0) + r;
    sumG[key] = (sumG[key] ?? 0) + g;
    sumB[key] = (sumB[key] ?? 0) + b;
  }

  const buckets: ColorBucket[] = [];
  for (let key = 0; key < 32768; key += 1) {
    const count = hist[key] ?? 0;
    if (count > 0) {
      buckets.push({
        r: Math.round((sumR[key] ?? 0) / count),
        g: Math.round((sumG[key] ?? 0) / count),
        b: Math.round((sumB[key] ?? 0) / count),
        count,
        key,
      });
    }
  }

  const palette = new Uint8Array(256 * 3);
  const lut = new Uint8Array(32768);

  if (buckets.length <= maxColors) {
    for (let i = 0; i < buckets.length; i += 1) {
      const bucket = buckets[i]!;
      palette[i * 3] = bucket.r;
      palette[i * 3 + 1] = bucket.g;
      palette[i * 3 + 2] = bucket.b;
      lut[bucket.key] = i;
    }
  } else {
    const boxes: ColorBox[] = [makeColorBox(buckets)];

    while (boxes.length < maxColors) {
      let bestIdx = -1;
      let bestScore = -1;

      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i]!;
        if (box.items.length < 2) continue;
        const range = Math.max(box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin);
        const score = range * Math.sqrt(box.totalCount);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }

      if (bestIdx === -1) {
        break;
      }

      const box = boxes[bestIdx]!;
      const rRange = box.rMax - box.rMin;
      const gRange = box.gMax - box.gMin;
      const bRange = box.bMax - box.bMin;

      if (rRange >= gRange && rRange >= bRange) {
        box.items.sort((a, b) => a.r - b.r);
      } else if (gRange >= rRange && gRange >= bRange) {
        box.items.sort((a, b) => a.g - b.g);
      } else {
        box.items.sort((a, b) => a.b - b.b);
      }

      const half = box.totalCount / 2;
      let acc = 0;
      let splitAt = 1;
      for (let i = 0; i < box.items.length - 1; i += 1) {
        acc += box.items[i]!.count;
        if (acc >= half) {
          splitAt = Math.max(1, i + 1);
          break;
        }
      }

      const left = box.items.slice(0, splitAt);
      const right = box.items.slice(splitAt);
      boxes.splice(bestIdx, 1, makeColorBox(left), makeColorBox(right));
    }

    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i]!;
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      for (const item of box.items) {
        rAcc += item.r * item.count;
        gAcc += item.g * item.count;
        bAcc += item.b * item.count;
        lut[item.key] = i;
      }
      palette[i * 3] = Math.round(rAcc / box.totalCount);
      palette[i * 3 + 1] = Math.round(gAcc / box.totalCount);
      palette[i * 3 + 2] = Math.round(bAcc / box.totalCount);
    }
  }

  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    if (skip?.[i]) {
      indices[i] = maxColors;
      continue;
    }
    const p = i * 4;
    const key = (((rgba[p] ?? 0) >> 3) << 10) | (((rgba[p + 1] ?? 0) >> 3) << 5) | ((rgba[p + 2] ?? 0) >> 3);
    indices[i] = lut[key] ?? 0;
  }

  return { palette, indices };
}

export class ByteWriter {
  private chunks: Uint8Array[] = [];
  private flushed = 0;
  private buf = new Uint8Array(65536);
  private pos = 0;

  writeByte(b: number): void {
    if (this.pos >= this.buf.length) {
      this.flushChunk();
    }
    this.buf[this.pos] = b & 0xff;
    this.pos += 1;
  }

  writeU16(v: number): void {
    this.writeByte(v & 0xff);
    this.writeByte((v >> 8) & 0xff);
  }

  writeAscii(str: string): void {
    for (let i = 0; i < str.length; i += 1) {
      this.writeByte(str.charCodeAt(i));
    }
  }

  writeBytes(data: Uint8Array): void {
    if (this.pos + data.length > this.buf.length) {
      this.flushChunk();
      if (data.length >= this.buf.length) {
        this.chunks.push(new Uint8Array(data));
        this.flushed += data.length;
        return;
      }
    }
    this.buf.set(data, this.pos);
    this.pos += data.length;
  }

  get length(): number {
    return this.flushed + this.pos;
  }

  private flushChunk(): void {
    if (this.pos > 0) {
      this.chunks.push(this.buf.subarray(0, this.pos));
      this.flushed += this.pos;
      this.buf = new Uint8Array(65536);
      this.pos = 0;
    }
  }

  toUint8Array(): Uint8Array {
    this.flushChunk();
    let total = 0;
    for (const c of this.chunks) {
      total += c.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

export function writeLzwEncoded(writer: ByteWriter, indices: Uint8Array, minCodeSize = 8): void {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  writer.writeByte(minCodeSize);

  const subBlock = new Uint8Array(255);
  let subPos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const flushSubBlock = (): void => {
    if (subPos > 0) {
      writer.writeByte(subPos);
      writer.writeBytes(subBlock.subarray(0, subPos));
      subPos = 0;
    }
  };

  const emitCode = (code: number, codeSize: number): void => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock[subPos] = bitBuf & 0xff;
      subPos += 1;
      if (subPos === 255) {
        flushSubBlock();
      }
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  // Open-addressing hash table for (prefix << 8) | suffix -> code
  const HASH_SIZE = 8192; // power of 2, > 4096
  const HASH_MASK = HASH_SIZE - 1;
  const keys = new Int32Array(HASH_SIZE).fill(-1);
  const vals = new Int16Array(HASH_SIZE);

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  const resetTable = (): void => {
    keys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emitCode(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0] ?? 0;

    for (let i = 1; i < indices.length; i += 1) {
      const k = indices[i] ?? 0;
      const key = (prefix << 8) | k;
      let slot = ((key * 2654435761) >>> 19) & HASH_MASK;
      let found = -1;

      while (true) {
        const storedKey = keys[slot] ?? -1;
        if (storedKey === -1) {
          break;
        }
        if (storedKey === key) {
          found = vals[slot] ?? -1;
          break;
        }
        slot = (slot + 1) & HASH_MASK;
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < 4096) {
          keys[slot] = key;
          vals[slot] = nextCode;
          nextCode += 1;
          if (nextCode > 1 << codeSize && codeSize < 12) {
            codeSize += 1;
          }
        } else {
          emitCode(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }

    emitCode(prefix, codeSize);
  }

  emitCode(eoiCode, codeSize);

  if (bitCount > 0) {
    subBlock[subPos] = bitBuf & 0xff;
    subPos += 1;
  }
  flushSubBlock();
  writer.writeByte(0x00); // Block terminator
}

export function writeGifHeader(
  writer: ByteWriter,
  width: number,
  height: number,
  loopCount: number | null,
): void {
  writer.writeAscii('GIF89a');
  writer.writeU16(width);
  writer.writeU16(height);
  // No Global Color Table (each frame uses its own 256-color LCT for best quality)
  writer.writeByte(0x70); // Color resolution = 8-bit, GCT = 0
  writer.writeByte(0x00); // Background color index
  writer.writeByte(0x00); // Pixel aspect ratio

  if (loopCount !== null) {
    writer.writeByte(0x21);
    writer.writeByte(0xff);
    writer.writeByte(11);
    writer.writeAscii('NETSCAPE2.0');
    writer.writeByte(3);
    writer.writeByte(1);
    writer.writeU16(loopCount);
    writer.writeByte(0);
  }
}

function writeGifFrame(
  writer: ByteWriter,
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  delayCs: number,
): void {
  const { palette, indices } = quantizeFrame(rgba, width * height);

  // Graphic Control Extension (GCE)
  writer.writeByte(0x21);
  writer.writeByte(0xf9);
  writer.writeByte(4);
  writer.writeByte(0x04); // disposalMethod = 1 (do not dispose), no transparency
  writer.writeU16(Math.max(0, Math.min(0xffff, Math.round(delayCs))));
  writer.writeByte(0x00); // transparent color index (unused)
  writer.writeByte(0x00); // terminator

  // Image Descriptor
  writer.writeByte(0x2c);
  writer.writeU16(0); // left
  writer.writeU16(0); // top
  writer.writeU16(width);
  writer.writeU16(height);
  writer.writeByte(0x87); // LCT flag = 1, 256 colors (2^(7+1))

  // Local Color Table (256 * 3 bytes)
  writer.writeBytes(palette);

  // LZW Image Data
  writeLzwEncoded(writer, indices, 8);
}

/**
 * matrix 위치에 이미지를 그린다. 이미지 밖은 투명하게 남긴다(캔버스를 쓸 수 없을 때의 대체 경로).
 */
export function drawRgbaFrame(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  matrix?: ImageMatrix | null,
): Uint8ClampedArray {
  if (!matrix) {
    return resizeRgbaBilinear(src, srcW, srcH, dstW, dstH);
  }
  const [a, b, c, d, e, f] = matrix;
  const drawnW = Math.max(1, Math.round(Math.hypot(a, b)));
  const drawnH = Math.max(1, Math.round(Math.hypot(c, d)));
  const scaled = resizeRgbaBilinear(src, srcW, srcH, drawnW, drawnH);
  const det = a * d - b * c;
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < dstH; y += 1) {
    for (let x = 0; x < dstW; x += 1) {
      const px = x + 0.5 - e;
      const py = y + 0.5 - f;
      const u = (d * px - c * py) / det;
      const v = (a * py - b * px) / det;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const sp = (Math.floor(v * drawnH) * drawnW + Math.floor(u * drawnW)) * 4;
      const dp = (y * dstW + x) * 4;
      dst[dp] = scaled[sp] ?? 0;
      dst[dp + 1] = scaled[sp + 1] ?? 0;
      dst[dp + 2] = scaled[sp + 2] ?? 0;
      dst[dp + 3] = scaled[sp + 3] ?? 0;
    }
  }
  return dst;
}

/**
 * Computes the proportional resized height for a GIF given a target width.
 */
export function computeResizedGifDimensions(
  srcWidth: number,
  srcHeight: number,
  targetWidth: number,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(targetWidth));
  if (srcWidth <= 0 || srcHeight <= 0) {
    return { width: w, height: 1 };
  }
  const h = Math.max(1, Math.round(srcHeight * (w / srcWidth)));
  return { width: w, height: h };
}

/**
 * Composites a GIF RGBA frame onto an optional opaque background (default white)
 * and then composites an optional RGBA foreground overlay on top.
 */
export function compositeRgbaFrame(
  gifRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: {
    backgroundRgba?: Uint8ClampedArray;
    overlayRgba?: Uint8ClampedArray;
    overlayWidth?: number;
    overlayHeight?: number;
  } = {},
): Uint8ClampedArray {
  const { backgroundRgba, overlayRgba, overlayWidth = width, overlayHeight = height } = options;
  const out = new Uint8ClampedArray(width * height * 4);
  const bgLen = backgroundRgba ? backgroundRgba.length : 0;
  const ovW = Math.min(width, overlayWidth);
  const ovH = Math.min(height, overlayHeight);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      const p = (rowOffset + x) * 4;
      const ga = gifRgba[p + 3] ?? 0;

      let r: number;
      let g: number;
      let b: number;

      if (ga === 255) {
        r = gifRgba[p] ?? 0;
        g = gifRgba[p + 1] ?? 0;
        b = gifRgba[p + 2] ?? 0;
      } else {
        const bgR = p + 2 < bgLen ? (backgroundRgba![p] ?? 255) : 255;
        const bgG = p + 2 < bgLen ? (backgroundRgba![p + 1] ?? 255) : 255;
        const bgB = p + 2 < bgLen ? (backgroundRgba![p + 2] ?? 255) : 255;
        if (ga === 0) {
          r = bgR;
          g = bgG;
          b = bgB;
        } else {
          const gf = ga / 255;
          const inv = 1 - gf;
          r = Math.round((gifRgba[p] ?? 0) * gf + bgR * inv);
          g = Math.round((gifRgba[p + 1] ?? 0) * gf + bgG * inv);
          b = Math.round((gifRgba[p + 2] ?? 0) * gf + bgB * inv);
        }
      }

      if (overlayRgba && x < ovW && y < ovH) {
        const op = (y * overlayWidth + x) * 4;
        const oa = overlayRgba[op + 3] ?? 0;
        if (oa === 255) {
          r = overlayRgba[op] ?? r;
          g = overlayRgba[op + 1] ?? g;
          b = overlayRgba[op + 2] ?? b;
        } else if (oa > 0) {
          const of = oa / 255;
          const inv = 1 - of;
          r = Math.round((overlayRgba[op] ?? 0) * of + r * inv);
          g = Math.round((overlayRgba[op + 1] ?? 0) * of + g * inv);
          b = Math.round((overlayRgba[op + 2] ?? 0) * of + b * inv);
        }
      }

      out[p] = r;
      out[p + 1] = g;
      out[p + 2] = b;
      out[p + 3] = 255;
    }
  }

  return out;
}

/**
 * Places an RGBA image at a vertical offset on a taller canvas whose other bytes are fillByte
 * (0 = transparent, 255 = opaque white).
 */
export function padRgbaRows(
  src: Uint8ClampedArray,
  width: number,
  targetHeight: number,
  offsetY: number,
  fillByte: 0 | 255,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * targetHeight * 4).fill(fillByte);
  const start = Math.min(out.length, Math.max(0, offsetY) * width * 4);
  out.set(src.subarray(0, out.length - start), start);
  return out;
}

/**
 * Synchronously resizes and/or composites an animated GIF to the specified targetWidth.
 * If dimensions already match and no compositing/reencoding is needed, returns original bytes.
 */
export function resizeGifBytes(
  bytes: Uint8Array,
  targetWidth: number,
  options: Omit<ResizeGifOptions, 'onProgress'> = {},
): Uint8Array {
  const info = inspectGifBytes(bytes);
  if (!info.ok) {
    throw new Error(`GIF 리사이즈 실패: ${info.detail}`);
  }

  const dims = computeResizedGifDimensions(info.width, info.height, targetWidth);
  const dstW = dims.width;
  const dstH = options.targetHeight ? Math.max(1, Math.round(options.targetHeight)) : dims.height;

  const needsReencode =
    Boolean(options.forceReencode) ||
    Boolean(options.imageMatrix) ||
    Boolean(options.backgroundRgba) ||
    Boolean(options.overlayRgba) ||
    info.transparencyIssue !== null ||
    info.width !== dstW ||
    info.height !== dstH;

  if (!needsReencode) {
    return bytes;
  }

  const decoded = decodeGif(bytes);
  const resizer = options.resizeFrame ?? drawRgbaFrame;
  const writer = new ByteWriter();
  writeGifHeader(writer, dstW, dstH, decoded.loopCount);

  for (const frame of decoded.frames) {
    const resizedRgba =
      !options.imageMatrix && decoded.width === dstW && decoded.height === dstH
        ? frame.rgba
        : resizer(frame.rgba, decoded.width, decoded.height, dstW, dstH, options.imageMatrix);
    const composited = compositeRgbaFrame(resizedRgba, dstW, dstH, {
      backgroundRgba: options.backgroundRgba,
      overlayRgba: options.overlayRgba,
      overlayWidth: options.overlayWidth,
      overlayHeight: options.overlayHeight,
    });
    writeGifFrame(writer, dstW, dstH, composited, frame.delayCs);
  }

  writer.writeByte(0x3b); // Trailer
  return writer.toUint8Array();
}

/**
 * Asynchronously resizes and/or composites an animated GIF, yielding between frames.
 */
export async function resizeGifBytesAsync(
  bytes: Uint8Array,
  targetWidth: number,
  options: ResizeGifOptions = {},
): Promise<{ bytes: Uint8Array; width: number; height: number; resized: boolean }> {
  const info = inspectGifBytes(bytes);
  if (!info.ok) {
    throw new Error(`GIF 리사이즈 실패: ${info.detail}`);
  }

  const dims = computeResizedGifDimensions(info.width, info.height, targetWidth);
  const dstW = dims.width;
  const dstH = options.targetHeight ? Math.max(1, Math.round(options.targetHeight)) : dims.height;

  const needsReencode =
    Boolean(options.forceReencode) ||
    Boolean(options.imageMatrix) ||
    Boolean(options.backgroundRgba) ||
    Boolean(options.overlayRgba) ||
    info.transparencyIssue !== null ||
    info.width !== dstW ||
    info.height !== dstH;

  if (!needsReencode) {
    return { bytes, width: info.width, height: info.height, resized: false };
  }

  const decoded = decodeGif(bytes);
  const resizer = options.resizeFrame ?? drawRgbaFrame;
  const writer = new ByteWriter();
  writeGifHeader(writer, dstW, dstH, decoded.loopCount);

  for (let i = 0; i < decoded.frames.length; i += 1) {
    const frame = decoded.frames[i]!;
    if (options.onProgress) {
      await options.onProgress(i + 1, decoded.frames.length);
    }
    const resizedRgba =
      !options.imageMatrix && decoded.width === dstW && decoded.height === dstH
        ? frame.rgba
        : resizer(frame.rgba, decoded.width, decoded.height, dstW, dstH, options.imageMatrix);
    const composited = compositeRgbaFrame(resizedRgba, dstW, dstH, {
      backgroundRgba: options.backgroundRgba,
      overlayRgba: options.overlayRgba,
      overlayWidth: options.overlayWidth,
      overlayHeight: options.overlayHeight,
    });
    writeGifFrame(writer, dstW, dstH, composited, frame.delayCs);
  }

  writer.writeByte(0x3b); // Trailer
  return {
    bytes: writer.toUint8Array(),
    width: dstW,
    height: dstH,
    resized: true,
  };
}
