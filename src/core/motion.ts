import type { LocalBox } from './planner';

/** Figma scales video/GIF exports down to fit this size. */
export const MOTION_GIF_MAX_WIDTH = 3840;
export const MOTION_GIF_MAX_HEIGHT = 2160;

/** Subset of the Plugin API's KeyframeBinding needed to measure movement. */
export interface MotionBinding {
  readonly baseValue: { readonly value: unknown };
  readonly tracks: ReadonlyArray<{
    readonly keyframeOperation: 'SET' | 'OFFSET' | 'SCALE';
    readonly keyframes: ReadonlyArray<{ readonly value: { readonly value: unknown } }>;
  }>;
}

export type MotionBindings = Readonly<Record<string, unknown>>;

export interface MotionLayer {
  nodeId: string;
  nodeName: string;
  /** Everything the layer can cover while it animates, after ancestor clipping. */
  motionBox: LocalBox;
  /** Closest full-width section containing the layer, or null when there is none of a usable height. */
  sectionBox: LocalBox | null;
}

/** True when a node's `animations` map holds any keyframes, including nested fills/strokes/effects. */
export function hasMotionKeyframes(animations: unknown): boolean {
  if (!animations || typeof animations !== 'object') {
    return false;
  }
  const record = animations as Record<string, unknown>;
  if (Array.isArray(record.tracks)) {
    return record.tracks.some(
      (t: { keyframes?: readonly unknown[] } | null) => (t?.keyframes?.length ?? 0) > 0,
    );
  }
  return Object.values(record).some(hasMotionKeyframes);
}

function readAxisY(value: unknown): number | null {
  const v =
    value && typeof value === 'object' && 'y' in value ? (value as { y: unknown }).y : value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Base value and the lowest/highest absolute value reached along the Y axis. */
function measureY(binding: unknown): { base: number; min: number; max: number } | null {
  if (!hasMotionKeyframes(binding)) {
    return null;
  }
  const { baseValue, tracks } = binding as MotionBinding;
  const base = readAxisY(baseValue?.value);
  if (base === null) {
    return null;
  }
  let min = base;
  let max = base;
  for (const track of tracks) {
    for (const keyframe of track.keyframes) {
      const v = readAxisY(keyframe.value?.value);
      if (v === null) continue;
      const absolute =
        track.keyframeOperation === 'OFFSET'
          ? base + v
          : track.keyframeOperation === 'SCALE'
            ? base * v
            : v;
      min = Math.min(min, absolute);
      max = Math.max(max, absolute);
    }
  }
  return { base, min, max };
}

/**
 * Lowest/highest Y offset from the resting position. Translation keyframes are offsets even on SET tracks,
 * while `baseValue` may hold the layer's position in its parent, so the two must not be subtracted.
 */
function measureMoveY(binding: unknown): { min: number; max: number } {
  let min = 0;
  let max = 0;
  if (hasMotionKeyframes(binding)) {
    for (const track of (binding as MotionBinding).tracks) {
      for (const keyframe of track.keyframes) {
        const v = readAxisY(keyframe.value?.value);
        if (v === null) continue;
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
  }
  return { min, max };
}

/** Grows a layer's resting box vertically to cover its translation, scale, resize and rotation. */
export function expandBoxByMotion(box: LocalBox, animations: MotionBindings): LocalBox {
  let { top, bottom } = box;

  const height = measureY(animations.HEIGHT);
  if (height) {
    bottom += height.max - height.base;
  }

  for (const key of ['SCALE_Y', 'SCALE_XY']) {
    const scale = measureY(animations[key]);
    if (scale) {
      const ratio = scale.base > 0 ? scale.max / scale.base : scale.max;
      const grow = (Math.max(0, ratio - 1) * (bottom - top)) / 2;
      top -= grow;
      bottom += grow;
    }
  }

  if (hasMotionKeyframes(animations.ROTATION)) {
    const center = (top + bottom) / 2;
    const radius = Math.hypot(box.right - box.left, bottom - top) / 2;
    top = center - radius;
    bottom = center + radius;
  }

  for (const key of ['TRANSLATION_Y', 'TRANSLATION_XY']) {
    const move = measureMoveY(animations[key]);
    top += move.min;
    bottom += move.max;
  }

  return { left: box.left, top, right: box.right, bottom };
}

export interface MotionInterval {
  top: number;
  bottom: number;
  nodeId: string;
  nodeNames: string[];
}

/**
 * Turns animated layers into disjoint full-width [top, bottom) slices.
 * A whole section is preferred. If that would swallow an image GIF, only the animated part is used,
 * and a layer that still collides with the image GIF is returned in `skipped`.
 */
export function buildMotionIntervals(
  layers: readonly MotionLayer[],
  frameHeight: number,
  occupied: ReadonlyArray<{ top: number; bottom: number }>,
): { intervals: MotionInterval[]; skipped: MotionLayer[] } {
  const skipped: MotionLayer[] = [];
  const found: MotionInterval[] = [];
  const isFree = (r: { top: number; bottom: number }): boolean =>
    occupied.every((o) => r.bottom <= o.top || r.top >= o.bottom);

  for (const layer of layers) {
    // The small slack keeps float noise from adding a whole pixel row.
    const tight = {
      top: Math.max(0, Math.floor(layer.motionBox.top + 0.01)),
      bottom: Math.min(frameHeight, Math.ceil(layer.motionBox.bottom - 0.01)),
    };
    if (tight.bottom <= tight.top) {
      continue;
    }
    const section = layer.sectionBox;
    const wide = section
      ? {
          top: Math.max(0, Math.min(tight.top, Math.round(section.top))),
          bottom: Math.min(frameHeight, Math.max(tight.bottom, Math.round(section.bottom))),
        }
      : tight;
    const range = isFree(wide) ? wide : tight;
    if (!isFree(range)) {
      skipped.push(layer);
      continue;
    }
    found.push({ ...range, nodeId: layer.nodeId, nodeNames: [layer.nodeName] });
  }

  found.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const intervals: MotionInterval[] = [];
  for (const item of found) {
    const last = intervals[intervals.length - 1];
    if (last && item.top < last.bottom) {
      last.bottom = Math.max(last.bottom, item.bottom);
      for (const name of item.nodeNames) {
        if (!last.nodeNames.includes(name)) last.nodeNames.push(name);
      }
    } else {
      intervals.push(item);
    }
  }
  return { intervals, skipped };
}
