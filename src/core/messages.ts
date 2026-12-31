import type { CutGuides } from './cutPoints';
import type { GifInspectionResult } from './gif';
import type { ImageTransform } from './imagePlacement';
import type { MotionLayer } from './motion';
import type { GifSourceKind, LocalBox, StaticExportFormat } from './planner';

export type DetectedImageFormat = 'GIF' | 'PNG' | 'JPEG' | 'VIDEO' | 'UNKNOWN';

export interface AnalyzedImageFill {
  sourceKey: string;
  nodeId: string;
  nodeName: string;
  nodeType: string;
  fillIndex: number;
  /** 영상이면 videoHash */
  imageHash: string;
  scaleMode: string;
  /** CROP일 때만 있다. 레이어 좌표를 이미지 좌표로 옮긴다. */
  imageTransform: ImageTransform | null;
  layerWidth: number;
  layerHeight: number;
  localLeft: number;
  localTop: number;
  localRight: number;
  localBottom: number;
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
  occludingLayerNames: string[];
  byteLength: number | null;
  detectedFormat: DetectedImageFormat | null;
  gifInspection: GifInspectionResult | null;
  readError: string | null;
}

/** 이름을 뺀 레이어 배치 요약(버그 리포트용). 좌표는 루트 프레임 기준이다. */
export interface LayerOutline {
  id: string;
  type: string;
  depth: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  fills: string[];
}

export interface SelectionReport {
  analysisId: number;
  snapshotHash: string | null;
  status: 'empty' | 'multiple' | 'not-frame' | 'ok';
  message: string;
  selectedNodeType: string | null;
  frameId: string | null;
  frameName: string | null;
  frameWidth: number | null;
  frameHeight: number | null;
  frameCanvasX: number | null;
  frameCanvasY: number | null;
  hasFractionalCanvasOrigin: boolean;
  isRootAxisAligned: boolean;
  fills: AnalyzedImageFill[];
  /** Layers animated with a Figma Motion timeline. */
  motionLayers: MotionLayer[];
  isRootAnimated: boolean;
  mixedFillNodeNames: string[];
  unsupportedImageStrokeNodes: string[];
  layers: LayerOutline[];
  cutGuides: CutGuides;
  stale: boolean;
  cleanedTempNodes: number;
}

/** 다음에 열 때도 유지하는 옵션 */
export interface SavedSettings {
  maxHeightEnabled: boolean;
  /** 입력 칸의 값 그대로 */
  maxHeight: string;
}

export type ExportJobRequestItem =
  | {
      kind: 'jpeg';
      index: number;
      filename: string;
      top: number;
      bottom: number;
      width: number;
      height: number;
    }
  | {
      kind: 'gif';
      index: number;
      filename: string;
      sourceKey: string;
      imageHash: string;
      nodeId: string;
      nodeName: string;
      sourceKind: GifSourceKind;
      top: number;
      bottom: number;
      hasOverlay: boolean;
      needsBackground: boolean;
    };

export type UiToMainMessage =
  | { type: 'ready' }
  | { type: 'analyze-selection' }
  | { type: 'create-t01-fixtures' }
  | { type: 'request-image-bytes'; imageHash: string; nodeName: string }
  | { type: 'focus-node'; nodeId: string }
  | { type: 'save-settings'; settings: SavedSettings }
  | { type: 'resize-ui'; width: number; height: number }
  | {
      type: 'start-export';
      jobId: string;
      analysisId: number;
      frameId: string;
      expectedSnapshotHash: string;
      frameWidth: number;
      frameHeight: number;
      scale: number;
      staticFormat: StaticExportFormat;
      items: ExportJobRequestItem[];
    }
  | { type: 'export-item-ack'; jobId: string; index: number }
  | { type: 'cancel-export'; jobId: string };

export type MainToUiMessage =
  | { type: 'settings-loaded'; settings: SavedSettings }
  | { type: 'analysis-started' }
  | { type: 'selection-report'; report: SelectionReport }
  | { type: 'analysis-stale'; frameId: string; reason: string }
  | {
      type: 'image-bytes-response';
      imageHash: string;
      nodeName: string;
      bytes: Uint8Array | null;
      error: string | null;
    }
  | {
      type: 'fixtures-created';
      pageName: string;
      frames: string[];
      warnings: string[];
    }
  | {
      type: 'export-progress';
      jobId: string;
      currentIndex: number;
      total: number;
      filename: string;
      stage: 'preparing' | 'rendering' | 'reading-gif' | 'rendering-motion';
    }
  | {
      type: 'export-item-ready';
      jobId: string;
      index: number;
      filename: string;
      kind: 'jpeg' | 'gif';
      width: number;
      height: number;
      bytes: Uint8Array;
      overlayPng?: Uint8Array;
      backgroundPng?: Uint8Array;
    }
  | { type: 'export-complete'; jobId: string }
  | { type: 'export-cancelled'; jobId: string }
  | {
      type: 'export-failed';
      jobId: string;
      message: string;
      filename?: string;
      stale?: boolean;
      stack?: string;
    }
  | { type: 'env-info'; editorType: string; apiVersion: string }
  | { type: 'error'; message: string; stack?: string };
