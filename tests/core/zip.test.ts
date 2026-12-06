import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildStoreZipParts, crc32, encodeUtf8, sanitizeZipFilename } from '../../src/core/zip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../fixtures/gifs');

function concatParts(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function readU16(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8);
}

function readU32(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] ?? 0) |
      ((buf[offset + 1] ?? 0) << 8) |
      ((buf[offset + 2] ?? 0) << 16) |
      ((buf[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function parseStoreZip(zipBytes: Uint8Array): Array<{ name: string; data: Uint8Array; crc: number; method: number }> {
  const decoder = new TextDecoder('utf-8');
  const entries: Array<{ name: string; data: Uint8Array; crc: number; method: number }> = [];

  // Find EOCD at the end (no comment in our builder)
  const eocdOffset = zipBytes.byteLength - 22;
  expect(readU32(zipBytes, eocdOffset)).toBe(0x06054b50);
  const totalEntries = readU16(zipBytes, eocdOffset + 10);
  const cdSize = readU32(zipBytes, eocdOffset + 12);
  const cdOffset = readU32(zipBytes, eocdOffset + 16);
  expect(cdOffset + cdSize).toBe(eocdOffset);

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    expect(readU32(zipBytes, pos)).toBe(0x02014b50);
    const method = readU16(zipBytes, pos + 10);
    const crc = readU32(zipBytes, pos + 16);
    const compSize = readU32(zipBytes, pos + 20);
    const uncompSize = readU32(zipBytes, pos + 24);
    const nameLen = readU16(zipBytes, pos + 28);
    const extraLen = readU16(zipBytes, pos + 30);
    const commentLen = readU16(zipBytes, pos + 32);
    const localOffset = readU32(zipBytes, pos + 42);
    const name = decoder.decode(zipBytes.slice(pos + 46, pos + 46 + nameLen));

    expect(method).toBe(0);
    expect(compSize).toBe(uncompSize);
    expect(readU32(zipBytes, localOffset)).toBe(0x04034b50);

    const localNameLen = readU16(zipBytes, localOffset + 26);
    const localExtraLen = readU16(zipBytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = zipBytes.slice(dataStart, dataStart + compSize);

    entries.push({ name, data, crc, method });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

describe('core/zip - crc32 & STORE ZIP builder', () => {
  it('표준 CRC-32 테스트 벡터("123456789")와 일치한다', () => {
    const input = encodeUtf8('123456789');
    expect(crc32(input)).toBe(0xcbf43926);
  });

  it('buildStoreZipParts가 페이로드 Uint8Array 참조를 복사 없이 유지하고 왕복 해시가 일치한다', () => {
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
    const gifBytes = new Uint8Array(
      fs.readFileSync(path.join(fixturesDir, '01-basic-opaque-860x480.gif')),
    );
    const utf8Text = encodeUtf8('한글 테스트 파일');

    const parts = buildStoreZipParts([
      { name: 'export-01.jpg', data: fakeJpg },
      { name: 'export-02.gif', data: gifBytes },
      { name: '한글-메모.txt', data: utf8Text },
    ]);

    // Zero-copy reference verification
    expect(parts.includes(fakeJpg)).toBe(true);
    expect(parts.includes(gifBytes)).toBe(true);
    expect(parts.includes(utf8Text)).toBe(true);

    const assembled = concatParts(parts);
    const extracted = parseStoreZip(assembled);
    expect(extracted.map((e) => e.name)).toEqual([
      'export-01.jpg',
      'export-02.gif',
      '한글-메모.txt',
    ]);

    expect(extracted[0]?.data).toEqual(fakeJpg);
    expect(extracted[2]?.data).toEqual(utf8Text);

    const origSha = crypto.createHash('sha256').update(gifBytes).digest('hex');
    const extractedSha = crypto.createHash('sha256').update(extracted[1]!.data).digest('hex');
    expect(extracted[1]?.data.byteLength).toBe(gifBytes.byteLength);
    expect(extractedSha).toBe(origSha);
  });
});

describe('core/zip - sanitizeZipFilename', () => {
  it('한글 프레임 이름과 공백을 유지한다', () => {
    expect(sanitizeZipFilename('여름 원피스 상세페이지')).toBe('여름 원피스 상세페이지.zip');
  });

  it('파일 시스템 금지 문자를 치환한다', () => {
    expect(sanitizeZipFilename('상품/상세:01*?"<>|\\')).toBe('상품_상세_01_______.zip');
  });

  it('앞뒤 공백·마침표 및 기존 .zip 확장자를 정리한다', () => {
    expect(sanitizeZipFilename('  ..상세페이지.ZIP  ')).toBe('상세페이지.zip');
    expect(sanitizeZipFilename('  .hello.world. ')).toBe('hello.world.zip');
  });

  it('빈 문자열 또는 Windows 예약어를 export.zip으로 대체한다', () => {
    expect(sanitizeZipFilename('')).toBe('export.zip');
    expect(sanitizeZipFilename('   ...  ')).toBe('export.zip');
    expect(sanitizeZipFilename('.zip')).toBe('export.zip');
    expect(sanitizeZipFilename('CON')).toBe('export.zip');
    expect(sanitizeZipFilename('nul.zip')).toBe('export.zip');
    expect(sanitizeZipFilename('COM1')).toBe('export.zip');
    expect(sanitizeZipFilename('LPT9')).toBe('export.zip');
  });
});
