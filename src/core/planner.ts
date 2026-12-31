import type { GifInspectionResult, GifTransparencyIssue } from './gif';
import {
  buildMotionIntervals,
  MOTION_GIF_MAX_HEIGHT,
  MOTION_GIF_MAX_WIDTH,
  type MotionLayer,
} from './motion';
import { sanitizeZipFilename } from './zip';

export const COORD_EPSILON = 1e-4;
export const MAX_FRAME_WIDTH = 16_000;
export const MAX_VERIFIED_JPEG_HEIGHT = 16_000;
export const MAX_JPEG_PIXEL_AREA = 32_000_000;
export const MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;

/** 'motion' slices have no source file: Figma renders their Motion timeline to a GIF. */
export type GifSourceKind = 'auto' | 'manual' | 'motion';
export type StaticExportFormat = 'JPG' | 'PNG';

/** Clip boundaries within this distance of the layer edge are treated as rounding noise. */
export const CLIP_TOLERANCE_PX = 0.5;

/** A box in root-frame coordinates. */
export interface LocalBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** CROP fill mapping from layer unit space to image unit space: image = scale * layer + offset. */
export interface FillCropTransform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

/** Integer rect in GIF pixels. May extend past the image, where it is transparent. */
export interface GifSourceCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How to export a vertically clipped GIF: only its visible part, or the whole layer. */
export type GifClipMode = 'visible' | 'full';

export interface ClippedGif {
  sourceKey: string;
  nodeId: string;
  nodeName: string;
  mode: GifClipMode;
  clippedTop: number;
  clippedBottom: number;
  visibleHeight: number;
  fullHeight: number;
}

export interface GifPlacementInput {
  sourceKey: string;
  nodeId: string;
  nodeName: string;
  nodeType: string;
  fillIndex: number;
  imageHash: string;
  sourceKind: GifSourceKind;
  manualFileName: string | null;
  hasNonAxisAlignedTransform: boolean;
  localLeft: number;
  localTop: number;
  localRight: number;
  localBottom: number;
  isSupportedNodeType: boolean;
  hasVisibleChildren: boolean;
  hasCornerRadius: boolean;
  hasVisibleStroke: boolean;
  hasVisibleEffects: boolean;
  hasUnsupportedBlendOrOpacity: boolean;
  hasMaskIssue: boolean;
  /** Part of the layer left visible by clipping ancestors, or null when fully hidden. */
  visibleBox: LocalBox | null;
  /** Null unless scaleMode is CROP with an axis-aligned, unflipped transform. */
  cropTransform: FillCropTransform | null;
  /** Defaults to 'visible'. Only used when the layer is vertically clipped. */
  clipMode?: GifClipMode;
  hasMultipleImageFills: boolean;
  hasVisibleFillAboveGif: boolean;
  scaleMode: string;
  hasImageRotationOrFilters: boolean;
  hasUnsupportedImageStroke: boolean;
  occludingLayerNames: readonly string[];
  gifInspection: GifInspectionResult | null;
  readError: string | null;
}

export interface PlanIssue {
  severity: 'error' | 'warning';
  code: string;
  nodeId: string | null;
  nodeName: string | null;
  sourceKey: string | null;
  message: string;
  canManualMatch?: boolean;
}

export type ExportPlanItem =
  | {
      kind: 'jpeg';
      index: number;
      filename: string;
      width: number;
      height: number;
      top: number;
      bottom: number;
      warnings: string[];
      autoSplitByLimit: boolean;
    }
  | {
      kind: 'gif';
      index: number;
      filename: string;
      width: number;
      height: number;
      top: number;
      bottom: number;
      warnings: string[];
      gifWidth: number;
      gifHeight: number;
      sourceKey: string;
      nodeId: string;
      nodeName: string;
      fillIndex: number;
      imageHash: string;
      sourceKind: GifSourceKind;
      manualFileName: string | null;
      hasOverlay: boolean;
      hasTransparency: boolean;
      /** Set when the layer is vertically clipped: the GIF region to export. */
      sourceCrop: GifSourceCrop | null;
      /** Height of the exported GIF in frame px. Exceeds "height" when a clipped GIF is exported whole. */
      gifFrameHeight: number;
      /** Distance in frame px from the exported GIF's top edge to this slice's top. */
      sliceOffsetY: number;
    };

export interface ExportPlanInput {
  frameName: string;
  frameWidth: number;
  frameHeight: number;
  isRootAxisAligned: boolean;
  gifCandidates: readonly GifPlacementInput[];
  motionLayers?: readonly MotionLayer[];
  isRootAnimated?: boolean;
  unsupportedImageStrokeNodes?: readonly string[];
  maxStaticHeight: number | null;
  verifiedMaxJpegHeight?: number;
  unconfirmedManualSourceKeys?: readonly string[];
  scale?: number;
  staticFormat?: StaticExportFormat;
  splitGifs?: boolean;
}

export interface ExportPlan {
  canExport: boolean;
  zipFilename: string;
  frameWidth: number;
  frameHeight: number;
  scale: number;
  staticFormat: StaticExportFormat;
  outputWidth: number;
  verifiedMaxJpegHeight: number;
  effectiveMaxJpegHeight: number;
  userMaxStaticHeight: number | null;
  autoSplitOccurred: boolean;
  items: ExportPlanItem[];
  clippedGifs: ClippedGif[];
  errors: PlanIssue[];
  warnings: PlanIssue[];
}

interface ValidatedGifInterval {
  candidate: GifPlacementInput;
  top: number;
  bottom: number;
  gifWidth: number;
  gifHeight: number;
  sourceCrop: GifSourceCrop | null;
  gifFrameHeight: number;
  sliceOffsetY: number;
  warnings: string[];
}

function isNearInteger(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value - Math.round(value)) <= COORD_EPSILON;
}

/**
 * Maps the visible part of a layer back to GIF pixels, following the fill's scale mode.
 * Returns null when the fill mapping is unknown.
 */
export function computeGifSourceCrop(
  layer: LocalBox,
  visible: LocalBox,
  gifWidth: number,
  gifHeight: number,
  scaleMode: string,
  cropTransform: FillCropTransform | null,
): GifSourceCrop | null {
  const layerW = layer.right - layer.left;
  const layerH = layer.bottom - layer.top;
  if (layerW <= 0 || layerH <= 0) {
    return null;
  }

  // GIF pixels per layer pixel, and the GIF pixel at the layer's top-left corner.
  let perX: number;
  let perY: number;
  let originX: number;
  let originY: number;
  if (scaleMode === 'CROP') {
    if (!cropTransform) {
      return null;
    }
    perX = (cropTransform.scaleX * gifWidth) / layerW;
    perY = (cropTransform.scaleY * gifHeight) / layerH;
    originX = cropTransform.offsetX * gifWidth;
    originY = cropTransform.offsetY * gifHeight;
  } else if (scaleMode === 'FILL' || scaleMode === 'FIT') {
    const pick = scaleMode === 'FILL' ? Math.min : Math.max;
    perX = pick(gifWidth / layerW, gifHeight / layerH);
    perY = perX;
    originX = (gifWidth - layerW * perX) / 2;
    originY = (gifHeight - layerH * perY) / 2;
  } else {
    return null;
  }

  const x = Math.round(originX + (visible.left - layer.left) * perX);
  const y = Math.round(originY + (visible.top - layer.top) * perY);
  const right = Math.round(originX + (visible.right - layer.left) * perX);
  const bottom = Math.round(originY + (visible.bottom - layer.top) * perY);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

function describeTransparencyIssue(issue: GifTransparencyIssue): string {
  switch (issue) {
    case 'partial-first-frame':
      return '첫 프레임이 논리 화면 전체를 덮지 않는 투명 GIF입니다.';
    case 'first-frame-transparent-flag':
      return '첫 프레임에 투명 플래그가 설정된 투명 GIF입니다.';
    case 'disposal2-background-exposure':
      return 'disposal method = 2로 배경이 노출되는 투명 GIF입니다.';
  }
}

/**
 * Returns the maximum verified static slice height (in frame px) for the given frame width and scale.
 */
export function getVerifiedMaxJpegHeight(frameWidth: number, scale = 1): number {
  if (!Number.isFinite(frameWidth) || frameWidth <= 0 || !Number.isFinite(scale) || scale <= 0) {
    return 0;
  }
  const scaledWidth = Math.round(frameWidth * scale);
  if (scaledWidth <= 0 || scaledWidth > MAX_FRAME_WIDTH) {
    return 0;
  }
  const maxScaledHeight = Math.min(
    MAX_VERIFIED_JPEG_HEIGHT,
    Math.floor(MAX_JPEG_PIXEL_AREA / scaledWidth),
  );
  return Math.max(0, Math.floor(maxScaledHeight / scale));
}

/**
 * Validates all GIF placements and computes an ordered, contiguous [0, H) export plan.
 */
export function buildExportPlan(input: ExportPlanInput): ExportPlan {
  const zipFilename = sanitizeZipFilename(input.frameName);
  const errors: PlanIssue[] = [];
  const warnings: PlanIssue[] = [];
  const unconfirmedSet = new Set(input.unconfirmedManualSourceKeys ?? []);

  const pushError = (
    code: string,
    nodeId: string | null,
    nodeName: string | null,
    sourceKey: string | null,
    message: string,
    canManualMatch = false,
  ): void => {
    errors.push({
      severity: 'error',
      code,
      nodeId,
      nodeName,
      sourceKey,
      message,
      ...(canManualMatch ? { canManualMatch: true } : {}),
    });
  };

  const pushWarning = (
    code: string,
    nodeId: string | null,
    nodeName: string | null,
    sourceKey: string | null,
    message: string,
  ): void => {
    warnings.push({
      severity: 'warning',
      code,
      nodeId,
      nodeName,
      sourceKey,
      message,
    });
  };

  const scale =
    input.scale !== undefined && Number.isFinite(input.scale) && input.scale > 0
      ? input.scale
      : 1;
  const staticFormat: StaticExportFormat = input.staticFormat === 'PNG' ? 'PNG' : 'JPG';
  const splitGifs = input.splitGifs !== false;

  const frameWidth = Math.round(input.frameWidth);
  const frameHeight = Math.round(input.frameHeight);
  const outputWidth = Math.max(0, Math.round(frameWidth * scale));
  const computedVerifiedMax =
    input.verifiedMaxJpegHeight ?? getVerifiedMaxJpegHeight(frameWidth, scale);
  const verifiedMaxJpegHeight = Math.max(0, Math.floor(computedVerifiedMax));

  let rootValid = true;
  if (!input.isRootAxisAligned) {
    rootValid = false;
    pushError(
      'root-non-axis-aligned',
      null,
      input.frameName,
      null,
      '루트 상세페이지 프레임이 회전·기울임·반전되어 있습니다. 축에 정렬된 프레임을 선택하세요.',
    );
  }
  if (!Number.isFinite(input.frameWidth) || !Number.isFinite(input.frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
    rootValid = false;
    pushError(
      'root-invalid-dimensions',
      null,
      input.frameName,
      null,
      `루트 프레임 크기(${input.frameWidth}×${input.frameHeight})는 양의 정수 픽셀이어야 합니다.`,
    );
  } else if (!isNearInteger(input.frameWidth) || !isNearInteger(input.frameHeight)) {
    pushWarning(
      'root-fractional-dimensions-rounded',
      null,
      input.frameName,
      null,
      `루트 프레임 소수점 크기(${input.frameWidth.toFixed(2)}×${input.frameHeight.toFixed(2)})를 정수(${frameWidth}×${frameHeight} px)로 반올림해 내보냅니다.`,
    );
  }
  if (rootValid && verifiedMaxJpegHeight < 1) {
    rootValid = false;
    pushError(
      'root-width-exceeds-limit',
      null,
      input.frameName,
      null,
      `프레임 너비(${frameWidth} px)가 렌더러 검증 상한(${MAX_FRAME_WIDTH.toLocaleString('en-US')} px)을 초과해 JPEG를 생성할 수 없습니다.`,
    );
  }

  let effectiveMaxJpegHeight = verifiedMaxJpegHeight;
  if (input.maxStaticHeight !== null) {
    if (!Number.isInteger(input.maxStaticHeight) || input.maxStaticHeight < 1) {
      pushError(
        'invalid-max-static-height',
        null,
        null,
        null,
        '정적 구간 최대 높이는 1 이상의 정수 픽셀이어야 합니다.',
      );
    } else if (verifiedMaxJpegHeight >= 1) {
      if (input.maxStaticHeight > verifiedMaxJpegHeight) {
        pushWarning(
          'max-static-height-capped',
          null,
          null,
          null,
          `요청한 최대 높이(${input.maxStaticHeight.toLocaleString('en-US')} px)가 최대 안전 세로 높이(${verifiedMaxJpegHeight.toLocaleString('en-US')} px)를 넘어 해당 값으로 제한됩니다.`,
        );
      }
      effectiveMaxJpegHeight = Math.min(input.maxStaticHeight, verifiedMaxJpegHeight);
    }
  }

  const activeGifCandidates = splitGifs ? input.gifCandidates : [];
  const activeStrokeNodes = splitGifs ? (input.unsupportedImageStrokeNodes ?? []) : [];

  for (const strokeNodeName of activeStrokeNodes) {
    pushError(
      'unsupported-image-stroke',
      null,
      strokeNodeName,
      null,
      `“${strokeNodeName}”에 이미지 선(stroke)으로 GIF가 포함되어 있습니다. 첫 버전에서는 선(stroke) GIF를 지원하지 않습니다.`,
    );
  }

  const validGifs: ValidatedGifInterval[] = [];
  const clippedGifs: ClippedGif[] = [];

  for (const candidate of activeGifCandidates) {
    let candidateOk = true;
    const itemWarnings: string[] = [];
    const visible = candidate.visibleBox;

    if (!visible || Math.round(visible.bottom) <= Math.round(visible.top)) {
      pushWarning(
        'gif-fully-clipped',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”은 상위 프레임 클리핑으로 화면에 보이지 않아 GIF로 분리하지 않습니다.`,
      );
      continue;
    }

    const clippedTop = visible.top - candidate.localTop;
    const clippedBottom = candidate.localBottom - visible.bottom;
    const clippedLeft = visible.left - candidate.localLeft;
    const clippedRight = candidate.localRight - visible.right;
    const clipLimit = CLIP_TOLERANCE_PX + COORD_EPSILON;
    const isClippedVertically = clippedTop > clipLimit || clippedBottom > clipLimit;
    const isClippedHorizontally = clippedLeft > clipLimit || clippedRight > clipLimit;
    const exportFull = isClippedVertically && candidate.clipMode === 'full';
    let sourceCrop: GifSourceCrop | null = null;

    if (unconfirmedSet.has(candidate.sourceKey)) {
      candidateOk = false;
      pushError(
        'manual-match-unconfirmed',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”에 직접 지정한 GIF 매칭을 확인해 주세요.`,
      );
    }

    if (candidate.readError !== null) {
      candidateOk = false;
      pushError(
        'gif-read-failed',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 GIF를 불러올 수 없습니다. 원본 파일을 직접 지정하세요. (${candidate.readError})`,
        true,
      );
    } else if (!candidate.gifInspection || !candidate.gifInspection.ok) {
      candidateOk = false;
      const detail = candidate.gifInspection && !candidate.gifInspection.ok
        ? candidate.gifInspection.detail
        : '유효한 GIF 데이터를 확인할 수 없습니다.';
      pushError(
        'gif-invalid-container',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 GIF 파일을 해석할 수 없습니다. 원본 파일을 직접 지정하세요. (${detail})`,
        true,
      );
    } else if (candidate.gifInspection.transparencyIssue !== null) {
      const msg = `“${candidate.nodeName}”은 투명 GIF입니다. 배경과 합성하여 불투명 GIF로 내보냅니다.`;
      itemWarnings.push(msg);
      pushWarning(
        'gif-transparent',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        msg,
      );
    }

    if (!candidate.isSupportedNodeType || candidate.hasVisibleChildren) {
      candidateOk = false;
      pushError(
        'gif-unsupported-node-type',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”(${candidate.nodeType})은 지원하지 않는 GIF 레이어입니다. 자식이 없는 RECTANGLE 또는 FRAME만 지원합니다.`,
      );
    }

    if (candidate.hasCornerRadius) {
      candidateOk = false;
      pushError(
        'gif-corner-radius',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 둥근 모서리(cornerRadius)가 있어 지원하지 않습니다.`,
      );
    }

    if (candidate.hasVisibleStroke) {
      candidateOk = false;
      pushError(
        'gif-visible-stroke',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 보이는 선(stroke)이 있어 지원하지 않습니다.`,
      );
    }

    if (candidate.hasVisibleEffects) {
      candidateOk = false;
      pushError(
        'gif-visible-effects',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 효과(그림자/블러)가 있어 지원하지 않습니다.`,
      );
    }

    if (candidate.hasUnsupportedBlendOrOpacity) {
      candidateOk = false;
      pushError(
        'gif-blend-or-opacity',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상의 투명도(<100%) 또는 비표준 블렌딩 모드는 지원하지 않습니다.`,
      );
    }

    if (candidate.hasMaskIssue) {
      candidateOk = false;
      pushError(
        'gif-mask',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상이 마스크(isMask)의 영향을 받아 지원하지 않습니다.`,
      );
    }

    if (isClippedHorizontally) {
      candidateOk = false;
      pushError(
        'gif-clipped-by-ancestor',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 좌우가 상위 프레임 클리핑 영역에 의해 잘려 있어(왼쪽 ${clippedLeft.toFixed(1)} px, 오른쪽 ${clippedRight.toFixed(1)} px) 지원하지 않습니다.`,
      );
    } else if (isClippedVertically && candidate.gifInspection?.ok) {
      const layerBox: LocalBox = {
        left: candidate.localLeft,
        top: candidate.localTop,
        right: candidate.localRight,
        bottom: candidate.localBottom,
      };
      sourceCrop = computeGifSourceCrop(
        layerBox,
        exportFull ? layerBox : visible,
        candidate.gifInspection.width,
        candidate.gifInspection.height,
        candidate.scaleMode,
        candidate.cropTransform,
      );
      if (sourceCrop) {
        const msg = `“${candidate.nodeName}”이 상위 프레임에 의해 잘려 있어(위 ${clippedTop.toFixed(1)} px, 아래 ${clippedBottom.toFixed(1)} px) ${exportFull ? '가려진 부분까지 전체를' : '보이는 영역만'} GIF로 내보냅니다.`;
        clippedGifs.push({
          sourceKey: candidate.sourceKey,
          nodeId: candidate.nodeId,
          nodeName: candidate.nodeName,
          mode: exportFull ? 'full' : 'visible',
          clippedTop,
          clippedBottom,
          visibleHeight: Math.round(visible.bottom) - Math.round(visible.top),
          fullHeight: Math.round(candidate.localBottom - candidate.localTop),
        });
        itemWarnings.push(msg);
        pushWarning(
          'gif-clipped-vertically',
          candidate.nodeId,
          candidate.nodeName,
          candidate.sourceKey,
          msg,
        );
      } else if (candidate.scaleMode === 'CROP') {
        candidateOk = false;
        pushError(
          'gif-clipped-by-ancestor',
          candidate.nodeId,
          candidate.nodeName,
          candidate.sourceKey,
          `“${candidate.nodeName}”이 상위 프레임에 의해 잘려 있고 이미지 크롭에 회전 또는 반전이 있어 보이는 영역을 계산할 수 없습니다.`,
        );
      }
    }

    if (candidate.hasMultipleImageFills) {
      candidateOk = false;
      pushError(
        'gif-multiple-image-fills',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”에 가시 IMAGE 채우기가 2개 이상 있어 지원하지 않습니다.`,
      );
    }

    if (candidate.hasVisibleFillAboveGif) {
      candidateOk = false;
      pushError(
        'gif-fill-above',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 GIF 채우기 위에 다른 가시 채우기([IMAGE, SOLID] 등)가 덮여 있어 지원하지 않습니다.`,
      );
    }

    if (candidate.scaleMode !== 'FILL' && candidate.scaleMode !== 'FIT' && candidate.scaleMode !== 'CROP') {
      candidateOk = false;
      pushError(
        'gif-unsupported-scale-mode',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 이미지 채우기 모드(${candidate.scaleMode})는 지원하지 않습니다. FILL, FIT 또는 CROP으로 설정하세요.`,
      );
    } else if (candidate.scaleMode === 'CROP' && !isClippedVertically) {
      const msg = `“${candidate.nodeName}”의 채우기 모드가 CROP입니다. 원본 GIF 바이트는 크롭 없이 그대로 저장됩니다.`;
      itemWarnings.push(msg);
      pushWarning('gif-crop-mode', candidate.nodeId, candidate.nodeName, candidate.sourceKey, msg);
    }

    if (candidate.hasImageRotationOrFilters) {
      candidateOk = false;
      pushError(
        'gif-image-transform-or-filter',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 이미지 채우기에 회전 또는 필터가 적용되어 지원하지 않습니다.`,
      );
    }

    if (candidate.hasUnsupportedImageStroke) {
      candidateOk = false;
      pushError(
        'gif-image-stroke',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”에 지원하지 않는 이미지 선(stroke)이 있습니다.`,
      );
    }

    if (candidate.hasNonAxisAlignedTransform) {
      candidateOk = false;
      pushError(
        'gif-non-axis-aligned',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상이 회전·반전·기울임되어 있어 지원하지 않습니다.`,
      );
    }

    const layerWidth = candidate.localRight - candidate.localLeft;
    const isFullWidth =
      rootValid &&
      Math.abs(candidate.localLeft) <= 0.5 + COORD_EPSILON &&
      Math.abs(candidate.localRight - frameWidth) <= 0.5 + COORD_EPSILON;
    const isIntegerVertical =
      isNearInteger(visible.top) && isNearInteger(visible.bottom);
    const roundedTop = Math.round(visible.top);
    const roundedBottom = Math.round(visible.bottom);
    const isInsideFrame =
      rootValid && roundedTop >= 0 && roundedBottom > roundedTop && roundedBottom <= frameHeight;

    if (rootValid && !isFullWidth) {
      candidateOk = false;
      pushError(
        'gif-not-full-width',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 가로 배치(X=${candidate.localLeft.toFixed(1)}..${candidate.localRight.toFixed(1)}, 폭 ${layerWidth.toFixed(1)} px)가 프레임 전체 폭(${frameWidth} px)과 일치하지 않습니다.`,
      );
    }

    if (!isIntegerVertical) {
      const msg = `“${candidate.nodeName}”의 소수점 Y 좌표(${visible.top.toFixed(2)}..${visible.bottom.toFixed(2)})를 정수(${roundedTop}..${roundedBottom})로 반올림해 분할합니다.`;
      itemWarnings.push(msg);
      pushWarning(
        'gif-fractional-vertical-rounded',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        msg,
      );
    }

    if (rootValid && !isInsideFrame) {
      candidateOk = false;
      pushError(
        'gif-out-of-frame-bounds',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 Y 구간([${roundedTop}, ${roundedBottom}))이 프레임 높이([0, ${frameHeight}))를 벗어납니다.`,
      );
    }

    const roundedLayerHeight = roundedBottom - roundedTop;
    if (candidate.gifInspection && candidate.gifInspection.ok && isFullWidth && roundedLayerHeight > 0) {
      const gifW = candidate.gifInspection.width;
      const gifH = candidate.gifInspection.height;

      if (!sourceCrop && outputWidth > 0 && outputWidth !== gifW) {
        const resizedH = Math.max(1, Math.round(gifH * (outputWidth / gifW)));
        const msg = `“${candidate.nodeName}” 원본 GIF(${gifW}×${gifH} px)의 너비를 출력 폭(${outputWidth}×${resizedH} px)에 맞춰 자동 리사이즈합니다.`;
        itemWarnings.push(msg);
        pushWarning('gif-size-mismatch', candidate.nodeId, candidate.nodeName, candidate.sourceKey, msg);
      }
    }

    if (candidate.occludingLayerNames.length > 0) {
      const msg = `“${candidate.nodeName}” 위의 레이어(${candidate.occludingLayerNames.join(', ')})를 GIF 위에 자동 합성합니다.`;
      itemWarnings.push(msg);
      pushWarning(
        'gif-occluded-by-foreground',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        msg,
      );
    }

    if (
      candidateOk &&
      candidate.gifInspection &&
      candidate.gifInspection.ok &&
      isFullWidth &&
      isInsideFrame
    ) {
      validGifs.push({
        candidate,
        top: roundedTop,
        bottom: roundedBottom,
        gifWidth: candidate.gifInspection.width,
        gifHeight: candidate.gifInspection.height,
        sourceCrop,
        gifFrameHeight: exportFull
          ? Math.round(candidate.localBottom - candidate.localTop)
          : roundedBottom - roundedTop,
        sliceOffsetY: exportFull ? Math.max(0, clippedTop) : 0,
        warnings: itemWarnings,
      });
    }
  }

  validGifs.sort((a, b) => (a.top !== b.top ? a.top - b.top : a.bottom - b.bottom));

  for (let i = 1; i < validGifs.length; i += 1) {
    const prev = validGifs[i - 1];
    const curr = validGifs[i];
    if (prev && curr && prev.bottom > curr.top) {
      pushError(
        'gif-overlapping-y',
        curr.candidate.nodeId,
        curr.candidate.nodeName,
        curr.candidate.sourceKey,
        `GIF 레이어 “${prev.candidate.nodeName}”([${prev.top}, ${prev.bottom}))과 “${curr.candidate.nodeName}”([${curr.top}, ${curr.bottom}))의 Y 구간이 겹칩니다.`,
      );
    }
  }

  if (splitGifs && input.isRootAnimated) {
    pushWarning(
      'motion-root-animated',
      null,
      input.frameName,
      null,
      '선택한 프레임 자체에 적용된 Figma Motion 애니메이션은 제외하고 내보냅니다. 안쪽 레이어의 애니메이션만 GIF로 만듭니다.',
    );
  }

  const motion = buildMotionIntervals(
    splitGifs && rootValid ? (input.motionLayers ?? []) : [],
    frameHeight,
    validGifs,
  );
  for (const layer of motion.skipped) {
    pushWarning(
      'motion-overlaps-gif',
      layer.nodeId,
      layer.nodeName,
      null,
      `“${layer.nodeName}”의 Figma Motion 애니메이션이 GIF 이미지와 같은 높이에 있어 정지 상태로 내보냅니다.`,
    );
  }

  if (!rootValid || effectiveMaxJpegHeight < 1 || errors.length > 0) {
    return {
      canExport: false,
      zipFilename,
      frameWidth: Math.max(0, frameWidth),
      frameHeight: Math.max(0, frameHeight),
      scale,
      staticFormat,
      outputWidth,
      verifiedMaxJpegHeight,
      effectiveMaxJpegHeight: Math.max(0, effectiveMaxJpegHeight),
      userMaxStaticHeight: input.maxStaticHeight,
      autoSplitOccurred: false,
      items: [],
      clippedGifs,
      errors,
      warnings,
    };
  }

  const rawItems: Array<
    | Omit<Extract<ExportPlanItem, { kind: 'jpeg' }>, 'index' | 'filename'>
    | Omit<Extract<ExportPlanItem, { kind: 'gif' }>, 'index' | 'filename'>
  > = [];

  let autoSplitOccurred = false;
  const userCapAllowsAutoSplitNotice =
    input.maxStaticHeight === null || input.maxStaticHeight > verifiedMaxJpegHeight;

  const pushStaticSpan = (start: number, end: number): void => {
    if (end <= start) {
      return;
    }
    const spanHeight = end - start;
    const hitVerifiedLimit = spanHeight > verifiedMaxJpegHeight && userCapAllowsAutoSplitNotice;
    if (hitVerifiedLimit) {
      autoSplitOccurred = true;
    }

    let pos = start;
    while (pos < end) {
      const chunkEnd = Math.min(pos + effectiveMaxJpegHeight, end);
      const chunkWarnings: string[] = [];
      if (hitVerifiedLimit) {
        chunkWarnings.push(
          `세로 높이가 최대 한도(${verifiedMaxJpegHeight.toLocaleString('en-US')} px)를 초과해 자동 분할되었습니다.`,
        );
      }
      rawItems.push({
        kind: 'jpeg',
        width: frameWidth,
        height: chunkEnd - pos,
        top: pos,
        bottom: chunkEnd,
        warnings: chunkWarnings,
        autoSplitByLimit: hitVerifiedLimit,
      });
      pos = chunkEnd;
    }
  };

  const gifItems: Array<Omit<Extract<ExportPlanItem, { kind: 'gif' }>, 'index' | 'filename'>> = [];
  for (const gif of validGifs) {
    gifItems.push({
      kind: 'gif',
      width: frameWidth,
      height: gif.bottom - gif.top,
      top: gif.top,
      bottom: gif.bottom,
      warnings: gif.warnings,
      gifWidth: gif.gifWidth,
      gifHeight: gif.gifHeight,
      sourceKey: gif.candidate.sourceKey,
      nodeId: gif.candidate.nodeId,
      nodeName: gif.candidate.nodeName,
      fillIndex: gif.candidate.fillIndex,
      imageHash: gif.candidate.imageHash,
      sourceKind: gif.candidate.sourceKind,
      manualFileName: gif.candidate.manualFileName,
      hasOverlay: gif.candidate.occludingLayerNames.length > 0,
      hasTransparency:
        (gif.candidate.gifInspection?.ok === true &&
          gif.candidate.gifInspection.transparencyIssue !== null) ||
        (gif.sourceCrop !== null &&
          (gif.sourceCrop.x < 0 ||
            gif.sourceCrop.y < 0 ||
            gif.sourceCrop.x + gif.sourceCrop.width > gif.gifWidth ||
            gif.sourceCrop.y + gif.sourceCrop.height > gif.gifHeight)),
      sourceCrop: gif.sourceCrop,
      gifFrameHeight: gif.gifFrameHeight,
      sliceOffsetY: gif.sliceOffsetY,
    });
  }

  for (const interval of motion.intervals) {
    const height = interval.bottom - interval.top;
    const outputHeight = Math.max(1, Math.round(height * scale));
    const nodeName = interval.nodeNames.join(', ');
    const itemWarnings: string[] = [];
    if (outputWidth > MOTION_GIF_MAX_WIDTH || outputHeight > MOTION_GIF_MAX_HEIGHT) {
      const msg = `“${nodeName}” 애니메이션 구간(${outputWidth}×${outputHeight} px)이 Figma의 GIF 출력 한도(${MOTION_GIF_MAX_WIDTH}×${MOTION_GIF_MAX_HEIGHT} px)보다 커서 화질이 떨어질 수 있습니다.`;
      itemWarnings.push(msg);
      pushWarning('motion-exceeds-gif-limit', interval.nodeId, nodeName, null, msg);
    }
    gifItems.push({
      kind: 'gif',
      width: frameWidth,
      height,
      top: interval.top,
      bottom: interval.bottom,
      warnings: itemWarnings,
      gifWidth: outputWidth,
      gifHeight: outputHeight,
      sourceKey: `motion:${interval.nodeId}`,
      nodeId: interval.nodeId,
      nodeName,
      fillIndex: -1,
      imageHash: '',
      sourceKind: 'motion',
      manualFileName: null,
      hasOverlay: false,
      hasTransparency: false,
      sourceCrop: null,
      gifFrameHeight: height,
      sliceOffsetY: 0,
    });
  }
  gifItems.sort((a, b) => a.top - b.top);

  let cursor = 0;
  for (const gif of gifItems) {
    pushStaticSpan(cursor, gif.top);
    rawItems.push(gif);
    cursor = gif.bottom;
  }
  pushStaticSpan(cursor, frameHeight);

  if (autoSplitOccurred) {
    pushWarning(
      'auto-split-by-verified-limit',
      null,
      null,
      null,
      `정적 구간의 세로 높이가 최대 한도(${verifiedMaxJpegHeight.toLocaleString('en-US')} px)를 초과해 여러 장의 ${staticFormat}로 자동 분할됩니다.`,
    );
  }

  const digits = Math.max(2, String(rawItems.length).length);
  const staticExt = staticFormat === 'PNG' ? 'png' : 'jpg';
  const items: ExportPlanItem[] = rawItems.map((item, idx) => {
    const index = idx + 1;
    const ext = item.kind === 'gif' ? 'gif' : staticExt;
    const filename = `export-${String(index).padStart(digits, '0')}.${ext}`;
    return {
      ...item,
      index,
      filename,
    };
  });

  // Cover invariant sanity check
  let expectedCursor = 0;
  for (const item of items) {
    if (item.top !== expectedCursor || item.bottom <= item.top || item.height !== item.bottom - item.top) {
      pushError(
        'plan-cover-invariant-failed',
        null,
        null,
        null,
        '내부 분할 계획 연속성 검증에 실패했습니다.',
      );
      break;
    }
    expectedCursor = item.bottom;
  }
  if (errors.length === 0 && expectedCursor !== frameHeight) {
    pushError(
      'plan-cover-incomplete',
      null,
      null,
      null,
      '내부 분할 계획이 프레임 전체 높이를 덮지 못했습니다.',
    );
  }

  return {
    canExport: errors.length === 0 && items.length > 0,
    zipFilename,
    frameWidth,
    frameHeight,
    scale,
    staticFormat,
    outputWidth,
    verifiedMaxJpegHeight,
    effectiveMaxJpegHeight,
    userMaxStaticHeight: input.maxStaticHeight,
    autoSplitOccurred,
    items: errors.length === 0 ? items : [],
    clippedGifs,
    errors,
    warnings,
  };
}
