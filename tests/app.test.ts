import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ERROR_CODE } from '../src/constants/error-code.js';

const app = createApp();

describe('GET /health', () => {
  it('공통 성공 형식으로 status ok를 돌려준다', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: '정상입니다.', data: { status: 'ok' } });
  });
});

describe('없는 경로', () => {
  it('404를 공통 실패 형식으로 돌려준다', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'GET /nope 경로가 없습니다.', error: { code: 'COMMON_NOT_FOUND' } });
  });

  it.each(['/feedback', '/events', '/admin/feedback', '/api/feedbacks'])('버전 없는 예전 경로 %s는 404', async (path) => {
    expect((await request(app).post(path).send({})).status).toBe(404);
  });
});

describe('CORS', () => {
  it('허용한 주소에는 Access-Control-Allow-Origin을 붙인다', async () => {
    const res = await request(app).get('/health').set('Origin', 'http://localhost:3000');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });

  it('허용하지 않은 주소에는 붙이지 않는다', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://evil.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('보안 헤더', () => {
  it('모든 응답에 iframe 금지·Referrer 없음, X-Powered-By 없음', async () => {
    for (const path of ['/health', '/api-docs/', '/nope']) {
      const res = await request(app).get(path);
      expect(res.headers['x-frame-options'], path).toBe('DENY');
      expect(res.headers['referrer-policy'], path).toBe('no-referrer');
      expect(res.headers['x-powered-by'], path).toBeUndefined();
    }
  });

  it('관리자 응답은 캐시에 남기지 않는다 (인증 실패 응답 포함), 공개 응답은 그대로', async () => {
    expect((await request(app).get('/api/v1/admin/feedbacks')).headers['cache-control']).toBe('no-store');
    expect((await request(app).get('/health')).headers['cache-control']).toBeUndefined();
  });
});

describe('관리자 화면 /admin', () => {
  it('/admin → /admin/ 로 보내고, 화면·스크립트·서식 이름표를 내준다', async () => {
    expect((await request(app).get('/admin')).headers.location).toBe('/admin/');
    const page = await request(app).get('/admin/');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<script src="admin.js" defer></script>');
    expect((await request(app).get('/admin/admin.js')).headers['content-type']).toContain('javascript');
    const names = await request(app).get('/admin/form-names.json');
    expect(Object.keys(names.body)).toHaveLength(41);
  });

  it('작성 도우미 칸 이름표: 서식 번호는 v1 번호 안에 있고, 칸 id는 서버가 받는 형식, 이름은 비어 있지 않다', async () => {
    const forms = (await request(app).get('/admin/form-names.json')).body as Record<string, string>;
    const fields = (await request(app).get('/admin/field-names.json')).body as Record<string, Record<string, string>>;
    expect(Object.keys(fields).length).toBeGreaterThanOrEqual(29); // gusring-web-v2 2026-11-16 기준 29개 서식
    for (const [formNo, byId] of Object.entries(fields)) {
      expect(forms[formNo], formNo).toBeTruthy();
      for (const [id, label] of Object.entries(byId)) {
        expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
        expect(label.trim().length, `${formNo}.${id}`).toBeGreaterThan(0);
      }
    }
    // formKey → 번호 표: 서버가 받는 formKey 형식이고, 가리키는 번호의 칸 이름표가 있다
    const keys = (await request(app).get('/admin/form-keys.json')).body as Record<string, number>;
    expect(keys['birth-report']).toBe(4);
    for (const [key, formNo] of Object.entries(keys)) {
      expect(key).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
      expect(fields[formNo], key).toBeTruthy();
    }
  });

  it('이 서버 파일만 실행하는 CSP (인라인 스크립트·외부 연결·iframe 금지)', async () => {
    const csp = (await request(app).get('/admin/')).headers['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
  });

  it('화면 코드는 이용자 글을 innerHTML로 넣지 않는다', async () => {
    const js = (await request(app).get('/admin/admin.js')).text;
    expect(js).not.toMatch(/\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/);
  });

  it('없는 화면 파일은 공통 404', async () => {
    const res = await request(app).get('/admin/nope.js');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('COMMON_NOT_FOUND');
  });
});

describe('서식 관리 화면 /admin/forms', () => {
  it('/admin/forms → /admin/forms/, 화면 안 경로는 index.html (SPA), 같은 CSP', async () => {
    expect((await request(app).get('/admin/forms')).headers.location).toBe('/admin/forms/');
    for (const path of ['/admin/forms/', '/admin/forms/edit/4649b09e-ccef-4a29-bd1e-4765fabae66b', '/admin/forms/new']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers['content-type'], path).toContain('text/html');
      expect(res.text, path).toContain('서식 관리');
      expect(res.headers['content-security-policy'], path).toContain("script-src 'self'");
    }
  });

  it('없는 파일(확장자 있음)은 index.html이 아니라 공통 404', async () => {
    const res = await request(app).get('/admin/forms/assets/nope.js');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('COMMON_NOT_FOUND');
  });

  it('관리자 화면에 서식 관리로 가는 링크가 있고, 기존 화면은 그대로', async () => {
    const page = await request(app).get('/admin/');
    expect(page.text).toContain('<a href="forms/" class="link-button">서식 관리</a>');
    expect(page.text).toContain('<script src="admin.js" defer></script>');
  });
});

describe('JSON 본문', () => {
  it('깨진 JSON은 500이 아니라 400 COMMON_BAD_REQUEST', async () => {
    const res = await request(app).post('/api/v1/feedbacks').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('COMMON_BAD_REQUEST');
  });
});

describe('에러 코드', () => {
  it('모두 {도메인}_{내용} 형식이고 HTTP 상태가 4xx·5xx다', () => {
    for (const [code, { status, message }] of Object.entries(ERROR_CODE)) {
      expect(code).toMatch(/^(COMMON|AUTH|USER|FEEDBACK|EVENT|STATS|FORM)_[A-Z_]+$/);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message.length).toBeGreaterThan(0);
    }
  });
});

describe('API 문서 (Swagger)', () => {
  it('/api-docs.json에 모든 경로가 있다', async () => {
    const res = await request(app).get('/api-docs.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    const ops = Object.entries(res.body.paths as Record<string, object>).flatMap(([p, o]) =>
      Object.keys(o).map((m) => `${m.toUpperCase()} ${p}`),
    );
    expect(ops.sort()).toEqual(
      [
        'GET /health',
        'POST /api/v1/feedbacks',
        'POST /api/v1/events',
        'GET /api/v1/admin/feedbacks',
        'PATCH /api/v1/admin/feedbacks/{feedbackId}',
        'DELETE /api/v1/admin/feedbacks/{feedbackId}',
        'GET /api/v1/admin/stats/summary',
        'GET /api/v1/admin/stats/forms',
        'GET /api/v1/admin/stats/daily',
        'GET /api/v1/admin/stats/search',
        'GET /api/v1/admin/stats/fill',
        'GET /api/v1/admin/stats/export',
        'GET /api/v1/admin/audit-logs',
        'POST /api/v1/auth/login',
        'POST /api/v1/auth/logout',
        'POST /api/v1/auth/password',
        'GET /api/v1/admin/users',
        'POST /api/v1/admin/users',
        'PATCH /api/v1/admin/users/{username}',
        'POST /api/v1/admin/users/{username}/password',
        'POST /api/v1/admin/users/{username}/unlock',
        'GET /api/v1/auth/me',
        'GET /api/v1/forms',
        'GET /api/v1/forms/{key}',
        'GET /api/v1/form-images/{id}',
        'GET /api/v1/admin/forms',
        'POST /api/v1/admin/forms',
        'GET /api/v1/admin/forms/{id}',
        'PATCH /api/v1/admin/forms/{id}',
        'DELETE /api/v1/admin/forms/{id}',
        'POST /api/v1/admin/forms/{id}/publish',
        'GET /api/v1/admin/forms/{id}/versions',
        'POST /api/v1/admin/forms/{id}/versions/{version}/restore',
        'POST /api/v1/admin/form-images',
      ].sort(),
    );
  });

  it('관리자 경로(+로그인 상태 확인·비밀번호 바꾸기)에는 인증이 걸려 있고, 공개 경로에는 없다', async () => {
    const { body } = await request(app).get('/api-docs.json');
    for (const [p, ops] of Object.entries(body.paths as Record<string, Record<string, { security?: unknown[] }>>)) {
      for (const op of Object.values(ops)) {
        expect(Boolean(op.security?.length), p).toBe(p.startsWith('/api/v1/admin/') || p === '/api/v1/auth/me' || p === '/api/v1/auth/password');
      }
    }
  });

  it('계정 관리자만 하는 경로(계정 관리·서식 공개·삭제)는 로그인 쿠키만 (토큰 없음)', async () => {
    const { body } = await request(app).get('/api-docs.json');
    const paths = body.paths as Record<string, Record<string, { security?: Record<string, unknown>[] }>>;
    const managerOnly = [
      paths['/api/v1/admin/forms/{id}']!.delete,
      paths['/api/v1/admin/forms/{id}/publish']!.post,
      ...Object.values(paths['/api/v1/admin/users']!),
    ];
    for (const op of managerOnly) expect(op!.security).toEqual([{ adminSession: [] }]);
    expect(paths['/api/v1/admin/forms/{id}']!.patch!.security).toEqual([{ adminSession: [] }, { adminToken: [] }]);
  });

  it('/api-docs 화면이 열린다', async () => {
    const res = await request(app).get('/api-docs/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('swagger-ui');
  });
});
