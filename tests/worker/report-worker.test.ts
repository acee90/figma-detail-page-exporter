import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBugReport } from '../../src/core';
import worker, { type Env } from '../../worker/src/index';

const limiter = (success: boolean) => ({ limit: async () => ({ success }) });
const env = (ok = true): Env => ({
  GITHUB_REPO: 'o/r',
  GITHUB_TOKEN: 't',
  IP_LIMITER: limiter(ok),
  GLOBAL_LIMITER: limiter(true),
});

function post(body: string): Request {
  return new Request('https://x.dev/report', {
    method: 'POST',
    body,
    headers: { 'Content-Length': String(new TextEncoder().encode(body).length) },
  });
}

const report = buildBugReport({
  note: '',
  lastExport: null,
  environment: {},
  options: { splitGifs: true },
  failure: { time: 't', message: 'boom @someone' },
  selection: null,
  plan: null,
  manualMatches: [],
  logs: [],
});

afterEach(() => vi.unstubAllGlobals());

describe('report worker', () => {
  it('files an issue without mentions and returns its number', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ number: 7 }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await worker.fetch(post(report), env());
    expect(res.status).toBe(201);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await res.json()).toEqual({ id: 7 });
    const sent = String(fetchMock.mock.calls[0]?.[1].body);
    expect(sent).toContain('[제보] boom');
    expect(sent).not.toContain('@');
  });

  it('rejects bad input and rate-limited callers without calling GitHub', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await worker.fetch(post('spam'), env())).status).toBe(400);
    expect((await worker.fetch(post(report + 'x'.repeat(70_000)), env())).status).toBe(413);
    expect((await worker.fetch(post(report), env(false))).status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports GitHub failures', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 401 }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await worker.fetch(post(report), env())).status).toBe(502);
  });
});
