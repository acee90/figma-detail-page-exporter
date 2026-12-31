import {
  COORD_EPSILON,
  getVerifiedMaxJpegHeight,
  hasMotionKeyframes,
  isGifSignature,
  MAX_JPEG_PIXEL_AREA,
  readJpegDimensions,
  readPngDimensions,
  type StaticExportFormat,
} from '../core';

export const TEMP_PLUGIN_DATA_KEY = 'dpe_temp_export_job';

/** Node types that can be exported as a detail page. Auto layout frames are FRAME nodes. */
export type ExportRootNode = FrameNode | ComponentNode | InstanceNode;

export function isExportRootNode(node: BaseNode): node is ExportRootNode {
  return node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'INSTANCE';
}

const activeTempWrappers = new Set<FrameNode>();
const knownTempNodeIds = new Set<string>();

/**
 * 레이어를 그리지 않게 하되 자리는 남긴다. visible을 끄면 오토 레이아웃이 빈자리를 메워 뒤 레이어가 밀려온다.
 * 되돌리는 함수를 돌려준다.
 */
export function hideKeepingLayout(node: SceneNode): () => void {
  // 마스크는 스스로 그려지지 않고, 투명하게 만들면 남겨야 할 형제까지 가린다.
  if (!('opacity' in node) || ('isMask' in node && node.isMask)) {
    return () => {};
  }
  const prevOpacity = node.opacity;
  node.opacity = 0;
  return () => {
    node.opacity = prevOpacity;
  };
}

export interface JpegRenderSession {
  renderSegment(top: number, bottom: number): Promise<Uint8Array>;
  renderGifOverlay(top: number, bottom: number, gifNodeId: string): Promise<Uint8Array>;
  renderGifBackground(top: number, bottom: number, gifNodeId: string): Promise<Uint8Array>;
  /** Renders the Motion timeline of everything inside [top, bottom) to a looping GIF. */
  renderMotionGif(top: number, bottom: number): Promise<Uint8Array>;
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
  root: ExportRootNode,
  jobId: string,
  frameWidth: number,
  frameHeight: number,
  scale = 1,
  staticFormat: StaticExportFormat = 'JPG',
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

    // Rendering an instance avoids adding a duplicate main component to the file.
    const clone = root.type === 'COMPONENT' ? root.createInstance() : root.clone();
    clone.setPluginData(TEMP_PLUGIN_DATA_KEY, jobId);
    knownTempNodeIds.add(clone.id);
    // 삭제 이벤트는 내보내기가 끝난 뒤 id만 담겨 도착하므로, 자식까지 기억해야 사용자의 변경과 구분된다.
    for (const node of clone.findAll()) {
      knownTempNodeIds.add(node.id);
    }
    wrapper.appendChild(clone);
    clone.x = 0;
    clone.y = 0;
    clone.visible = true;
    clone.opacity = 1;

    if (
      Math.abs(clone.width - frameWidth) > 0.5 + COORD_EPSILON ||
      Math.abs(clone.height - frameHeight) > 0.5 + COORD_EPSILON
    ) {
      throw new Error(
        `복제 프레임 크기(${clone.width}×${clone.height})가 원본(${frameWidth}×${frameHeight})과 일치하지 않습니다.`,
      );
    }

    const maxVerifiedHeight = getVerifiedMaxJpegHeight(frameWidth, scale);
    const expectedWidth = Math.round(frameWidth * scale);

    const renderSegment = async (top: number, bottom: number): Promise<Uint8Array> => {
      if (wrapper.removed || clone.removed) {
        throw new Error('임시 렌더링 노드가 삭제되어 작업을 계속할 수 없습니다.');
      }

      const segmentHeight = bottom - top;
      const expectedHeight = Math.round(segmentHeight * scale);
      if (segmentHeight <= 0 || !Number.isInteger(segmentHeight)) {
        throw new Error(`유효하지 않은 정적 구간 높이입니다: [${top}, ${bottom})`);
      }
      if (
        segmentHeight > maxVerifiedHeight ||
        expectedWidth * expectedHeight > MAX_JPEG_PIXEL_AREA
      ) {
        throw new Error(
          `정적 구간(${expectedWidth}×${expectedHeight} px)이 렌더러 검증 상한을 초과했습니다.`,
        );
      }

      wrapper.resizeWithoutConstraints(frameWidth, segmentHeight);
      clone.x = 0;
      clone.y = -top;

      const bytes = await wrapper.exportAsync({
        format: staticFormat,
        constraint: { type: 'SCALE', value: scale },
        contentsOnly: true,
        colorProfile: 'SRGB',
      });

      const dimensions =
        staticFormat === 'PNG' ? readPngDimensions(bytes) : readJpegDimensions(bytes);
      if (!dimensions) {
        throw new Error(
          `생성된 ${staticFormat} 헤더에서 이미지 크기를 읽지 못했습니다 ([${top}, ${bottom})).`,
        );
      }
      if (
        Math.abs(dimensions.width - expectedWidth) > 1 ||
        Math.abs(dimensions.height - expectedHeight) > 1
      ) {
        throw new Error(
          `${staticFormat} 출력 크기(${dimensions.width}×${dimensions.height})가 계획(${expectedWidth}×${expectedHeight})과 일치하지 않습니다.`,
        );
      }

      return bytes;
    };

function getNodeIndexPath(root: ExportRootNode, targetId: string): number[] | null {
  function walk(node: SceneNode, path: number[]): number[] | null {
    if (node.id === targetId) {
      return path;
    }
    if ('children' in node) {
      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i];
        if (!child) continue;
        const found = walk(child, [...path, i]);
        if (found) return found;
      }
    }
    return null;
  }
  return walk(root, []);
}

function resolveCloneTarget(
  clone: ExportRootNode,
  path: readonly number[],
): { target: SceneNode; ancestorIds: Set<string> } | null {
  const ancestorIds = new Set<string>([clone.id]);
  let curr: SceneNode = clone;
  for (let i = 0; i < path.length; i += 1) {
    if (!('children' in curr)) return null;
    const idx = path[i]!;
    const next: SceneNode | undefined = curr.children[idx];
    if (!next) return null;
    if (i < path.length - 1) {
      ancestorIds.add(next.id);
    }
    curr = next;
  }
  return { target: curr, ancestorIds };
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

    const renderGifLayerPng = async (
      top: number,
      bottom: number,
      gifNodeId: string,
      mode: 'overlay' | 'background',
    ): Promise<Uint8Array> => {
      if (wrapper.removed || clone.removed) {
        throw new Error('임시 렌더링 노드가 삭제되어 작업을 계속할 수 없습니다.');
      }
      const segmentHeight = bottom - top;
      if (segmentHeight <= 0 || !Number.isInteger(segmentHeight)) {
        throw new Error(`유효하지 않은 GIF 구간 높이입니다: [${top}, ${bottom})`);
      }

      const path = getNodeIndexPath(root, gifNodeId);
      const resolved = path ? resolveCloneTarget(clone, path) : null;

      const restorers: Array<() => void> = [];
      const saveAndClearContainerPaints = (node: SceneNode): void => {
        if ('fills' in node && node.fills !== figma.mixed) {
          const prevFills = node.fills;
          restorers.push(() => {
            node.fills = prevFills;
          });
          node.fills = [];
        }
        if ('strokes' in node) {
          const prevStrokes = node.strokes;
          restorers.push(() => {
            node.strokes = prevStrokes;
          });
          // 스트로크를 비우면 '레이아웃에 포함'된 두께가 사라져 자식이 움직인다.
          node.strokes = prevStrokes.map((paint) => ({ ...paint, opacity: 0 }));
        }
        if ('effects' in node) {
          const prevEffects = node.effects;
          restorers.push(() => {
            node.effects = prevEffects;
          });
          node.effects = [];
        }
      };

      const hideNode = (node: SceneNode): void => {
        restorers.push(hideKeepingLayout(node));
      };

      // GIF 아래에 깔린 단색 등은 투명한 부분이나 여백으로 비쳐 보이므로 남긴다.
      const removeImageFills = (node: SceneNode): void => {
        if (!('fills' in node) || node.fills === figma.mixed) {
          hideNode(node);
          return;
        }
        const prevFills = node.fills;
        restorers.push(() => {
          node.fills = prevFills;
        });
        node.fills = prevFills.filter((paint) => paint.type !== 'IMAGE');
      };

      const prevWrapperFills = wrapper.fills;
      restorers.push(() => {
        wrapper.fills = prevWrapperFills;
      });
      wrapper.fills =
        mode === 'overlay' ? [] : [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];

      try {
        if (resolved) {
          const { target, ancestorIds } = resolved;
          let seenTarget = false;

          const walkPaintOrder = (node: SceneNode): void => {
            if (node.id === target.id) {
              if (mode === 'background') {
                removeImageFills(node);
              } else {
                hideNode(node);
              }
              seenTarget = true;
              return;
            }
            if (ancestorIds.has(node.id)) {
              if (mode === 'overlay') {
                saveAndClearContainerPaints(node);
              }
              if ('children' in node) {
                for (const child of getChildrenInPaintOrder(node)) {
                  walkPaintOrder(child);
                }
              }
              return;
            }
            if (mode === 'overlay' && !seenTarget) {
              hideNode(node);
              return;
            }
            if (mode === 'background' && seenTarget) {
              hideNode(node);
            }
          };

          walkPaintOrder(clone);
        }

        wrapper.resizeWithoutConstraints(frameWidth, segmentHeight);
        clone.x = 0;
        clone.y = -top;

        return await wrapper.exportAsync({
          format: 'PNG',
          constraint: { type: 'SCALE', value: scale },
          contentsOnly: true,
          colorProfile: 'SRGB',
        });
      } finally {
        for (let i = restorers.length - 1; i >= 0; i -= 1) {
          restorers[i]!();
        }
      }
    };

    const renderGifOverlay = (top: number, bottom: number, gifNodeId: string) =>
      renderGifLayerPng(top, bottom, gifNodeId, 'overlay');

    const renderGifBackground = (top: number, bottom: number, gifNodeId: string) =>
      renderGifLayerPng(top, bottom, gifNodeId, 'background');

    let motionPrepared = false;
    const prepareMotion = (): void => {
      // The page frame's own animation would move the clone out of the slice window.
      for (const style of clone.animationStyles) {
        clone.removeAnimationStyle(style.id);
      }
      for (const name of Object.keys(clone.manualKeyframeTracks)) {
        if (name !== 'fills' && name !== 'strokes' && name !== 'effects') {
          clone.removeManualKeyframeTrack({
            type: 'PROPERTY',
            name: name as KeyframePropertyFieldName,
          });
        }
      }

      const animated = clone.findOne((node) => hasMotionKeyframes(node.animations));
      const timeline = wrapper.timelines[0];
      if (!animated || !timeline) {
        throw new Error(
          'Figma가 임시 복제본에 Motion 애니메이션을 옮기지 못했습니다. 애니메이션이 있는 최상위 프레임을 선택했는지 확인해 주세요.',
        );
      }
      const duration = root.timelines[0]?.duration;
      if (duration && Math.abs(duration - timeline.duration) > 1e-3) {
        wrapper.setTimelineDuration(timeline.id, duration);
      }
      motionPrepared = true;
    };

    const renderMotionGif = async (top: number, bottom: number): Promise<Uint8Array> => {
      if (wrapper.removed || clone.removed) {
        throw new Error('임시 렌더링 노드가 삭제되어 작업을 계속할 수 없습니다.');
      }
      if (!motionPrepared) {
        prepareMotion();
      }
      wrapper.resizeWithoutConstraints(frameWidth, bottom - top);
      clone.x = 0;
      clone.y = -top;

      let bytes: Uint8Array;
      try {
        bytes = await wrapper.exportAsync({
          format: 'GIF',
          loopCount: 0,
          constraint: { type: 'WIDTH', value: expectedWidth },
        });
      } catch (err) {
        throw new Error(
          `Figma Motion 구간 [${top}, ${bottom})을 GIF로 만들지 못했습니다. ‘GIF 구분 자동 분할’을 끄면 정지 이미지로 내보낼 수 있습니다. (${err instanceof Error ? err.message : String(err)})`,
        );
      }
      if (!isGifSignature(bytes)) {
        throw new Error(`Figma Motion 구간 [${top}, ${bottom})의 결과가 GIF 형식이 아닙니다.`);
      }
      return bytes;
    };

    return { renderSegment, renderGifOverlay, renderGifBackground, renderMotionGif, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}
