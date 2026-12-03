const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const root = path.resolve(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));

function harness(options = {}) {
  const profile = { id: 'actor', display_name: '직원 A', staff_name: '직원 A', law_firm_id: 'firm-1', platform_role: 'staff', role: 'staff', is_active: true, ...options.profile };
  const permissions = { 'cases.view': true, 'cases.view_finance': true, 'cases.view_all': true, ...options.permissions };
  const row = (id, data, firm = 'firm-1') => ({ id, data, law_firm_id: firm });
  const tables = {
    profiles: [
      { id: 'staff-a', law_firm_id: 'firm-1', staff_name: '직원 A', role: 'staff', platform_role: 'staff', is_work_staff: true },
      { id: 'staff-b', law_firm_id: 'firm-1', staff_name: '직원 B', role: 'staff', platform_role: 'staff', is_work_staff: true },
      { id: 'staff-inactive', law_firm_id: 'firm-1', staff_name: '퇴사 직원', role: 'staff', platform_role: 'staff', is_work_staff: false, is_active: false },
    ],
    app_cases: [row('case-a', { clientId: 'client-a', assignedStaff: '직원 A', contractDate: '2026-01-01', contractAmount: 1000000 }), row('case-b', { clientId: 'client-b', assignedStaff: '직원 B', contractDate: '2026-12-01', contractAmount: 2000000 })],
    app_clients: [row('client-a', { name: '합성 고객 A' }), row('client-b', { name: '합성 고객 B' })],
    app_installments: [
      row('payment-a', { caseId: 'case-a', status: '완료', actualPaidAmount: 300000, paidDate: '2026-12-01' }),
      row('payment-before', { caseId: 'case-a', status: '완료', actualPaidAmount: 200000, paidDate: '2026-11-01' }),
      row('payment-after', { caseId: 'case-a', status: '완료', actualPaidAmount: 100000, paidDate: '2027-01-01' }),
      row('payment-advance', { caseId: 'case-a', status: '선납부', actualPaidAmount: 50000, paidDate: '2026-12-02' }),
      row('payment-unknown', { caseId: 'case-a', status: '완료', amount: 990000, paidDate: '2026-12-02' }),
      row('payment-undated', { caseId: 'case-a', status: '완료', actualPaidAmount: 10000 }),
      row('payment-scheduled', { caseId: 'case-a', status: '예정', amount: 900000, dueDate: '2026-12-02' }),
      row('payment-b', { caseId: 'case-b', status: '완료', actualPaidAmount: 300000, paidDate: '2026-12-01' }),
    ], app_leads: [], ...options.tables,
  };
  const queries = [];
  const admin = { from(table) {
    const filters = [], query = {
      after: '', take: Infinity,
      select() { return this; }, eq(key, value) { filters.push([key, value]); return this; },
      order() { return this; }, limit(value) { this.take = value; return this; },
      gt(key, value) { assert.equal(key, 'id'); this.after = value; return this; },
      async single() { assert.equal(table, 'profiles'); return options.accountError ? { error: new Error('read failed'), data: null } : { data: { permissions }, error: null }; },
      async maybeSingle() {
        assert.equal(table, 'law_firms');
        return { data: { id: options.returnedFirmId ?? filters.find(([key]) => key === 'id')[1], name: '합성 로펌', status: options.firmStatus ?? 'active' }, error: null };
      },
      then(resolve, reject) {
        queries.push({ table, after: this.after });
        const result = (tables[table] ?? []).filter(item => filters.every(([key, value]) => item[key] === value))
          .sort((a, b) => a.id < b.id ? -1 : 1).filter(item => item.id > this.after).slice(0, Math.min(this.take, options.pageCap ?? 500));
        return Promise.resolve({ data: result, error: null }).then(resolve, reject);
      },
    };
    return query;
  } };
  const modules = new Map();
  function load(relative) {
    if (modules.has(relative)) return modules.get(relative).exports;
    const module = { exports: {} }; modules.set(relative, module);
    const source = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(`(function(require,module,exports){${source}\n})`, { console, Date, Map, Set, Math, Buffer }, { filename: relative })(name => {
      if (name === 'next/server') return { NextResponse: { json: (body, init = {}) => ({ body: clone(body), status: init.status ?? 200, headers: init.headers }) } };
      if (name === '@/lib/platform/server') return {
        requirePlatformUser: async (_request, roles) => { if (!profile.is_active || !roles.includes(profile.platform_role)) throw new Error('FORBIDDEN'); return { admin, profile }; },
        platformError: error => ({ status: ['FORBIDDEN', 'NO_FIRM', 'FIRM_SUSPENDED'].includes(error.message) ? 403 : 400, message: error.message }),
      };
      if (name === '@/lib/firm-reporting') return { summarizeFirmSupply() { throw Error('Unrelated aggregation forbidden'); } };
      if (name.startsWith('@/') || name.startsWith('.')) {
        const target = name.startsWith('@/') ? name.slice(2) : path.posix.join(path.posix.dirname(relative), name);
        return load(`${target}.ts`);
      }
      throw Error(`Unexpected dependency/network ${name}`);
    }, module, module.exports);
    return module.exports;
  }
  const route = load('app/api/cases/ledger/route.ts');
  return { row, tables, queries, permissions,
    report: source => load('lib/contract-ledger.ts').buildContractLedgerReport(source),
    post: (body = { start: '2026-12-01', end: '2026-12-31', firmId: 'firm-1' }) => route.POST({ json: async () => body }),
  };
}

test('staff without view_all export only own contracts, including older contracts and cumulative completed receipts', async () => {
  const h = harness({ permissions: { 'cases.view_all': false } }), result = await h.post();
  assert.equal(result.status, 200); assert.equal(result.headers['Cache-Control'], 'private, no-store');
  assert.equal(result.body.manager, false); assert.deepEqual(result.body.staffNames, ['직원 A']);
  assert.deepEqual(result.body.cases.map(row => row.id), ['case-a']);
  assert.deepEqual(result.body.clients.map(row => row.id), ['client-a']);
  assert.deepEqual(result.body.installments.map(row => row.id).sort(), ['payment-a', 'payment-before', 'payment-undated', 'payment-unknown'].sort());
  assert.equal(result.body.installments.find(row => row.id === 'payment-unknown').actualPaidAmount, undefined);
  assert.equal(h.queries.some(query => query.table === 'profiles'), false, 'staff do not receive other employee names');
  const spoof = await h.post({ start: '2026-12-01', end: '2026-12-31', firmId: 'firm-1', staff: '직원 B', manager: true });
  assert.deepEqual(spoof.body.cases.map(row => row.id), ['case-a']);
});

test('staff with fresh view_all permission receive all firm contracts, linked clients, completed payments and employee sheet names', async () => {
  const h = harness();
  h.tables.app_cases.push(h.row('foreign-case', { clientId: 'foreign-client', assignedStaff: '외부 직원' }, 'foreign-firm'));
  h.tables.app_clients.push(h.row('foreign-client', { name: '외부 합성 고객' }, 'foreign-firm'));
  h.tables.app_installments.push(h.row('foreign-payment', { caseId: 'foreign-case', status: '완료', actualPaidAmount: 999999, paidDate: '2026-12-01' }, 'foreign-firm'));
  h.tables.profiles.push({ id: 'foreign-staff', law_firm_id: 'foreign-firm', staff_name: '외부 직원', role: 'staff', platform_role: 'staff', is_work_staff: true });
  const result = await h.post();
  assert.equal(result.status, 200); assert.equal(result.body.manager, true);
  assert.deepEqual(result.body.cases.map(row => row.id), ['case-a', 'case-b']);
  assert.deepEqual(result.body.clients.map(row => row.id), ['client-a', 'client-b']);
  assert.deepEqual(result.body.installments.map(row => row.id).sort(), ['payment-a', 'payment-b', 'payment-before', 'payment-undated', 'payment-unknown'].sort());
  assert.deepEqual(result.body.staffNames, ['직원 A', '직원 B', '퇴사 직원']);
  assert.equal(h.queries.some(query => query.table === 'profiles'), true);
  assert.ok(result.body.cases.every(row => row._lawFirmId === 'firm-1'));
  const report = h.report(result.body);
  assert.deepEqual(Array.from(report.sheets, sheet => sheet.name), ['전체', '직원 A', '직원 B', '퇴사 직원']);
  assert.deepEqual(Array.from(report.sheets[0].rows, row => row.clientName), ['합성 고객 A', '합성 고객 B']);
  assert.equal(report.sheets.find(sheet => sheet.name === '직원 B').rows[0].clientName, '합성 고객 B');
  assert.equal(report.sheets.find(sheet => sheet.name === '퇴사 직원').rows.length, 0);
  const unnamed = await harness({ profile: { staff_name: '', display_name: '' } }).post();
  assert.equal(unnamed.status, 200); assert.equal(unnamed.body.manager, true); assert.equal(unnamed.body.cases.length, 2);
  assert.equal((await harness({ profile: { staff_name: '', display_name: '' }, permissions: { 'cases.view_all': false } }).post()).status, 403);
});

test('fresh view_all revocation immediately restores own-only scope and request flags cannot re-enable it', async () => {
  const h = harness();
  const wide = await h.post(); assert.equal(wide.body.manager, true); assert.equal(wide.body.cases.length, 2);
  const directoryReads = h.queries.filter(query => query.table === 'profiles').length;
  h.permissions['cases.view_all'] = false;
  const own = await h.post({ start: '2026-12-01', end: '2026-12-31', firmId: 'firm-1', manager: true, canViewAllCases: true, permissions: { 'cases.view_all': true }, staff: '직원 B' });
  assert.equal(own.status, 200); assert.equal(own.body.manager, false);
  assert.deepEqual(own.body.cases.map(row => row.id), ['case-a']); assert.deepEqual(own.body.clients.map(row => row.id), ['client-a']);
  assert.ok(own.body.installments.every(row => row.caseId === 'case-a')); assert.deepEqual(own.body.staffNames, ['직원 A']);
  assert.deepEqual(Array.from(h.report(own.body).sheets, sheet => sheet.name), ['직원 A']);
  assert.equal(h.queries.filter(query => query.table === 'profiles').length, directoryReads);
  h.permissions['cases.view_all'] = 'true';
  assert.equal((await h.post()).body.manager, false, 'only an exact boolean grants whole-firm download');
});

test('ledger source includes only exact completed installments through the cutoff and retains unknown actuals without scheduled fallback', async () => {
  const h = harness();
  h.tables.app_installments = [
    h.row('completed-before', { caseId: 'case-a', status: '완료', actualPaidAmount: 200000, paidDate: '2026-11-30' }),
    h.row('completed-boundary', { caseId: 'case-a', status: '완료', actualPaidAmount: 50000, paidDate: '2026-12-31T14:59:59Z' }),
    h.row('completed-zero', { caseId: 'case-a', status: '완료', actualPaidAmount: 0, amount: 999999, paidDate: '2026-12-01' }),
    h.row('completed-unknown', { caseId: 'case-a', status: '완료', amount: 999999, paidDate: '2026-12-02' }),
    h.row('completed-undated', { caseId: 'case-a', status: '완료', actualPaidAmount: 10000 }),
    h.row('completed-after-kst', { caseId: 'case-a', status: '완료', actualPaidAmount: 900000, paidDate: '2026-12-31T15:00:00Z' }),
    ...['선납부', '예정', '연체', '실패', '완료 '].map((status, index) => h.row(`excluded-${index}`, { caseId: 'case-a', status, actualPaidAmount: 800000, amount: 900000, paidDate: '2026-12-15' })),
    h.row('prepaid-before', { caseId: 'case-a', status: '선납부', actualPaidAmount: 100000, paidDate: '2026-11-15' }),
    h.row('prepaid-undated', { caseId: 'case-a', status: '선납부', amount: 100000 }),
  ];
  const result = await h.post(); assert.equal(result.status, 200);
  assert.deepEqual(result.body.installments.map(row => row.id).sort(), ['completed-before', 'completed-boundary', 'completed-zero', 'completed-unknown', 'completed-undated'].sort());
  assert.ok(result.body.installments.every(row => row.status === '완료'));
  assert.equal(result.body.installments.find(row => row.id === 'completed-zero').actualPaidAmount, 0);
  assert.equal(result.body.installments.find(row => row.id === 'completed-unknown').actualPaidAmount, undefined);
});

test('manager export reads every seek page beyond 1000 rows, uses canonical identity and keeps historical/zero-case staff', async () => {
  const h = harness({ profile: { role: 'admin', platform_role: 'firm_admin' }, permissions: { 'cases.view': false, 'cases.view_finance': false }, pageCap: 37 });
  h.tables.app_cases = Array.from({ length: 1207 }, (_, index) => h.row(`case-${String(index).padStart(5, '0')}`, { id: 'spoofed', _lawFirmId: 'foreign', _lawFirmName: 'foreign', clientId: 'client-a', assignedStaff: index === 1206 ? '이전 담당자' : '직원 A', contractDate: '2025-01-01' }));
  const result = await h.post(); assert.equal(result.status, 200); assert.equal(result.body.manager, true);
  assert.equal(result.body.cases.length, 1207); assert.equal(result.body.cases[1206].id, 'case-01206');
  assert.ok(result.body.cases.every(row => row._lawFirmId === 'firm-1' && row._lawFirmName === '합성 로펌'));
  assert.deepEqual(result.body.staffNames, ['직원 A', '직원 B', '퇴사 직원', '이전 담당자']);
  const pages = h.queries.filter(query => query.table === 'app_cases'); assert.ok(pages.length > 30);
  assert.equal(pages.at(-1).after, 'case-01206');
});

test('firm boundaries, current finance rights, valid dates and fresh profile read are mandatory', async () => {
  assert.equal((await harness().post({ start: '2026-12-01', end: '2026-12-31', firmId: 'foreign' })).status, 403);
  assert.equal((await harness({ permissions: { 'cases.view_finance': false } }).post()).status, 403);
  assert.equal((await harness({ permissions: { 'cases.view': false } }).post()).status, 403);
  assert.equal((await harness({ accountError: true }).post()).status, 403);
  assert.equal((await harness({ firmStatus: 'suspended' }).post()).status, 403);
  assert.equal((await harness({ returnedFirmId: 'foreign' }).post()).status, 403);
  for (const body of [{ start: '2026-02-30', end: '2026-12-31' }, { start: '2026-12-31', end: '2026-12-01' }, { start: null, end: '2026-12-31' }]) {
    const h = harness(), result = await h.post(body); assert.equal(result.status, 400); assert.equal(h.queries.length, 0);
  }
  assert.equal((await harness().post({ start: '2020-01-01', end: '2026-12-31' })).status, 200, 'no invented short period cap');
  assert.equal((await harness({ profile: { platform_role: 'super_admin', role: 'admin', law_firm_id: null } }).post({ start: '2026-12-01', end: '2026-12-31' })).status, 400);
});

test('writing staff include other assignees allowed by their preset while consultation and unrelated links stay excluded', async () => {
  const h = harness({ permissions: { 'staff.writer': true, 'cases.view': false, 'cases.view_finance': false, 'cases.view_all': false } });
  h.tables.app_cases[0].data.fromLeadId = 'lead-a'; h.tables.app_clients[0].data.fromLeadId = 'lead-a';
  h.tables.app_cases[1].data.fromLeadId = 'lead-b'; h.tables.app_clients[1].data.fromLeadId = 'lead-b';
  h.tables.app_cases.push(h.row('case-c', { clientId: 'client-c', assignedStaff: '직원 B', fromLeadId: 'lead-c', contractDate: '2026-11-01', contractAmount: 2000000 }));
  h.tables.app_clients.push(h.row('client-c', { name: '허용 단계 합성 고객', fromLeadId: 'lead-c' }));
  h.tables.app_installments.push(h.row('payment-c', { caseId: 'case-c', status: '완료', actualPaidAmount: 100000, paidDate: '2026-12-02' }));
  h.tables.app_leads = [
    h.row('lead-a', { detailStage: '착수금착수', status: '계약진행중', convertedCaseId: 'case-a' }),
    h.row('lead-b', { detailStage: '상담', status: '상담중', convertedCaseId: 'case-b' }),
    h.row('lead-c', { detailStage: '1차 서류완료', status: '계약진행중', convertedCaseId: 'case-c' }),
  ];
  const result = await h.post(); assert.equal(result.status, 200);
  assert.equal(result.body.manager, true);
  assert.deepEqual(result.body.cases.map(row => row.id), ['case-a', 'case-c']); assert.deepEqual(result.body.clients.map(row => row.id), ['client-a', 'client-c']);
  assert.ok(result.body.installments.every(row => ['case-a', 'case-c'].includes(row.caseId)));
  assert.ok(result.body.installments.some(row => row.id === 'payment-c')); assert.ok(result.body.staffNames.includes('직원 B'));
  const report = h.report(result.body);
  assert.equal(report.sheets[0].name, '전체');
  assert.deepEqual(Array.from(report.sheets[0].rows, row => row.clientName), ['합성 고객 A', '허용 단계 합성 고객']);
  assert.equal(report.sheets.find(sheet => sheet.name === '직원 B').rows.length, 1);
});
