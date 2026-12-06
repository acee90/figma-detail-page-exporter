export type GifSignature = 'GIF87a' | 'GIF89a';

export interface GifFrameInfo {
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  disposalMethod: number;
  transparentColorFlag: boolean;
  transparentColorIndex: number;
  delayCs: number;
}

export type GifTransparencyIssue =
  | 'partial-first-frame'
  | 'first-frame-transparent-flag'
  | 'disposal2-background-exposure';

export type GifParseErrorCode =
  | 'invalid-signature'
  | 'invalid-dimensions'
  | 'truncated'
  | 'invalid-block'
  | 'no-frames';

export type GifInspectionResult =
  | {
      ok: true;
      signature: GifSignature;
      width: number;
      height: number;
      frameCount: number;
      loopCount: number | null;
      frames: GifFrameInfo[];
      transparencyIssue: GifTransparencyIssue | null;
    }
  | {
      ok: false;
      error: GifParseErrorCode;
      detail: string;
    };

interface PendingGce {
  disposalMethod: number;
  transparentColorFlag: boolean;
  transparentColorIndex: number;
  delayCs: number;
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

function skipSubBlocks(bytes: Uint8Array, startOffset: number): number | null {
  let offset = startOffset;
  while (true) {
    if (offset >= bytes.length) {
      return null;
    }
    const blockSize = u8(bytes, offset);
    offset += 1;
    if (blockSize === 0) {
      return offset;
    }
    if (offset + blockSize > bytes.length) {
      return null;
    }
    offset += blockSize;
  }
}

export function isGifSignature(bytes: Uint8Array): GifSignature | null {
  if (bytes.length < 6) {
    return null;
  }
  if (asciiEquals(bytes, 0, 'GIF89a')) {
    return 'GIF89a';
  }
  if (asciiEquals(bytes, 0, 'GIF87a')) {
    return 'GIF87a';
  }
  return null;
}

function frameUsesTransparentIndex(
  bytes: Uint8Array,
  lzwOffset: number,
  transparentIndex: number,
): boolean {
  if (lzwOffset >= bytes.length) {
    return true;
  }
  const minCodeSize = u8(bytes, lzwOffset);
  if (minCodeSize < 1 || minCodeSize > 8) {
    return true;
  }

  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const maxTableSize = 4096;

  const firstPixel = new Uint8Array(maxTableSize);
  const containsTransparent = new Uint8Array(maxTableSize);

  const resetTable = (): { codeSize: number; nextCode: number } => {
    for (let i = 0; i < clearCode; i += 1) {
      firstPixel[i] = i;
      containsTransparent[i] = i === transparentIndex ? 1 : 0;
    }
    return {
      codeSize: minCodeSize + 1,
      nextCode: eoiCode + 1,
    };
  };

  let { codeSize, nextCode } = resetTable();
  let prevCode = -1;

  let blockOffset = lzwOffset + 1;
  let blockRemaining = 0;
  let bitBuffer = 0;
  let bitCount = 0;

  const readCode = (): number | null => {
    while (bitCount < codeSize) {
      if (blockRemaining === 0) {
        if (blockOffset >= bytes.length) {
          return null;
        }
        blockRemaining = u8(bytes, blockOffset);
        blockOffset += 1;
        if (blockRemaining === 0) {
          return null;
        }
      }
      if (blockOffset >= bytes.length) {
        return null;
      }
      bitBuffer |= u8(bytes, blockOffset) << bitCount;
      blockOffset += 1;
      blockRemaining -= 1;
      bitCount += 8;
    }
    const mask = (1 << codeSize) - 1;
    const code = bitBuffer & mask;
    bitBuffer >>>= codeSize;
    bitCount -= codeSize;
    return code;
  };

  while (true) {
    const code = readCode();
    if (code === null || code === eoiCode) {
      break;
    }
    if (code === clearCode) {
      ({ codeSize, nextCode } = resetTable());
      prevCode = -1;
      continue;
    }

    if (prevCode === -1) {
      if (code >= clearCode || containsTransparent[code] === 1) {
        return true;
      }
      prevCode = code;
      continue;
    }

    let currentFirst = 0;
    let currentHasTransparent = 0;

    if (code < nextCode) {
      currentFirst = firstPixel[code] ?? 0;
      currentHasTransparent = containsTransparent[code] ?? 0;
    } else if (code === nextCode) {
      currentFirst = firstPixel[prevCode] ?? 0;
      currentHasTransparent =
        (containsTransparent[prevCode] ?? 0) === 1 || currentFirst === transparentIndex ? 1 : 0;
    } else {
      return true;
    }

    if (currentHasTransparent === 1) {
      return true;
    }

    if (nextCode < maxTableSize) {
      firstPixel[nextCode] = firstPixel[prevCode] ?? 0;
      containsTransparent[nextCode] =
        (containsTransparent[prevCode] ?? 0) === 1 || currentFirst === transparentIndex ? 1 : 0;
      nextCode += 1;
      if (nextCode === 1 << codeSize && codeSize < 12) {
        codeSize += 1;
      }
    }

    prevCode = code;
  }

  return false;
}

function detectTransparencyIssue(
  bytes: Uint8Array,
  width: number,
  height: number,
  frames: readonly GifFrameInfo[],
  firstLzwOffset: number,
): GifTransparencyIssue | null {
  const first = frames[0];
  if (!first) {
    return null;
  }

  if (first.left !== 0 || first.top !== 0 || first.width !== width || first.height !== height) {
    return 'partial-first-frame';
  }

  if (
    first.transparentColorFlag &&
    frameUsesTransparentIndex(bytes, firstLzwOffset, first.transparentColorIndex)
  ) {
    return 'first-frame-transparent-flag';
  }

  for (let i = 1; i < frames.length; i += 1) {
    const prev = frames[i - 1];
    const curr = frames[i];
    if (!prev || !curr) {
      continue;
    }

    if (prev.disposalMethod === 2) {
      const prevRight = prev.left + prev.width;
      const prevBottom = prev.top + prev.height;
      const currRight = curr.left + curr.width;
      const currBottom = curr.top + curr.height;

      const coversClearedArea =
        !curr.transparentColorFlag &&
        curr.left <= prev.left &&
        curr.top <= prev.top &&
        currRight >= prevRight &&
        currBottom >= prevBottom;

      if (!coversClearedArea) {
        return 'disposal2-background-exposure';
      }
    }
  }

  return null;
}

export function inspectGifBytes(bytes: Uint8Array): GifInspectionResult {
  const signature = isGifSignature(bytes);
  if (!signature) {
    return {
      ok: false,
      error: 'invalid-signature',
      detail: 'GIF87a 또는 GIF89a 시그니처가 아닙니다.',
    };
  }

  if (bytes.length < 13) {
    return {
      ok: false,
      error: 'truncated',
      detail: '논리 화면 서술자(LSD)가 잘렸습니다.',
    };
  }

  const width = u16(bytes, 6);
  const height = u16(bytes, 8);
  if (width <= 0 || height <= 0) {
    return {
      ok: false,
      error: 'invalid-dimensions',
      detail: `논리 화면 크기가 유효하지 않습니다 (${width}x${height}).`,
    };
  }

  const lsdPacked = u8(bytes, 10);
  const hasGct = (lsdPacked & 0x80) !== 0;
  const gctSize = hasGct ? 3 * (1 << ((lsdPacked & 0x07) + 1)) : 0;

  let offset = 13 + gctSize;
  if (offset > bytes.length) {
    return {
      ok: false,
      error: 'truncated',
      detail: '전역 색상표(GCT) 데이터가 잘렸습니다.',
    };
  }

  const frames: GifFrameInfo[] = [];
  let firstLzwOffset = -1;
  let pendingGce: PendingGce | null = null;
  let loopCount: number | null = null;
  let hasTrailer = false;

  while (offset < bytes.length) {
    const introducer = u8(bytes, offset);
    offset += 1;

    if (introducer === 0x3b) {
      hasTrailer = true;
      break;
    }

    if (introducer === 0x2c) {
      if (offset + 9 > bytes.length) {
        return {
          ok: false,
          error: 'truncated',
          detail: '이미지 서술자(Image Descriptor)가 잘렸습니다.',
        };
      }

      const left = u16(bytes, offset);
      const top = u16(bytes, offset + 2);
      const frameWidth = u16(bytes, offset + 4);
      const frameHeight = u16(bytes, offset + 6);
      const imgPacked = u8(bytes, offset + 8);
      offset += 9;

      if (
        frameWidth <= 0 ||
        frameHeight <= 0 ||
        left + frameWidth > width ||
        top + frameHeight > height
      ) {
        return {
          ok: false,
          error: 'invalid-dimensions',
          detail: `프레임 #${frames.length} 영역(${left},${top},${frameWidth}x${frameHeight})이 논리 화면(${width}x${height})을 벗어납니다.`,
        };
      }

      const hasLct = (imgPacked & 0x80) !== 0;
      if (hasLct) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        if (offset + lctSize > bytes.length) {
          return {
            ok: false,
            error: 'truncated',
            detail: '지역 색상표(LCT) 데이터가 잘렸습니다.',
          };
        }
        offset += lctSize;
      }

      if (offset >= bytes.length) {
        return {
          ok: false,
          error: 'truncated',
          detail: 'LZW 최소 코드 크기 바이트가 누락되었습니다.',
        };
      }
      if (frames.length === 0) {
        firstLzwOffset = offset;
      }
      offset += 1; // LZW minimum code size

      const nextOffset = skipSubBlocks(bytes, offset);
      if (nextOffset === null) {
        return {
          ok: false,
          error: 'truncated',
          detail: '이미지 데이터 서브블록이 끝까지 닫히지 않았습니다.',
        };
      }
      offset = nextOffset;

      frames.push({
        index: frames.length,
        left,
        top,
        width: frameWidth,
        height: frameHeight,
        disposalMethod: pendingGce?.disposalMethod ?? 0,
        transparentColorFlag: pendingGce?.transparentColorFlag ?? false,
        transparentColorIndex: pendingGce?.transparentColorIndex ?? 0,
        delayCs: pendingGce?.delayCs ?? 0,
      });
      pendingGce = null;
      continue;
    }

    if (introducer === 0x21) {
      if (offset >= bytes.length) {
        return {
          ok: false,
          error: 'truncated',
          detail: '확장 블록 레이블이 잘렸습니다.',
        };
      }

      const label = u8(bytes, offset);
      offset += 1;

      if (label === 0xf9) {
        if (offset >= bytes.length) {
          return {
            ok: false,
            error: 'truncated',
            detail: '그래픽 제어 확장(GCE) 블록 크기가 잘렸습니다.',
          };
        }
        const gceSize = u8(bytes, offset);
        if (gceSize !== 4) {
          return {
            ok: false,
            error: 'invalid-block',
            detail: `GCE 블록 크기가 4가 아닙니다 (${gceSize}).`,
          };
        }
        if (offset + 6 > bytes.length) {
          return {
            ok: false,
            error: 'truncated',
            detail: '그래픽 제어 확장(GCE) 데이터가 잘렸습니다.',
          };
        }

        const gcePacked = u8(bytes, offset + 1);
        const delayCs = u16(bytes, offset + 2);
        const transparentColorIndex = u8(bytes, offset + 4);
        const terminator = u8(bytes, offset + 5);
        if (terminator !== 0x00) {
          return {
            ok: false,
            error: 'invalid-block',
            detail: 'GCE 블록 종료 바이트가 0x00이 아닙니다.',
          };
        }

        pendingGce = {
          disposalMethod: (gcePacked >> 2) & 0x07,
          transparentColorFlag: (gcePacked & 0x01) !== 0,
          transparentColorIndex,
          delayCs,
        };
        offset += 6;
        continue;
      }

      if (label === 0xff) {
        if (offset >= bytes.length) {
          return {
            ok: false,
            error: 'truncated',
            detail: '애플리케이션 확장 블록 크기가 잘렸습니다.',
          };
        }
        const appBlockSize = u8(bytes, offset);
        offset += 1;
        if (offset + appBlockSize > bytes.length) {
          return {
            ok: false,
            error: 'truncated',
            detail: '애플리케이션 확장 헤더가 잘렸습니다.',
          };
        }

        const isNetscapeOrAnimExts =
          appBlockSize === 11 &&
          (asciiEquals(bytes, offset, 'NETSCAPE2.0') ||
            asciiEquals(bytes, offset, 'ANIMEXTS1.0'));
        offset += appBlockSize;

        if (isNetscapeOrAnimExts && offset < bytes.length) {
          const firstSubSize = u8(bytes, offset);
          if (
            firstSubSize >= 3 &&
            offset + 1 + firstSubSize <= bytes.length &&
            u8(bytes, offset + 1) === 0x01
          ) {
            loopCount = u16(bytes, offset + 2);
          }
        }

        const nextOffset = skipSubBlocks(bytes, offset);
        if (nextOffset === null) {
          return {
            ok: false,
            error: 'truncated',
            detail: '애플리케이션 확장 서브블록이 끝까지 닫히지 않았습니다.',
          };
        }
        offset = nextOffset;
        continue;
      }

      if (label === 0xfe) {
        const nextOffset = skipSubBlocks(bytes, offset);
        if (nextOffset === null) {
          return {
            ok: false,
            error: 'truncated',
            detail: '주석 확장 서브블록이 끝까지 닫히지 않았습니다.',
          };
        }
        offset = nextOffset;
        continue;
      }

      // Plain Text Extension (0x01) or other extensions: 1-byte fixed header size + header + sub-blocks
      if (offset >= bytes.length) {
        return {
          ok: false,
          error: 'truncated',
          detail: '확장 블록 고정 헤더 크기가 잘렸습니다.',
        };
      }
      const extHeaderSize = u8(bytes, offset);
      offset += 1;
      if (offset + extHeaderSize > bytes.length) {
        return {
          ok: false,
          error: 'truncated',
          detail: '확장 블록 고정 헤더가 잘렸습니다.',
        };
      }
      offset += extHeaderSize;

      const nextOffset = skipSubBlocks(bytes, offset);
      if (nextOffset === null) {
        return {
          ok: false,
          error: 'truncated',
          detail: '확장 블록 서브블록이 끝까지 닫히지 않았습니다.',
        };
      }
      offset = nextOffset;
      continue;
    }

    return {
      ok: false,
      error: 'invalid-block',
      detail: `알 수 없는 GIF 블록 식별자입니다 (0x${introducer.toString(16).padStart(2, '0')}).`,
    };
  }

  if (!hasTrailer) {
    return {
      ok: false,
      error: 'truncated',
      detail: 'GIF 종료 마커(0x3B)가 없습니다.',
    };
  }

  if (frames.length === 0) {
    return {
      ok: false,
      error: 'no-frames',
      detail: 'GIF 이미지 프레임이 없습니다.',
    };
  }

  return {
    ok: true,
    signature,
    width,
    height,
    frameCount: frames.length,
    loopCount,
    frames,
    transparencyIssue: detectTransparencyIssue(bytes, width, height, frames, firstLzwOffset),
  };
}
