import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'fixtures', 'gifs');

// 8-color Global Color Table (colorTableSizeCode = 2 -> 8 entries, minCodeSize = 3)
const PALETTE = [
  [255, 255, 255], // 0: White (also used as transparent index when enabled)
  [17, 24, 39],    // 1: Dark Navy
  [37, 99, 235],   // 2: Blue
  [16, 185, 129],  // 3: Emerald
  [245, 158, 11],  // 4: Amber
  [255, 0, 255],   // 5: Magenta (1px boundary marker)
  [0, 229, 255],   // 6: Cyan (1px boundary marker)
  [239, 68, 68],   // 7: Red
];

function u16LE(value) {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function lzwEncode(pixels, minCodeSize = 3) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  const bytes = [];
  let bitBuffer = 0;
  let bitCount = 0;

  function writeBits(code, width) {
    bitBuffer |= code << bitCount;
    bitCount += width;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  }

  let codeBits = minCodeSize + 1;
  let maxCode = 1 << codeBits;
  let nextCode = eoiCode + 1;
  const dict = new Map();

  writeBits(clearCode, codeBits);

  let prefix = pixels[0] ?? 0;
  for (let i = 1; i < pixels.length; i += 1) {
    const k = pixels[i];
    const key = (prefix << 8) | k;
    const existing = dict.get(key);
    if (existing !== undefined) {
      prefix = existing;
    } else {
      writeBits(prefix, codeBits);
      if (nextCode < 4096) {
        dict.set(key, nextCode);
        nextCode += 1;
        if (nextCode > maxCode && codeBits < 12) {
          codeBits += 1;
          maxCode = 1 << codeBits;
        }
      } else {
        writeBits(clearCode, codeBits);
        dict.clear();
        codeBits = minCodeSize + 1;
        maxCode = 1 << codeBits;
        nextCode = eoiCode + 1;
      }
      prefix = k;
    }
  }

  writeBits(prefix, codeBits);
  writeBits(eoiCode, codeBits);
  if (bitCount > 0) {
    bytes.push(bitBuffer & 0xff);
  }

  const out = [minCodeSize];
  for (let i = 0; i < bytes.length; i += 255) {
    const slice = bytes.slice(i, i + 255);
    out.push(slice.length, ...slice);
  }
  out.push(0x00);
  return out;
}

function encodeGif89a({ width, height, loopCount, frames }) {
  const out = [];

  // Header: GIF89a
  for (const ch of 'GIF89a') {
    out.push(ch.charCodeAt(0));
  }

  // Logical Screen Descriptor: GCT present (0x80), 8-bit source (0x70), 8 colors (0x02) => 0xF2
  out.push(...u16LE(width), ...u16LE(height), 0xf2, 0x00, 0x00);

  // Global Color Table (8 * 3 bytes)
  for (const [r, g, b] of PALETTE) {
    out.push(r, g, b);
  }

  // NETSCAPE2.0 Application Extension for looping
  if (loopCount !== null) {
    out.push(0x21, 0xff, 11);
    for (const ch of 'NETSCAPE2.0') {
      out.push(ch.charCodeAt(0));
    }
    out.push(3, 0x01, ...u16LE(loopCount), 0x00);
  }

  for (const frame of frames) {
    const disposal = frame.disposalMethod ?? 1;
    const transparentFlag = frame.transparentColorFlag ? 1 : 0;
    const transparentIndex = frame.transparentColorIndex ?? 0;
    const gcePacked = ((disposal & 0x07) << 2) | transparentFlag;

    // Graphic Control Extension
    out.push(
      0x21,
      0xf9,
      4,
      gcePacked,
      ...u16LE(frame.delayCs ?? 30),
      transparentIndex,
      0x00,
    );

    // Image Descriptor
    const left = frame.left ?? 0;
    const top = frame.top ?? 0;
    const fw = frame.width;
    const fh = frame.height;
    out.push(0x2c, ...u16LE(left), ...u16LE(top), ...u16LE(fw), ...u16LE(fh), 0x00);

    // LZW Image Data
    out.push(...lzwEncode(frame.pixels, 3));
  }

  // Trailer
  out.push(0x3b);
  return Buffer.from(out);
}

function fillRect(width, height, bgColor, drawFn) {
  const pixels = new Uint8Array(width * height);
  pixels.fill(bgColor);
  if (drawFn) {
    drawFn(pixels, width, height);
  }
  return pixels;
}

function paintBox(pixels, imgWidth, imgHeight, x, y, w, h, color) {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(imgWidth, x + w);
  const y1 = Math.min(imgHeight, y + h);
  for (let py = y0; py < y1; py += 1) {
    const rowOffset = py * imgWidth;
    pixels.fill(color, rowOffset + x0, rowOffset + x1);
  }
}

function addBoundaryStripes(pixels, width, height) {
  // Top 1px magenta, bottom 1px cyan, left/right 1px markers
  paintBox(pixels, width, height, 0, 0, width, 1, 5);
  paintBox(pixels, width, height, 0, height - 1, width, 1, 6);
  paintBox(pixels, width, height, 0, 1, 2, height - 2, 1);
  paintBox(pixels, width, height, width - 2, 1, 2, height - 2, 1);
}

const FIXTURES = [
  {
    filename: '01-basic-opaque-860x480.gif',
    purpose: '기준 불투명 GIF (500ms, 무한 반복, 1px 경계 마커)',
    expected: '통과 (`transparencyIssue: null`)',
    spec: () => ({
      width: 860,
      height: 480,
      loopCount: 0,
      frames: [
        {
          width: 860,
          height: 480,
          delayCs: 50,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 1, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 80, 120, 260, 240, 2);
            paintBox(p, w, h, 380, 160, 360, 160, 3);
          }),
        },
        {
          width: 860,
          height: 480,
          delayCs: 50,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 1, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 140, 120, 260, 240, 4);
            paintBox(p, w, h, 440, 160, 320, 160, 2);
          }),
        },
      ],
    }),
  },
  {
    filename: '02-variable-delay-loop2-860x480.gif',
    purpose: '가변 지연(200/800/400ms) 및 2회 반복 불투명 GIF',
    expected: '통과 (`transparencyIssue: null`)',
    spec: () => ({
      width: 860,
      height: 480,
      loopCount: 2,
      frames: [
        {
          width: 860,
          height: 480,
          delayCs: 20,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 2, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 100, 100, 200, 280, 0);
          }),
        },
        {
          width: 860,
          height: 480,
          delayCs: 80,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 3, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 330, 100, 200, 280, 0);
          }),
        },
        {
          width: 860,
          height: 480,
          delayCs: 40,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 4, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 560, 100, 200, 280, 0);
          }),
        },
      ],
    }),
  },
  {
    filename: '03-delta-optimized-opaque-860x480.gif',
    purpose: '프레임 2+에 델타 최적화 투명 플래그가 적용된 불투명 GIF',
    expected: '통과 (`transparencyIssue: null`)',
    spec: () => ({
      width: 860,
      height: 480,
      loopCount: 0,
      frames: [
        {
          width: 860,
          height: 480,
          delayCs: 40,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 1, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 60, 120, 740, 240, 2);
          }),
        },
        {
          left: 160,
          top: 140,
          width: 540,
          height: 200,
          delayCs: 40,
          disposalMethod: 1,
          transparentColorFlag: true,
          transparentColorIndex: 0,
          pixels: fillRect(540, 200, 0, (p, w, h) => {
            paintBox(p, w, h, 40, 40, 180, 120, 4);
          }),
        },
        {
          left: 160,
          top: 140,
          width: 540,
          height: 200,
          delayCs: 40,
          disposalMethod: 1,
          transparentColorFlag: true,
          transparentColorIndex: 0,
          pixels: fillRect(540, 200, 0, (p, w, h) => {
            paintBox(p, w, h, 300, 40, 180, 120, 3);
          }),
        },
      ],
    }),
  },
  {
    filename: '04-transparent-frame0-860x480.gif',
    purpose: '첫 프레임 GCE 투명 플래그가 켜진 투명 GIF',
    expected: '차단 (`first-frame-transparent-flag`)',
    spec: () => ({
      width: 860,
      height: 480,
      loopCount: 0,
      frames: [
        {
          width: 860,
          height: 480,
          delayCs: 50,
          disposalMethod: 1,
          transparentColorFlag: true,
          transparentColorIndex: 0,
          pixels: fillRect(860, 480, 0, (p, w, h) => {
            paintBox(p, w, h, 180, 120, 500, 240, 2);
          }),
        },
        {
          width: 860,
          height: 480,
          delayCs: 50,
          disposalMethod: 1,
          transparentColorFlag: true,
          transparentColorIndex: 0,
          pixels: fillRect(860, 480, 0, (p, w, h) => {
            paintBox(p, w, h, 220, 140, 420, 200, 7);
          }),
        },
      ],
    }),
  },
  {
    filename: '05-transparent-partial-frame0-860x480.gif',
    purpose: '첫 프레임이 논리 화면 일부만 덮어 배경이 비치는 투명 GIF',
    expected: '차단 (`partial-first-frame`)',
    spec: () => ({
      width: 860,
      height: 480,
      loopCount: 0,
      frames: [
        {
          left: 120,
          top: 80,
          width: 620,
          height: 320,
          delayCs: 50,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(620, 320, 2, (p, w, h) => {
            paintBox(p, w, h, 40, 40, 540, 240, 4);
          }),
        },
        {
          left: 120,
          top: 80,
          width: 620,
          height: 320,
          delayCs: 50,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(620, 320, 3, (p, w, h) => {
            paintBox(p, w, h, 80, 60, 460, 200, 1);
          }),
        },
      ],
    }),
  },
  {
    filename: '06-transparent-disposal2-860x480.gif',
    purpose: 'disposal=2 이후 후속 프레임이 배경을 복원해 노출하는 투명 GIF',
    expected: '차단 (`disposal2-background-exposure`)',
    spec: () => ({
      width: 860,
      height: 480,
      loopCount: 0,
      frames: [
        {
          width: 860,
          height: 480,
          delayCs: 50,
          disposalMethod: 2,
          transparentColorFlag: false,
          pixels: fillRect(860, 480, 1, (p, w, h) => {
            paintBox(p, w, h, 100, 100, 660, 280, 2);
          }),
        },
        {
          left: 200,
          top: 100,
          width: 460,
          height: 280,
          delayCs: 50,
          disposalMethod: 2,
          transparentColorFlag: false,
          pixels: fillRect(460, 280, 7, (p, w, h) => {
            paintBox(p, w, h, 40, 40, 380, 200, 4);
          }),
        },
      ],
    }),
  },
  {
    filename: '07-scaled-ratio-opaque-1000x560.gif',
    purpose: '860px 폭에 비율 유지 축소 배치 시 경고 허용 검증용 1000x560 GIF',
    expected: '통과 (`transparencyIssue: null`)',
    spec: () => ({
      width: 1000,
      height: 560,
      loopCount: 0,
      frames: [
        {
          width: 1000,
          height: 560,
          delayCs: 40,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(1000, 560, 2, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 160, 140, 680, 280, 0);
          }),
        },
        {
          width: 1000,
          height: 560,
          delayCs: 40,
          disposalMethod: 1,
          transparentColorFlag: false,
          pixels: fillRect(1000, 560, 3, (p, w, h) => {
            addBoundaryStripes(p, w, h);
            paintBox(p, w, h, 200, 160, 600, 240, 1);
          }),
        },
      ],
    }),
  },
  {
    filename: '08-tall-banner-opaque-860x1080.gif',
    purpose: '긴 상세페이지 실무 모션 배너 규모(860x1080, 4프레임) GIF',
    expected: '통과 (`transparencyIssue: null`)',
    spec: () => ({
      width: 860,
      height: 1080,
      loopCount: 0,
      frames: [0, 1, 2, 3].map((step) => ({
        width: 860,
        height: 1080,
        delayCs: 30,
        disposalMethod: 1,
        transparentColorFlag: false,
        pixels: fillRect(860, 1080, 1, (p, w, h) => {
          addBoundaryStripes(p, w, h);
          paintBox(p, w, h, 60, 80 + step * 220, 740, 240, (step % 4) + 2);
          paintBox(p, w, h, 120, 500, 620, 120, 0);
        }),
      })),
    }),
  },
];

async function main() {
  await fs.mkdir(outDir, { recursive: true });

  const manifestRows = [];

  for (const fixture of FIXTURES) {
    const gifSpec = fixture.spec();
    const buffer = encodeGif89a(gifSpec);
    const outPath = path.join(outDir, fixture.filename);
    await fs.writeFile(outPath, buffer);

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const delaysMs = gifSpec.frames.map((f) => `${(f.delayCs ?? 0) * 10}ms`).join('/');
    manifestRows.push({
      filename: fixture.filename,
      purpose: fixture.purpose,
      dimensions: `${gifSpec.width}×${gifSpec.height}`,
      frameCount: gifSpec.frames.length,
      delaysMs,
      loopCount: gifSpec.loopCount,
      byteLength: buffer.byteLength,
      sha256,
      expected: fixture.expected,
    });
    console.log(`[generate:gifs] ${fixture.filename} (${buffer.byteLength} bytes, sha256=${sha256.slice(0, 12)}...)`);
  }

  const manifestLines = [
    '# T01 검증용 GIF 샘플 목록',
    '',
    '이 파일은 `npm run generate:gifs`로 결정론적으로 생성됩니다.',
    '',
    '| 파일명 | 용도 | 크기(px) | 프레임 | 지연 | 반복 | 바이트 길이 | SHA-256 | 기대 판정 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...manifestRows.map(
      (r) =>
        `| \`${r.filename}\` | ${r.purpose} | ${r.dimensions} | ${r.frameCount} | ${r.delaysMs} | ${r.loopCount === 0 ? '무한(0)' : r.loopCount} | ${r.byteLength} | \`${r.sha256}\` | ${r.expected} |`,
    ),
    '',
  ];

  await fs.writeFile(path.join(outDir, 'MANIFEST.md'), manifestLines.join('\n'), 'utf8');
  console.log('[generate:gifs] wrote fixtures/gifs/MANIFEST.md');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
