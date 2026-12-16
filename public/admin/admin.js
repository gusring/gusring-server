// 구스링 관리자 화면. 같은 서버의 /api/v1/admin/* 만 부른다 (docs/api.md).
// 이용자가 쓴 글(피드백·검색어)은 textContent로만 넣는다. innerHTML 금지.
'use strict';

// 로그인은 서버가 HttpOnly 쿠키로 유지한다. 이 화면은 비밀번호·세션 값을 저장하지 않는다.
const PAGE = 20;
const LANG_NAMES = { ko: '한국어', en: 'English', zh: '中文', ja: '日本語', vi: 'Tiếng Việt' };
const STATUS_NAMES = { new: '새 글', read: '읽음', resolved: '처리함' };
const TYPE_NAMES = { general: '일반', translation: '번역', guide: '안내', bug: '오류' };

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Number(n).toLocaleString('ko-KR');

let formNames = {};
let fieldNames = {}; // 서식 번호 → 칸 id → 한국어 칸 이름 (작성 도우미, scripts/gen-field-names.mts)
let formKeys = {}; // 작성 도우미 formKey → 서식 번호 (번호 없이 온 옛 기록용)
/** 지금 로그인한 관리자 { username, role, mustChangePassword } */
let me = null;
const ROLE_NAMES = { manager: '계정 관리자', staff: '일반 관리자' };

/** 임시 비밀번호: 헷갈리는 글자(0 O 1 l I) 없이 14자 */
function generatePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}
let fbOffset = 0;

/** 요소 만들기. children은 문자열(글자로만 들어감) 또는 요소 */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// ── 로그인 ──
/** notice: 오류가 아닌 안내(로그아웃 등)는 회색으로 */
/** 로그인 화면으로 갈 때 이전 사람의 데이터를 화면에서 지운다 (같은 컴퓨터를 다음 사람이 쓸 때 보이지 않게) */
function clearApp() {
  me = null;
  for (const id of ['#cards', '#daily', '#langs', '#forms', '#fill', '#fields', '#search-top', '#search-zero', '#feedbacks', '#audit', '#users', '#status', '#who']) {
    $(id).replaceChildren();
  }
  $('#fb-page').textContent = '';
  $('#audit-page').textContent = '';
  $('#menu-users').hidden = true;
  $('#fb-new').hidden = true;
}

function showLogin(message, notice = false) {
  clearApp();
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#login-error').textContent = message || '';
  $('#login-error').className = notice ? 'muted' : 'error';
  $('#password').value = '';
  ($('#username').value ? $('#password') : $('#username')).focus();
}

class AuthError extends Error {}

/** path는 /api/v1 뒤 경로. 쿠키는 같은 출처라 브라우저가 붙인다 */
function call(path, opts = {}) {
  const headers = {};
  if (opts.body) headers['Content-Type'] = 'application/json';
  return fetch(`/api/v1${path}`, { ...opts, headers, credentials: 'same-origin' });
}

async function api(path, opts = {}) {
  const res = await call(`/admin${path}`, opts);
  if (res.status === 401) throw new AuthError('로그인이 끝났습니다. 다시 로그인해 주세요.');
  if (opts.raw) {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  }
  const json = await res.json().catch(() => null);
  if (!json) throw new Error(`HTTP ${res.status}`);
  if (!json.success) throw new Error(json.message);
  return json;
}

// ── 기간 (한국 날짜) ──
const kstToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function setDays(days) {
  const to = kstToday();
  $('#to').value = to;
  $('#from').value = addDays(to, -(days - 1));
  for (const b of document.querySelectorAll('.seg button')) b.classList.toggle('on', Number(b.dataset.days) === days);
}
const rangeQuery = () => `from=${encodeURIComponent($('#from').value)}&to=${encodeURIComponent($('#to').value)}`;

/** 서식 번호. 없으면 formKey로 찾는다 */
const formNoOf = (formNo, formKey) => (formNo !== null && formNo !== undefined ? formNo : (formKey && formKeys[formKey]) || null);
const formLabel = (rawNo, formKey) => {
  const formNo = formNoOf(rawNo, formKey);
  if (formNo !== null) return `${formNo}. ${formNames[formNo] || '(이름 없음)'}`;
  return formKey || '(서식 없음)';
};
/** 칸 id를 원본 서식의 칸 이름으로. 표에 없으면 id 그대로 */
const fieldLabel = (rawNo, formKey, fieldId) => {
  const formNo = formNoOf(rawNo, formKey);
  return (formNo !== null && fieldNames[formNo]?.[fieldId]) || fieldId;
};

// ── 그리기 ──
function renderCards(s) {
  const items = [
    ['방문자', s.visitors],
    ['서식 조회', s.formViews],
    ['다운로드', s.formDownloads],
    ['작성 도우미 시작', s.fillStarts],
    ['작성 도우미 저장·인쇄', s.fillOutputs],
  ];
  $('#cards').replaceChildren(
    ...items.map(([label, value]) => el('div', { class: 'card stat' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, fmt(value)))),
  );
}

function renderLangs(rows) {
  const max = Math.max(1, ...rows.map((r) => r.visitors));
  $('#langs').replaceChildren(
    rows.length === 0
      ? el('p', { class: 'muted' }, '기록이 없습니다.')
      : el('ul', { class: 'bars' }, rows.map((r) => {
          const fill = el('span', { class: 'fill' });
          fill.style.width = `${(r.visitors / max) * 100}%`; // style 속성은 CSP가 막아서 직접 지정
          return el('li', {},
            el('span', {}, LANG_NAMES[r.lang] || r.lang),
            el('span', { class: 'track' }, fill),
            el('span', { class: 'num' }, fmt(r.visitors)));
        })),
  );
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// 그래프는 실제 화면 폭으로 그린다. 고정 폭을 늘려 맞추면(preserveAspectRatio none) 글자·선이 찌그러진다
let lastDays = null;
let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (lastDays) renderDaily(lastDays); }, 150);
});

function renderDaily(days) {
  lastDays = days;
  const box = $('#daily');
  const W = Math.max(280, Math.round(box.clientWidth || 800)), H = 220, L = 36, R = 8, B = 22, T = 16;
  const max = Math.max(1, ...days.map((d) => Math.max(d.visitors, d.views)));
  const step = (W - L - R) / Math.max(1, days.length);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': '날짜별 방문자와 서식 조회' });
  root.append(svg('line', { class: 'axis', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  for (const v of [0, Math.round(max / 2), max]) {
    if (v > 0) root.append(svg('line', { class: 'grid-line', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    const t = svg('text', { class: 'tick', x: L - 6, y: y(v) + 3, 'text-anchor': 'end' });
    t.textContent = fmt(v);
    root.append(t);
  }
  days.forEach((d, i) => {
    // 막대가 넓은 화면에서 서로 붙은 상자처럼 보이지 않게 폭을 제한하고, 값이 작아도 보이게 최소 높이를 둔다
    const bw = Math.max(2, Math.min(step * 0.6, 24));
    const h = d.visitors > 0 ? Math.max(3, H - B - y(d.visitors)) : 0;
    const bar = svg('rect', { class: 'bar', x: L + i * step + (step - bw) / 2, width: bw, y: H - B - h, height: h, rx: Math.min(3, bw / 2) });
    const tip = svg('title');
    tip.textContent = `${d.day} 방문자 ${fmt(d.visitors)} · 조회 ${fmt(d.views)} · 다운로드 ${fmt(d.downloads)}`;
    bar.append(tip);
    root.append(bar);
  });
  // 날짜 글자(약 40px)가 겹치지 않게 폭에 맞춰 건너뛴다
  const every = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor((W - L - R) / 56))));
  days.forEach((d, i) => {
    if (i % every !== 0) return;
    const t = svg('text', { class: 'tick', x: L + i * step + step / 2, y: H - 6, 'text-anchor': 'middle' });
    t.textContent = d.day.slice(5);
    root.append(t);
  });
  root.append(svg('polyline', { class: 'line', points: days.map((d, i) => `${L + i * step + step / 2},${y(d.views)}`).join(' ') }));
  $('#daily').replaceChildren(root);
}

function terms(target, rows) {
  $(target).replaceChildren(
    ...(rows.length === 0
      ? [el('li', { class: 'empty' }, '없음')]
      : rows.map((r) => el('li', {}, el('span', {}, r.term ?? r.label), el('span', { class: 'num' }, fmt(r.count))))),
  );
}

function table(target, head, rows) {
  $(target).replaceChildren(
    el('thead', {}, el('tr', {}, head.map(([h, n]) => el('th', n ? { class: 'n' } : {}, h)))),
    el('tbody', {}, rows.length === 0
      ? el('tr', {}, el('td', { colspan: head.length, class: 'muted' }, '기록이 없습니다.'))
      : rows.map((cells) => el('tr', {}, cells.map((c, i) => el('td', { class: head[i][1] ? 'n' : i === 0 ? 'name' : '' }, c))))),
  );
}

/**
 * 번호 없이 formKey로만 온 옛 기록을 번호로 찾은 줄에 합친다 (서버는 번호가 있는 기록만 번호로 묶는다).
 * extra: 서식 말고 더 나눌 기준 (칸 id 등). nums: 더할 숫자 칸. 합친 뒤 sortKey가 큰 순
 */
function mergeByForm(rows, nums, sortKey, extra = () => '') {
  const out = new Map();
  for (const r of rows) {
    const formNo = formNoOf(r.formNo, r.formKey);
    const id = `${formNo ?? `k:${r.formKey}`}|${extra(r)}`;
    const cur = out.get(id);
    if (!cur) out.set(id, { ...r, formNo });
    else for (const k of nums) cur[k] += r[k];
  }
  return [...out.values()].sort((a, b) => b[sortKey] - a[sortKey]);
}

function renderForms(rawItems) {
  const items = mergeByForm(rawItems, ['views', 'downloads'], 'views');
  table('#forms', [['서식'], ['조회', 1], ['다운로드', 1], ['다운로드율', 1]],
    items.map((x) => [formLabel(x.formNo, x.formKey), fmt(x.views), fmt(x.downloads), x.views ? `${Math.round((x.downloads / x.views) * 100)}%` : '-']));
}

function renderFill(data) {
  const forms = mergeByForm(data.forms, ['starts', 'previews', 'outputs', 'resets'], 'starts');
  const topFields = mergeByForm(data.topFields, ['opens'], 'opens', (f) => f.fieldId);
  table('#fill', [['서식'], ['시작', 1], ['미리보기', 1], ['저장·인쇄', 1], ['초기화', 1]],
    forms.map((x) => [formLabel(x.formNo, x.formKey), fmt(x.starts), fmt(x.previews), fmt(x.outputs), fmt(x.resets)]));
  terms('#fields', topFields.map((f) => ({ label: `${formLabel(f.formNo, f.formKey)} · ${fieldLabel(f.formNo, f.formKey, f.fieldId)}`, count: f.opens })));
}

// ── 피드백 ──
const fmtTime = (d) => new Date(d).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' });

/** 목록 아래 「총 N건 · 1/3쪽」과 이전·다음 버튼 */
function pager(prefix, page) {
  const pages = Math.max(1, Math.ceil(page.total / PAGE));
  $(`#${prefix}-page`).textContent = `총 ${fmt(page.total)}건${pages > 1 ? ` · ${Math.floor(page.offset / PAGE) + 1} / ${pages}쪽` : ''}`;
  $(`#${prefix}-prev`).disabled = page.offset === 0;
  $(`#${prefix}-next`).disabled = page.offset + PAGE >= page.total;
  $(`#${prefix}-prev`).parentElement.hidden = pages <= 1;
}

/** 빈 목록은 표 안에 한 줄로 */
const emptyRow = (cols, text) => el('tr', {}, el('td', { colspan: String(cols), class: 'empty-row' }, text));

async function loadFeedbacks() {
  const status = $('#fb-status').value;
  const q = new URLSearchParams({ offset: String(fbOffset), limit: String(PAGE) });
  if (status) q.set('status', status);
  const { data, page } = await api(`/feedbacks?${q}`);
  $('#feedbacks').replaceChildren(
    el('thead', {}, el('tr', {}, ['받은 시각', '상태', '종류', '언어', '서식 · 칸', '내용', ''].map((h) => el('th', {}, h)))),
    el('tbody', {}, data.length === 0 ? emptyRow(7, status ? '이 상태의 의견이 없습니다.' : '받은 의견이 없습니다.') : data.map(feedbackRow)),
  );
  pager('fb', page);
}

function feedbackRow(f) {
  const select = el('select', { 'aria-label': '처리 상태', class: `status-select ${f.status}` },
    Object.entries(STATUS_NAMES).map(([v, name]) => {
      const o = el('option', { value: v }, name);
      if (v === f.status) o.selected = true;
      return o;
    }));
  select.addEventListener('change', () => run(async () => {
    await api(`/feedbacks/${f.id}`, { method: 'PATCH', body: JSON.stringify({ status: select.value }) });
    await Promise.all([loadFeedbacks(), loadAudit(), loadNewCount()]);
  }, '상태를 바꿨습니다.'));
  const remove = el('button', { type: 'button', class: 'danger small-btn' }, '삭제');
  remove.addEventListener('click', () => {
    if (!confirm('이 피드백을 지울까요? 되돌릴 수 없습니다.')) return;
    run(async () => {
      await api(`/feedbacks/${f.id}`, { method: 'DELETE' });
      await Promise.all([loadFeedbacks(), loadAudit(), loadNewCount()]);
    }, '피드백을 삭제했습니다.');
  });
  const where = [
    f.formNo !== null || f.formKey ? formLabel(f.formNo, f.formKey) : null,
    f.fieldId ? `칸 ${fieldLabel(f.formNo, f.formKey, f.fieldId)}` : null,
  ].filter(Boolean).join(' · ');
  return el('tr', {},
    el('td', {}, el('time', { datetime: f.createdAt }, fmtTime(f.createdAt))),
    el('td', {}, select),
    el('td', {}, TYPE_NAMES[f.type] || f.type),
    el('td', {}, LANG_NAMES[f.lang] || f.lang),
    el('td', { class: 'name' }, where || el('span', { class: 'muted' }, '-')),
    el('td', { class: 'msg' }, f.message),
    el('td', { class: 'n' }, remove));
}

// ── 불러오기 ──
async function loadStats() {
  const q = rangeQuery();
  const lang = $('#forms-lang').value;
  const [summary, daily, forms, search, fill] = await Promise.all([
    api(`/stats/summary?${q}`),
    api(`/stats/daily?${q}`),
    api(`/stats/forms?${q}${lang ? `&lang=${lang}` : ''}`),
    api(`/stats/search?${q}`),
    api(`/stats/fill?${q}`),
  ]);
  renderCards(summary.data);
  renderLangs(summary.data.visitorsByLang);
  renderDaily(daily.data.days);
  renderForms(forms.data.items);
  terms('#search-top', search.data.top);
  terms('#search-zero', search.data.zeroResult);
  renderFill(fill.data);
}

async function run(fn, done) {
  const status = $('#status');
  status.textContent = '불러오는 중…';
  try {
    await fn();
    status.textContent = done || rangeText();
  } catch (e) {
    if (e instanceof AuthError) showLogin(e.message);
    else status.textContent = `오류: ${e.message}`;
  }
}

// ── 왼쪽 메뉴 (화면 바꾸기) ──
const VIEWS = { stats: '통계', feedback: '의견', users: '계정 관리', audit: '관리 기록' };
let view = 'stats';
/** 기간은 통계 화면에서만 뜻이 있다 */
const rangeText = () => (view === 'stats' ? `${$('#from').value} ~ ${$('#to').value} (한국 시간)` : '');

function showView() {
  let next = location.hash.replace(/^#\/?/, '');
  // 서식 관리 화면의 「비밀번호 바꾸기」는 #/password로 온다
  if (next === 'password') {
    history.replaceState(null, '', '#/stats');
    next = 'stats';
    if (!me.mustChangePassword) openPassword(false);
  }
  if (!VIEWS[next] || (next === 'users' && (!me || me.role !== 'manager'))) next = 'stats';
  view = next;
  // 못 가는 화면(없는 주소, 일반 관리자의 계정 관리)이면 주소도 실제 화면에 맞춘다
  if (location.hash !== `#/${view}`) history.replaceState(null, '', `#/${view}`);
  $('#view-title').textContent = VIEWS[view];
  document.title = `${VIEWS[view]} · 구스링 관리자`;
  for (const bar of document.querySelectorAll('.top [data-for]')) bar.hidden = bar.dataset.for !== view;
  for (const page of document.querySelectorAll('[data-page]')) page.hidden = page.dataset.page !== view;
  for (const a of document.querySelectorAll('.menu a[data-view]')) {
    if (a.dataset.view === view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  $('#status').textContent = rangeText();
  window.scrollTo(0, 0);
}

/** 메뉴의 의견 옆에 새 글 개수 */
async function loadNewCount() {
  const { page } = await api('/feedbacks?status=new&offset=0&limit=1');
  $('#fb-new').textContent = page.total > 99 ? '99+' : String(page.total);
  $('#fb-new').hidden = page.total === 0;
}

// ── 관리 기록 ──
const ACTION_NAMES = {
  login: '로그인', login_failed: '로그인 실패', logout: '로그아웃', password_failed: '비밀번호 확인 실패',
  'feedback.status': '피드백 상태 변경', 'feedback.delete': '피드백 삭제',
  'user.create': '계정 만듦', 'user.password': '비밀번호 바꿈', 'user.disable': '계정 막음', 'user.enable': '계정 풂', 'user.unlock': '잠금 풂',
  'user.role': '역할 바꿈',
  'form.create': '서식 만듦', 'form.update': '서식 초안 저장', 'form.publish': '서식 공개', 'form.delete': '서식 지움',
  'form.restore': '서식 판 되돌림', 'form_image.upload': '서식 이미지 올림',
};
const shortId = (s) => (s.length > 20 ? `${s.slice(0, 8)}…` : s);
let auditOffset = 0;
async function loadAudit() {
  const q = new URLSearchParams({ offset: String(auditOffset), limit: String(PAGE) });
  if ($('#audit-group').value) q.set('group', $('#audit-group').value);
  const { data, page } = await api(`/audit-logs?${q}`);
  $('#audit').replaceChildren(
    el('thead', {}, el('tr', {}, ['시각', '누가', '무엇', '대상'].map((h) => el('th', {}, h)))),
    el('tbody', {}, data.length === 0 ? emptyRow(4, '기록이 없습니다.') : data.map((x) => {
      let target = x.target ? shortId(x.target) : '';
      if (x.action === 'feedback.status' && x.detail) target += ` → ${STATUS_NAMES[x.detail.status] || x.detail.status}`;
      if (x.action === 'user.role' && x.detail) target += ` → ${ROLE_NAMES[x.detail.to] || x.detail.to}`;
      if (x.action.startsWith('form.') && x.detail?.key) target = x.detail.version ? `${x.detail.key} ${x.detail.version}판` : x.detail.key;
      if (x.action === 'user.create' && x.detail) target += ` (${ROLE_NAMES[x.detail.role] || x.detail.role})`;
      const what = x.action === 'user.password' && x.detail && x.detail.temporary ? '비밀번호 초기화' : ACTION_NAMES[x.action] || x.action;
      return el('tr', {},
        el('td', { class: 'time' }, fmtTime(x.createdAt)),
        el('td', {}, x.actor),
        el('td', { class: x.action.includes('failed') ? 'warn' : '' }, what),
        el('td', { class: 'name' }, target || el('span', { class: 'muted' }, '-')));
    })),
  );
  pager('audit', page);
}

// ── 계정 관리 (계정 관리자만) ──
let resetTarget = null;

function userState(u) {
  if (u.disabled) return '막힘';
  if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) return `잠김 (${new Date(u.lockedUntil).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' })}까지)`;
  if (u.mustChangePassword) return '임시 비밀번호';
  return '사용';
}

/** 계정 하나 바꾸기. 성공하면 목록·기록을 다시 불러온다 */
async function userAction(path, method, body, done) {
  try {
    await api(`/users${path}`, { method, body: body ? JSON.stringify(body) : undefined });
    $('#status').textContent = done;
  } catch (e) {
    if (e instanceof AuthError) return showLogin(e.message);
    $('#status').textContent = `오류: ${e.message}`;
  }
  await Promise.all([loadUsers(), loadAudit()]).catch(() => null);
}

function userControls(u) {
  if (u.username === me.username) return el('span', { class: 'muted small' }, '내 계정');
  const role = el('select', { 'aria-label': `${u.username} 역할` },
    Object.entries(ROLE_NAMES).map(([v, name]) => {
      const o = el('option', { value: v }, name);
      if (v === u.role) o.selected = true;
      return o;
    }));
  role.addEventListener('change', () => {
    if (!confirm(`${u.username}을(를) ${ROLE_NAMES[role.value]}(으)로 바꿀까요?`)) { role.value = u.role; return; }
    userAction(`/${encodeURIComponent(u.username)}`, 'PATCH', { role: role.value }, `${u.username}: ${ROLE_NAMES[role.value]}(으)로 바꿨습니다.`);
  });
  const toggle = el('button', { type: 'button', class: u.disabled ? '' : 'danger' }, u.disabled ? '풀기' : '막기');
  toggle.addEventListener('click', () => {
    if (!u.disabled && !confirm(`${u.username} 계정을 막을까요? 지금 로그인도 바로 끊깁니다.`)) return;
    userAction(`/${encodeURIComponent(u.username)}`, 'PATCH', { disabled: !u.disabled }, `${u.username}: ${u.disabled ? '다시 쓸 수 있게 했습니다' : '막았습니다'}.`);
  });
  const reset = el('button', { type: 'button' }, '비밀번호 초기화');
  reset.addEventListener('click', () => openReset(u.username));
  const controls = [role, toggle, reset];
  if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) {
    const unlock = el('button', { type: 'button' }, '잠금 풀기');
    unlock.addEventListener('click', () => userAction(`/${encodeURIComponent(u.username)}/unlock`, 'POST', null, `${u.username}: 잠금을 풀었습니다.`));
    controls.push(unlock);
  }
  return el('div', { class: 'user-actions' }, controls);
}

async function loadUsers() {
  if (!me || me.role !== 'manager') return;
  const { data } = await api('/users');
  const fmtDate = (d) => (d ? fmtTime(d) : '-');
  $('#users').replaceChildren(
    el('thead', {}, el('tr', {}, ['아이디', '역할', '상태', '마지막 로그인', '관리'].map((h) => el('th', {}, h)))),
    el('tbody', {}, data.map((u) => {
      const state = userState(u);
      return el('tr', {},
        el('td', {}, el('strong', {}, u.username)),
        el('td', {}, ROLE_NAMES[u.role] || u.role),
        el('td', {}, el('span', { class: `pill ${state === '사용' ? 'ok' : 'warn'}` }, state)),
        el('td', {}, fmtDate(u.lastLoginAt)),
        el('td', {}, userControls(u)));
    })),
  );
}

function openReset(username) {
  resetTarget = username;
  $('#reset-who').textContent = `대상: ${username}`;
  $('#reset-pw').value = generatePassword();
  $('#reset-error').textContent = '';
  $('#reset-dialog').showModal();
}

const loadAll = () => run(() => Promise.all([loadStats(), loadFeedbacks(), loadAudit(), loadUsers(), loadNewCount()]));

async function downloadCsv() {
  await run(async () => {
    const res = await api(`/stats/export?${rangeQuery()}`, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    const a = el('a', { href: url, download: `gusring-stats-${$('#from').value}_${$('#to').value}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, 'CSV를 받았습니다.');
}

async function enter(info) {
  me = info;
  $('#who').textContent = `${me.username} · ${ROLE_NAMES[me.role] || me.role}`;
  $('#menu-users').hidden = me.role !== 'manager';
  showView();
  $('#login').hidden = true;
  $('#app').hidden = false;
  // 임시 비밀번호면 바꾸기 전에는 다른 기능이 막혀 있다 → 바꾸기 창부터
  if (me.mustChangePassword) openPassword(true);
  else await loadAll();
}

/** 로그인 직후·새로고침 때 내 정보 */
const fetchMe = () => call('/auth/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);

// ── 시작 ──
document.addEventListener('DOMContentLoaded', async () => {
  for (const [code, name] of Object.entries(LANG_NAMES)) $('#forms-lang').append(el('option', { value: code }, name));
  [formNames, fieldNames, formKeys] = await Promise.all(['form-names.json', 'field-names.json', 'form-keys.json'].map((f) =>
    fetch(f).then((r) => r.json()).catch(() => ({})))); // 못 받으면 이름 없이 번호·id만

  setDays(30);
  window.addEventListener('hashchange', () => { if (me) showView(); });
  for (const b of document.querySelectorAll('.seg button')) b.addEventListener('click', () => { setDays(Number(b.dataset.days)); loadAll(); });
  $('#apply').addEventListener('click', () => {
    for (const b of document.querySelectorAll('.seg button')) b.classList.remove('on');
    loadAll();
  });
  $('#forms-lang').addEventListener('change', () => run(loadStats));
  $('#fb-status').addEventListener('change', () => { fbOffset = 0; run(loadFeedbacks); });
  $('#fb-prev').addEventListener('click', () => { fbOffset = Math.max(0, fbOffset - PAGE); run(loadFeedbacks); });
  $('#fb-next').addEventListener('click', () => { fbOffset += PAGE; run(loadFeedbacks); });
  $('#csv').addEventListener('click', downloadCsv);
  $('#audit-group').addEventListener('change', () => { auditOffset = 0; run(loadAudit); });
  $('#audit-prev').addEventListener('click', () => { auditOffset = Math.max(0, auditOffset - PAGE); run(loadAudit); });
  $('#audit-next').addEventListener('click', () => { auditOffset += PAGE; run(loadAudit); });
  // ── 비밀번호 바꾸기 ──
  const dialog = $('#pw-dialog');
  const resetPwForm = () => {
    for (const id of ['#pw-current', '#pw-new', '#pw-confirm']) $(id).value = '';
    $('#pw-error').textContent = '';
  };
  // forced: 임시 비밀번호라 바꾸기 전에는 닫을 수 없음
  window.openPassword = (forced) => {
    resetPwForm();
    $('#pw-forced').hidden = !forced;
    $('#pw-cancel').hidden = forced;
    dialog.dataset.forced = forced ? '1' : '';
    dialog.showModal();
    $('#pw-current').focus();
  };
  $('#pw-open').addEventListener('click', () => openPassword(false));
  dialog.addEventListener('cancel', (e) => { if (dialog.dataset.forced) e.preventDefault(); }); // Esc로 못 닫게
  // 닫을 때 입력한 비밀번호를 지운다. close 이벤트가 안 오는 브라우저가 있어 직접 지우고, Esc로 닫는 경우만 이벤트에 맡긴다
  const closePw = () => {
    dialog.close();
    resetPwForm();
  };
  $('#pw-cancel').addEventListener('click', closePw);
  dialog.addEventListener('close', resetPwForm);
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const current = $('#pw-current').value;
    const next = $('#pw-new').value;
    if (next !== $('#pw-confirm').value) {
      $('#pw-error').textContent = '새 비밀번호 두 개가 다릅니다.';
      return;
    }
    const submit = $('#pw-submit');
    submit.disabled = true;
    try {
      const res = await call('/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword: current, newPassword: next }) });
      const json = await res.json().catch(() => null);
      if (json && json.success) {
        const wasForced = Boolean(dialog.dataset.forced);
        dialog.dataset.forced = '';
        closePw();
        if (wasForced) {
          me.mustChangePassword = false;
          await loadAll(); // 다 불러온 뒤에 안내를 띄운다 (먼저 띄우면 불러오기가 지운다)
        } else {
          loadAudit().catch(() => null);
        }
        $('#status').textContent = json.message;
      } else if (res.status === 401) {
        closePw();
        showLogin('로그인이 끝났습니다. 다시 로그인해 주세요.');
      } else {
        $('#pw-error').textContent = json ? json.message : `바꾸지 못했습니다 (HTTP ${res.status})`;
        if (json && json.error.code === 'AUTH_LOGIN_LOCKED') {
          closePw();
          showLogin(json.message);
        } else {
          loadAudit().catch(() => null);
        }
      }
    } catch {
      $('#pw-error').textContent = '서버에 연결할 수 없습니다.';
    } finally {
      submit.disabled = false;
    }
  });

  $('#logout').addEventListener('click', async () => {
    await call('/auth/logout', { method: 'POST' }).catch(() => null);
    showLogin('로그아웃했습니다.', true);
  });

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = $('#login-submit');
    submit.disabled = true;
    try {
      const res = await call('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('#username').value, password: $('#password').value }),
      });
      const json = await res.json().catch(() => null);
      $('#password').value = '';
      const info = json && json.success ? await fetchMe() : null;
      if (info && info.success) await enter(info.data);
      else showLogin(json ? json.message : `로그인 실패 (HTTP ${res.status})`);
    } catch {
      showLogin('서버에 연결할 수 없습니다.');
    } finally {
      submit.disabled = false;
    }
  });

  // ── 계정 추가·초기화 (계정 관리자) ──
  const userDialog = $('#user-dialog');
  $('#nu-open').addEventListener('click', () => {
    $('#nu-name').value = '';
    $('#nu-role').value = 'staff';
    $('#nu-pw').value = generatePassword();
    $('#nu-error').textContent = '';
    userDialog.showModal();
    $('#nu-name').focus();
  });
  const closeUser = () => { userDialog.close(); $('#nu-pw').value = ''; };
  $('#nu-cancel').addEventListener('click', closeUser);
  $('#nu-gen').addEventListener('click', () => { $('#nu-pw').value = generatePassword(); });
  $('#user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('#nu-name').value.trim().toLowerCase();
    const temporaryPassword = $('#nu-pw').value;
    const role = $('#nu-role').value;
    const submit = $('#nu-submit');
    submit.disabled = true;
    try {
      await api('/users', { method: 'POST', body: JSON.stringify({ username, role, temporaryPassword }) });
      closeUser();
      $('#status').replaceChildren(`${username}(${ROLE_NAMES[role]}) 계정을 만들었습니다. 임시 비밀번호 `, el('span', { class: 'temp-pw' }, temporaryPassword), ' 를 직접 전달해 주세요.');
      await Promise.all([loadUsers(), loadAudit()]);
    } catch (err) {
      if (err instanceof AuthError) { closeUser(); showLogin(err.message); }
      else $('#nu-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  const resetDialog = $('#reset-dialog');
  const closeReset = () => {
    resetDialog.close();
    $('#reset-pw').value = '';
    resetTarget = null;
  };
  $('#reset-gen').addEventListener('click', () => { $('#reset-pw').value = generatePassword(); });
  $('#reset-cancel').addEventListener('click', closeReset);
  $('#reset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const target = resetTarget;
    const temporaryPassword = $('#reset-pw').value;
    $('#reset-submit').disabled = true;
    try {
      await api(`/users/${encodeURIComponent(target)}/password`, { method: 'POST', body: JSON.stringify({ temporaryPassword }) });
      closeReset();
      $('#status').replaceChildren(`${target}의 비밀번호를 초기화했습니다. 임시 비밀번호 `, el('span', { class: 'temp-pw' }, temporaryPassword), ' 를 직접 전달해 주세요.');
      await Promise.all([loadUsers(), loadAudit()]);
    } catch (err) {
      if (err instanceof AuthError) { closeReset(); showLogin(err.message); }
      else $('#reset-error').textContent = err.message;
    } finally {
      $('#reset-submit').disabled = false;
    }
  });

  // 이미 로그인돼 있으면 바로 들어간다
  const info = await fetchMe();
  if (info && info.success) await enter(info.data);
  else showLogin('');
});
