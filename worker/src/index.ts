interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  GITHUB_REPO: string;
  /** 비공개 저장소의 Issues 쓰기 권한만 가진 토큰 (wrangler secret) */
  GITHUB_TOKEN: string;
  IP_LIMITER: Limiter;
  GLOBAL_LIMITER: Limiter;
}

const REPORT_HEADER = '### Export+ 버그 리포트';
/** GitHub 이슈 본문 상한(65,536자) 안쪽 */
const MAX_CHARS = 62_000;
const MAX_BYTES = MAX_CHARS * 3;

// 플러그인 iframe의 origin은 null이라 모든 출처를 허용해야 한다.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: CORS });
}

function issueTitle(report: string): string {
  const field = (name: string): string | undefined => {
    const value = new RegExp(`^- ${name}: (.*)$`, 'm').exec(report)?.[1]?.trim();
    return value && value !== '-' ? value : undefined;
  };
  return `[제보] ${(field('설명') ?? field('오류') ?? '설명 없음').slice(0, 100)}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== '/report') return json(404, { error: 'not-found' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' });

    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (!(await env.IP_LIMITER.limit({ key: ip })).success) return json(429, { error: 'rate-limited' });

    const length = Number(request.headers.get('Content-Length'));
    if (!length || length > MAX_BYTES) return json(413, { error: 'too-large' });

    const report = await request.text();
    if (report.length > MAX_CHARS) return json(413, { error: 'too-large' });
    if (!report.startsWith(REPORT_HEADER)) return json(400, { error: 'invalid-report' });

    if (!(await env.GLOBAL_LIMITER.limit({ key: 'all' })).success) {
      return json(429, { error: 'rate-limited' });
    }

    // 외부 입력이 GitHub 사용자에게 멘션 알림을 보내지 못하게 한다.
    const safe = (text: string): string => text.replace(/@/g, '＠');
    let response: Response;
    try {
      response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'export-plus-reports',
        },
        body: JSON.stringify({ title: safe(issueTitle(report)), body: safe(report) }),
      });
    } catch (err) {
      console.error('github request failed', err);
      return json(502, { error: 'upstream-failed' });
    }
    if (!response.ok) {
      console.error('github rejected the issue', response.status);
      return json(502, { error: 'upstream-failed' });
    }
    const issue = (await response.json()) as { number: number };
    return json(201, { id: issue.number });
  },
};
