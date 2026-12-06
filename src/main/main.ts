import {
  inspectGifBytes,
  isGifSignature,
  type AnalyzedImageFill,
  type DetectedImageFormat,
  type MainToUiMessage,
  type SelectionReport,
  type UiToMainMessage,
} from '../core';
import { createT01Fixtures } from './fixtures';

const IMAGE_READ_CONCURRENCY = 4;

type Matrix2x3 = readonly [readonly [number, number, number], readonly [number, number, number]];

function invertTransform(t: Transform): Matrix2x3 | null {
  const a = t[0][0];
  const b = t[0][1];
  const tx = t[0][2];
  const c = t[1][0];
  const d = t[1][1];
  const ty = t[1][2];

  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) {
    return null;
  }

  const invDet = 1 / det;
  const ia = d * invDet;
  const ib = -b * invDet;
  const ic = -c * invDet;
  const id = a * invDet;
  return [
    [ia, ib, -(ia * tx + ib * ty)],
    [ic, id, -(ic * tx + id * ty)],
  ];
}

function multiplyTransforms(a: Matrix2x3, b: Transform): Matrix2x3 {
  return [
    [
      a[0][0] * b[0][0] + a[0][1] * b[1][0],
      a[0][0] * b[0][1] + a[0][1] * b[1][1],
      a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2],
    ],
    [
      a[1][0] * b[0][0] + a[1][1] * b[1][0],
      a[1][0] * b[0][1] + a[1][1] * b[1][1],
      a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2],
    ],
  ];
}

function getLocalBounds(
  rootInverse: Matrix2x3 | null,
  node: SceneNode,
): { top: number; bottom: number } {
  if (!rootInverse || !('absoluteTransform' in node)) {
    return { top: 0, bottom: node.height };
  }
  const rel = multiplyTransforms(rootInverse, node.absoluteTransform);
  const w = node.width;
  const h = node.height;
  const ys = [
    rel[1][2],
    rel[1][0] * w + rel[1][2],
    rel[1][1] * h + rel[1][2],
    rel[1][0] * w + rel[1][1] * h + rel[1][2],
  ];
  return {
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

function detectImageFormat(bytes: Uint8Array): DetectedImageFormat {
  if (isGifSignature(bytes)) {
    return 'GIF';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'PNG';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPEG';
  }
  return 'UNKNOWN';
}

interface RawFillCandidate {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  fillIndex: number;
  imageHash: string;
  scaleMode: string;
  layerWidth: number;
  layerHeight: number;
  localTop: number;
  localBottom: number;
}

function collectVisibleImageFills(
  root: FrameNode,
): { candidates: RawFillCandidate[]; mixedFillNodeNames: string[] } {
  const candidates: RawFillCandidate[] = [];
  const mixedFillNodeNames: string[] = [];
  const rootInverse = invertTransform(root.absoluteTransform);

  function walk(node: SceneNode): void {
    if ('visible' in node && !node.visible) {
      return;
    }
    if ('opacity' in node && node.opacity === 0) {
      return;
    }

    if ('fills' in node) {
      const fills = node.fills;
      if (fills === figma.mixed) {
        mixedFillNodeNames.push(node.name);
      } else if (Array.isArray(fills)) {
        const bounds = getLocalBounds(rootInverse, node);
        for (let i = 0; i < fills.length; i += 1) {
          const paint = fills[i];
          if (!paint || paint.visible === false || (paint.opacity ?? 1) === 0) {
            continue;
          }
          if (paint.type === 'IMAGE' && paint.imageHash) {
            candidates.push({
              nodeId: node.id,
              nodeName: node.name,
              nodeType: node.type,
              fillIndex: i,
              imageHash: paint.imageHash,
              scaleMode: paint.scaleMode,
              layerWidth: node.width,
              layerHeight: node.height,
              localTop: bounds.top,
              localBottom: bounds.bottom,
            });
          }
        }
      }
    }

    if ('children' in node) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(root);
  return { candidates, mixedFillNodeNames };
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runNext(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item);
      }
    }
  }

  const poolSize = Math.min(limit, items.length);
  const runners: Promise<void>[] = [];
  for (let i = 0; i < poolSize; i += 1) {
    runners.push(runNext());
  }
  await Promise.all(runners);
  return results;
}

function postToUi(message: MainToUiMessage): void {
  figma.ui.postMessage(message);
}

let activeAnalysisId = 0;

async function analyzeSelection(): Promise<void> {
  const analysisId = ++activeAnalysisId;
  const selection = figma.currentPage.selection;

  if (selection.length === 0) {
    postToUi({
      type: 'selection-report',
      report: {
        status: 'empty',
        message: '상세페이지 프레임을 하나 선택하세요.',
        selectedNodeType: null,
        frameId: null,
        frameName: null,
        frameWidth: null,
        frameHeight: null,
        frameCanvasX: null,
        frameCanvasY: null,
        hasFractionalCanvasOrigin: false,
        fills: [],
        mixedFillNodeNames: [],
      },
    });
    return;
  }

  if (selection.length > 1) {
    postToUi({
      type: 'selection-report',
      report: {
        status: 'multiple',
        message: '상세페이지 프레임을 하나만 선택하세요.',
        selectedNodeType: null,
        frameId: null,
        frameName: null,
        frameWidth: null,
        frameHeight: null,
        frameCanvasX: null,
        frameCanvasY: null,
        hasFractionalCanvasOrigin: false,
        fills: [],
        mixedFillNodeNames: [],
      },
    });
    return;
  }

  const node = selection[0];
  if (!node || node.type !== 'FRAME') {
    postToUi({
      type: 'selection-report',
      report: {
        status: 'not-frame',
        message: '상세페이지 프레임을 하나 선택하세요.',
        selectedNodeType: node?.type ?? null,
        frameId: null,
        frameName: null,
        frameWidth: null,
        frameHeight: null,
        frameCanvasX: null,
        frameCanvasY: null,
        hasFractionalCanvasOrigin: false,
        fills: [],
        mixedFillNodeNames: [],
      },
    });
    return;
  }

  const canvasX = node.absoluteTransform[0][2];
  const canvasY = node.absoluteTransform[1][2];
  const hasFractionalCanvasOrigin =
    Math.abs(canvasX - Math.round(canvasX)) > 1e-4 ||
    Math.abs(canvasY - Math.round(canvasY)) > 1e-4;

  const { candidates, mixedFillNodeNames } = collectVisibleImageFills(node);
  const uniqueHashes = Array.from(new Set(candidates.map((c) => c.imageHash)));

  interface CachedImageInfo {
    byteLength: number | null;
    detectedFormat: DetectedImageFormat | null;
    gifInspection: AnalyzedImageFill['gifInspection'];
    readError: string | null;
  }

  const cache = new Map<string, CachedImageInfo>();
  await runWithConcurrency(uniqueHashes, IMAGE_READ_CONCURRENCY, async (hash) => {
    try {
      const img = figma.getImageByHash(hash);
      if (!img) {
        cache.set(hash, {
          byteLength: null,
          detectedFormat: null,
          gifInspection: null,
          readError: 'figma.getImageByHash()가 null을 반환했습니다.',
        });
        return;
      }
      const bytes = await img.getBytesAsync();
      const detectedFormat = detectImageFormat(bytes);
      const gifInspection = detectedFormat === 'GIF' ? inspectGifBytes(bytes) : null;
      cache.set(hash, {
        byteLength: bytes.byteLength,
        detectedFormat,
        gifInspection,
        readError: null,
      });
    } catch (err) {
      cache.set(hash, {
        byteLength: null,
        detectedFormat: null,
        gifInspection: null,
        readError: err instanceof Error ? err.message : String(err),
      });
    }
  });

  if (analysisId !== activeAnalysisId) {
    return;
  }

  const analyzedFills: AnalyzedImageFill[] = candidates.map((c) => {
    const info = cache.get(c.imageHash);
    return {
      nodeId: c.nodeId,
      nodeName: c.nodeName,
      nodeType: c.nodeType,
      fillIndex: c.fillIndex,
      imageHash: c.imageHash,
      scaleMode: c.scaleMode,
      layerWidth: c.layerWidth,
      layerHeight: c.layerHeight,
      localTop: c.localTop,
      localBottom: c.localBottom,
      byteLength: info?.byteLength ?? null,
      detectedFormat: info?.detectedFormat ?? null,
      gifInspection: info?.gifInspection ?? null,
      readError: info?.readError ?? null,
    };
  });

  const report: SelectionReport = {
    status: 'ok',
    message:
      analyzedFills.length > 0
        ? `가시 이미지 채우기 ${analyzedFills.length}건을 감지했습니다.`
        : '가시 이미지 채우기가 없는 정적 프레임입니다.',
    selectedNodeType: node.type,
    frameId: node.id,
    frameName: node.name,
    frameWidth: node.width,
    frameHeight: node.height,
    frameCanvasX: canvasX,
    frameCanvasY: canvasY,
    hasFractionalCanvasOrigin,
    fills: analyzedFills,
    mixedFillNodeNames,
  };

  postToUi({ type: 'selection-report', report });
}

figma.showUI(__html__, {
  width: 420,
  height: 640,
  themeColors: true,
});

figma.on('selectionchange', () => {
  void analyzeSelection();
});

figma.ui.onmessage = async (rawMsg: unknown) => {
  const msg = rawMsg as UiToMainMessage | null;
  if (!msg || typeof msg !== 'object') {
    return;
  }

  try {
    switch (msg.type) {
      case 'ready':
      case 'analyze-selection':
        await analyzeSelection();
        break;
      case 'create-t01-fixtures': {
        const created = await createT01Fixtures();
        postToUi({
          type: 'fixtures-created',
          pageName: created.pageName,
          frames: created.frames,
          warnings: created.warnings,
        });
        await analyzeSelection();
        break;
      }
      case 'request-image-bytes': {
        try {
          const img = figma.getImageByHash(msg.imageHash);
          if (!img) {
            postToUi({
              type: 'image-bytes-response',
              imageHash: msg.imageHash,
              nodeName: msg.nodeName,
              bytes: null,
              error: 'figma.getImageByHash()가 null을 반환했습니다.',
            });
            return;
          }
          const bytes = await img.getBytesAsync();
          postToUi({
            type: 'image-bytes-response',
            imageHash: msg.imageHash,
            nodeName: msg.nodeName,
            bytes,
            error: null,
          });
        } catch (err) {
          postToUi({
            type: 'image-bytes-response',
            imageHash: msg.imageHash,
            nodeName: msg.nodeName,
            bytes: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        break;
      }
    }
  } catch (err) {
    postToUi({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
