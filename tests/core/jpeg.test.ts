import { describe, expect, it } from 'vitest';
import { readJpegDimensions } from '../../src/core/jpeg';

function buildMinimalJpeg(width: number, height: number, sofMarker = 0xc0): Uint8Array {
  const bytes: number[] = [
    0xff,
    0xd8, // SOI
    0xff,
    0xe0, // APP0
    0x00,
    0x10,
    ...new Array(14).fill(0x00),
    0xff,
    0xdb, // DQT
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    sofMarker,
    0x00,
    0x0b, // segment length 11 (2 + 1 + 2 + 2 + 1 + 3)
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xda, // SOS
    0x00,
    0x08,
    0x01,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00,
    0xff,
    0xd9, // EOI
  ];
  return new Uint8Array(bytes);
}

describe('readJpegDimensions', () => {
  it('parses width and height from a baseline SOF0 JPEG', () => {
    const jpeg = buildMinimalJpeg(860, 4000, 0xc0);
    expect(readJpegDimensions(jpeg)).toEqual({ width: 860, height: 4000 });
  });

  it('parses progressive SOF2 JPEG with multiple preceding markers', () => {
    const jpeg = buildMinimalJpeg(1440, 12000, 0xc2);
    expect(readJpegDimensions(jpeg)).toEqual({ width: 1440, height: 12000 });
  });

  it('returns null for non-JPEG bytes', () => {
    expect(readJpegDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
  });

  it('returns null when truncated before SOF', () => {
    const jpeg = buildMinimalJpeg(860, 480);
    expect(readJpegDimensions(jpeg.slice(0, 10))).toBeNull();
  });

  it('returns null when SOF dimensions are zero', () => {
    const jpeg = buildMinimalJpeg(0, 480);
    expect(readJpegDimensions(jpeg)).toBeNull();
  });
});
