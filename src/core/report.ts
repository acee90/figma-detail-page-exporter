import { explainCuts, explainUnsplitMedia, type ExportedFile } from './explain';
import type { SelectionReport } from './messages';
import type { ExportPlan } from './planner';

export const PLUGIN_VERSION = '0.1.3';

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
 * 프레임·레이어·파일 이름을 <name-N>으로 바꾼다. 리포트는 사용자가 다른 사람에게 보내는 파일이다.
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
  if (key === 'frames' && Array.isArray(value)) return value.slice(0, 3);
  // 숫자 쌍이 수천 개일 수 있어 한 줄로 줄인다.
  if (key === 'cutGuides') return JSON.stringify(value);
  return value;
}

/**
 * 사용자가 저장해 직접 보내는 JSON 리포트. 사람이 먼저 볼 요약을 앞에 둔다.
 */
export function buildBugReport(data: BugReportData): string {
  const safe = redactNames(data);
  const cutPlan = safe.lastExport?.plan ?? safe.plan;
  const { note, ...details } = safe;
  const report = {
    note: note.trim(),
    pluginVersion: PLUGIN_VERSION,
    error: safe.failure?.message ?? null,
    blockedBy: [...new Set(safe.plan?.errors.map((e) => e.code) ?? [])],
    cutsFrom: safe.lastExport ? 'lastExport' : 'currentPlan',
    cuts: cutPlan ? explainCuts(cutPlan, safe.lastExport?.files ?? []) : [],
    unsplitMedia: safe.selection
      ? explainUnsplitMedia(safe.selection, cutPlan, safe.options.splitGifs)
      : [],
    ...details,
  };
  return JSON.stringify(report, compactReplacer, 2);
}
