import type { CaseRecord, Client, Installment } from "./types";
import { analyticsLedgerDate, recordedActualPayment } from "./analytics-ledger";
import { calendarDateParts } from "./calendar-date";

export interface ContractLedgerSource {
  firmId: string;
  firmName: string;
  start: string;
  end: string;
  /** Whole-firm/employee-sheet layout, allowed for admins and cases.view_all staff. */
  manager: boolean;
  staffNames: string[];
  cases: CaseRecord[];
  clients: Client[];
  installments: Installment[];
}

export interface ContractLedgerRow {
  staff: string;
  contractDate: string;
  caseType: string;
  clientName: string;
  status: string;
  contractAmount: number | null;
  payments: [number | null, number | null, number | null, number | null];
  priorPaid: number | null;
  balance: number | null;
  lastPaymentDate: string;
  overdueDays: number | null;
  receiptCount: number;
  paymentStatus: string;
  memo: string;
}

export interface ContractLedgerSheet {
  name: string;
  rows: ContractLedgerRow[];
  staffNames: string[];
}

export interface ContractLedgerReport {
  start: string;
  end: string;
  sheets: ContractLedgerSheet[];
  missingAmountCount: number;
  undatedReceiptCount: number;
  unknownMethodCount: number;
  missingClientCount: number;
}

const paymentColumns = new Map<string, number>([
  ["일시완납", 0], ["단순분납", 0], ["신카할부완납", 1], ["로피분납", 2], ["캐피탈분납", 3],
]);

function daysBetween(start: string, end: string): number {
  return Math.max(0, Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000));
}

function completedPaymentAmount(payment: Installment): number | undefined {
  // Match the contract editor's completed-row amount, including older saved rows.
  return recordedActualPayment({ actualPaidAmount: payment.actualPaidAmount ?? payment.amount });
}

/** One row per contract receiving a payment in the period, with an as-of-end balance. */
export function buildContractLedgerReport(source: ContractLedgerSource): ContractLedgerReport {
  if (!calendarDateParts(source.start) || !calendarDateParts(source.end) || source.start > source.end) {
    throw new Error("원장 시작일과 종료일을 확인해주세요.");
  }
  const sameFirm = (row: { _lawFirmId?: string }) => !row._lawFirmId || row._lawFirmId === source.firmId;
  const clients = new Map<string, Client>();
  for (const client of source.clients) if (sameFirm(client) && !clients.has(client.id)) clients.set(client.id, client);
  const receiptsByCase = new Map<string, Installment[]>();
  const seenReceipts = new Set<string>();
  let undatedReceiptCount = 0;
  for (const payment of source.installments) {
    if (!sameFirm(payment) || seenReceipts.has(payment.id) || payment.status !== "완료") continue;
    seenReceipts.add(payment.id);
    const date = analyticsLedgerDate(payment.paidDate);
    if (!date) undatedReceiptCount++;
    if (date && date > source.end) continue;
    const rows = receiptsByCase.get(payment.caseId) ?? [];
    rows.push(payment);
    receiptsByCase.set(payment.caseId, rows);
  }
  let missingAmountCount = 0, unknownMethodCount = 0, missingClientCount = 0;
  const rows: ContractLedgerRow[] = [];
  const seenCases = new Set<string>();
  for (const record of source.cases) {
    if (!sameFirm(record) || seenCases.has(record.id)) continue;
    if (!source.manager && record.assignedStaff !== source.staffNames[0]) continue;
    seenCases.add(record.id);
    const receipts = receiptsByCase.get(record.id) ?? [];
    const period = receipts.filter(payment => {
      const date = analyticsLedgerDate(payment.paidDate);
      return date && date >= source.start && date <= source.end;
    });
    if (!period.length) continue;
    const client = clients.get(record.clientId);
    if (!client) missingClientCount++;
    const channel = paymentColumns.get(record.paymentMethod);
    const payments: ContractLedgerRow["payments"] = [0, 0, 0, 0];
    let cumulativePaid = 0, priorPaid = 0, unknownCumulative = false;
    const contractDate = analyticsLedgerDate(record.contractDate);
    let lastPaidDate = "";
    const notes: string[] = [];
    for (const payment of receipts) {
      const date = analyticsLedgerDate(payment.paidDate);
      const amount = completedPaymentAmount(payment);
      if (!date || amount === undefined) {
        unknownCumulative = true;
        if (date && date >= source.start) missingAmountCount++;
        continue;
      }
      cumulativePaid += amount;
      if (date < source.start) priorPaid += amount;
      if (amount > 0 && date > lastPaidDate) lastPaidDate = date;
      if (date >= source.start && channel !== undefined) payments[channel]! += amount;
    }
    if (period.some(payment => completedPaymentAmount(payment) === undefined)) {
      if (channel === undefined) payments.fill(null);
      else payments[channel] = null;
      notes.push("선택 기간 실입금액 확인 필요");
    }
    if (channel === undefined) {
      unknownMethodCount += period.length;
      payments.fill(null);
      notes.push("입금 분류를 위한 결제방식 확인 필요");
    }
    if (!client) notes.push("연결된 고객정보 확인 필요");
    if (receipts.some(payment => !analyticsLedgerDate(payment.paidDate))) notes.push("입금일 미입력 내역 확인 필요");
    const contractAmount = typeof record.contractAmount === "number" && Number.isFinite(record.contractAmount) && record.contractAmount >= 0 ? record.contractAmount : null;
    const balance = contractAmount === null || unknownCumulative ? null : contractAmount - cumulativePaid;
    const lastPaymentDate = lastPaidDate || contractDate;
    const overdueDays = balance === null || (balance > 0 && !lastPaymentDate) ? null : balance > 0 ? daysBetween(lastPaymentDate, source.end) : 0;
    const paymentStatus = record.status === "취하" ? "취소" : balance === null ? "확인 필요"
      : balance < 0 ? "초과입금" : balance === 0 ? "완납" : cumulativePaid === 0 ? "입금 없음" : "미수";
    rows.push({
      staff: record.assignedStaff || "", contractDate, caseType: record.caseType,
      clientName: client?.name ?? "", status: record.status, contractAmount, payments,
      priorPaid: unknownCumulative || channel === undefined ? null : priorPaid, balance, lastPaymentDate, overdueDays,
      receiptCount: period.length, paymentStatus, memo: [record.memo?.trim(), ...notes].filter(Boolean).join("\n"),
    });
  }
  rows.sort((a, b) => a.contractDate.localeCompare(b.contractDate) || a.staff.localeCompare(b.staff, "ko") || a.clientName.localeCompare(b.clientName, "ko"));
  const staffNames = [...new Set([...source.staffNames, ...rows.map(row => row.staff)].filter(name => !!name?.trim()))]
    .sort((a, b) => a.localeCompare(b, "ko", { numeric: true }));
  const sheets: ContractLedgerSheet[] = source.manager
    ? [{ name: "전체", rows, staffNames }, ...staffNames.map(name => ({ name, rows: rows.filter(row => row.staff === name), staffNames: [name] }))]
    : [{ name: source.staffNames[0] || "본인", rows, staffNames: source.staffNames.slice(0, 1) }];
  return { start: source.start, end: source.end, sheets, missingAmountCount, undatedReceiptCount, unknownMethodCount, missingClientCount };
}
