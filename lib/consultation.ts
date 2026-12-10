// 상담일지 "5. 변제계획 자동계산" 섹션 로직.
// 고객이 전달한 엑셀 서식의 계산식을 그대로 옮긴 것으로, 어디까지나 상담 단계의
// 추정치입니다(서식 원문 문구: "※ 추정치이며 최종 산정은 담당변호사 확인 필요").
//
// 가구원수별 기본 기준값을 사용하며 로펌에 저장된 별도 설정을 우선합니다.
// 상담일지에서 가구원수를 선택하면 해당 금액을 반영합니다. 이 값은 상담 단계
// 예상 변제금/탕감률 계산에 쓰이며, 실제 사건의 최종 산정은 담당자 확인을 전제로 합니다.

import type { AssetRow, ConsultationInfo, ConsultDirection, DbDetailStage, DebtRow, MemoLogEntry, RepaymentPlanInput } from "./types";
import { ASSET_CATEGORIES, DEBT_CATEGORIES, SECURED_DEBT_CATEGORIES, UNSECURED_DEBT_CATEGORY } from "./types";
import { activeMemoEntries } from "./consultation-memos";

// 한국시간(KST=UTC+9) 기준 날짜 문자열 — "콜 관리 경고는 한국시간 00시 00분에 초기화"
// 요청에 따라, 브라우저(서버)의 로컬 시간대와 무관하게 항상 KST 기준 자정에 맞춰
// "오늘" 날짜가 바뀌도록 UTC로 정규화한 뒤 +9시간을 더해 계산합니다.
export function kstDateStr(d: Date = new Date()): string {
  const utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
  const kst = new Date(utcMs + 9 * 60 * 60000);
  return `${kst.getFullYear()}-${String(kst.getMonth() + 1).padStart(2, "0")}-${String(kst.getDate()).padStart(2, "0")}`;
}

// 2027년 기준 중위소득의 60%, 원 단위 반올림. 반인가구는 인접 가구
// 중위소득의 중간값에 60%를 적용한 상담용 운영 기준이며 공식 가구 구분은 아닙니다.
export const MIN_LIVING_COST_STANDARD_YEAR = 2027;
export const MIN_LIVING_COST_EFFECTIVE_FROM = "2027-01-01";
export const MIN_LIVING_COST_SOURCE_URL = "https://www.mohw.go.kr/menu.es?mid=a10708010900";
export const MIN_LIVING_COST_DEFAULTS: Record<number, number> = {
  1: 1_641_625,
  1.5: 2_165_006,
  2: 2_688_387,
  2.5: 3_059_621,
  3: 3_430_855,
  4: 4_157_931,
};

export const MIN_LIVING_COST_1P = MIN_LIVING_COST_DEFAULTS[1];

export interface MinLivingCostTable {
  sizes: Record<number, number>;
  // 과거 데이터/스토어 호환을 위해 유지. v19 상담일지에서는 아래 6개 고정 선택지만 사용합니다.
  extraPerPerson: number;
  basisYear?: number;
}

export const MIN_LIVING_COST_HOUSEHOLD_SIZES = [1, 1.5, 2, 2.5, 3, 4] as const;

export function defaultMinLivingCostTable(): MinLivingCostTable {
  return {
    sizes: { ...MIN_LIVING_COST_DEFAULTS },
    extraPerPerson: 0,
    basisYear: MIN_LIVING_COST_STANDARD_YEAR,
  };
}

const LEGACY_MIN_LIVING_COST_DEFAULTS: Record<number, number> = {
  1: 1_538_543, 1.5: 2_029_059, 2: 2_519_575,
  2.5: 2_867_498, 3: 3_215_422, 4: 3_896_843,
};

// Upgrade only the exact unversioned old default in memory. Stored custom tables,
// explicit zeroes and any version/extra metadata remain untouched.
export function resolveMinLivingCostTable(table?: MinLivingCostTable | null): MinLivingCostTable {
  if (!table) return defaultMinLivingCostTable();
  const keys = Object.keys(table);
  const legacy = keys.length === 2 && keys.includes("sizes") && keys.includes("extraPerPerson") && table.extraPerPerson === 0
    && table.sizes && typeof table.sizes === "object" && !Array.isArray(table.sizes) && Object.keys(table.sizes).length === 6
    && Object.entries(LEGACY_MIN_LIVING_COST_DEFAULTS).every(([size, amount]) => Object.prototype.hasOwnProperty.call(table.sizes, size) && table.sizes[Number(size)] === amount);
  return legacy ? defaultMinLivingCostTable() : table;
}

// 상담일지에서는 위 6개 선택값만 사용합니다. 저장된 값이 없을 경우에도 운영 기본값으로
// fallback하여 최저생계비가 0원으로 떨어지지 않게 합니다.
export function lookupMinLivingCost(householdSize: number, table: MinLivingCostTable): number {
  const normalized = Number(householdSize);
  return table.sizes[normalized] ?? MIN_LIVING_COST_DEFAULTS[normalized] ?? 0;
}

// ---- v13 추가 — "나이"/"재직기간" 자동계산 헬퍼 ----
// 나이: 생년월일(personal.birthDate)이 있으면 만 나이를 자동 계산해 화면에 참고로
// 보여줍니다(수동 입력한 age 필드를 덮어쓰지는 않음 — 상담원이 최종적으로 age를
// 직접 확정할 수 있도록 자동계산값은 별도 표시만 합니다).
export function calcKoreanAge(birthDateIso: string | undefined, todayIso?: string): number | undefined {
  if (!birthDateIso) return undefined;
  const [y, m, d] = birthDateIso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return undefined;
  const today = todayIso ? new Date(`${todayIso.slice(0, 10)}T12:00:00`) : new Date();
  let age = today.getFullYear() - y;
  const beforeBirthdayThisYear = today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d);
  if (beforeBirthdayThisYear) age -= 1;
  return age >= 0 ? age : undefined;
}

// 재직기간: 첫 취직일(income.employmentStartDate)이 있으면 오늘까지 개월수를 자동
// 계산합니다(만 개월 — 당월 1일 미만 잔여일은 버림).
export function calcTenureMonths(employmentStartDateIso: string | undefined, todayIso?: string): number | undefined {
  if (!employmentStartDateIso) return undefined;
  const [y, m, d] = employmentStartDateIso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return undefined;
  const today = todayIso ? new Date(`${todayIso.slice(0, 10)}T12:00:00`) : new Date();
  let months = (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - m);
  if (today.getDate() < d) months -= 1;
  return months >= 0 ? months : undefined;
}

export function emptyAssetRows(): AssetRow[] {
  return ASSET_CATEGORIES.map((category) => ({
    category,
    value: 0,
    hasSecurity: false,
    securityAmount: 0,
    note: "",
  }));
}

export function emptyDebtRows(): DebtRow[] {
  return DEBT_CATEGORIES.map((category) => ({
    category,
    creditor: "",
    detail: "",
    amount: 0,
    note: "",
  }));
}

export function emptyPlanInput(table: MinLivingCostTable = defaultMinLivingCostTable()): RepaymentPlanInput {
  return {
    householdSize: 1,
    minLivingCost: lookupMinLivingCost(1, table),
    otherDeduction: 0,
    repaymentMonths: 36,
    smallLeaseNote: "",
  };
}

export function sumAssets(rows: AssetRow[]): number {
  return rows.reduce((a, r) => a + (r.value || 0), 0);
}

export function sumDebts(rows: DebtRow[]): number {
  return rows.reduce((a, r) => a + (r.amount || 0), 0);
}

export function sumSecuredDebts(rows: DebtRow[]): number {
  return rows
    .filter((r) => SECURED_DEBT_CATEGORIES.includes(r.category))
    .reduce((a, r) => a + (r.amount || 0), 0);
}

export function sumUnsecuredDebt(rows: DebtRow[]): number {
  return rows.filter((r) => r.category === UNSECURED_DEBT_CATEGORY).reduce((a, r) => a + (r.amount || 0), 0);
}

export interface RepaymentPlanResult {
  totalIncome: number; // 연소득(자동) 근사 — 월평균소득 등의 합 × 12
  assetTotal: number; // 자산합계(자동)
  debtTotal: number; // 채무합계(자동)
  securedDebtTotal: number; // 담보채무합계(자동)
  unsecuredDebtTotal: number; // 신용채무(탕감대상)
  monthlyDisposableIncome: number; // 월 가용소득(자동)
  totalPlannedRepayment: number; // 총변제예정액(자동)
  liquidationValue: number; // 청산가치(자동=자산-담보채무)
  liquidationCovered: boolean; // 청산가치 보장 여부
  finalMonthlyRepayment: number; // 최종 월 변제금(자동)
  finalTotalRepayment: number; // 최종 총변제예정액(자동)
  writeOffAmount: number; // 탕감액(자동)
  writeOffRate: number; // 탕감률(자동, %)
  feasible: boolean; // 진행가능여부(자동판정)
  feasibilityNote: string;
}

// ---- 상담기록지 필수항목 체크 (v12: 하드코딩 나열 → config 배열로 재구성) ----
// "실제 계약(=완결된 상담기록지)을 하지 않는 이상 고객관리로 넘기지 않도록" 요청 반영.
// 상담기록지 전체를 다 채우도록 강제하면 오히려 상담 초기 단계 기록이 막혀버리므로,
// '고객 전환' 판단에 실제로 필요한 핵심 항목만 필수로 두었습니다. 화면에서는 이 항목이
// 비어있으면 하늘색으로 강조 표시하고, 하나라도 비어있으면 '고객 전환' 버튼을 막습니다.
//
// 예전에는 이 함수 본문에 if문을 하나씩 나열했지만, "필수항목은 코드 여기저기 하드코딩
// 하지 말고 별도 configuration으로 관리해달라"는 요청에 따라 REQUIRED_CONSULTATION_FIELDS
// 배열로 옮겼습니다. 필드를 추가/조정하려면 이 배열만 수정하면 되고, 화면(각 Section
// 컴포넌트)에서는 missingKeys(Set)를 받아 필드별로 하늘색 필수 강조를 개별 적용합니다.
export interface RequiredFieldCheckInput {
  applicationType?: ConsultDirection;
  consultation?: ConsultationInfo;
}

export interface RequiredFieldDef {
  key: string; // Section 컴포넌트가 개별 필드 강조 표시에 사용하는 고유 키
  label: string; // 사람이 읽을 수 있는 설명(누락 안내 목록에 그대로 표시)
  group: string; // 화면 섹션명(안내 배너 그룹핑용)
  satisfied: (input: RequiredFieldCheckInput) => boolean;
}

export const REQUIRED_CONSULTATION_FIELDS: RequiredFieldDef[] = [
  {
    key: "applicationType",
    label: "상담 후 방향 미지정",
    group: "기본정보",
    satisfied: (i) => !!i.applicationType,
  },
  {
    key: "dischargeHistory",
    label: "[기본정보] 면책이력 여부 미선택",
    group: "기본정보",
    satisfied: (i) => i.consultation?.personal?.dischargeHistory !== undefined,
  },
  {
    key: "residenceRegion",
    label: "[기본정보] 거주지역/관할법원 미선택",
    group: "기본정보",
    satisfied: (i) => !!i.consultation?.personal?.residenceRegion?.trim() && !!i.consultation?.personal?.jurisdictionCourt?.trim(),
  },
  {
    key: "workRegion",
    label: "[기본정보] 회사지역/관할법원 미선택",
    group: "기본정보",
    satisfied: (i) => !!i.consultation?.personal?.workRegion?.trim() && !!i.consultation?.personal?.workJurisdictionCourt?.trim(),
  },
  {
    key: "spouse",
    label: "[기본정보] 결혼 여부 미선택",
    group: "기본정보",
    satisfied: (i) => i.consultation?.personal?.spouse !== undefined,
  },
  {
    key: "basicIncomeNote",
    label: "[기본정보] 소득 확인내용 미입력",
    group: "기본정보",
    satisfied: (i) => !!i.consultation?.personal?.basicIncomeNote?.trim(),
  },
  {
    key: "childrenCount",
    label: "[기본정보] 미성년 자녀 수 미입력",
    group: "기본정보",
    satisfied: (i) => i.consultation?.personal?.childrenCount !== undefined,
  },
  {
    key: "parentCount",
    label: "[기본정보] 부모 수 미입력",
    group: "기본정보",
    satisfied: (i) => i.consultation?.personal?.parentCount !== undefined,
  },
  {
    key: "parentSupportNote",
    label: "[기본정보] 부모소득 미입력",
    group: "기본정보",
    satisfied: (i) => !!i.consultation?.personal?.parentSupportNote?.trim(),
  },
  {
    key: "otherAssetsNote",
    label: "[기타] 본인명의 다른 재산 미입력",
    group: "기타",
    satisfied: (i) => !!i.consultation?.personal?.otherAssetsNote?.trim(),
  },
  {
    key: "occupationType",
    label: "[소득] 직군 미선택",
    group: "소득",
    satisfied: (i) => !!i.consultation?.personal?.occupationType,
  },
  {
    key: "tenureInfo",
    label: "[소득] 재직기간 미입력",
    group: "소득",
    satisfied: (i) => i.consultation?.personal?.occupationType === "무직" || !!i.consultation?.income?.tenureInfo?.trim(),
  },
  {
    key: "monthlyAvgIncome",
    label: "[소득] 월 실수령 미입력",
    group: "소득",
    satisfied: (i) => !!i.consultation?.income?.monthlyAvgIncome && i.consultation.income.monthlyAvgIncome > 0,
  },
  {
    key: "secondaryIncome",
    label: "[소득] 추가소득 미입력",
    group: "소득",
    satisfied: (i) => i.consultation?.income?.secondaryIncome !== undefined,
  },
  {
    key: "salaryAccountBank",
    label: "[소득] 급여통장 미입력",
    group: "소득",
    satisfied: (i) => !!i.consultation?.income?.salaryAccountBank?.trim(),
  },
  {
    key: "salaryAccountChangeable",
    label: "[소득] 급통변경 여부 미선택",
    group: "소득",
    satisfied: (i) => i.consultation?.income?.salaryAccountChangeable !== undefined,
  },
  {
    key: "housingType",
    label: "[자산] 거주형태 미선택",
    group: "자산",
    satisfied: (i) => !!i.consultation?.housing?.housingType,
  },
  {
    key: "hasDebtAmount",
    label: "[자산] 총 채무금액 미입력",
    group: "자산",
    satisfied: (i) => {
      const manual = i.consultation?.debtSummaryExtra?.totalDebtAmount ?? 0;
      const debts = i.consultation?.debts ?? [];
      const loanRecords = i.consultation?.loanRecords ?? [];
      return manual > 0 || debts.some((d) => (d.amount || 0) > 0) || loanRecords.some((l) => (l.balance || 0) > 0);
    },
  },
  {
    key: "monthlyPaymentAmount",
    label: "[자산] 월 불입금 미입력",
    group: "자산",
    satisfied: (i) => i.consultation?.debtSummaryExtra?.monthlyPaymentAmount !== undefined || (i.consultation?.loanRecords ?? []).some((l) => l.monthlyPayment !== undefined),
  },
  {
    key: "cardPaymentDay",
    label: "[자산] 대출결제일 미입력",
    group: "자산",
    satisfied: (i) => {
      const day = i.consultation?.debtSummaryExtra?.cardPaymentDay;
      return day !== undefined && day >= 1 && day <= 31;
    },
  },
  {
    key: "rehabPlanNote",
    label: "[플랜] 회생 예상플랜 미입력",
    group: "플랜",
    satisfied: (i) => !!i.consultation?.counselPlan?.rehabPlanNote?.trim(),
  },
  {
    key: "recoveryPlanNote",
    label: "[플랜] 회복 예상플랜 미입력",
    group: "플랜",
    satisfied: (i) => !!i.consultation?.counselPlan?.recoveryPlanNote?.trim(),
  },
];

export interface RequiredFieldMiss {
  key: string;
  label: string;
  group: string;
}

export interface ConsultationCompleteness {
  ok: boolean;
  missing: string[]; // 사람이 읽을 수 있는 누락 항목 설명(기존 화면 호환용)
  missingFields: RequiredFieldMiss[]; // 필드 키 포함 상세 목록(개별 필드 강조 표시용)
}

export function checkConsultationRequired(
  applicationType: ConsultDirection | undefined,
  consultation: ConsultationInfo | undefined
): ConsultationCompleteness {
  const input: RequiredFieldCheckInput = { applicationType, consultation };
  const missingFields = REQUIRED_CONSULTATION_FIELDS.filter((f) => !f.satisfied(input)).map((f) => ({
    key: f.key,
    label: f.label,
    group: f.group,
  }));
  return {
    ok: missingFields.length === 0,
    missing: missingFields.map((f) => f.label),
    missingFields,
  };
}

// ---- 상담일지 작성률 (참고용 — 고객전환 가능 여부는 이 값이 아니라 위 필수항목 충족
// 여부로만 판단합니다) ----
// 필수항목보다 넓게, 상담일지에서 사람이 직접 입력하는 주요 필드 전체를 대상으로
// "채워진 필드 수 / 전체 필드 수"를 계산합니다.
export interface ConsultationCompletionStats {
  filledCount: number;
  totalCount: number;
  percent: number; // 0~100
}

export function getConsultationCompletionStats(
  applicationType: ConsultDirection | undefined,
  consultation: ConsultationInfo | undefined
): ConsultationCompletionStats {
  const personal = consultation?.personal ?? {};
  const income = consultation?.income ?? {};
  const housing = consultation?.housing ?? {};
  const judgment = consultation?.judgment ?? {};
  const counselPlan = consultation?.counselPlan ?? {};
  const debtSummaryExtra = consultation?.debtSummaryExtra ?? {};
  const recentLoanInsurance = consultation?.recentLoanInsurance ?? {};

  // 값이 "채워졌다"고 볼 수 있는지 판정 — boolean은 undefined만 아니면 채워진 것으로 간주
  const isFilled = (v: unknown): boolean => {
    if (v === undefined || v === null) return false;
    if (typeof v === "string") return v.trim().length > 0;
    if (typeof v === "number") return v !== 0;
    if (typeof v === "boolean") return true;
    return true;
  };

  const tracked: unknown[] = [
    applicationType,
    personal.residenceRegion || personal.address,
    personal.jurisdictionCourt,
    personal.workRegion,
    personal.workJurisdictionCourt,
    personal.age ?? personal.birthDate,
    personal.occupationType,
    personal.spouse,
    personal.basicIncomeNote,
    personal.childrenCount,
    personal.parentCount,
    personal.parentSupportNote,
    personal.dischargeHistory,
    personal.riskyAssetActivity,
    personal.callRequestTime,
    personal.otherAssetsNote,
    income.tenureInfo,
    income.monthlyAvgIncome,
    income.secondaryIncome,
    income.hasFourInsurances,
    income.salaryAccountBank,
    income.salaryAccountChangeable,
    housing.housingType,
    housing.hasVehicle,
    judgment.workoutFeasible,
    judgment.workoutGuided,
    counselPlan.rehabPlanNote,
    counselPlan.recoveryPlanNote,
    counselPlan.principalReductionRange ?? counselPlan.principalReductionPct,
    debtSummaryExtra.totalDebtAmount,
    debtSummaryExtra.monthlyPaymentAmount,
    debtSummaryExtra.salaryPayDay,
    debtSummaryExtra.cardPaymentDay,
    debtSummaryExtra.heldCreditCards,
    recentLoanInsurance.recentLoanUsage,
    recentLoanInsurance.insurancePremium,
    (consultation?.debts ?? []).some((d) => (d.amount || 0) > 0) || (consultation?.loanRecords ?? []).length > 0,
    activeMemoEntries(consultation?.memoLog).length,
  ];

  const totalCount = tracked.length;
  const filledCount = tracked.filter(isFilled).length;
  const percent = totalCount > 0 ? Math.round((filledCount / totalCount) * 100) : 0;
  return { filledCount, totalCount, percent };
}

// ---- 콜 경고 판정 ----
// 단계별 영업 컨택 주기를 지원합니다. 일일 기준 단계는 오늘 [재통화]가 한 번이라도 있으면
// 즉시 완료로 보고, 연결되지 않은 경우 [부재중] 태그 횟수가 단계별 목표 횟수에 도달하면
// 그날 경고를 해제합니다. 장기부재처럼 "N일에 1번" 관리하는 단계는 아래
// checkPeriodicContactWarning()으로 최근 컨택일을 기준으로 다시 알림을 띄웁니다.
export interface CallWarningResult {
  active: boolean; // 경고 활성 여부(=오늘 통화 관리가 안 된 상태)
  noAnswerCountToday: number; // 오늘 [부재중] 태그 횟수
  reachedToday: boolean; // 오늘 [재통화] 태그(통화 연결 성공) 존재 여부
  threshold: number; // 오늘 필요한 최대 부재중 기록 횟수
}

// 콜 관리가 필요한 모든 진행단계에서 동일한 기록 기준을 사용합니다.
// 통화완료는 연락 성공으로 따로 처리하고, 부재중 및 내용이 있는 일반 메모는
// 각각 1회의 컨택 기록으로 인정합니다. 메모 한 건당 최대 1회만 집계합니다.
function countsAsUnansweredContact(entry: MemoLogEntry): boolean {
  return entry.tag === "부재중" || (entry.tag === "일반" && !!entry.text?.trim());
}

// Daily stage targets are shared by DB badges/board and the dashboard contact queue.
// Keep the generic checkCallWarning default at 2 for non-stage callers.
export function dailyContactThreshold(stage: DbDetailStage): number {
  return stage === "미상담" || stage === "착수금 안내" ? 1 : 2;
}

export function checkCallWarning(
  memoLog: MemoLogEntry[] | undefined,
  todayIso?: string,
  noAnswerThreshold = 2
): CallWarningResult {
  const today = todayIso ?? kstDateStr();
  const threshold = Math.max(1, Math.trunc(noAnswerThreshold || 1));
  let noAnswerCountToday = 0;
  let reachedToday = false;
  for (const entry of activeMemoEntries(memoLog)) {
    if (kstDateStr(new Date(entry.at)) !== today) continue;
    if (countsAsUnansweredContact(entry)) noAnswerCountToday += 1;
    if (entry.tag === "재통화") reachedToday = true;
  }
  const active = !reachedToday && noAnswerCountToday < threshold;
  return { active, noAnswerCountToday, reachedToday, threshold };
}

export interface PeriodicContactWarningResult {
  active: boolean;
  intervalDays: number;
  lastContactDate?: string;
  daysSinceLastContact?: number;
}

function isoDayNumber(isoDate: string): number {
  const [year, month, day] = isoDate.slice(0, 10).split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function checkPeriodicContactWarning(
  memoLog: MemoLogEntry[] | undefined,
  todayIso?: string,
  intervalDays = 3
): PeriodicContactWarningResult {
  const today = todayIso ?? kstDateStr();
  const interval = Math.max(1, Math.trunc(intervalDays || 1));
  let lastContactDate: string | undefined;
  for (const entry of activeMemoEntries(memoLog)) {
    if (entry.tag !== "재통화" && !countsAsUnansweredContact(entry)) continue;
    const date = kstDateStr(new Date(entry.at));
    if (date && (lastContactDate === undefined || date > lastContactDate)) lastContactDate = date;
  }
  if (!lastContactDate) return { active: true, intervalDays: interval };

  const daysSinceLastContact = Math.max(0, isoDayNumber(today) - isoDayNumber(lastContactDate));
  return {
    active: daysSinceLastContact >= interval,
    intervalDays: interval,
    lastContactDate,
    daysSinceLastContact,
  };
}

export interface RepaymentDebtOverride {
  totalDebt?: number;
  securedDebt?: number;
  unsecuredDebt?: number;
}

export function computeRepaymentPlan(
  monthlyAvgIncome: number,
  secondaryIncome: number,
  pensionIncome: number,
  assets: AssetRow[],
  debts: DebtRow[],
  plan: RepaymentPlanInput,
  debtOverride?: RepaymentDebtOverride
): RepaymentPlanResult {
  const monthlyIncomeTotal = (monthlyAvgIncome || 0) + (secondaryIncome || 0) + (pensionIncome || 0);
  const totalIncome = monthlyIncomeTotal * 12;

  const assetTotal = sumAssets(assets);
  const rowDebtTotal = sumDebts(debts);
  const rowSecuredDebtTotal = sumSecuredDebts(debts);
  const rowUnsecuredDebtTotal = sumUnsecuredDebt(debts);

  // v19: 상담일지의 "총 채무금액/총 담보금액/총 신용금액" 및 기대출 리스트가 실제
  // 실무 입력 경로이므로, 값이 있으면 고정 채무행보다 우선해 예상 탕감률을 계산합니다.
  // override가 없으면 기존 채무현황 계산식을 그대로 사용해 하위 호환을 유지합니다.
  const debtTotal = debtOverride?.totalDebt && debtOverride.totalDebt > 0 ? debtOverride.totalDebt : rowDebtTotal;
  const securedDebtTotal = debtOverride?.securedDebt !== undefined
    ? Math.max(0, debtOverride.securedDebt)
    : rowSecuredDebtTotal;
  const unsecuredDebtTotal = debtOverride?.unsecuredDebt !== undefined
    ? Math.max(0, debtOverride.unsecuredDebt)
    : debtOverride?.totalDebt !== undefined
      ? Math.max(0, debtTotal - securedDebtTotal)
      : rowUnsecuredDebtTotal;

  const months = Math.max(1, plan.repaymentMonths || 1);
  const monthlyDisposableIncome = Math.max(
    0,
    monthlyIncomeTotal - (plan.minLivingCost || 0) - (plan.otherDeduction || 0)
  );
  const totalPlannedRepayment = monthlyDisposableIncome * months;

  const liquidationValue = Math.max(0, assetTotal - securedDebtTotal);
  const liquidationCovered = totalPlannedRepayment >= liquidationValue;

  // 청산가치 보장의 원칙: 총변제예정액이 청산가치에 못 미치면 청산가치를 변제기간으로
  // 나눈 금액을 최종 월 변제금으로 끌어올림.
  const finalMonthlyRepayment = liquidationCovered
    ? monthlyDisposableIncome
    : Math.max(monthlyDisposableIncome, Math.ceil(liquidationValue / months));
  const finalTotalRepayment = finalMonthlyRepayment * months;

  const writeOffAmount = Math.max(0, unsecuredDebtTotal - finalTotalRepayment);
  const writeOffRate = unsecuredDebtTotal > 0 ? (writeOffAmount / unsecuredDebtTotal) * 100 : 0;

  let feasible = true;
  let feasibilityNote = "월 가용소득과 변제기간을 기준으로 진행 가능한 것으로 추정됩니다.";
  if (monthlyIncomeTotal <= 0) {
    feasible = false;
    feasibilityNote = "소득 정보가 입력되지 않아 판정할 수 없습니다.";
  } else if (monthlyDisposableIncome <= 0) {
    feasible = false;
    feasibilityNote = "월 가용소득이 0원 이하입니다 — 최저생계비·공제금 대비 소득 재확인이 필요합니다.";
  } else if (finalMonthlyRepayment > monthlyIncomeTotal) {
    feasible = false;
    feasibilityNote = "청산가치 보장을 위한 월 변제금이 월 소득을 초과합니다 — 담당변호사 재검토가 필요합니다.";
  }

  return {
    totalIncome,
    assetTotal,
    debtTotal,
    securedDebtTotal,
    unsecuredDebtTotal,
    monthlyDisposableIncome,
    totalPlannedRepayment,
    liquidationValue,
    liquidationCovered,
    finalMonthlyRepayment,
    finalTotalRepayment,
    writeOffAmount,
    writeOffRate,
    feasible,
    feasibilityNote,
  };
}
