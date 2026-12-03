const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const root = path.resolve(__dirname, '..'), runtime = path.resolve(root, '../store-test-runtime/node_modules');
const React = require(path.join(runtime, 'react')), Renderer = require(path.join(runtime, 'react-test-renderer')), { act } = Renderer;
const text = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : node ? text(node.children) : '';
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const source = { firmId: 'firm-1', firmName: '합성 로펌', manager: false, start: '2026-12-01', end: '2026-12-03', staffNames: ['직원 A'], cases: [], clients: [], installments: [] };

function harness(options = {}) {
  const requests = [], downloads = [], modules = new Map();
  const permissions = { 'cases.view': true, 'cases.view_finance': true, 'cases.create': true, ...options.permissions };
  const state = {
    profile: { id: 'actor', lawFirmId: 'firm-1', role: 'staff', platformRole: 'staff', staffName: '직원 A', displayName: '직원 A', isActive: true, ...options.profile },
    currentStaff: '직원 A', superAdminFirmScope: null, cases: [], clients: [], leads: [], installments: [], workStaffNames: [],
    can: permission => permissions[permission] === true,
    ...options.state,
  };
  const host = tag => ({ children, ...props }) => React.createElement(tag, props, children);
  const primitives = {
    Button: host('button'), Card: host('section'), Input: host('input'), Select: host('select'),
    Modal: ({ open, title, children }) => open ? React.createElement('section', { 'aria-label': title }, children) : null,
    PageHeader: ({ title, description, action }) => React.createElement('header', {}, title, description, action),
    Pagination: () => null, SearchBox: () => null, pageRows: (rows, page, size) => rows.slice((page - 1) * size, page * size),
  };
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : ['2026-12-03T01:00:00Z'])); } static now() { return new Date('2026-12-03T01:00:00Z').getTime(); } }
  function load(relative) {
    if (modules.has(relative)) return modules.get(relative).exports;
    const module = { exports: {} }; modules.set(relative, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(`(function(require,module,exports){${code}\n})`, { React, console, Date: FixedDate, Map, Set, Math, Error, AbortController }, { filename: relative })(name => {
      if (name === 'react' || name.startsWith('react/')) return require(path.join(runtime, name));
      if (name === 'lucide-react') return new Proxy({}, { get: () => () => null });
      if (name === 'next/link') return { __esModule: true, default: host('a') };
      if (name === 'next/navigation') return { useRouter: () => ({ push() { throw Error('Unrelated navigation forbidden'); } }) };
      if (name === '@/lib/store') return { useStoreSession: () => state, useStore: () => state };
      if (name === '@/components/ui/Primitives') return primitives;
      if (name === '@/components/ui/DateInput') return { DateInput: host('input') };
      if (name === '@/components/ui/Badge') return { StatusBadge: host('span') };
      if (name === '@/components/cases/CaseDetailPopup') return { CaseDetailPopup: () => null };
      if (name === '@/components/cases/CaseConsultationModal') return { CaseConsultationModal: () => null };
      if (name === '@/lib/platform/client') return { authJson: async (url, init) => { requests.push({ url, init }); return options.request ? options.request(url, init) : source; } };
      if (name === '@/lib/contract-ledger-excel') return { downloadContractLedger: async (input, allowed) => { downloads.push({ input, allowed }); if (options.download) await options.download(input, allowed); } };
      if (name.startsWith('@/') || name.startsWith('.')) {
        const file = name.startsWith('@/') ? name.slice(2) : path.posix.join(path.posix.dirname(relative), name);
        return load(file + (fs.existsSync(path.join(root, file + '.tsx')) ? '.tsx' : '.ts'));
      }
      throw Error(`Unexpected dependency/network ${name}`);
    }, module, module.exports);
    return module.exports;
  }
  const Component = load(options.page ? 'app/cases/page.tsx' : 'components/cases/ContractLedgerDownload.tsx').default;
  let tree;
  return { state, permissions, requests, downloads, get tree() { return tree; },
    mount: async () => act(async () => { tree = Renderer.create(React.createElement(Component)); }),
    refresh: async () => act(async () => tree.update(React.createElement(Component))),
    close: () => act(() => tree.unmount()),
  };
}
const button = (h, label) => h.tree.root.findAllByType('button').find(node => text(node.props.children) === label);
const open = async h => act(async () => button(h, ' 원장 다운').props.onClick());
const change = async (h, label, value) => act(async () => h.tree.root.findByProps({ 'aria-label': label }).props.onValueChange(value));

test('contract page places the ledger action immediately before create and exposes the receipt-period selection', async () => {
  const h = harness({ page: true, profile: { role: 'admin', platformRole: 'firm_admin' } }); await h.mount();
  try {
    const header = h.tree.root.findByType('header');
    assert.deepEqual(header.findAllByType('button').map(node => text(node.props.children)), [' 원장 다운', ' 계약 등록']);
    await open(h);
    assert.match(text(h.tree.toJSON()), /납부상태가 ‘완료’/); assert.match(text(h.tree.toJSON()), /실제 입금일이 선택 기간/);
    assert.match(text(h.tree.toJSON()), /종료일까지의 완료 회차 누적 입금액/);
    assert.match(text(h.tree.toJSON()), /전체와 직원별/);
    assert.equal(h.tree.root.findByProps({ 'aria-label': '원장 입금 시작일' }).props.value, '2026-12-01');
    assert.equal(h.requests.length, 0);
  } finally { h.close(); }
});

test('download submits only period and firm, runs once, and gates workbook creation through the current context', async () => {
  const pending = defer(), h = harness({ request: () => pending.promise }); await h.mount(); await open(h);
  try {
    const click = button(h, '엑셀 다운로드').props.onClick;
    await act(async () => { click(); click(); });
    assert.equal(h.requests.length, 1); assert.deepEqual(JSON.parse(h.requests[0].init.body), { start: '2026-12-01', end: '2026-12-03', firmId: 'firm-1' });
    assert.equal(button(h, '원장 생성 중…').props.disabled, true); assert.equal(h.downloads.length, 0);
    await act(async () => pending.resolve(source));
    assert.equal(h.downloads.length, 1); assert.equal(h.downloads[0].input, source);
    assert.equal(h.tree.root.findAllByProps({ 'aria-label': '입금내역 원장 다운로드' }).length, 0);
  } finally { h.close(); }
});

test('staff with all-assignee permission download the whole-firm and employee sheets', async () => {
  const allSource = { ...source, manager: true, staffNames: ['직원 A', '직원 B'] };
  const h = harness({ permissions: { 'cases.view_all': true }, request: async () => allSource }); await h.mount(); await open(h);
  try {
    assert.match(text(h.tree.toJSON()), /전체와 직원별/);
    assert.doesNotMatch(text(h.tree.toJSON()), /본인 담당 계약/);
    await act(async () => button(h, '엑셀 다운로드').props.onClick());
    assert.equal(h.downloads.length, 1); assert.equal(h.downloads[0].input, allSource);
    assert.deepEqual(JSON.parse(h.requests[0].init.body), { start: '2026-12-01', end: '2026-12-03', firmId: 'firm-1' });
  } finally { h.close(); }
});

test('all-assignee permission changes discard old responses and cancel in-progress file generation', async () => {
  for (const initial of [true, false]) {
    const pending = defer(), h = harness({ permissions: { 'cases.view_all': initial }, request: () => pending.promise }); await h.mount(); await open(h);
    try {
      await act(async () => button(h, '엑셀 다운로드').props.onClick());
      h.permissions['cases.view_all'] = !initial; await h.refresh();
      assert.equal(h.requests[0].init.signal.aborted, true);
      await act(async () => pending.resolve({ ...source, manager: initial }));
      assert.equal(h.downloads.length, 0);
      await open(h);
      assert.match(text(h.tree.toJSON()), initial ? /본인 담당 계약/ : /전체와 직원별/);
    } finally { h.close(); }
  }
  const rendering = defer(); let guard;
  const h = harness({ permissions: { 'cases.view_all': true }, request: async () => ({ ...source, manager: true }), download: async (_source, allowed) => { guard = allowed; await rendering.promise; } });
  await h.mount(); await open(h);
  try {
    await act(async () => button(h, '엑셀 다운로드').props.onClick()); assert.equal(guard(), true);
    h.permissions['cases.view_all'] = false; await h.refresh(); assert.equal(guard(), false);
    await act(async () => rendering.resolve());
    await open(h); assert.match(text(h.tree.toJSON()), /본인 담당 계약/);
  } finally { h.close(); }
});

test('a response with a different assignee scope cannot produce a workbook', async () => {
  for (const expected of [false, true]) {
    const h = harness({ permissions: { 'cases.view_all': expected }, request: async () => ({ ...source, manager: !expected }) }); await h.mount(); await open(h);
    try {
      await act(async () => button(h, '엑셀 다운로드').props.onClick());
      assert.equal(h.downloads.length, 0); assert.match(text(h.tree.toJSON()), /원장 조회 범위가 변경/);
    } finally { h.close(); }
  }
});

test('switching to writing staff discards the previous wider stage scope even when view_all stays enabled', async () => {
  const pending = defer(), h = harness({ permissions: { 'cases.view_all': true }, request: () => pending.promise }); await h.mount(); await open(h);
  const makeWriter = h => { h.state.profile = { ...h.state.profile, permissions: { 'staff.writer': true } }; };
  try {
    await act(async () => button(h, '엑셀 다운로드').props.onClick());
    makeWriter(h); await h.refresh(); assert.equal(h.requests[0].init.signal.aborted, true);
    await act(async () => pending.resolve({ ...source, manager: true })); assert.equal(h.downloads.length, 0);
  } finally { h.close(); }
  const rendering = defer(); let guard;
  const active = harness({ permissions: { 'cases.view_all': true }, request: async () => ({ ...source, manager: true }), download: async (_source, allowed) => { guard = allowed; await rendering.promise; } });
  await active.mount(); await open(active);
  try {
    await act(async () => button(active, '엑셀 다운로드').props.onClick()); assert.equal(guard(), true);
    makeWriter(active); await active.refresh(); assert.equal(guard(), false);
    await act(async () => rendering.resolve());
  } finally { active.close(); }
});

test('invalid input and request errors preserve the date fields and never produce a workbook', async () => {
  const h = harness({ request: async () => { throw Error('합성 조회 실패'); } }); await h.mount(); await open(h);
  try {
    await change(h, '원장 입금 종료일', '2026-11-30'); await act(async () => button(h, '엑셀 다운로드').props.onClick());
    assert.equal(h.requests.length, 0); assert.match(text(h.tree.toJSON()), /올바르게 선택/);
    await change(h, '원장 입금 종료일', '2026-12-03'); await act(async () => button(h, '엑셀 다운로드').props.onClick());
    assert.equal(h.requests.length, 1); assert.match(text(h.tree.toJSON()), /합성 조회 실패/);
    assert.equal(h.tree.root.findByProps({ 'aria-label': '원장 입금 종료일' }).props.value, '2026-12-03');
    assert.equal(h.downloads.length, 0); assert.equal(button(h, '엑셀 다운로드').props.disabled, false);
  } finally { h.close(); }
});

test('account/firm changes and finance revocation abort and discard old responses and in-progress file generation', async () => {
  for (const changeContext of [h => { h.state.profile = { ...h.state.profile, id: 'other-actor' }; }, h => { h.state.profile = { ...h.state.profile, lawFirmId: 'firm-2' }; }, h => { h.permissions['cases.view_finance'] = false; }]) {
    const pending = defer(), h = harness({ request: () => pending.promise }); await h.mount(); await open(h);
    try {
      await act(async () => button(h, '엑셀 다운로드').props.onClick());
      changeContext(h); await h.refresh(); assert.equal(h.requests[0].init.signal.aborted, true);
      await act(async () => pending.resolve(source)); assert.equal(h.downloads.length, 0);
    } finally { h.close(); }
  }
  const rendering = defer(); let guard;
  const h = harness({ download: async (_source, allowed) => { guard = allowed; await rendering.promise; } }); await h.mount(); await open(h);
  try {
    await act(async () => button(h, '엑셀 다운로드').props.onClick()); assert.equal(guard(), true);
    h.permissions['cases.view_finance'] = false; await h.refresh(); assert.equal(guard(), false);
    await act(async () => rendering.resolve()); assert.equal(h.tree.toJSON(), null);
  } finally { h.close(); }
});

test('staff see own-only copy and accounts lacking finance or a selected firm have no export action', async () => {
  const h = harness(); await h.mount(); await open(h);
  try { assert.match(text(h.tree.toJSON()), /본인 담당 계약/); assert.doesNotMatch(text(h.tree.toJSON()), /전체와 직원별/); }
  finally { h.close(); }
  for (const options of [{ permissions: { 'cases.view_finance': false } }, { profile: { platformRole: 'super_admin', role: 'admin' } }, { profile: { isActive: false } }]) {
    const hidden = harness(options); await hidden.mount();
    try { assert.equal(hidden.tree.toJSON(), null); assert.equal(hidden.requests.length, 0); }
    finally { hidden.close(); }
  }
});
