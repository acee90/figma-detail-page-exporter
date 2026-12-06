import type { GifInspectionResult } from './gif';

export type DetectedImageFormat = 'GIF' | 'PNG' | 'JPEG' | 'UNKNOWN';

export interface AnalyzedImageFill {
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
  byteLength: number | null;
  detectedFormat: DetectedImageFormat | null;
  gifInspection: GifInspectionResult | null;
  readError: string | null;
}

export interface SelectionReport {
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
  fills: AnalyzedImageFill[];
  mixedFillNodeNames: string[];
}

export type UiToMainMessage =
  | { type: 'ready' }
  | { type: 'analyze-selection' }
  | { type: 'create-t01-fixtures' }
  | { type: 'request-image-bytes'; imageHash: string; nodeName: string };

export type MainToUiMessage =
  | { type: 'selection-report'; report: SelectionReport }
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
  | { type: 'error'; message: string };
