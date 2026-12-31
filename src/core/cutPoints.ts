/** 긴 정적 구간을 어디서 잘라야 내용이 끊기지 않는지 판단할 재료. 좌표는 루트 프레임 기준이다. */
export interface CutGuides {
  /** 프레임 폭을 채우는 컨테이너의 위·아래 끝. depth는 루트의 자식이 1이다. */
  sectionEdges: ReadonlyArray<{ y: number; depth: number }>;
  /** 중간을 자르면 안 되는 레이어의 [위, 아래] */
  content: ReadonlyArray<readonly [number, number]>;
}

/** section: 섹션 경계, layer-gap: 레이어를 가로지르지 않는 곳, limit: 자를 곳이 없어 한도에서 자름 */
export type CutKind = 'section' | 'layer-gap' | 'limit';

export interface CutPoint {
  y: number;
  kind: CutKind;
}

/** 섹션끼리 소수점이나 1px 정도 겹친 것은 가로지른 것으로 보지 않는다. */
const OVERLAP_TOLERANCE_PX = 1.5;
/** 이보다 앞에서 자르면 너무 얇은 조각이 생기므로 쓰지 않는다. */
const MIN_CHUNK_RATIO = 0.1;

/**
 * start에서 limit px 안의 자를 위치를 고른다. 호출자는 구간이 limit보다 길 때만 부른다.
 */
export function findCutPoint(start: number, limit: number, guides: CutGuides | undefined): CutPoint {
  const hardEnd = start + limit;
  const earliest = start + Math.max(1, limit * MIN_CHUNK_RATIO);
  if (!guides) {
    return { y: hardEnd, kind: 'limit' };
  }

  // 한도보다 긴 레이어는 어디서 잘라도 끊기므로 판단에서 뺀다.
  const content = guides.content.filter(
    ([top, bottom]) => bottom - top <= limit && bottom > start && top < hardEnd,
  );
  const crosses = (y: number): boolean =>
    content.some(([top, bottom]) => top + OVERLAP_TOLERANCE_PX < y && bottom - OVERLAP_TOLERANCE_PX > y);

  const edges = guides.sectionEdges
    .map((edge) => ({ y: Math.round(edge.y), depth: edge.depth }))
    .filter((edge) => edge.y >= earliest && edge.y <= hardEnd)
    .filter((edge) => !crosses(edge.y));
  // 한도의 절반을 넘긴 경계 중에서는 바깥쪽 섹션을, 없으면 가장 아래쪽 경계를 고른다.
  const lateEdges = edges.filter((edge) => edge.y >= start + limit / 2);
  const best =
    lateEdges.sort((a, b) => a.depth - b.depth || b.y - a.y)[0] ?? edges.sort((a, b) => b.y - a.y)[0];
  if (best) {
    return { y: best.y, kind: 'section' };
  }

  // 한도에서 시작해, 걸린 레이어의 위쪽 끝으로 올라가며 빈 곳을 찾는다.
  let y = hardEnd;
  while (y >= earliest) {
    const at = y;
    const tops = content
      .filter(([top, bottom]) => top + OVERLAP_TOLERANCE_PX < at && bottom - OVERLAP_TOLERANCE_PX > at)
      .map(([top]) => top);
    if (tops.length === 0) {
      return { y, kind: 'layer-gap' };
    }
    y = Math.floor(Math.min(...tops));
  }
  return { y: hardEnd, kind: 'limit' };
}
