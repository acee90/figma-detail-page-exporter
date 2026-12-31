import {
  COORD_EPSILON,
  expandBoxByMotion,
  hasMotionKeyframes,
  inspectGifBytes,
  isGifSignature,
  type AnalyzedImageFill,
  type DetectedImageFormat,
  type CutGuides,
  type LayerOutline,
  type GifInspectionResult,
  type ImageTransform,
  type LocalBox,
  type MotionBindings,
  type MotionLayer,
} from '../core';
import { isTempExportNode, type ExportRootNode } from './renderer';

const IMAGE_READ_CONCURRENCY = 4;
const MAX_OUTLINE_LAYERS = 400;
const OUTLINE_DEPTH = 2;
/** 섹션 경계로 볼 컨테이너의 최대 깊이와 최소 폭 비율 */
const SECTION_DEPTH = 3;
const FULL_WIDTH_RATIO = 0.9;

/** Sections taller than this are cut down to the animated area to keep the GIF small. */
const MAX_MOTION_SECTION_HEIGHT = 2160;

type Matrix2x3 = readonly [readonly [number, number, number], readonly [number, number, number]];

interface PaintOrderEntry {
  node: SceneNode;
  paintOrder: number;
  ancestorIds: Set<string>;
  clippedRenderBox: LocalBox | null;
  paintsPixels: boolean;
}

interface CollectedFillCandidate {
  sourceKey: string;
  node: SceneNode;
  nodeId: string;
  nodeName: string;
  nodeType: string;
  fillIndex: number;
  imageHash: string;
  isVideo: boolean;
  scaleMode: string;
  imageTransform: ImageTransform | null;
  layerWidth: number;
  layerHeight: number;
  localBox: LocalBox;
  hasNonAxisAlignedTransform: boolean;
  isSupportedNodeType: boolean;
  hasVisibleChildren: boolean;
  hasCornerRadius: boolean;
  hasVisibleStroke: boolean;
  hasVisibleEffects: boolean;
  hasUnsupportedBlendOrOpacity: boolean;
  hasMaskIssue: boolean;
  visibleBox: LocalBox | null;
  hasMultipleImageFills: boolean;
  hasVisibleFillAboveGif: boolean;
  hasImageRotationOrFilters: boolean;
  hasUnsupportedImageStroke: boolean;
  paintOrder: number;
}

export interface FrameSceneAnalysis {
  isRootAxisAligned: boolean;
  fills: AnalyzedImageFill[];
  mixedFillNodeNames: string[];
  unsupportedImageStrokeNodes: string[];
  layers: LayerOutline[];
  cutGuides: CutGuides;
}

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

function isAxisAlignedPositiveScale(t: Matrix2x3 | Transform): boolean {
  return (
    Math.abs(t[0][0] - 1) <= COORD_EPSILON &&
    Math.abs(t[0][1]) <= COORD_EPSILON &&
    Math.abs(t[1][0]) <= COORD_EPSILON &&
    Math.abs(t[1][1] - 1) <= COORD_EPSILON
  );
}

function getLocalBoxFromMatrix(rel: Matrix2x3, width: number, height: number): LocalBox {
  const xs = [
    rel[0][2],
    rel[0][0] * width + rel[0][2],
    rel[0][1] * height + rel[0][2],
    rel[0][0] * width + rel[0][1] * height + rel[0][2],
  ];
  const ys = [
    rel[1][2],
    rel[1][0] * width + rel[1][2],
    rel[1][1] * height + rel[1][2],
    rel[1][0] * width + rel[1][1] * height + rel[1][2],
  ];
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}

function getNodeLocalBox(rootInverse: Matrix2x3 | null, node: SceneNode): { box: LocalBox; axisAligned: boolean } {
  if (!rootInverse || !('absoluteTransform' in node)) {
    return {
      box: { left: 0, top: 0, right: node.width, bottom: node.height },
      axisAligned: true,
    };
  }
  const rel = multiplyTransforms(rootInverse, node.absoluteTransform);
  return {
    box: getLocalBoxFromMatrix(rel, node.width, node.height),
    axisAligned: isAxisAlignedPositiveScale(rel),
  };
}

function rectToLocalBox(rootInverse: Matrix2x3 | null, rect: Rect): LocalBox {
  if (!rootInverse) {
    return {
      left: rect.x,
      top: rect.y,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
    };
  }
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  const pts: ReadonlyArray<readonly [number, number]> = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [px, py] of pts) {
    const lx = rootInverse[0][0] * px + rootInverse[0][1] * py + rootInverse[0][2];
    const ly = rootInverse[1][0] * px + rootInverse[1][1] * py + rootInverse[1][2];
    left = Math.min(left, lx);
    top = Math.min(top, ly);
    right = Math.max(right, lx);
    bottom = Math.max(bottom, ly);
  }
  return { left, top, right, bottom };
}

function intersectBoxes(a: LocalBox, b: LocalBox): LocalBox | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left + COORD_EPSILON || bottom <= top + COORD_EPSILON) {
    return null;
  }
  return { left, top, right, bottom };
}

/** 맞닿은 레이어도 좌표 오차로 0.001px쯤 겹친다. 화면에 보이지 않는 겹침은 합성하지 않는다. */
const MIN_VISIBLE_OVERLAP_PX = 0.05;

export function boxesVisiblyOverlap(a: LocalBox, b: LocalBox): boolean {
  return (
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > MIN_VISIBLE_OVERLAP_PX &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > MIN_VISIBLE_OVERLAP_PX
  );
}

function clipBox(box: LocalBox, clipBoxes: readonly LocalBox[]): LocalBox | null {
  let visible: LocalBox | null = box;
  for (const clip of clipBoxes) {
    visible = intersectBoxes(visible, clip);
    if (!visible) {
      return null;
    }
  }
  return visible;
}

export function detectImageFormat(bytes: Uint8Array): DetectedImageFormat {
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

export async function runWithConcurrency<T, R>(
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

function isPaintVisible(paint: Paint | undefined): boolean {
  if (!paint || paint.visible === false) {
    return false;
  }
  return (paint.opacity ?? 1) > 0;
}

function visibleFillTypes(node: SceneNode): string[] {
  if (!('fills' in node)) return [];
  if (node.fills === figma.mixed) return ['MIXED'];
  return Array.isArray(node.fills)
    ? (node.fills as readonly Paint[]).filter((p) => isPaintVisible(p)).map((p) => p.type)
    : [];
}

function hasVisibleCornerRadius(node: SceneNode): boolean {
  if ('cornerRadius' in node) {
    if (node.cornerRadius === figma.mixed) {
      if ('topLeftRadius' in node) {
        return (
          node.topLeftRadius > COORD_EPSILON ||
          node.topRightRadius > COORD_EPSILON ||
          node.bottomLeftRadius > COORD_EPSILON ||
          node.bottomRightRadius > COORD_EPSILON
        );
      }
      return true;
    }
    if (typeof node.cornerRadius === 'number' && node.cornerRadius > COORD_EPSILON) {
      return true;
    }
  }
  return false;
}

function hasAnyVisibleStroke(node: SceneNode): boolean {
  if (!('strokes' in node) || !Array.isArray(node.strokes) || node.strokes.length === 0) {
    return false;
  }
  const hasVisiblePaint = node.strokes.some((stroke) => isPaintVisible(stroke));
  if (!hasVisiblePaint) {
    return false;
  }
  if ('strokeWeight' in node) {
    if (node.strokeWeight === figma.mixed) {
      return true;
    }
    return node.strokeWeight > 0;
  }
  return true;
}

function hasAnyVisibleEffects(node: SceneNode): boolean {
  if (!('effects' in node) || !Array.isArray(node.effects)) {
    return false;
  }
  return node.effects.some((effect) => effect.visible !== false);
}

function hasUnsupportedOpacityOrBlend(node: SceneNode): boolean {
  if ('opacity' in node && Math.abs(node.opacity - 1) > COORD_EPSILON) {
    return true;
  }
  if ('blendMode' in node) {
    const mode = node.blendMode;
    if (mode !== 'PASS_THROUGH' && mode !== 'NORMAL') {
      return true;
    }
  }
  return false;
}

function hasImageRotationOrFilterValues(paint: ImagePaint | VideoPaint): boolean {
  if (typeof paint.rotation === 'number' && Math.abs(paint.rotation) > COORD_EPSILON) {
    return true;
  }
  if (paint.filters) {
    for (const value of Object.values(paint.filters)) {
      if (typeof value === 'number' && Math.abs(value) > COORD_EPSILON) {
        return true;
      }
    }
  }
  return false;
}

function nodePaintsVisiblePixels(node: SceneNode): boolean {
  if ('isMask' in node && node.isMask) {
    return false;
  }
  const isContainer = 'children' in node;
  if (!isContainer) {
    return true;
  }
  const hasFill =
    'fills' in node &&
    (node.fills === figma.mixed ||
      (Array.isArray(node.fills) && node.fills.some((paint) => isPaintVisible(paint))));
  return hasFill || hasAnyVisibleStroke(node) || hasAnyVisibleEffects(node);
}

function getChildrenInPaintOrder(node: ChildrenMixin): readonly SceneNode[] {
  const children = node.children;
  if (
    'layoutMode' in node &&
    node.layoutMode !== 'NONE' &&
    'itemReverseZIndex' in node &&
    node.itemReverseZIndex === true
  ) {
    return [...children].reverse();
  }
  return children;
}

function hasPrecedingVisibleMaskSibling(node: SceneNode): boolean {
  const parent = node.parent;
  if (!parent || !('children' in parent)) {
    return false;
  }
  for (const sibling of parent.children) {
    if (sibling.id === node.id) {
      break;
    }
    if ('visible' in sibling && !sibling.visible) {
      continue;
    }
    if ('isMask' in sibling && sibling.isMask) {
      return true;
    }
  }
  return false;
}

function hasVisibleChildren(node: SceneNode): boolean {
  if (!('children' in node)) {
    return false;
  }
  return node.children.some((child) => !('visible' in child) || child.visible);
}

function computeClippedRenderBox(
  rootInverse: Matrix2x3 | null,
  node: SceneNode,
  clipBoxes: readonly LocalBox[],
): LocalBox | null {
  if (!('absoluteRenderBounds' in node) || !node.absoluteRenderBounds) {
    return null;
  }
  return clipBox(rectToLocalBox(rootInverse, node.absoluteRenderBounds), clipBoxes);
}

/** Returns a node's Motion keyframes, or null when it has none or this Figma version lacks the beta API. */
export function readMotion(node: SceneNode): MotionBindings | null {
  try {
    const animations: unknown = node.animations;
    return hasMotionKeyframes(animations) ? (animations as MotionBindings) : null;
  } catch {
    return null;
  }
}

/**
 * Finds layers animated on the Motion timeline. Unlike the image walk, this keeps layers at 0% opacity,
 * because fade-in animations usually rest there.
 */
export function collectMotionLayers(root: ExportRootNode): MotionLayer[] {
  const rootInverse = invertTransform(root.absoluteTransform);
  const layers: MotionLayer[] = [];

  function walk(node: SceneNode, clips: readonly LocalBox[], section: LocalBox | null): void {
    if (isTempExportNode(node) || !node.visible) {
      return;
    }
    const { box } = getNodeLocalBox(rootInverse, node);
    const visibleBox = clipBox(box, clips);
    const isSection =
      visibleBox !== null &&
      visibleBox.left <= 0.5 + COORD_EPSILON &&
      visibleBox.right >= root.width - 0.5 - COORD_EPSILON &&
      visibleBox.bottom - visibleBox.top <= MAX_MOTION_SECTION_HEIGHT;
    const nextSection = isSection ? visibleBox : section;

    const motion = readMotion(node);
    if (motion) {
      const renderBounds = 'absoluteRenderBounds' in node ? node.absoluteRenderBounds : null;
      const restBox = renderBounds ? rectToLocalBox(rootInverse, renderBounds) : box;
      const motionBox = clipBox(expandBoxByMotion(restBox, motion), clips);
      if (motionBox) {
        layers.push({
          nodeId: node.id,
          nodeName: node.name,
          motionBox,
          sectionBox: nextSection,
        });
      }
    }

    if ('children' in node) {
      const nextClips =
        'clipsContent' in node && node.clipsContent
          ? [...clips, motion ? expandBoxByMotion(box, motion) : box]
          : clips;
      for (const child of node.children) {
        walk(child, nextClips, nextSection);
      }
    }
  }

  // Slices never extend past the frame's sides, so off-frame layers cannot add rows.
  const frameBox: LocalBox = { left: -Infinity, top: 0, right: Infinity, bottom: root.height };
  for (const child of root.children) {
    walk(child, [frameBox], null);
  }
  return layers;
}

export async function analyzeFrameScene(root: ExportRootNode): Promise<FrameSceneAnalysis> {
  const isRootAxisAligned = isAxisAlignedPositiveScale(root.absoluteTransform);
  const rootInverse = invertTransform(root.absoluteTransform);

  const candidates: CollectedFillCandidate[] = [];
  const mixedFillNodeNames: string[] = [];
  const imageStrokeCandidates: Array<{ nodeName: string; imageHash: string }> = [];
  const paintEntries: PaintOrderEntry[] = [];
  const layers: LayerOutline[] = [];
  const sectionEdges = new Map<string, { y: number; depth: number }>();
  const contentSpans = new Map<string, readonly [number, number]>();
  let paintCounter = 0;

  function walk(
    node: SceneNode,
    ancestors: SceneNode[],
    clipBoxes: LocalBox[],
  ): void {
    if (isTempExportNode(node)) {
      return;
    }
    if ('visible' in node && !node.visible) {
      return;
    }
    if ('opacity' in node && node.opacity === 0) {
      return;
    }

    const paintOrder = ++paintCounter;
    const isRoot = node.id === root.id;
    const ancestorIds = new Set(ancestors.map((a) => a.id));

    if (!isRoot) {
      paintEntries.push({
        node,
        paintOrder,
        ancestorIds,
        clippedRenderBox: computeClippedRenderBox(rootInverse, node, clipBoxes),
        paintsPixels: nodePaintsVisiblePixels(node),
      });
    }

    const internalAncestors = isRoot ? [] : ancestors.filter((a) => a.id !== root.id);
    const { box: localBox, axisAligned: nodeAxisAligned } = getNodeLocalBox(rootInverse, node);

    const fillTypes = visibleFillTypes(node);
    const isContainer = 'children' in node;
    const isFullWidth = localBox.right - localBox.left >= root.width * FULL_WIDTH_RATIO;
    if (!isRoot && isContainer && isFullWidth && ancestors.length <= SECTION_DEPTH) {
      for (const y of [localBox.top, localBox.bottom]) {
        const key = `${Math.round(y)}:${ancestors.length}`;
        sectionEdges.set(key, { y: Math.round(y), depth: ancestors.length });
      }
    }
    if (!isRoot && nodePaintsVisiblePixels(node)) {
      // 폭을 채우는 단색·그라디언트 배경은 어디서 잘라도 끊겨 보이지 않는다.
      const isPlainBackground =
        isFullWidth &&
        (isContainer || node.type === 'RECTANGLE') &&
        fillTypes.every((t) => t === 'SOLID' || t.startsWith('GRADIENT'));
      const span = isPlainBackground ? null : computeClippedRenderBox(rootInverse, node, clipBoxes);
      if (span && span.bottom > span.top) {
        const pair = [Math.round(span.top * 100) / 100, Math.round(span.bottom * 100) / 100] as const;
        contentSpans.set(pair.join(':'), pair);
      }
    }
    const hasMedia = fillTypes.some((t) => t === 'IMAGE' || t === 'VIDEO' || t === 'MIXED');
    if ((hasMedia || ancestors.length <= OUTLINE_DEPTH) && layers.length < MAX_OUTLINE_LAYERS) {
      layers.push({
        id: node.id,
        type: node.type,
        depth: ancestors.length,
        ...localBox,
        fills: fillTypes,
      });
    }

    if ('strokes' in node && Array.isArray(node.strokes)) {
      for (const stroke of node.strokes) {
        if (isPaintVisible(stroke) && stroke.type === 'IMAGE' && stroke.imageHash) {
          imageStrokeCandidates.push({
            nodeName: node.name,
            imageHash: stroke.imageHash,
          });
        }
      }
    }

    if ('fills' in node && !isRoot) {
      const fills = node.fills;
      if (fills === figma.mixed) {
        mixedFillNodeNames.push(node.name);
      } else if (Array.isArray(fills)) {
        const visibleImageFillIndices: number[] = [];
        for (let i = 0; i < fills.length; i += 1) {
          const paint = fills[i];
          if (
            isPaintVisible(paint) &&
            ((paint?.type === 'IMAGE' && paint.imageHash) || paint?.type === 'VIDEO')
          ) {
            visibleImageFillIndices.push(i);
          }
        }

        if (visibleImageFillIndices.length > 0) {
          const hasMultipleImageFills = visibleImageFillIndices.length > 1;
          const ancestorAxisAligned = internalAncestors.every((anc) =>
            getNodeLocalBox(rootInverse, anc).axisAligned,
          );
          const hasNonAxisAlignedTransform = !nodeAxisAligned || !ancestorAxisAligned;
          const isSupportedNodeType = node.type === 'RECTANGLE' || node.type === 'FRAME';
          const nodeVisibleChildren = hasVisibleChildren(node);
          const hasCornerRadius =
            hasVisibleCornerRadius(node) || internalAncestors.some((a) => hasVisibleCornerRadius(a));
          const hasVisibleStroke =
            hasAnyVisibleStroke(node) || internalAncestors.some((a) => hasAnyVisibleStroke(a));
          const hasVisibleEffects =
            hasAnyVisibleEffects(node) || internalAncestors.some((a) => hasAnyVisibleEffects(a));
          const hasUnsupportedBlendOrOpacity =
            hasUnsupportedOpacityOrBlend(node) ||
            internalAncestors.some((a) => hasUnsupportedOpacityOrBlend(a));
          const hasMaskIssue =
            ('isMask' in node && node.isMask === true) ||
            hasPrecedingVisibleMaskSibling(node) ||
            internalAncestors.some(
              (a) => ('isMask' in a && a.isMask === true) || hasPrecedingVisibleMaskSibling(a),
            );
          const visibleBox = clipBox(localBox, clipBoxes);
          const hasUnsupportedImageStroke =
            'strokes' in node &&
            Array.isArray(node.strokes) &&
            node.strokes.some((stroke) => isPaintVisible(stroke) && stroke.type === 'IMAGE');

          for (const fillIndex of visibleImageFillIndices) {
            const paint = fills[fillIndex] as ImagePaint | VideoPaint;
            const isVideo = paint.type === 'VIDEO';
            const cropTransform = isVideo ? paint.videoTransform : paint.imageTransform;
            let hasVisibleFillAboveGif = false;
            for (let above = fillIndex + 1; above < fills.length; above += 1) {
              if (isPaintVisible(fills[above])) {
                hasVisibleFillAboveGif = true;
                break;
              }
            }

            candidates.push({
              sourceKey: `${node.id}:${fillIndex}`,
              node,
              nodeId: node.id,
              nodeName: node.name,
              nodeType: node.type,
              fillIndex,
              imageHash: (isVideo ? paint.videoHash : paint.imageHash) ?? '',
              isVideo,
              scaleMode: paint.scaleMode,
              imageTransform: paint.scaleMode === 'CROP' && cropTransform ? cropTransform : null,
              layerWidth: node.width,
              layerHeight: node.height,
              localBox,
              hasNonAxisAlignedTransform,
              isSupportedNodeType,
              hasVisibleChildren: nodeVisibleChildren,
              hasCornerRadius,
              hasVisibleStroke,
              hasVisibleEffects,
              hasUnsupportedBlendOrOpacity,
              hasMaskIssue,
              visibleBox,
              hasMultipleImageFills,
              hasVisibleFillAboveGif,
              hasImageRotationOrFilters: hasImageRotationOrFilterValues(paint),
              hasUnsupportedImageStroke,
              paintOrder,
            });
          }
        }
      }
    }

    if ('children' in node) {
      const nextAncestors = [...ancestors, node];
      const nextClips = [...clipBoxes];
      if (!isRoot && 'clipsContent' in node && node.clipsContent) {
        nextClips.push(localBox);
      }
      for (const child of getChildrenInPaintOrder(node)) {
        walk(child, nextAncestors, nextClips);
      }
    }
  }

  walk(root, [], []);

  const uniqueHashes = Array.from(
    new Set([
      // 영상은 Figma가 원본 바이트를 주지 않는다. 사용자가 원본 파일을 지정한다.
      ...candidates.filter((c) => !c.isVideo).map((c) => c.imageHash),
      ...imageStrokeCandidates.map((s) => s.imageHash),
    ].filter((h) => h.length > 0)),
  );

  interface CachedImageInfo {
    byteLength: number | null;
    detectedFormat: DetectedImageFormat | null;
    gifInspection: GifInspectionResult | null;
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

  const unsupportedImageStrokeNodeSet = new Set<string>();
  for (const strokeCandidate of imageStrokeCandidates) {
    const info = cache.get(strokeCandidate.imageHash);
    if (info?.detectedFormat === 'GIF') {
      unsupportedImageStrokeNodeSet.add(strokeCandidate.nodeName);
    }
  }

  const fills: AnalyzedImageFill[] = candidates.map((c) => {
    const info = c.isVideo ? undefined : cache.get(c.imageHash);
    const occludingNames: string[] = [];
    const seenOccluding = new Set<string>();

    for (const entry of paintEntries) {
      if (entry.paintOrder <= c.paintOrder) {
        continue;
      }
      if (!entry.paintsPixels || !entry.clippedRenderBox) {
        continue;
      }
      if (entry.node.id === c.nodeId || entry.ancestorIds.has(c.nodeId)) {
        continue;
      }
      if (c.visibleBox && boxesVisiblyOverlap(c.visibleBox, entry.clippedRenderBox)) {
        if (!seenOccluding.has(entry.node.name)) {
          seenOccluding.add(entry.node.name);
          occludingNames.push(entry.node.name);
        }
      }
    }

    return {
      sourceKey: c.sourceKey,
      nodeId: c.nodeId,
      nodeName: c.nodeName,
      nodeType: c.nodeType,
      fillIndex: c.fillIndex,
      imageHash: c.imageHash,
      scaleMode: c.scaleMode,
      imageTransform: c.imageTransform,
      layerWidth: c.layerWidth,
      layerHeight: c.layerHeight,
      localLeft: c.localBox.left,
      localTop: c.localBox.top,
      localRight: c.localBox.right,
      localBottom: c.localBox.bottom,
      hasNonAxisAlignedTransform: c.hasNonAxisAlignedTransform,
      isSupportedNodeType: c.isSupportedNodeType,
      hasVisibleChildren: c.hasVisibleChildren,
      hasCornerRadius: c.hasCornerRadius,
      hasVisibleStroke: c.hasVisibleStroke,
      hasVisibleEffects: c.hasVisibleEffects,
      hasUnsupportedBlendOrOpacity: c.hasUnsupportedBlendOrOpacity,
      hasMaskIssue: c.hasMaskIssue,
      visibleBox: c.visibleBox,
      hasMultipleImageFills: c.hasMultipleImageFills,
      hasVisibleFillAboveGif: c.hasVisibleFillAboveGif,
      hasImageRotationOrFilters: c.hasImageRotationOrFilters,
      hasUnsupportedImageStroke: c.hasUnsupportedImageStroke,
      occludingLayerNames: occludingNames,
      byteLength: info?.byteLength ?? null,
      detectedFormat: c.isVideo ? 'VIDEO' : (info?.detectedFormat ?? null),
      gifInspection: info?.gifInspection ?? null,
      readError: info?.readError ?? null,
    };
  });

  return {
    isRootAxisAligned,
    fills,
    mixedFillNodeNames,
    unsupportedImageStrokeNodes: Array.from(unsupportedImageStrokeNodeSet),
    layers,
    cutGuides: {
      sectionEdges: [...sectionEdges.values()],
      content: [...contentSpans.values()],
    },
  };
}

function hashStringStep(h: number, str: string): number {
  let out = h >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    out ^= str.charCodeAt(i);
    out = Math.imul(out, 0x01000193) >>> 0;
  }
  return out;
}

function hashNumberStep(h: number, n: number): number {
  return hashStringStep(h, Number.isFinite(n) ? n.toFixed(4) : 'NaN');
}

/**
 * Computes a deterministic snapshot hash of the target frame tree and its resolved variable modes.
 */
export function computeFrameSnapshotHash(root: ExportRootNode): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;

  const mix = (token: string): void => {
    h1 = hashStringStep(h1, token);
    h2 = hashStringStep(h2 ^ 0x55555555, token);
  };
  const mixNum = (n: number): void => {
    h1 = hashNumberStep(h1, n);
    h2 = hashNumberStep(h2, n);
  };

  const modes = Object.entries(root.resolvedVariableModes).sort(([a], [b]) => a.localeCompare(b));
  for (const [colId, modeId] of modes) {
    mix(`${colId}=${modeId}`);
  }

  function hashPaints(paints: ReadonlyArray<Paint> | PluginAPI['mixed']): void {
    if (paints === figma.mixed) {
      mix('mixed');
      return;
    }
    mix(`len:${paints.length}`);
    for (const p of paints) {
      mix(p.type);
      mix(String(p.visible ?? true));
      mixNum(p.opacity ?? 1);
      mix(p.blendMode ?? 'NORMAL');
      if (p.type === 'SOLID') {
        mixNum(p.color.r);
        mixNum(p.color.g);
        mixNum(p.color.b);
      } else if (p.type === 'IMAGE') {
        mix(p.imageHash ?? 'null');
        mix(p.scaleMode);
        mixNum(p.rotation ?? 0);
        for (const v of (p.imageTransform ?? []).flat()) {
          mixNum(v);
        }
      } else if (p.type === 'VIDEO') {
        mix(p.videoHash ?? 'null');
        mix(p.scaleMode);
        mixNum(p.rotation ?? 0);
        for (const v of (p.videoTransform ?? []).flat()) {
          mixNum(v);
        }
      }
    }
  }

  function walk(node: SceneNode): void {
    if (isTempExportNode(node)) {
      return;
    }
    mix(node.id);
    mix(node.type);
    mix(node.name);
    if ('visible' in node) mix(String(node.visible));
    if ('opacity' in node) mixNum(node.opacity);
    if ('blendMode' in node) mix(String(node.blendMode));
    mixNum(node.x);
    mixNum(node.y);
    mixNum(node.width);
    mixNum(node.height);
    if ('absoluteTransform' in node) {
      for (const row of node.absoluteTransform) {
        for (const v of row) {
          mixNum(v);
        }
      }
    }
    const motion = readMotion(node);
    if (motion) mix(JSON.stringify(motion));
    if ('clipsContent' in node) mix(String(node.clipsContent));
    if ('isMask' in node) mix(String(node.isMask));
    if ('itemReverseZIndex' in node) mix(String(node.itemReverseZIndex));
    if ('cornerRadius' in node) {
      mix(node.cornerRadius === figma.mixed ? 'mixed' : String(node.cornerRadius));
    }
    if ('fills' in node) hashPaints(node.fills);
    if ('strokes' in node) hashPaints(node.strokes);
    if ('effects' in node && Array.isArray(node.effects)) {
      for (const eff of node.effects) {
        mix(`${eff.type}:${eff.visible !== false}`);
      }
    }
    if (node.type === 'TEXT') {
      mix(node.characters);
    }
    if ('children' in node) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(root);
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
