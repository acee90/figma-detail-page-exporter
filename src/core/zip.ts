export interface StoreZipEntry {
  name: string;
  data: Uint8Array;
  crc32?: number;
  mtime?: Date;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function encodeUtf8(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
        i += 1;
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i] ?? 0;
    const lookup = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = lookup ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeUint16LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeUint32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

interface CentralRecord {
  nameBytes: Uint8Array;
  crc: number;
  size: number;
  dosTime: number;
  dosDate: number;
  localHeaderOffset: number;
}

export function buildStoreZipParts(entries: readonly StoreZipEntry[]): Uint8Array[] {
  if (entries.length > 0xffff) {
    throw new RangeError('ZIP 엔트리 개수가 65,535개를 초과했습니다.');
  }

  const parts: Uint8Array[] = [];
  const records: CentralRecord[] = [];
  let offset = 0;
  const fallbackDate = new Date();

  for (const entry of entries) {
    const nameBytes = encodeUtf8(entry.name);
    if (nameBytes.length > 0xffff) {
      throw new RangeError(`ZIP 파일명이 너무 깁니다: ${entry.name}`);
    }

    const size = entry.data.byteLength;
    if (offset + 30 + nameBytes.length + size > 0xffffffff) {
      throw new RangeError('ZIP 크기가 4 GiB 표준 한계를 초과했습니다.');
    }

    const crc = (entry.crc32 ?? crc32(entry.data)) >>> 0;
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? fallbackDate);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    writeUint32LE(localHeader, 0, 0x04034b50);
    writeUint16LE(localHeader, 4, 20); // version needed: 2.0
    writeUint16LE(localHeader, 6, 0x0800); // UTF-8 filename flag
    writeUint16LE(localHeader, 8, 0); // STORE (no compression)
    writeUint16LE(localHeader, 10, dosTime);
    writeUint16LE(localHeader, 12, dosDate);
    writeUint32LE(localHeader, 14, crc);
    writeUint32LE(localHeader, 18, size);
    writeUint32LE(localHeader, 22, size);
    writeUint16LE(localHeader, 26, nameBytes.length);
    writeUint16LE(localHeader, 28, 0);
    localHeader.set(nameBytes, 30);

    parts.push(localHeader);
    parts.push(entry.data);

    records.push({
      nameBytes,
      crc,
      size,
      dosTime,
      dosDate,
      localHeaderOffset: offset,
    });

    offset += localHeader.byteLength + size;
  }

  const cdOffset = offset;
  let cdSize = 0;

  for (const rec of records) {
    const cdHeader = new Uint8Array(46 + rec.nameBytes.length);
    writeUint32LE(cdHeader, 0, 0x02014b50);
    writeUint16LE(cdHeader, 4, 20); // version made by
    writeUint16LE(cdHeader, 6, 20); // version needed
    writeUint16LE(cdHeader, 8, 0x0800); // UTF-8 flag
    writeUint16LE(cdHeader, 10, 0); // STORE
    writeUint16LE(cdHeader, 12, rec.dosTime);
    writeUint16LE(cdHeader, 14, rec.dosDate);
    writeUint32LE(cdHeader, 16, rec.crc);
    writeUint32LE(cdHeader, 20, rec.size);
    writeUint32LE(cdHeader, 24, rec.size);
    writeUint16LE(cdHeader, 28, rec.nameBytes.length);
    writeUint16LE(cdHeader, 30, 0); // extra length
    writeUint16LE(cdHeader, 32, 0); // comment length
    writeUint16LE(cdHeader, 34, 0); // disk number start
    writeUint16LE(cdHeader, 36, 0); // internal attrs
    writeUint32LE(cdHeader, 38, 0); // external attrs
    writeUint32LE(cdHeader, 42, rec.localHeaderOffset);
    cdHeader.set(rec.nameBytes, 46);

    parts.push(cdHeader);
    cdSize += cdHeader.byteLength;
  }

  const eocd = new Uint8Array(22);
  writeUint32LE(eocd, 0, 0x06054b50);
  writeUint16LE(eocd, 4, 0);
  writeUint16LE(eocd, 6, 0);
  writeUint16LE(eocd, 8, records.length);
  writeUint16LE(eocd, 10, records.length);
  writeUint32LE(eocd, 12, cdSize);
  writeUint32LE(eocd, 16, cdOffset);
  writeUint16LE(eocd, 20, 0);

  parts.push(eocd);
  return parts;
}

const WINDOWS_RESERVED_BASENAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function sanitizeZipFilename(frameName: string): string {
  const replaced = frameName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  const withoutExt = replaced.replace(/\.zip$/i, '');
  let base = withoutExt.replace(/^[\s.]+|[\s.]+$/g, '');

  if (base.length > 120) {
    base = base.slice(0, 120).replace(/^[\s.]+|[\s.]+$/g, '');
  }

  if (base.length === 0 || WINDOWS_RESERVED_BASENAME.test(base)) {
    base = 'export';
  }

  return `${base}.zip`;
}
