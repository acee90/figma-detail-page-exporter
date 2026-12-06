import {
  COORD_EPSILON,
  getVerifiedMaxJpegHeight,
  MAX_JPEG_PIXEL_AREA,
  readJpegDimensions,
} from '../core';

export const TEMP_PLUGIN_DATA_KEY = 'dpe_temp_export_job';

const activeTempWrappers = new Set<FrameNode>();
const knownTempNodeIds = new Set<string>();

export interface JpegRenderSession {
  renderSegment(top: number, bottom: number): Promise<Uint8Array>;
  dispose(): void;
}

export function isTempExportNode(node: BaseNode | null | undefined): boolean {
  if (!node) {
    return false;
  }
  if (knownTempNodeIds.has(node.id)) {
    return true;
  }
  if (node.removed) {
    return false;
  }
  try {
    return node.getPluginData(TEMP_PLUGIN_DATA_KEY) !== '';
  } catch {
    return false;
  }
}

export function cleanupActiveTempNodesSync(): void {
  for (const wrapper of activeTempWrappers) {
    try {
      if (!wrapper.removed) {
        wrapper.remove();
      }
    } catch {
      // Ignore cleanup errors during synchronous close handler.
    }
  }
  activeTempWrappers.clear();
}

export function cleanupOrphanTempNodes(page: PageNode): number {
  let removed = 0;
  for (const child of [...page.children]) {
    if (activeTempWrappers.has(child as FrameNode)) {
      continue;
    }
    try {
      if (child.getPluginData(TEMP_PLUGIN_DATA_KEY) !== '') {
        child.remove();
        removed += 1;
      }
    } catch {
      // Ignore nodes that cannot be read or removed.
    }
  }
  return removed;
}

function computeOffCanvasIntegerOrigin(page: PageNode): { x: number; y: number } {
  let maxRight = 0;
  for (const child of page.children) {
    if (isTempExportNode(child)) {
      continue;
    }
    if ('absoluteBoundingBox' in child && child.absoluteBoundingBox) {
      maxRight = Math.max(maxRight, child.absoluteBoundingBox.x + child.absoluteBoundingBox.width);
    } else if ('x' in child && 'width' in child) {
      maxRight = Math.max(maxRight, child.x + child.width);
    }
  }
  return {
    x: Math.ceil(maxRight) + 2000,
    y: 0,
  };
}

export async function createJpegRenderSession(
  root: FrameNode,
  jobId: string,
  frameWidth: number,
  frameHeight: number,
): Promise<JpegRenderSession> {
  const page = figma.currentPage;
  const origin = computeOffCanvasIntegerOrigin(page);
  const initialHeight = Math.max(1, Math.min(frameHeight, 100));

  const wrapper = figma.createFrame();
  wrapper.setPluginData(TEMP_PLUGIN_DATA_KEY, jobId);
  activeTempWrappers.add(wrapper);
  knownTempNodeIds.add(wrapper.id);

  const dispose = (): void => {
    activeTempWrappers.delete(wrapper);
    try {
      if (!wrapper.removed) {
        wrapper.remove();
      }
    } catch {
      // Ignore errors when wrapper was already removed.
    }
  };

  try {
    wrapper.name = '__dpe_temp_viewport__';
    wrapper.x = origin.x;
    wrapper.y = origin.y;
    wrapper.clipsContent = true;
    wrapper.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
    wrapper.resizeWithoutConstraints(frameWidth, initialHeight);
    page.appendChild(wrapper);

    const resolvedModes = root.resolvedVariableModes;
    for (const [collectionId, modeId] of Object.entries(resolvedModes)) {
      try {
        const collection = await figma.variables.getVariableCollectionByIdAsync(collectionId);
        if (collection) {
          wrapper.setExplicitVariableModeForCollection(collection, modeId);
        }
      } catch {
        // Ignore unavailable remote collections; local/available collections apply cleanly.
      }
    }

    const clone = root.clone();
    clone.setPluginData(TEMP_PLUGIN_DATA_KEY, jobId);
    knownTempNodeIds.add(clone.id);
    wrapper.appendChild(clone);
    clone.x = 0;
    clone.y = 0;
    clone.visible = true;
    clone.opacity = 1;

    if (
      Math.abs(clone.width - frameWidth) > COORD_EPSILON ||
      Math.abs(clone.height - frameHeight) > COORD_EPSILON
    ) {
      throw new Error(
        `복제 프레임 크기(${clone.width}×${clone.height})가 원본(${frameWidth}×${frameHeight})과 일치하지 않습니다.`,
      );
    }

    const maxVerifiedHeight = getVerifiedMaxJpegHeight(frameWidth);

    const renderSegment = async (top: number, bottom: number): Promise<Uint8Array> => {
      if (wrapper.removed || clone.removed) {
        throw new Error('임시 렌더링 노드가 삭제되어 작업을 계속할 수 없습니다.');
      }

      const segmentHeight = bottom - top;
      if (segmentHeight <= 0 || !Number.isInteger(segmentHeight)) {
        throw new Error(`유효하지 않은 JPEG 구간 높이입니다: [${top}, ${bottom})`);
      }
      if (
        segmentHeight > maxVerifiedHeight ||
        frameWidth * segmentHeight > MAX_JPEG_PIXEL_AREA
      ) {
        throw new Error(
          `정적 구간(${frameWidth}×${segmentHeight} px)이 렌더러 검증 상한(${frameWidth}×${maxVerifiedHeight} px)을 초과했습니다.`,
        );
      }

      wrapper.resizeWithoutConstraints(frameWidth, segmentHeight);
      clone.x = 0;
      clone.y = -top;

      const bytes = await wrapper.exportAsync({
        format: 'JPG',
        constraint: { type: 'SCALE', value: 1 },
        contentsOnly: true,
        colorProfile: 'SRGB',
      });

      const dimensions = readJpegDimensions(bytes);
      if (!dimensions) {
        throw new Error(`생성된 JPEG 헤더에서 이미지 크기를 읽지 못했습니다 ([${top}, ${bottom})).`);
      }
      if (dimensions.width !== frameWidth || dimensions.height !== segmentHeight) {
        throw new Error(
          `JPEG 출력 크기(${dimensions.width}×${dimensions.height})가 계획(${frameWidth}×${segmentHeight})과 일치하지 않습니다.`,
        );
      }

      return bytes;
    };

    return { renderSegment, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}
