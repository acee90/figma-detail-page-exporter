import type { SelectionReport } from './messages';
import type { ExportPlan } from './planner';

export type AnalysisState = 'loading' | 'done' | 'failed';

export interface ExportGuide {
  message: string;
  canReanalyze: boolean;
}

/**
 * Export 버튼이 꺼진 이유와 다음에 할 일. 내보낼 수 있거나 분석 중이면 null이다
 * (분석 중 표시는 버튼이 직접 한다).
 */
export function getExportGuide(
  analysis: AnalysisState,
  report: SelectionReport | null,
  plan: ExportPlan | null,
): ExportGuide | null {
  if (analysis === 'loading') return null;
  if (analysis === 'failed' || !report) {
    return { message: '프레임을 분석하지 못했습니다.', canReanalyze: true };
  }
  if (report.status !== 'ok') {
    return { message: report.message, canReanalyze: false };
  }
  if (report.stale) {
    return { message: '분석한 뒤 레이어가 바뀌었습니다.', canReanalyze: true };
  }
  if (!plan || !plan.canExport) {
    const count = plan?.errors.length ?? 0;
    return count > 0
      ? { message: `아래 오류 ${count}건을 해결하면 내보낼 수 있습니다.`, canReanalyze: false }
      : { message: '내보낼 구간을 만들지 못했습니다.', canReanalyze: true };
  }
  return null;
}
