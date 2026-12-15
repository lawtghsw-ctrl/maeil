const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const root = path.resolve(__dirname, '..'), runtime = path.resolve(root, '../store-test-runtime/node_modules');
const React = require(path.join(runtime, 'react')), Renderer = require(path.join(runtime, 'react-test-renderer')), { act } = Renderer;
const now = Date.parse('2026-12-03T01:00:00Z');
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
const text = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : node ? text(node.children) : '';
const profile = { id: 'actor', isActive: true, lawFirmId: 'firm-a', staffName: '본인', displayName: '표시이름', role: 'staff', platformRole: 'staff', permissions: {}, isWorkStaff: true };
const stamp = record => ({ _lawFirmId: 'firm-a', ...record });
function fixture() {
  const clients = ['mine', 'other', 'client-only', 'foreign'].map(id => stamp({ id, name: id, phone: '000', registeredAt: '2026-12-01', assignedStaff: id === 'other' ? '타인' : '본인', ...(id === 'foreign' ? { _lawFirmId: 'firm-b' } : {}) }));
  const cases = [
    stamp({ id: 'mine-case', clientId: 'mine', assignedStaff: '본인', contractAmount: 1000, paidAmount: 100, contractDate: '2026-12-01', paymentMethod: '단순분납', caseType: '개인회생', stage: '상담접수', status: '진행중' }),
    stamp({ id: 'other-case', clientId: 'other', assignedStaff: '타인', contractAmount: 9000, paidAmount: 0, contractDate: '2026-12-01', status: '진행중' }),
    stamp({ id: 'foreign-case', clientId: 'foreign', assignedStaff: '본인', _lawFirmId: 'firm-b' }),
  ];
  const installments = [
    stamp({ id: 'paid', caseId: 'mine-case', seq: 1, dueDate: '2026-12-03', amount: 100, actualPaidAmount: 100, status: '완료', paidDate: '2026-12-03' }),
    stamp({ id: 'early', caseId: 'mine-case', seq: 2, dueDate: '2026-12-04', amount: 200, actualPaidAmount: 50, status: '선납부', paidDate: '2026-12-03' }),
    stamp({ id: 'expected', caseId: 'mine-case', seq: 3, dueDate: '2026-12-05', amount: 300, status: '예정' }),
    stamp({ id: 'other-payment', caseId: 'other-case', seq: 1, dueDate: '2026-12-03', amount: 9000, status: '예정' }),
    stamp({ id: 'foreign-payment', caseId: 'foreign-case', dueDate: '2026-12-03', amount: 7000, status: '완료', _lawFirmId: 'firm-b' }),
    stamp({ id: 'cross-payment', caseId: 'mine-case', dueDate: '2026-12-03', amount: 8000, status: '완료', _lawFirmId: 'firm-b' }),
    stamp({ id: 'orphan-payment', caseId: 'missing', dueDate: '2026-12-03', amount: 6000, status: '완료' }),
  ];
  const scheduleItems = [
    stamp({ id: 'court', caseId: 'mine-case', clientId: 'mine', date: '2026-12-03', type: '법원기일', title: '본인 기일', done: false }),
    stamp({ id: 'reservation', clientId: 'client-only', date: '2026-12-04', type: '상담예약', title: '본인 상담', done: false }),
    stamp({ id: 'other-schedule', caseId: 'other-case', clientId: 'other', date: '2026-12-03', type: '법원기일', title: '타인 기일', done: false }),
    stamp({ id: 'other-reservation', clientId: 'other', date: '2026-12-03', type: '상담예약', title: '타인 상담', done: false }),
    stamp({ id: 'mismatch', caseId: 'mine-case', clientId: 'other', date: '2026-12-03', type: '법원기일', title: '연결 오류', done: false }),
    stamp({ id: 'orphan', caseId: 'missing', clientId: 'mine', date: '2026-12-03', type: '법원기일', title: '누락 사건', done: false }),
    stamp({ id: 'unowned', date: '2026-12-03', type: '상담예약', title: '소유자 불명', done: false }),
    stamp({ id: 'foreign-schedule', caseId: 'mine-case', date: '2026-12-03', type: '법원기일', title: '다른 로펌', done: false, _lawFirmId: 'firm-b' }),
  ];
  return { clients, cases, installments, scheduleItems };
}
function harness(options = {}) {
  const cache = new Map();
  const state = { ...fixture(), leads: [], profile: { ...profile, ...options.profile }, isAdmin: options.isAdmin ?? true, currentStaff: options.currentStaff ?? '전체', can: name => !options.denied?.includes(name), workStaffNames: ['본인', '타인', '범위 미검증'], staffDirectory: options.staffDirectory ?? [], firmDirectory: [], superAdminFirmScope: options.superAdminFirmScope ?? null };
  const host = tag => ({ children, ...props }) => React.createElement(tag, props, children);
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(`(function(require,module,exports){${code}\n})`, { React, Date: FixedDate, console, crypto, window: { innerWidth: 1200, innerHeight: 900 }, fetch() { throw Error('Network forbidden'); } }, { filename: file })(name => {
      if (name === 'react' || name.startsWith('react/')) return require(path.join(runtime, name));
      if (name === 'next/link') return { __esModule: true, default: host('a') };
      if (name === 'lucide-react') return new Proxy({}, { get: () => () => null });
      if (name === '@/lib/store') return { useStore: () => state };
      if (name === '@/lib/management-analytics') return { ...load('lib/management-core.ts'), useManagementSettings: () => ({ globalSuperView: false, effectiveFirmId: 'firm-a', activeSettings: load('lib/management-core.ts').DEFAULT_MANAGEMENT_SETTINGS, settingsByFirm: {}, loading: false, error: null }) };
      if (name === '@/lib/use-firm-supply') return { useFirmSupply: () => ({ data: { purchaseCost: 0, serviceMode: 'crm_only' }, error: null, loading: false }) };
      if (name === '@/lib/management-export-client') return { recordManagementExport() { throw Error('Writes forbidden'); } };
      if (name === '@/components/ui/Primitives') return { Card: host('section'), PageHeader: ({ title, action }) => React.createElement('header', {}, title, action) };
      if (name === '@/components/ui/DateRangePicker') return { DateRangePicker: () => null };
      if (name === '@/components/ui/KpiCard') return { KpiCard: () => null };
      if (name === '@/components/analytics/SupplyRetainerConversion') return { SupplyRetainerConversion: () => null };
      if (name === '@/components/charts/MonthCalendar') return options.realCalendar ? load('components/charts/MonthCalendar.tsx') : { MonthCalendar: host('calendar') };
      if (name.startsWith('@/') || name.startsWith('.')) {
        const relative = name.startsWith('@/') ? name.slice(2) : path.posix.join(path.posix.dirname(file), name);
        return load(relative + (fs.existsSync(path.join(root, relative + '.tsx')) ? '.tsx' : '.ts'));
      }
      throw Error('Unexpected dependency ' + name);
    }, module, module.exports);
    return module.exports;
  }
  return { state, load };
}

test('all-view staff still see only personal assignments regardless of a staff selector or firm scope', async () => {
  for (const role of ['staff']) {
    const h = harness({ profile: { role: role === 'staff' ? 'staff' : 'admin', platformRole: role }, currentStaff: '타인', superAdminFirmScope: { id: 'firm-b', name: '다른 로펌' } });
    const before = JSON.stringify(h.state), Component = h.load('components/dashboard/FirmDashboard.tsx').default;
    let tree; await act(async () => { tree = Renderer.create(React.createElement(Component)); });
    try {
      const [payments, schedule] = tree.root.findAllByType('calendar');
      assert.deepEqual(Array.from(payments.props.items, item => item.id), ['paid', 'early', 'expected']);
      assert.deepEqual({ ...payments.props.summary }, { paid: 150, expected: 450, total: 600 });
      assert.deepEqual(Array.from(schedule.props.items, item => item.id), ['court', 'reservation']);
      assert.equal(payments.props.items[0].href, '/cases/mine-case');
      assert.equal(schedule.props.items[0].href, '/cases/mine-case');
      assert.equal(schedule.props.items[1].label, 'client-only');
      // Other dashboard cards retain their existing all-view totals.
      const contracts = tree.root.findAllByType('section').find(node => text(node).includes('전체 수임 · 계약일'));
      assert.match(text(contracts), /2건/);
      assert.equal(JSON.stringify(h.state), before);
    } finally { act(() => tree.unmount()); }
  }
});

test('firm administrators and scoped super administrators see every assignee in the authorized firm, including unlinked notices', async () => {
  for (const options of [
    { profile: { role: 'admin', platformRole: 'firm_admin', staffName: '', displayName: '', lawFirmId: 'firm-a' }, superAdminFirmScope: { id: 'firm-b' } },
    { profile: { role: 'admin', platformRole: 'super_admin', staffName: '', displayName: '', lawFirmId: undefined }, superAdminFirmScope: { id: 'firm-a' } },
    { profile: { role: 'admin', platformRole: undefined, staffName: '', displayName: '', lawFirmId: 'firm-a' } },
  ]) {
    const h = harness(options), before = JSON.stringify(h.state), Component = h.load('components/dashboard/FirmDashboard.tsx').default;
    let tree; await act(async () => { tree = Renderer.create(React.createElement(Component)); });
    try {
      const [payments, schedule] = tree.root.findAllByType('calendar');
      assert.deepEqual(Array.from(payments.props.items, item => item.id), ['paid', 'early', 'expected', 'other-payment']);
      assert.deepEqual({ ...payments.props.summary }, { paid: 150, expected: 9450, total: 9600 });
      assert.equal(schedule.props.items.length, 7);
      assert.ok(schedule.props.items.some(item => item.id === 'other-schedule' && item.href === '/cases/other-case'));
      const unlinked = schedule.props.items.find(item => item.id === 'unowned');
      assert.equal(unlinked.label, '-'); assert.equal(unlinked.href, undefined);
      assert.ok(!schedule.props.items.some(item => item.id === 'foreign-schedule'));
      assert.equal(JSON.stringify(h.state), before);
    } finally { act(() => tree.unmount()); }
  }
});

test('global super administrators need no firm assignment and scope changes cannot join data from another firm', async () => {
  const h = harness({ profile: { role: 'admin', platformRole: 'super_admin', staffName: undefined, displayName: '', lawFirmId: undefined } });
  const select = h.load('lib/dashboard-calendar.ts').dashboardCalendarData;
  const global = select(h.state.profile, h.state);
  assert.deepEqual(Array.from(global.installments, item => item.id), ['paid', 'early', 'expected', 'other-payment', 'foreign-payment']);
  assert.equal(global.scheduleItems.length, 8);
  const Component = h.load('components/dashboard/FirmDashboard.tsx').default;
  let tree; await act(async () => { tree = Renderer.create(React.createElement(Component)); });
  try {
    h.state.superAdminFirmScope = { id: 'firm-b' };
    await act(async () => tree.update(React.createElement(Component)));
    const [payments, schedule] = tree.root.findAllByType('calendar');
    assert.deepEqual(Array.from(payments.props.items, item => item.id), ['foreign-payment']);
    assert.equal(payments.props.items[0].href, '/cases/foreign-case');
    assert.equal(payments.props.summary.paid, 7000);
    assert.deepEqual(Array.from(schedule.props.items, item => item.id), ['foreign-schedule']);
    assert.equal(schedule.props.items[0].href, undefined);
    assert.equal(schedule.props.items[0].label, '-');
    h.state.superAdminFirmScope = { id: 'no-data' };
    await act(async () => tree.update(React.createElement(Component)));
    assert.ok(tree.root.findAllByType('calendar').every(calendar => calendar.props.items.length === 0));
  } finally { act(() => tree.unmount()); }
});

test('missing identity, inactive account, unknown owner and other-firm data fail closed', () => {
  const h = harness(), select = h.load('lib/dashboard-calendar.ts').dashboardCalendarData;
  for (const p of [null, { ...profile, isActive: false }, { ...profile, lawFirmId: undefined }, { ...profile, staffName: '', displayName: '' }, { ...profile, staffName: '전체' }, { ...profile, id: '' }]) {
    const result = select(p, fixture());
    assert.equal(result.cases.length, 0); assert.equal(result.installments.length, 0); assert.equal(result.scheduleItems.length, 0);
  }
  const data = fixture(); data.clients[0].assignedStaff = '타인';
  // Contract assignments are authoritative; stale client assignees do not hide the owned contract.
  assert.equal(select(profile, data).installments.length, 3);
  data.cases[0].assignedStaff = '타인';
  assert.equal(select(profile, data).installments.length, 0);
  assert.deepEqual(Array.from(select(profile, data).scheduleItems, item => item.id), ['reservation']);
  assert.equal(select({ ...profile, staffName: undefined, displayName: '본인' }, fixture()).installments.length, 3);
});

const calendarPermissions = { 'dashboard.calendar_all': true, 'cases.view_all': true };
test('staff calendar-wide access requires the explicit new capability and existing all-contract access', () => {
  const h = harness(), { dashboardCalendarData: select, canViewAllDashboardCalendars: permitted } = h.load('lib/dashboard-calendar.ts');
  for (const permissions of [{ 'cases.view_all': true }, { 'dashboard.calendar_all': true }, { ...calendarPermissions, 'staff.writer': true }, {}]) {
    const actor = { ...profile, permissions };
    assert.equal(permitted(actor), false);
    assert.deepEqual(Array.from(select(actor, fixture(), null, '타인').installments, item => item.id), ['paid', 'early', 'expected']);
  }
  const actor = { ...profile, permissions: calendarPermissions }, data = fixture(), before = JSON.stringify(data);
  assert.equal(permitted(actor), true);
  assert.deepEqual(Array.from(select(actor, data).installments, item => item.id), ['paid', 'early', 'expected', 'other-payment']);
  assert.deepEqual(Array.from(select(actor, data).scheduleItems, item => item.id), ['court', 'reservation', 'other-schedule', 'other-reservation']);
  const other = select(actor, data, { id: 'firm-b' }, '타인');
  assert.deepEqual(Array.from(other.installments, item => item.id), ['other-payment']);
  assert.deepEqual(Array.from(other.scheduleItems, item => item.id), ['other-schedule', 'other-reservation']);
  assert.equal(select(actor, data, null, '미등록 담당자').installments.length, 0);
  assert.equal(select(actor, data, null, '미등록 담당자').scheduleItems.length, 0);
  for (const patch of [{ isActive: false }, { id: '' }, { lawFirmId: undefined }]) {
    assert.equal(permitted({ ...actor, ...patch }), false);
    assert.equal(select({ ...actor, ...patch }, data).installments.length, 0);
  }
  const admin = { ...actor, role: 'admin', platformRole: 'firm_admin' };
  assert.equal(select(admin, data).scheduleItems.length, 7);
  assert.deepEqual(Array.from(select(admin, data, null, '타인').scheduleItems, item => item.id), ['other-schedule', 'other-reservation']);
  assert.equal(JSON.stringify(data), before);
});

test('the calendar capability defaults off, adds only required prerequisites, and follows explicit revocation', () => {
  const h = harness(), model = h.load('lib/permissions.ts');
  const enabled = model.normalizePermissions({ 'dashboard.calendar_all': true, 'sms.view': true });
  assert.deepEqual(JSON.parse(JSON.stringify(enabled)), { 'dashboard.calendar_all': true, 'sms.view': true, 'dashboard.view': true, 'cases.view_all': true, 'cases.view': true });
  for (const key of ['cases.view_all', 'cases.view', 'dashboard.view']) {
    const revoked = model.setPermissionSelection(enabled, [key], false);
    assert.equal(revoked['dashboard.calendar_all'], false, key);
    assert.equal(revoked[key], false, key);
    assert.equal(revoked['sms.view'], true);
  }
  assert.notEqual(model.DEFAULT_STAFF_PERMISSIONS['dashboard.calendar_all'], true);
  assert.notEqual(model.WRITING_STAFF_PERMISSIONS['dashboard.calendar_all'], true);
  for (const preset of model.PERMISSION_PRESETS) assert.notEqual(preset.permissions['dashboard.calendar_all'], true, preset.id);
  const writer = model.normalizePermissions({ ...calendarPermissions, 'staff.writer': true });
  assert.deepEqual(JSON.parse(JSON.stringify(writer)), JSON.parse(JSON.stringify(model.WRITING_STAFF_PERMISSIONS)));
});

test('eligible staff can choose all or one assignee; both calendars and totals follow the filter without changing top KPIs', async () => {
  const h = harness({ isAdmin: false, currentStaff: '본인', denied: ['dashboard.company_metrics'], profile: { permissions: calendarPermissions }, staffDirectory: [
    { ...profile, id: 'registered', staffName: '등록직원' },
    { ...profile, id: 'foreign', staffName: '외부직원', lawFirmId: 'firm-b' },
    { ...profile, id: 'inactive', staffName: '비활성직원', isActive: false },
    { ...profile, id: 'unstamped', staffName: '소속미상', lawFirmId: undefined },
  ] });
  h.state.clients.find(client => client.id === 'foreign').assignedStaff = '외부고객 담당자';
  const before = JSON.stringify(h.state), Component = h.load('components/dashboard/FirmDashboard.tsx').default;
  let tree; await act(async () => { tree = Renderer.create(React.createElement(Component)); });
  const picker = () => tree.root.findByProps({ 'aria-label': '달력 담당자' });
  const choose = staff => act(async () => picker().props.onChange({ target: { value: staff } }));
  const calendars = () => tree.root.findAllByType('calendar');
  const contractCard = () => text(tree.root.findAllByType('section').find(node => text(node).includes('전체 수임 · 계약일')));
  try {
    assert.equal(picker().props.value, '');
    const names = picker().findAllByType('option').map(option => option.props.value);
    assert.deepEqual(new Set(names), new Set(['', '본인', '타인', '등록직원']));
    assert.deepEqual({ ...calendars()[0].props.summary }, { paid: 150, expected: 9450, total: 9600 });
    const card = contractCard(); assert.match(card, /1건/);
    await choose('타인');
    assert.deepEqual(Array.from(calendars()[0].props.items, item => item.id), ['other-payment']);
    assert.deepEqual({ ...calendars()[0].props.summary }, { paid: 0, expected: 9000, total: 9000 });
    assert.deepEqual(Array.from(calendars()[1].props.items, item => item.id), ['other-schedule', 'other-reservation']);
    assert.equal(contractCard(), card);
    await choose('본인');
    assert.deepEqual({ ...calendars()[0].props.summary }, { paid: 150, expected: 450, total: 600 });
    await choose('등록직원'); assert.ok(calendars().every(calendar => calendar.props.items.length === 0));
    await choose('범위 미검증'); assert.equal(picker().props.value, '');
    assert.equal(calendars()[0].props.items.length, 4);
    await choose('타인');
    h.state.profile = { ...h.state.profile, permissions: { 'cases.view_all': true } };
    await act(async () => tree.update(React.createElement(Component)));
    assert.equal(tree.root.findAllByProps({ 'aria-label': '달력 담당자' }).length, 0);
    assert.deepEqual(Array.from(calendars()[0].props.items, item => item.id), ['paid', 'early', 'expected']);
    h.state.profile = { ...h.state.profile, permissions: calendarPermissions };
    await act(async () => tree.update(React.createElement(Component)));
    assert.equal(picker().props.value, '', 'restoring access must not restore the previous person filter');
    assert.equal(calendars()[0].props.items.length, 4);
    h.state.profile = { ...h.state.profile, permissions: { 'dashboard.calendar_all': true } };
    await act(async () => tree.update(React.createElement(Component)));
    assert.equal(tree.root.findAllByProps({ 'aria-label': '달력 담당자' }).length, 0);
    assert.deepEqual(Array.from(calendars()[0].props.items, item => item.id), ['paid', 'early', 'expected']);
  } finally { act(() => tree.unmount()); }
  h.state.profile = { ...profile, permissions: calendarPermissions };
  assert.equal(JSON.stringify(h.state), before, 'only synthetic authentication changes were made; source data remains identical');
});

test('calendar permissions and finance visibility continue to govern cards and detail links', async () => {
  const h = harness({ denied: ['dashboard.finance', 'cases.view'] }), Component = h.load('components/dashboard/FirmDashboard.tsx').default;
  let tree; await act(async () => { tree = Renderer.create(React.createElement(Component)); });
  try {
    for (const calendar of tree.root.findAllByType('calendar')) {
      assert.equal(calendar.props.summary, undefined);
      assert.ok(calendar.props.items.every(item => item.amount === 0 && item.href === undefined));
    }
  } finally { act(() => tree.unmount()); }
});

const pointer = () => ({ currentTarget: { getBoundingClientRect: () => ({ right: 200, left: 100, top: 100 }) }, stopPropagation() {} });
test('changing a calendar filter, capability, authenticated account or tenant immediately clears pinned customer details', async () => {
  const h = harness({ realCalendar: true, profile: { permissions: calendarPermissions } }), Component = h.load('components/dashboard/FirmDashboard.tsx').default;
  let tree; await act(async () => { tree = Renderer.create(React.createElement(Component)); });
  const picker = () => tree.root.findByProps({ 'aria-label': '달력 담당자' });
  const choose = staff => act(async () => picker().props.onChange({ target: { value: staff } }));
  const pin = () => act(async () => tree.root.findAll(node => typeof node.props['aria-label'] === 'string' && node.props['aria-label'].startsWith('2026-12-03 일정 ') && !node.props.disabled)[0].props.onClick(pointer()));
  const dialogs = () => tree.root.findAllByProps({ role: 'dialog' });
  const update = () => act(async () => tree.update(React.createElement(Component)));
  try {
    await pin(); assert.equal(dialogs().length, 1);
    await choose('타인'); assert.equal(dialogs().length, 0);
    await pin(); assert.match(text(dialogs()[0]), /other/);
    h.state.profile = { ...h.state.profile, permissions: { 'cases.view_all': true } };
    await update(); assert.equal(dialogs().length, 0);
    assert.doesNotMatch(text(tree.toJSON()), /other/);
    h.state.profile = { ...h.state.profile, permissions: calendarPermissions };
    await update(); assert.equal(picker().props.value, '');
    await choose('타인'); await pin();
    h.state.profile = { ...h.state.profile, id: 'another-authorized-user' };
    await update(); assert.equal(dialogs().length, 0); assert.equal(picker().props.value, '');
    await choose('타인'); await pin();
    h.state.profile = { ...h.state.profile, lawFirmId: 'firm-b' };
    await update(); assert.equal(dialogs().length, 0); assert.equal(picker().props.value, '');
    assert.deepEqual(picker().findAllByType('option').map(option => option.props.value), ['', '본인']);
    assert.doesNotMatch(text(tree.toJSON()), /other/);
    await pin();
    h.state.profile = { ...h.state.profile, isActive: false };
    await update(); assert.equal(dialogs().length, 0);
    assert.equal(tree.root.findAllByProps({ 'aria-label': '달력 담당자' }).length, 0);
  } finally { act(() => tree.unmount()); }
});

test('hover stays a preview; pinning exposes the actual client-detail link and supports close and keyboard date buttons', async () => {
  const h = harness(), Calendar = h.load('components/charts/MonthCalendar.tsx').MonthCalendar;
  const item = { id: 'receipt', date: '2026-12-03', label: '본인 의뢰인', href: '/cases/mine-case', sub: '계약금', done: false, amount: 100 };
  const props = { title: '분납 캘린더', month: '2026-12', onMonthChange() {}, items: [item], tone: 'blue' };
  let tree; await act(async () => { tree = Renderer.create(React.createElement(Calendar, props)); });
  try {
    const day = tree.root.findByProps({ 'aria-label': '2026-12-03 일정 1건 보기' });
    await act(async () => day.parent.props.onMouseEnter(pointer()));
    assert.equal(tree.root.findAllByProps({ role: 'tooltip' }).length, 1); assert.equal(tree.root.findAllByType('a').length, 0);
    await act(async () => day.props.onClick(pointer()));
    assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 1);
    assert.equal(tree.root.findByType('a').props.href, '/cases/mine-case'); assert.equal(tree.root.findByType('a').props.prefetch, false);
    assert.equal(text(tree.root.findByType('a')), '본인 의뢰인');
    await act(async () => tree.root.findByProps({ 'aria-label': '고정 일정 닫기' }).props.onClick());
    assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0);
    await act(async () => day.props.onClick(pointer()));
    await act(async () => tree.root.findByProps({ role: 'dialog' }).props.onKeyDown({ key: 'Escape' }));
    assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0);
  } finally { act(() => tree.unmount()); }
});

test('an already pinned popup immediately follows current assignments, amounts and month', async () => {
  const h = harness(), Calendar = h.load('components/charts/MonthCalendar.tsx').MonthCalendar;
  const item = { id: 'receipt', date: '2026-12-03', label: '본인 의뢰인', href: '/cases/mine-case', sub: '계약금', done: false, amount: 100 };
  let props = { title: '분납 캘린더', month: '2026-12', onMonthChange() {}, items: [item], tone: 'blue' }, tree;
  await act(async () => { tree = Renderer.create(React.createElement(Calendar, props)); });
  try {
    await act(async () => tree.root.findByProps({ 'aria-label': '2026-12-03 일정 1건 보기' }).props.onClick(pointer()));
    props = { ...props, items: [{ ...item, label: '변경된 이름', href: undefined, amount: 200 }] };
    await act(async () => tree.update(React.createElement(Calendar, props)));
    assert.equal(tree.root.findAllByType('a').length, 0); assert.doesNotMatch(text(tree.root.findByProps({ role: 'dialog' })), /본인 의뢰인/);
    props = { ...props, items: [] }; await act(async () => tree.update(React.createElement(Calendar, props)));
    assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0); assert.equal(tree.root.findAllByProps({ 'aria-hidden': 'true' }).length, 0);
    props = { ...props, items: [item], month: '2027-01' }; await act(async () => tree.update(React.createElement(Calendar, props)));
    assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0);
  } finally { act(() => tree.unmount()); }
});
