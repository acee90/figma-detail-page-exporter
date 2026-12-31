import { explainCuts, explainUnsplitMedia, limitLines, type ExportedFile } from './explain';
import type { SelectionReport } from './messages';
import type { ExportPlan } from './planner';

export const PLUGIN_VERSION = '0.1.1';
/** 제보 수신 Worker(worker/). 주소를 바꾸면 manifest.json의 networkAccess도 함께 바꾼다. */
export const REPORT_ENDPOINT = 'https://reports.jeommechu.dev/report';
/** GitHub 이슈 본문 상한(65,536자)보다 여유 있게 잡는다. */
export const MAX_REPORT_CHARS = 60_000;

export interface BugReportFailure {
  time: string;
  message: string;
  stack?: string;
  progress?: { stage: string; filename: string; index: number; total: number };
}

export interface BugReportData {
  /** 사용자가 직접 적은 설명 */
  note: string;
  environment: Record<string, unknown>;
  options: { splitGifs: boolean } & Record<string, unknown>;
  failure: BugReportFailure | null;
  selection: SelectionReport | null;
  plan: ExportPlan | null;
  /** 마지막으로 완료한 내보내기. 이후 옵션을 바꿔도 당시 계획과 결과를 비교할 수 있다. */
  lastExport: { plan: ExportPlan; files: readonly ExportedFile[] } | null;
  manualMatches: readonly unknown[];
  logs: readonly unknown[];
}

const SINGLE_NAME_KEYS = new Set(['frameName', 'nodeName', 'fileName', 'manualFileName', 'zipFilename']);
const NAME_LIST_KEYS = new Set(['occludingLayerNames', 'mixedFillNodeNames', 'unsupportedImageStrokeNodes']);

/**
 * 프레임·레이어·파일 이름을 <name-N>으로 바꾼다. 리포트는 외부로 전송된다.
 */
export function redactNames<T>(value: T): T {
  const aliases = new Map<string, string>();
  const register = (name: unknown): void => {
    if (typeof name === 'string' && name.length > 0 && !aliases.has(name)) {
      aliases.set(name, `<name-${aliases.size + 1}>`);
    }
  };

  const collect = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(collect);
    } else if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (SINGLE_NAME_KEYS.has(key)) register(child);
        if (NAME_LIST_KEYS.has(key) && Array.isArray(child)) child.forEach(register);
        collect(child);
      }
    }
  };
  collect(value);

  const ordered = [...aliases].sort(([a], [b]) => b.length - a.length);

  const scrubText = (text: string): string => {
    // 가림 목록을 나열하는 안내 문구는 통째로 지운다.
    let out = text.replace(/레이어\(.*\)를/g, '레이어(…)를');
    for (const [name, alias] of ordered) {
      out = out.split(`“${name}”`).join(`“${alias}”`);
      // 짧은 이름은 일반 단어와 겹치므로 따옴표로 감싼 경우만 바꾼다.
      if (name.length >= 4) out = out.split(name).join(alias);
    }
    return out;
  };

  const scrub = (node: unknown, key: string): unknown => {
    if (typeof node === 'string') {
      if (SINGLE_NAME_KEYS.has(key) || NAME_LIST_KEYS.has(key)) {
        return aliases.get(node) ?? node;
      }
      return scrubText(node);
    }
    if (Array.isArray(node)) {
      return node.map((child) => scrub(child, key));
    }
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node).map(([childKey, child]) => [childKey, scrub(child, childKey)]),
      );
    }
    return node;
  };

  return scrub(value, '') as T;
}

/** GIF 프레임 목록은 수백 개일 수 있어 앞부분만 남긴다. */
function compactReplacer(key: string, value: unknown): unknown {
  return key === 'frames' && Array.isArray(value) ? value.slice(0, 3) : value;
}

/**
 * 전송·복사용 마크다운 리포트. 길면 덜 중요한 항목부터 줄인다.
 */
export function buildBugReport(data: BugReportData): string {
  const safe = redactNames(data);
  const cutPlan = safe.lastExport?.plan ?? safe.plan;
  const cuts = cutPlan ? limitLines(explainCuts(cutPlan, safe.lastExport?.files ?? [])) : [];
  const unsplit = safe.selection
    ? limitLines(explainUnsplitMedia(safe.selection, cutPlan, safe.options.splitGifs))
    : [];
  const errorCodes = [...new Set(safe.plan?.errors.map((e) => e.code) ?? [])];
  const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim() || '-';
  const block = (lines: readonly string[]): string[] => ['```', ...(lines.length ? lines : ['-']), '```'];

  const render = (limit: number): string => {
    const { selection, plan, lastExport } = safe;
    const trimPlan = (p: ExportPlan): ExportPlan => ({
      ...p,
      items: p.items.slice(0, limit),
      errors: p.errors.slice(0, limit),
      warnings: p.warnings.slice(0, limit),
    });
    const payload = {
      environment: safe.environment,
      options: safe.options,
      failure: safe.failure,
      selection: selection && {
        ...selection,
        fills: selection.fills.slice(0, limit),
        layers: selection.layers.slice(0, limit),
      },
      plan: plan && trimPlan(plan),
      lastExport: lastExport && {
        plan: trimPlan(lastExport.plan),
        files: lastExport.files.slice(0, limit),
      },
      manualMatches: safe.manualMatches.slice(0, limit),
      logs: safe.logs.slice(-limit),
    };
    return [
      '### Export+ 버그 리포트',
      `- 설명: ${oneLine(safe.note)}`,
      `- 오류: ${oneLine(safe.failure?.message ?? '')}`,
      `- 차단 코드: ${errorCodes.join(', ') || '-'}`,
      `- 플러그인: ${PLUGIN_VERSION}`,
      '',
      `#### 자른 위치와 이유 (${safe.lastExport ? '마지막 내보내기' : '현재 계획'})`,
      ...block(cuts),
      '#### 따로 자르지 않은 이미지·영상',
      ...block(unsplit),
      '',
      '<details><summary>메타데이터</summary>',
      '',
      '```json',
      JSON.stringify(payload, compactReplacer),
      '```',
      '',
      '</details>',
    ].join('\n');
  };

  let text = '';
  for (const limit of [Infinity, 100, 30, 10, 3]) {
    text = render(limit);
    if (text.length <= MAX_REPORT_CHARS) return text;
  }
  return `${text.slice(0, MAX_REPORT_CHARS)}\n…(잘림)`;
}
