/** Figma Transform과 같은 2×3 행렬 */
export type ImageTransform = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
];

/** 이미지(0~1 좌표)를 출력 픽셀로 옮기는 행렬 [a, b, c, d, e, f] (canvas setTransform 순서) */
export type ImageMatrix = readonly [number, number, number, number, number, number];

export interface ImagePlacement {
  /** null이면 이미지가 출력 영역에 정확히 맞아 전체를 그대로 채운다. */
  matrix: ImageMatrix | null;
  /** false면 이미지가 덮지 않는 자리가 있어 뒤 배경이 보인다. */
  coversOutput: boolean;
}

/** 이보다 작은 어긋남은 반올림 오차로 보고 가장자리에 맞춘다(출력 px). */
const EDGE_SNAP_PX = 1;

function invert(t: ImageTransform): ImageMatrix | null {
  const [[a, c, e], [b, d, f]] = t;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function snap(value: number, size: number): number {
  if (Math.abs(value) < EDGE_SNAP_PX) return 0;
  if (Math.abs(value - size) < EDGE_SNAP_PX) return size;
  return value;
}

/** 축에 정렬된 이미지 영역. x1 < x0이면 좌우 반전, y1 < y0이면 상하 반전이다. */
function placeRect(
  rect: { x0: number; y0: number; x1: number; y1: number },
  outW: number,
  outH: number,
): ImagePlacement {
  const x0 = snap(rect.x0, outW);
  const x1 = snap(rect.x1, outW);
  const y0 = snap(rect.y0, outH);
  const y1 = snap(rect.y1, outH);
  if (x0 === 0 && y0 === 0 && x1 === outW && y1 === outH) {
    return { matrix: null, coversOutput: true };
  }
  return {
    matrix: [x1 - x0, 0, 0, y1 - y0, x0, y0],
    coversOutput:
      Math.min(x0, x1) <= 0 &&
      Math.max(x0, x1) >= outW &&
      Math.min(y0, y1) <= 0 &&
      Math.max(y0, y1) >= outH,
  };
}

/**
 * Figma가 이미지를 레이어에 그리는 위치를 출력 픽셀 기준으로 계산한다.
 */
export function computeImagePlacement(input: {
  scaleMode: string;
  imageTransform: ImageTransform | null;
  imageWidth: number;
  imageHeight: number;
  outputWidth: number;
  outputHeight: number;
  /** 출력 위쪽 끝을 기준으로 한 레이어 위치와 높이(출력 px). 상위 프레임에 잘렸을 때만 출력과 다르다. */
  layerTop?: number;
  layerHeight?: number;
}): ImagePlacement {
  const { scaleMode, imageTransform, imageWidth, imageHeight, outputWidth: w, outputHeight } = input;
  const top = input.layerTop ?? 0;
  const h = input.layerHeight ?? outputHeight;

  if (scaleMode === 'CROP' && imageTransform) {
    // imageTransform은 레이어 → 이미지 방향이므로 뒤집어서 쓴다.
    const inv = invert(imageTransform);
    if (inv) {
      const [a, b, c, d, e, f] = inv;
      if (Math.abs(b) < 1e-6 && Math.abs(c) < 1e-6) {
        return placeRect({ x0: e * w, y0: top + f * h, x1: (a + e) * w, y1: top + (d + f) * h }, w, outputHeight);
      }
      const [[ta, tc, te], [tb, td, tf]] = imageTransform;
      const inside = (v: number): boolean => v >= -1e-4 && v <= 1 + 1e-4;
      const y0 = -top / h;
      const y1 = (outputHeight - top) / h;
      const coversOutput = [[0, y0], [1, y0], [0, y1], [1, y1]].every(
        ([x = 0, y = 0]) => inside(ta * x + tc * y + te) && inside(tb * x + td * y + tf),
      );
      return { matrix: [a * w, b * h, c * w, d * h, e * w, top + f * h], coversOutput };
    }
  }

  const ratios = [w / imageWidth, h / imageHeight] as const;
  const scale = scaleMode === 'FIT' ? Math.min(...ratios) : Math.max(...ratios);
  const drawnW = imageWidth * scale;
  const drawnH = imageHeight * scale;
  const x0 = (w - drawnW) / 2;
  const y0 = top + (h - drawnH) / 2;
  return placeRect({ x0, y0, x1: x0 + drawnW, y1: y0 + drawnH }, w, outputHeight);
}
