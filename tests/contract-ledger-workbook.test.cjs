const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const ExcelJS = require('exceljs'), JSZip = require('jszip');
const root = path.resolve(__dirname, '..');
const template = require('../lib/templates/contract-ledger.json');

function load(options = {}) {
  const modules = new Map();
  function local(relative) {
    if (modules.has(relative)) return modules.get(relative).exports;
    if (relative.endsWith('.json')) return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
    const module = { exports: {} }; modules.set(relative, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: relative,
    }).outputText;
    new Function('require', 'module', 'exports', code)(name => {
      if (name === 'exceljs') return options.browserBundle ? require('exceljs/dist/exceljs.min.js') : ExcelJS;
      if (name === 'jszip') return JSZip;
      if (name.startsWith('@/') || name.startsWith('.')) {
        const target = name.startsWith('@/') ? name.slice(2) : path.posix.join(path.posix.dirname(relative), name);
        return local(target.endsWith('.json') ? target : `${target}.ts`);
      }
      throw Error(`Unexpected dependency/network ${name}`);
    }, module, module.exports);
    return module.exports;
  }
  return { ...local('lib/contract-ledger.ts'), ...local('lib/contract-ledger-excel.ts') };
}

function fixture() {
  const source = { firmId: 'synthetic-firm', firmName: '합성 로펌', start: '2026-12-01', end: '2026-12-31', manager: true,
    staffNames: ['TEST1', 'TEST2', 'TEST3', 'TEST4', 'TEST5', 'TEST6'], cases: [], clients: [], installments: [] };
  function addCase(id, staff, method, amount, extra = {}) {
    source.cases.push({ id, clientId: `client-${id}`, _lawFirmId: source.firmId, assignedStaff: staff, contractDate: '2026-12-03',
      contractAmount: amount, paidAmount: 999999999, paymentMethod: method, status: '진행중', caseType: '개인회생', ...extra });
    source.clients.push({ id: `client-${id}`, _lawFirmId: source.firmId, name: `합성 고객 ${id}` });
  }
  function pay(id, caseId, amount, date, extra = {}) {
    source.installments.push({ id, caseId, _lawFirmId: source.firmId, status: '완료', amount: 999999999,
      actualPaidAmount: amount, paidDate: date, seq: source.installments.length + 1, ...extra });
  }
  addCase('bank', 'TEST1', '단순분납', 1000000, { contractDate: '2026-09-01' });
  pay('bank-before', 'bank', 200000, '2026-11-30');
  pay('bank-start', 'bank', 100000, '2026-12-01');
  pay('bank-second-completed', 'bank', 150000, '2026-12-15', { amount: 800000 });
  pay('bank-future', 'bank', 700000, '2027-01-01');
  pay('bank-scheduled', 'bank', 600000, '2026-12-02', { status: '예정' });
  addCase('card', 'TEST2', '신카할부완납', 200000);
  pay('card-kst-start', 'card', 120000, '2026-11-30T15:00:00Z');
  addCase('lofi', 'TEST3', '로피분납', 300000);
  pay('lofi-kst-end', 'lofi', 300000, '2026-12-31T14:59:59Z');
  addCase('capital', 'TEST4', '캐피탈분납', 400000);
  pay('capital-paid', 'capital', 450000, '2026-12-05');
  addCase('withdrawn', 'TEST5', '일시완납', 500000, { status: '취하' });
  pay('withdrawn-paid', 'withdrawn', 100000, '2026-12-06');
  addCase('old-only', 'TEST1', '단순분납', 400000, { contractDate: '2026-02-01' });
  pay('old-only-paid', 'old-only', 100000, '2026-11-01');
  return { source, addCase, pay };
}

function value(cell) { return cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value; }
function findDetail(sheet, name, first = 14) {
  for (let row = first; row <= sheet.rowCount; row++) if (sheet.getCell(row, 5).value === name) return row;
  throw Error(`Synthetic detail missing: ${name}`);
}
const detailHeaders = ['담당', '월', '계약일', '사건', '의뢰인', '입금자명', '상태', '약정금액', '추가수임', '환수성공보수', '계좌이체액', '카드결제액', '로피결제액', '캐피탈', '미수금', '미수 경과일', '입금 건수', '구분', '비고'];

test('period rows are based on completed receipt dates, retain old contracts and exclude scheduled statuses and case-summary cash', () => {
  const api = load(), { source } = fixture(), before = JSON.stringify(source);
  const firstPayment = source.installments.find(row => row.id === 'bank-start');
  source.installments.push({ ...firstPayment, actualPaidAmount: 90000000 });
  source.cases.push({ ...source.cases[0], contractAmount: 99999999 });
  const report = api.buildContractLedgerReport(source), rows = report.sheets[0].rows;
  assert.equal(rows.length, 5); assert.equal(rows.some(row => row.clientName === '합성 고객 old-only'), false);
  const bank = rows.find(row => row.clientName === '합성 고객 bank');
  assert.equal(bank.contractDate, '2026-09-01'); assert.deepEqual(bank.payments, [250000, 0, 0, 0]);
  assert.equal(bank.priorPaid, 200000); assert.equal(bank.balance, 550000); assert.equal(bank.receiptCount, 2);
  assert.equal(bank.lastPaymentDate, '2026-12-15'); assert.equal(bank.overdueDays, 16);
  assert.deepEqual(rows.find(row => row.staff === 'TEST2').payments, [0, 120000, 0, 0]);
  assert.deepEqual(rows.find(row => row.staff === 'TEST3').payments, [0, 0, 300000, 0]);
  assert.deepEqual(rows.find(row => row.staff === 'TEST4').payments, [0, 0, 0, 450000]);
  assert.equal(rows.find(row => row.staff === 'TEST4').paymentStatus, '초과입금');
  assert.equal(rows.find(row => row.staff === 'TEST4').balance, -50000);
  assert.equal(rows.find(row => row.staff === 'TEST5').paymentStatus, '취소');
  assert.equal(rows.find(row => row.staff === 'TEST5').balance, 400000);
  assert.equal(JSON.stringify(source.cases.slice(0, -1)), JSON.stringify(JSON.parse(before).cases), 'source records stay intact');
  assert.equal(report.missingAmountCount, 0); assert.equal(report.undatedReceiptCount, 0);
});

test('the last completed payment is the age baseline even when the saved contract date is later', () => {
  const { source, addCase, pay } = fixture();
  source.cases = []; source.clients = []; source.installments = [];
  addCase('early-receipt', 'TEST1', '일시완납', 1000000, { contractDate: '2026-12-10' });
  pay('early-paid', 'early-receipt', 100000, '2026-12-01');
  const row = load().buildContractLedgerReport(source).sheets[0].rows[0];
  assert.equal(row.balance, 900000); assert.equal(row.lastPaymentDate, '2026-12-01'); assert.equal(row.overdueDays, 30);
});

test('completed-only cash, cumulative balance and receipt counts exclude all prepaid states and prepaid-only contracts', async () => {
  const api = load(), { source, addCase, pay } = fixture();
  source.cases = []; source.clients = []; source.installments = [];
  addCase('mixed-status', 'TEST1', '단순분납', 1000000, { contractDate: '2026-09-01' });
  pay('completed-before', 'mixed-status', 200000, '2026-11-30');
  pay('completed-start', 'mixed-status', 125000, '2026-12-01');
  pay('completed-zero', 'mixed-status', 0, '2026-12-05', { amount: 99999999 });
  pay('completed-last', 'mixed-status', 50000, '2026-12-31T14:59:59Z');
  pay('completed-after-kst', 'mixed-status', 900000, '2026-12-31T15:00:00Z');
  pay('prepaid-before', 'mixed-status', 150000, '2026-11-15', { status: '선납부' });
  pay('prepaid-period', 'mixed-status', 200000, '2026-12-15', { status: '선납부' });
  pay('prepaid-undated', 'mixed-status', undefined, undefined, { status: '선납부' });
  for (const [index, status] of ['예정', '연체', '실패', '완료 '].entries()) pay(`other-status-${index}`, 'mixed-status', 800000, '2026-12-10', { status });
  addCase('prepaid-only', 'TEST2', '일시완납', 500000);
  pay('prepaid-only-paid', 'prepaid-only', 100000, '2026-12-03', { status: '선납부' });
  const report = api.buildContractLedgerReport(source);
  assert.equal(report.sheets[0].rows.length, 1);
  const row = report.sheets[0].rows[0];
  assert.equal(row.clientName, '합성 고객 mixed-status'); assert.deepEqual(row.payments, [175000, 0, 0, 0]);
  assert.equal(row.priorPaid, 200000); assert.equal(row.balance, 625000); assert.equal(row.receiptCount, 3);
  assert.equal(row.lastPaymentDate, '2026-12-31'); assert.equal(row.overdueDays, 0);
  assert.equal(report.missingAmountCount, 0); assert.equal(report.undatedReceiptCount, 0);
  assert.equal(report.sheets.find(sheet => sheet.name === 'TEST2').rows.length, 0);
  const workbook = await api.buildContractLedgerWorkbook(source), all = workbook.worksheets[0];
  assert.equal(all.getCell('K14').value, 175000); assert.equal(value(all.getCell('O14')), 625000); assert.equal(all.getCell('Q14').value, 3);
  assert.equal(value(all.getCell('K4')), 175000); assert.equal(value(all.getCell('O4')), 625000); assert.equal(value(all.getCell('Q4')), 3);
  assert.equal(workbook.getWorksheet('TEST2').getCell('A14').value, null);
});

test('missing payment amounts, missing dates, unknown methods and missing clients remain explicit instead of guessed cash', async () => {
  const api = load(), { source, addCase, pay } = fixture();
  source.cases = []; source.clients = []; source.installments = [];
  addCase('unknown', 'TEST1', '단순분납', 1000000);
  pay('missing-amounts', 'unknown', undefined, '2026-12-02', { amount: undefined });
  pay('missing-date', 'unknown', 100000, undefined);
  addCase('method', 'TEST2', '미확인 방식', 200000); pay('method-paid', 'method', 50000, '2026-12-03');
  addCase('client', 'TEST3', '로피분납', 300000); pay('client-paid', 'client', 100000, '2026-12-04');
  source.clients = source.clients.filter(row => row.id !== 'client-client');
  const report = api.buildContractLedgerReport(source);
  assert.equal(report.missingAmountCount, 1); assert.equal(report.undatedReceiptCount, 1);
  assert.equal(report.unknownMethodCount, 1); assert.equal(report.missingClientCount, 1);
  const unknown = report.sheets[0].rows.find(row => row.staff === 'TEST1');
  assert.equal(unknown.payments[0], null); assert.equal(unknown.balance, null); assert.equal(unknown.overdueDays, null);
  assert.match(unknown.memo, /실입금액 확인 필요/);
  assert.match(unknown.memo, /입금일 미입력/);
  assert.deepEqual(report.sheets[0].rows.find(row => row.staff === 'TEST2').payments, [null, null, null, null]);
  const workbook = await api.buildContractLedgerWorkbook(source), all = workbook.worksheets[0];
  const at = findDetail(all, '합성 고객 unknown');
  assert.equal(all.getCell(`K${at}`).value, '확인 필요'); assert.equal(all.getCell(`O${at}`).value, '확인 필요');
  assert.equal(all.getCell('K4').value, '확인 필요'); assert.equal(all.getCell('O4').value, '확인 필요');
});

test('legacy completed amount fills one customer row and a second receipt remains in that same row with the latest payment age', async () => {
  const api = load();
  for (const actualPaidAmount of [undefined, null]) {
    const { source, addCase, pay } = fixture();
    source.cases = []; source.clients = []; source.installments = [];
    source.start = '2026-11-01'; source.end = '2026-12-03';
    addCase('legacy-customer', 'TEST1', '단순분납', 3000000, { contractDate: '2026-10-01' });
    pay('legacy-november', 'legacy-customer', actualPaidAmount, '2026-11-10', { amount: 100000 });
    const before = JSON.stringify(source);
    let report = api.buildContractLedgerReport(source), rows = report.sheets[0].rows;
    assert.equal(rows.length, 1); assert.equal(rows[0].contractAmount, 3000000);
    assert.deepEqual(rows[0].payments, [100000, 0, 0, 0]); assert.equal(rows[0].balance, 2900000);
    assert.equal(rows[0].lastPaymentDate, '2026-11-10'); assert.equal(rows[0].overdueDays, 23);
    assert.equal(rows[0].receiptCount, 1); assert.equal(report.missingAmountCount, 0);
    const firstWorkbook = await api.buildContractLedgerWorkbook(source), first = firstWorkbook.worksheets[0];
    assert.equal(first.getCell('K14').value, 100000); assert.equal(value(first.getCell('O14')), 2900000);
    assert.equal(value(first.getCell('P14')), 23); assert.equal(first.getCell('Q14').value, 1);
    assert.equal(first.getCell('E15').value, null); assert.equal(first.autoFilter, 'A13:S14');
    assert.equal(JSON.stringify(source), before);
    pay('legacy-december', 'legacy-customer', undefined, '2026-12-01', { amount: 50000 });
    report = api.buildContractLedgerReport(source); rows = report.sheets[0].rows;
    assert.equal(rows.length, 1); assert.deepEqual(rows[0].payments, [150000, 0, 0, 0]);
    assert.equal(rows[0].balance, 2850000); assert.equal(rows[0].receiptCount, 2);
    assert.equal(rows[0].lastPaymentDate, '2026-12-01'); assert.equal(rows[0].overdueDays, 2);
    const combined = (await api.buildContractLedgerWorkbook(source)).worksheets[0];
    assert.equal(combined.getCell('K14').value, 150000); assert.equal(value(combined.getCell('O14')), 2850000);
    assert.equal(value(combined.getCell('P14')), 2); assert.equal(combined.getCell('Q14').value, 2);
    assert.equal(value(combined.getCell('H4')), 3000000); assert.equal(value(combined.getCell('K4')), 150000);
    assert.equal(combined.getCell('E15').value, null); assert.equal(combined.autoFilter, 'A13:S14');
  }
});

test('explicit completed zero overrides the legacy amount while missing or invalid resolved amounts remain unconfirmed', () => {
  const api = load();
  const { source, addCase, pay } = fixture();
  source.cases = []; source.clients = []; source.installments = [];
  addCase('zero', 'TEST1', '일시완납', 3000000);
  pay('zero-completed', 'zero', 0, '2026-12-02', { amount: 100000 });
  const zeroReport = api.buildContractLedgerReport(source), zero = zeroReport.sheets[0].rows[0];
  assert.deepEqual(zero.payments, [0, 0, 0, 0]); assert.equal(zero.balance, 3000000);
  assert.equal(zero.receiptCount, 1); assert.equal(zeroReport.missingAmountCount, 0);
  for (const values of [
    { actualPaidAmount: undefined, amount: undefined }, { actualPaidAmount: null, amount: null },
    { actualPaidAmount: undefined, amount: -1 }, { actualPaidAmount: undefined, amount: '100000' },
    { actualPaidAmount: -1, amount: 100000 }, { actualPaidAmount: NaN, amount: 100000 },
    { actualPaidAmount: Infinity, amount: 100000 },
  ]) {
    source.installments = [{ ...source.installments[0], ...values }];
    const report = api.buildContractLedgerReport(source), unknown = report.sheets[0].rows[0];
    assert.equal(report.missingAmountCount, 1); assert.equal(unknown.payments[0], null); assert.equal(unknown.balance, null);
    assert.match(unknown.memo, /실입금액 확인 필요/);
  }
});

test('administrator workbook preserves the supplied form, summary formulas, blank unsupported fields and each employee sheet', async () => {
  const api = load(), { source } = fixture(), before = JSON.stringify(source);
  const workbook = await api.buildContractLedgerWorkbook(source), all = workbook.worksheets[0];
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['전체', ...source.staffNames]);
  assert.deepEqual(all.getRow(13).values.slice(1), detailHeaders);
  assert.equal(all.getCell('A1').value, '영업2실 의뢰인별 원장');
  for (const row of template.worksheet.rows.filter(row => row.number <= 13)) assert.equal(all.getRow(row.number).height, row.height);
  for (const column of template.worksheet.cols) for (let index = column.min; index <= column.max; index++) assert.equal(all.getColumn(index).width, column.width);
  const prototype = template.worksheet.rows.find(row => row.number === 14);
  for (const cell of prototype.cells) assert.deepEqual(all.getCell(cell.address).style, cell.style);
  assert.equal(all.views[0].state, 'frozen'); assert.equal(all.views[0].xSplit, 5); assert.equal(all.views[0].ySplit, 13);
  assert.equal(all.views[0].topLeftCell, 'F14'); assert.equal(all.autoFilter, 'A13:S18');
  assert.equal(value(all.getCell('H4')), 2400000); assert.equal(value(all.getCell('K4')), 350000);
  assert.equal(value(all.getCell('L4')), 120000); assert.equal(value(all.getCell('M4')), 300000); assert.equal(value(all.getCell('N4')), 450000);
  assert.equal(value(all.getCell('O4')), 980000); assert.equal(value(all.getCell('Q4')), 6);
  assert.match(all.getCell('K4').value.formula, /COUNTIF/); assert.match(all.getCell('K5').value.formula, /SUMIF/);
  const bank = findDetail(all, '합성 고객 bank'); assert.equal(value(all.getCell(`O${bank}`)), 550000);
  assert.match(all.getCell(`O${bank}`).value.formula, /-200000$/);
  for (let row = 14; row <= 18; row++) for (const column of ['F', 'I', 'J']) assert.equal(all.getCell(`${column}${row}`).value, null);
  assert.equal(workbook.getWorksheet('TEST6').getCell('A14').value, null);
  assert.equal(value(workbook.getWorksheet('TEST6').getCell('H4')), 0);
  for (const sheet of workbook.worksheets.slice(1)) {
    for (let row = 14; row <= sheet.rowCount; row++) if (sheet.getCell(`E${row}`).value) assert.equal(sheet.getCell(`A${row}`).value, sheet.name);
  }
  assert.equal(JSON.stringify(source), before, 'workbook generation is read-only');
});

test('more than eight staff shifts the detail header, frozen panes and all summary references together', async () => {
  const api = load(), { source } = fixture(); source.staffNames.push('TEST7', 'TEST8', 'TEST9', 'TEST10');
  const all = (await api.buildContractLedgerWorkbook(source)).worksheets[0];
  assert.deepEqual(all.getRow(15).values.slice(1), detailHeaders);
  assert.equal(all.getCell('A14').value, 'TEST10'); assert.equal(all.getCell('E16').value, '합성 고객 bank');
  assert.equal(all.views[0].ySplit, 15); assert.equal(all.views[0].topLeftCell, 'F16');
  assert.equal(all.autoFilter, 'A15:S20'); assert.match(all.getCell('K4').value.formula, /K\$16:K\$20/);
  assert.equal(value(all.getCell('K14')), 0); assert.match(all.getCell('K14').value.formula, /\$A14/);
  const detail = all.model.conditionalFormattings.find(format => format.ref === 'A16:S20');
  assert.ok(detail); assert.ok(detail.rules.every(rule => rule.formulae.every(formula => /\$[RP]16/.test(formula))));
});

test('staff mode cannot export other assignees even if the source contains them, and sheet names stay valid and unique', async () => {
  const api = load(), { source } = fixture(); source.manager = false; source.staffNames = ['TEST1', 'TEST2', 'TEST3'];
  const workbook = await api.buildContractLedgerWorkbook(source);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['TEST1']);
  assert.equal(workbook.worksheets[0].getCell('A14').value, 'TEST1');
  const strings = []; workbook.worksheets[0].eachRow(row => row.eachCell(cell => { if (typeof cell.value === 'string') strings.push(cell.value); }));
  assert.equal(strings.some(text => /TEST2|TEST3|합성 고객 card/.test(text)), false);
  source.manager = true; source.staffNames = ['전체', 'Sam', 'sam', 'Staff:*?/[x]', 'A'.repeat(80), 'a'.repeat(80), "'''", ''];
  const names = (await api.buildContractLedgerWorkbook(source)).worksheets.map(sheet => sheet.name);
  assert.equal(new Set(names.map(name => name.toLowerCase())).size, names.length);
  assert.ok(names.every(name => name.length <= 31 && name.length > 0 && !/[\\/*?:\[\]]/.test(name)));
  assert.equal(names[0], '전체'); assert.ok(names.includes('전체 (2)')); assert.ok(names.some(name => /^sam \(2\)$/i.test(name)));
});

test('saved XLSX preserves source typography and conditional formatting, contains no template records and keeps untrusted strings literal', async () => {
  const api = load(), { source } = fixture();
  source.clients[0].name = '=HYPERLINK("https://example.invalid","literal")';
  source.cases[0].memo = '+SUM(A1:A2)'; source.cases[0].assignedStaff = 'TEST*?~'; source.staffNames[0] = 'TEST*?~';
  const bytes = await api.buildContractLedgerXlsx(source), zip = await JSZip.loadAsync(bytes);
  const styles = await zip.file('xl/styles.xml').async('string'), sheetXml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.ok(styles.includes(template.normalFontXml)); assert.match(styles, /맑은 고딕/);
  assert.match(sheetXml, /<pane[^>]*xSplit="5"[^>]*ySplit="13"[^>]*topLeftCell="F14"/);
  assert.match(sheetXml, /<conditionalFormatting sqref="A14:S18"/);
  assert.match(sheetXml, /<autoFilter ref="A13:S18"/);
  assert.equal(Object.keys(zip.files).some(name => /externalLinks|vbaProject|comments/i.test(name)), false);
  const reopened = new ExcelJS.Workbook(); await reopened.xlsx.load(bytes);
  const all = reopened.worksheets[0], at = findDetail(all, source.clients[0].name);
  assert.equal(all.getCell(`E${at}`).type, ExcelJS.ValueType.String); assert.equal(all.getCell(`E${at}`).value, source.clients[0].name);
  assert.equal(all.getCell(`S${at}`).type, ExcelJS.ValueType.String); assert.equal(all.getCell(`S${at}`).value, '+SUM(A1:A2)');
  assert.equal(all.getCell(`C${at}`).value.toISOString(), '2026-09-01T00:00:00.000Z');
  assert.equal(all.getCell(`K${at}`).type, ExcelJS.ValueType.Number); assert.equal(all.getCell(`K${at}`).value, 250000);
  assert.match(all.getCell('K5').value.formula, /SUBSTITUTE\(SUBSTITUTE\(SUBSTITUTE/);
  assert.equal(value(all.getCell('K5')), 250000); assert.deepEqual(all.getRow(13).values.slice(1), detailHeaders);
  for (const row of template.worksheet.rows.filter(row => row.number >= 5 && row.number <= 12 || row.number === 14)) {
    assert.ok(row.cells.every(cell => cell.value === undefined || cell.value === null), 'template data rows must contain no source identities or amounts');
  }
  assert.equal(template.worksheet.media.length, 0); assert.equal(template.worksheet.tables.length, 0);
  if (process.env.CONTRACT_LEDGER_QA_OUTPUT) {
    const sample = await api.buildContractLedgerXlsx(fixture().source);
    fs.writeFileSync(process.env.CONTRACT_LEDGER_QA_OUTPUT, Buffer.from(sample));
  }
});

test('empty period retains the requested whole-firm and zero-activity employee tabs with valid zero totals', async () => {
  const api = load(), { source } = fixture(); source.start = '2028-01-01'; source.end = '2028-01-31';
  const workbook = await api.buildContractLedgerWorkbook(source);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['전체', ...source.staffNames]);
  for (const sheet of workbook.worksheets) {
    assert.equal(sheet.getCell('A14').value, null); assert.equal(sheet.autoFilter, 'A13:S14');
    for (const column of ['H', 'K', 'L', 'M', 'N', 'O', 'P', 'Q']) assert.equal(value(sheet.getCell(`${column}4`)), 0);
  }
});

test('decomposed Korean names and case types display as complete Hangul in every exported sheet', async () => {
  const api = load(), { source } = fixture();
  source.clients[0].name = '합성고객'.normalize('NFD');
  source.cases[0].caseType = '개인회생'.normalize('NFD');
  source.cases[1].caseType = undefined;
  const before = JSON.stringify(source);
  const bytes = await api.buildContractLedgerXlsx(source), reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(bytes);
  for (const sheet of [reopened.getWorksheet('전체'), reopened.getWorksheet('TEST1')]) {
    const row = findDetail(sheet, '합성고객');
    assert.equal(sheet.getCell(`E${row}`).value, '합성고객');
    assert.equal(sheet.getCell(`D${row}`).value, '개인회생');
    assert.equal(sheet.getCell(`K${row}`).value, 250000);
    assert.equal(value(sheet.getCell(`O${row}`)), 550000);
  }
  assert.equal(reopened.getWorksheet('TEST2').getCell('D14').value, null);
  assert.equal(JSON.stringify(source), before);
});

test('employee tabs use natural name order independently of database profile IDs', () => {
  const api = load(), { source } = fixture();
  source.staffNames = ['TEST6', 'TEST3', 'TEST1', 'TEST5', 'TEST2', 'TEST4'];
  assert.deepEqual(api.buildContractLedgerReport(source).sheets.map(sheet => sheet.name), ['전체', 'TEST1', 'TEST2', 'TEST3', 'TEST4', 'TEST5', 'TEST6']);
});
