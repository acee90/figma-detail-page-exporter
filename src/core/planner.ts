import { findCutPoint, type CutGuides, type CutKind } from './cutPoints';
import type { GifInspectionResult, GifTransparencyIssue } from './gif';
import { computeImagePlacement, type ImageMatrix, type ImageTransform } from './imagePlacement';
import {
  buildMotionIntervals,
  MOTION_GIF_MAX_HEIGHT,
  MOTION_GIF_MAX_WIDTH,
  type MotionLayer,
} from './motion';
import { sanitizeZipFilename } from './zip';

export const COORD_EPSILON = 1e-4;
export const MAX_FRAME_WIDTH = 16_000;
/**
 * Figma 126 데스크톱에서 출력 크기와 픽셀을 확인한 범위(3440×30000까지).
 * 32,768 px를 넘기면 Figma가 오류 없이 이미지를 축소하므로 그 위로 올리면 안 된다.
 */
export const MAX_VERIFIED_JPEG_HEIGHT = 30_000;
export const MAX_JPEG_PIXEL_AREA = 103_200_000;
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
  /** Defaults to 'visible'. Only used when the layer is vertically clipped. */
  clipMode?: GifClipMode;
  hasMultipleImageFills: boolean;
  hasVisibleFillAboveGif: boolean;
  scaleMode: string;
  imageTransform: ImageTransform | null;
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
      /** 최대 높이 때문에 아래쪽을 잘랐을 때, 그 위치를 고른 이유 */
      cutKind: CutKind | 'video' | null;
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
      /** 투명하거나 이미지가 레이어를 다 덮지 않아 뒤 배경을 합성해야 한다. */
      needsBackground: boolean;
      /** 출력 GIF 높이(px). 잘린 GIF를 전체로 내보내면 이 구간보다 길다. */
      outputHeight: number;
      /** 출력 GIF 위쪽 끝에서 이 구간 위쪽까지의 거리(px) */
      sliceOffsetY: number;
      /** 이미지를 그릴 위치. null이면 전체를 그대로 채운다. */
      imageMatrix: ImageMatrix | null;
    };

/** 원본 파일이 없어 정지 이미지로 내보내는 영상 레이어 */
export interface VideoStillInput {
  sourceKey: string;
  nodeId: string;
  nodeName: string;
  visibleBox: LocalBox | null;
}

export interface ExportPlanInput {
  frameName: string;
  frameWidth: number;
  frameHeight: number;
  isRootAxisAligned: boolean;
  gifCandidates: readonly GifPlacementInput[];
  motionLayers?: readonly MotionLayer[];
  isRootAnimated?: boolean;
  videoStills?: readonly VideoStillInput[];
  unsupportedImageStrokeNodes?: readonly string[];
  maxStaticHeight: number | null;
  /** 없으면 한도에서 그대로 자른다. */
  cutGuides?: CutGuides;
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

/**
 * 플러그인이 알아서 처리해 사용자가 할 일이 없는 경고. 화면에는 숨기고 버그 제보에만 남긴다.
 * 새 경고는 여기 추가하기 전까지 화면에 보인다.
 */
const AUTO_HANDLED_WARNING_CODES: ReadonlySet<string> = new Set([
  'root-fractional-dimensions-rounded',
  'max-static-height-capped',
  'gif-transparent',
  'gif-fractional-vertical-rounded',
  'gif-size-mismatch',
  'gif-clipped-vertically', // 화면에서는 선택 항목으로 따로 보여준다
  'gif-fully-clipped',
  'gif-occluded-by-foreground',
  'auto-split-by-verified-limit',
]);

export function getActionableWarnings(plan: ExportPlan): PlanIssue[] {
  return plan.warnings.filter((w) => !AUTO_HANDLED_WARNING_CODES.has(w.code));
}

interface ValidatedGifInterval {
  candidate: GifPlacementInput;
  top: number;
  bottom: number;
  gifWidth: number;
  gifHeight: number;
  gifFrameHeight: number;
  /** 출력 GIF 위쪽 끝을 기준으로 한 레이어 전체의 위치(프레임 px) */
  layerTop: number;
  layerHeight: number;
  sliceOffsetY: number;
  warnings: string[];
}

function isNearInteger(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value - Math.round(value)) <= COORD_EPSILON;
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
    canManualMatch = false,
  ): void => {
    warnings.push({
      severity: 'warning',
      code,
      nodeId,
      nodeName,
      sourceKey,
      message,
      ...(canManualMatch ? { canManualMatch: true } : {}),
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
      '상세페이지 프레임이 회전·기울임·반전되어 있습니다. 회전을 0°로 되돌리거나 다른 프레임을 선택하세요.',
    );
  }
  if (!Number.isFinite(input.frameWidth) || !Number.isFinite(input.frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
    rootValid = false;
    pushError(
      'root-invalid-dimensions',
      null,
      input.frameName,
      null,
      `프레임 크기(${input.frameWidth}×${input.frameHeight})가 올바르지 않습니다. 너비와 높이를 1 px 이상으로 바꾸세요.`,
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
      `출력 너비(${outputWidth.toLocaleString('en-US')} px)가 최대 ${MAX_FRAME_WIDTH.toLocaleString('en-US')} px를 넘습니다. 배율을 낮추거나 프레임 너비를 줄이세요.`,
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
        '세부 옵션(⋯)의 정적 최대 높이를 1 이상의 정수로 입력하거나 체크를 끄세요.',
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
      `“${strokeNodeName}”의 선(stroke)에 GIF가 들어 있습니다. GIF를 선이 아닌 채우기(fill)로 옮기세요.`,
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

    if (unconfirmedSet.has(candidate.sourceKey)) {
      candidateOk = false;
      pushError(
        'manual-match-unconfirmed',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”에 지정한 파일이 맞는지 세부 옵션(⋯)의 ‘GIF·MP4 직접 지정’에서 ‘적용 확인’을 체크하세요.`,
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
        `“${candidate.nodeName}”(${candidate.nodeType})은 지원하지 않는 GIF 레이어입니다. GIF를 사각형이나 안이 빈 프레임의 채우기로 옮기세요.`,
      );
    }

    if (candidate.hasCornerRadius) {
      candidateOk = false;
      pushError(
        'gif-corner-radius',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 둥근 모서리가 있습니다. 모서리 반경을 0으로 바꾸세요.`,
      );
    }

    if (candidate.hasVisibleStroke) {
      candidateOk = false;
      pushError(
        'gif-visible-stroke',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 선(stroke)이 있습니다. 선을 숨기거나 삭제하세요.`,
      );
    }

    if (candidate.hasVisibleEffects) {
      candidateOk = false;
      pushError(
        'gif-visible-effects',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 그림자나 블러 효과가 있습니다. 효과를 숨기거나 삭제하세요.`,
      );
    }

    if (candidate.hasUnsupportedBlendOrOpacity) {
      candidateOk = false;
      pushError(
        'gif-blend-or-opacity',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 투명도나 블렌드 모드가 적용되어 있습니다. 불투명도를 100%, 블렌드 모드를 기본값으로 바꾸세요.`,
      );
    }

    if (candidate.hasMaskIssue) {
      candidateOk = false;
      pushError(
        'gif-mask',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상에 마스크가 적용되어 있습니다. 마스크를 해제하세요.`,
      );
    }

    if (isClippedHorizontally) {
      candidateOk = false;
      pushError(
        'gif-clipped-by-ancestor',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 왼쪽이나 오른쪽이 상위 프레임에 잘려 있습니다(왼쪽 ${clippedLeft.toFixed(1)} px, 오른쪽 ${clippedRight.toFixed(1)} px). 프레임 폭에 맞게 옮기거나 크기를 줄이세요.`,
      );
    } else if (isClippedVertically && candidate.gifInspection?.ok) {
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
    }

    if (candidate.hasMultipleImageFills) {
      candidateOk = false;
      pushError(
        'gif-multiple-image-fills',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”에 이미지 채우기가 2개 이상 있습니다. GIF 하나만 남기고 숨기거나 삭제하세요.`,
      );
    }

    if (candidate.hasVisibleFillAboveGif) {
      candidateOk = false;
      pushError(
        'gif-fill-above',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 GIF 위에 다른 채우기가 덮여 있습니다. 위에 있는 채우기를 숨기거나 삭제하세요.`,
      );
    }

    if (candidate.scaleMode !== 'FILL' && candidate.scaleMode !== 'FIT' && candidate.scaleMode !== 'CROP') {
      candidateOk = false;
      pushError(
        'gif-unsupported-scale-mode',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 이미지 채우기 모드(${candidate.scaleMode})는 지원하지 않습니다. Fill, Fit 또는 Crop으로 바꾸세요.`,
      );
    }

    if (candidate.hasImageRotationOrFilters) {
      candidateOk = false;
      pushError(
        'gif-image-transform-or-filter',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 이미지에 회전이나 색 보정이 적용되어 있습니다. 이미지 설정을 기본값으로 되돌리세요.`,
      );
    }

    if (candidate.hasUnsupportedImageStroke) {
      candidateOk = false;
      pushError(
        'gif-image-stroke',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}”의 선(stroke)에 이미지가 들어 있습니다. 이미지 선을 삭제하세요.`,
      );
    }

    if (candidate.hasNonAxisAlignedTransform) {
      candidateOk = false;
      pushError(
        'gif-non-axis-aligned',
        candidate.nodeId,
        candidate.nodeName,
        candidate.sourceKey,
        `“${candidate.nodeName}” 또는 상위 조상이 회전·반전·기울임되어 있습니다. 회전과 반전을 되돌리세요.`,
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
        `“${candidate.nodeName}”이 프레임 폭을 꽉 채우지 않습니다(현재 X ${candidate.localLeft.toFixed(1)}, 너비 ${layerWidth.toFixed(1)} px). X를 0, 너비를 ${frameWidth} px로 맞추세요.`,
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
        `“${candidate.nodeName}”이 프레임 위나 아래로 벗어나 있습니다(Y ${roundedTop}–${roundedBottom}, 프레임 높이 ${frameHeight} px). 프레임 안으로 옮기세요.`,
      );
    }

    const roundedLayerHeight = roundedBottom - roundedTop;
    const gifFrameHeight = exportFull
      ? Math.round(candidate.localBottom - candidate.localTop)
      : roundedLayerHeight;
    if (candidate.gifInspection && candidate.gifInspection.ok && isFullWidth && roundedLayerHeight > 0) {
      const gifW = candidate.gifInspection.width;
      const gifH = candidate.gifInspection.height;

      const outputHeight = Math.max(1, Math.round(gifFrameHeight * scale));

      if (outputWidth > 0 && (outputWidth !== gifW || outputHeight !== gifH)) {
        const msg = `“${candidate.nodeName}” 원본 GIF(${gifW}×${gifH} px)를 Figma에 보이는 크기(${outputWidth}×${outputHeight} px)로 내보냅니다.`;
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
        gifFrameHeight,
        layerTop: isClippedVertically && !exportFull ? -clippedTop : 0,
        layerHeight: isClippedVertically
          ? candidate.localBottom - candidate.localTop
          : gifFrameHeight,
        sliceOffsetY: exportFull ? Math.max(0, clippedTop) : 0,
        warnings: itemWarnings,
      });
    }
  }

  // 원본이 없는 영상도 위아래를 잘라 두면 그 파일만 GIF로 바꿔 올릴 수 있다.
  const videoCutYs = new Set<number>();
  for (const video of splitGifs ? (input.videoStills ?? []) : []) {
    const box = video.visibleBox;
    if (!box || Math.round(box.bottom) <= Math.round(box.top)) continue;
    const isFullWidth =
      box.left <= 0.5 + COORD_EPSILON && box.right >= frameWidth - 0.5 - COORD_EPSILON;
    if (isFullWidth) {
      videoCutYs.add(Math.round(box.top));
      videoCutYs.add(Math.round(box.bottom));
    }
    pushWarning(
      'video-needs-source',
      video.nodeId,
      video.nodeName,
      video.sourceKey,
      isFullWidth
        ? `“${video.nodeName}” 영상은 멈춘 이미지로 나옵니다. GIF로 내보내려면 원본 MP4를 지정하세요.`
        : `“${video.nodeName}” 영상은 프레임보다 좁아 멈춘 이미지로 나옵니다. GIF로 내보내려면 좌우 폭을 프레임에 맞추세요.`,
      isFullWidth,
    );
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
        `GIF “${prev.candidate.nodeName}”(Y ${prev.top}–${prev.bottom})과 “${curr.candidate.nodeName}”(Y ${curr.top}–${curr.bottom})이 세로로 겹칩니다. 겹치지 않게 위아래로 떨어뜨리세요.`,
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
    const videoCut = Math.min(...[...videoCutYs].filter((y) => y > start && y < end));
    if (Number.isFinite(videoCut)) {
      pushStaticSpan(start, videoCut);
      const last = rawItems[rawItems.length - 1];
      if (last?.kind === 'jpeg') last.cutKind = 'video';
      pushStaticSpan(videoCut, end);
      return;
    }
    const spanHeight = end - start;
    const hitVerifiedLimit = spanHeight > verifiedMaxJpegHeight && userCapAllowsAutoSplitNotice;
    if (hitVerifiedLimit) {
      autoSplitOccurred = true;
    }

    let pos = start;
    while (pos < end) {
      const cut =
        end - pos > effectiveMaxJpegHeight
          ? findCutPoint(pos, effectiveMaxJpegHeight, input.cutGuides)
          : null;
      const chunkEnd = cut?.y ?? end;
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
        cutKind: cut?.kind ?? null,
      });
      pos = chunkEnd;
    }
  };

  const gifItems: Array<Omit<Extract<ExportPlanItem, { kind: 'gif' }>, 'index' | 'filename'>> = [];
  for (const gif of validGifs) {
    const outputHeight = Math.max(1, Math.round(gif.gifFrameHeight * scale));
    const placement = computeImagePlacement({
      scaleMode: gif.candidate.scaleMode,
      imageTransform: gif.candidate.imageTransform,
      imageWidth: gif.gifWidth,
      imageHeight: gif.gifHeight,
      outputWidth,
      outputHeight,
      layerTop: gif.layerTop * scale,
      layerHeight: gif.layerHeight * scale,
    });
    const isTransparent =
      gif.candidate.gifInspection?.ok === true &&
      gif.candidate.gifInspection.transparencyIssue !== null;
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
      needsBackground: isTransparent || !placement.coversOutput,
      outputHeight,
      sliceOffsetY: Math.round(gif.sliceOffsetY * scale),
      imageMatrix: placement.matrix,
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
      needsBackground: false,
      outputHeight,
      sliceOffsetY: 0,
      imageMatrix: null,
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
        '분할 위치를 계산하지 못했습니다. 아래 버그 제보로 알려주세요.',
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
      '분할 위치를 계산하지 못했습니다. 아래 버그 제보로 알려주세요.',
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
