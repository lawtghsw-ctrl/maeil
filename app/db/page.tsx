"use client";
import type { PermissionKey } from "@/lib/permissions";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import LeadWorkDialog from "@/components/db/LeadWorkDialog";
import LeadSmsDialog from "@/components/sms/LeadSmsDialog";
import { useStore } from "@/lib/store";
import {
  CONSULT_DIRECTIONS,
  CONSULT_TIME_OPTIONS,
  DB_DETAIL_STAGE_GROUPS,
  DB_DETAIL_STAGE_TRACK_COLOR,
  DB_DETAIL_STAGE_TRACK_OF,
  DB_DETAIL_STAGE_TRACKS,
  DB_LEAD_DEFAULT_STAGE_BY_STATUS,
  DEBT_RANGE_OPTIONS,
  INCOME_RANGE_OPTIONS,
  LEAD_SOURCE_OPTIONS,
  normalizeConsultTimeValue,
  normalizeDebtRangeValue,
  normalizeIncomeRangeValue,
  type ConsultDirection,
  type ConsultTimeSlot,
  type DbDetailStage,
  type DbLead,
  type DbLeadStatus,
  type DebtRange,
  type IncomeRange,
  type LeadSource,
  type MemoLogEntry,
  type StaffName,
} from "@/lib/types";
import { checkCallWarning, dailyContactThreshold, checkConsultationRequired, checkPeriodicContactWarning, kstDateStr } from "@/lib/consultation";
import { ConsultationModal } from "@/components/ui/consultation/ConsultationModal";
import { Button, Card, Input, Modal, PageHeader, Pagination, SearchBox, Select, pageRows, useClickOutside } from "@/components/ui/Primitives";
import { ReservationDateTimeEditor } from "@/components/ui/ReservationDateTimeEditor";
import { ConfirmDelete } from "@/components/ui/ConfirmDelete";
import { BottomHorizontalScrollbar } from "@/components/ui/BottomHorizontalScrollbar";
import { fmtDate, fmtDateTime, fmtWon } from "@/lib/format";
import { ClipboardList, MessageSquareText, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { buildLeadSearchIndex } from "@/lib/list-indexes";
import { visibleMemoEntries } from "@/lib/consultation-memos";
import { manualLeadAssignee } from "@/lib/manual-lead-assignment";
import { isWritingStaff, canReadLeadForProfile, isSharedLeadReadOnly, isSharedLongAbsentLead, canLeadPermission } from "@/lib/writing-staff";

// 리드정보(광고 인스턴트 양식 응답) — 예전에는 색상 카드로 가로 나열했지만, "색상카드
// 빼고 다 텍스트로, 세로로 나오게" 요청에 따라 색상 없는 일반 텍스트를 세로로 나열합니다.
function LeadTags({ lead }: { lead: DbLead }) {
  const debt = lead.debtRange ?? lead.debtRaw;
  const income = lead.incomeRange ?? lead.incomeRaw;
  const consultTime = lead.consultTime ?? lead.consultTimeRaw;
  if (!debt && !income && !consultTime && !lead.adName && !lead.email) {
    return <span className="text-[11px] text-slate-300">광고/양식 응답 없음</span>;
  }
  return (
    <div className="space-y-0.5 text-[11px] text-slate-600">
      {lead.adName && <div>광고명 · {lead.adName}</div>}
      {lead.email && <div>이메일 · {lead.email}</div>}
      {debt && <div>채무 총금액 · {debt}</div>}
      {income && <div>실 월소득 · {income}</div>}
      {consultTime && <div>상담가능시간 · {consultTime}</div>}
    </div>
  );
}

function leadTimeCategory(lead: DbLead): ConsultTimeSlot | undefined {
  return normalizeConsultTimeValue(lead.consultTime ?? lead.consultTimeRaw);
}

function leadDebtCategory(lead: DbLead): DebtRange | undefined {
  return normalizeDebtRangeValue(lead.debtRange ?? lead.debtRaw);
}

function leadIncomeCategory(lead: DbLead): IncomeRange | undefined {
  return (
    normalizeIncomeRangeValue(lead.incomeRange ?? lead.incomeRaw) ??
    (lead.consultation?.personal?.occupationType === "무직" ? "무직" : undefined)
  );
}

// 상담가능시간·채무총금액·실월소득 3개 카테고리를 클릭해서 해당 그룹만 걸러볼 수 있는
// 피벗 필터 바. "색상카드 빼고 텍스트카드로 선택" 요청에 따라 카테고리별 색상 없이
// 선택 여부만 진하게/연하게로 구분되는 중립 톤 칩으로 바꿨습니다.
function PivotBar<T extends string>({
  label,
  options,
  counts,
  total,
  active,
  onSelect,
}: {
  label: string;
  options: readonly T[];
  counts: Partial<Record<T, number>>;
  total: number;
  active: T | "전체";
  onSelect: (v: T | "전체") => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 w-[104px] shrink-0 text-xs font-semibold text-slate-500">{label}</span>
      <button
        type="button"
        onClick={() => onSelect("전체")}
        className={`rounded-md px-2 py-1 text-[11px] font-semibold transition ${
          active === "전체" ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
        }`}
      >
        전체 [{total}건]
      </button>
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          onClick={() => onSelect(active === opt ? "전체" : opt)}
          className={`rounded-md px-2 py-1 text-[11px] font-semibold transition ${
            active === opt ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
          }`}
        >
          {opt} [{counts[opt] ?? 0}건]
        </button>
      ))}
    </div>
  );
}

// ---- DB관리 통합 진행단계 보드 ----
function effectiveStage(lead: DbLead): DbDetailStage {
  return lead.detailStage ?? DB_LEAD_DEFAULT_STAGE_BY_STATUS[lead.status];
}

// 고객 DB 리스트 배경은 현재 진행단계가 속한 상단 트랙(상담/착수/서류/법원/워크아웃)의
// 대표 색상을 그대로 따라갑니다. 행 전체를 진한 색으로 채우면 텍스트 가독성이 떨어지므로
// 같은 색상에 옅은 투명도를 적용하고, 왼쪽 포인트 선은 원색으로 표시합니다.
function leadStageRowStyle(lead: DbLead) {
  const stage = effectiveStage(lead);
  if (stage === "불가") {
    return {
      backgroundColor: "#fee2e2",
      boxShadow: "inset 4px 0 0 #dc2626",
    };
  }
  const track = DB_DETAIL_STAGE_TRACK_OF[stage];
  const color = DB_DETAIL_STAGE_TRACK_COLOR[track];
  return {
    backgroundColor: `${color}14`,
    boxShadow: `inset 4px 0 0 ${color}`,
  };
}

// DB 유입경로 상단 필터는 LEAD_SOURCE_OPTIONS의 운영 분류를 사용합니다.
// 기존 데이터에 저장된 예전 세부 명칭도 새 분류로 자동 묶어서 과거 DB가 필터에서 누락되지 않게 합니다.
function leadSourceCategory(lead: DbLead): LeadSource {
  const raw = String(lead.source ?? "").trim().toLowerCase();

  if (raw) {
    if (raw === "외부광고") return "외부광고";
    if (raw === "메타" || raw.includes("메타") || raw.includes("facebook") || raw.includes("페이스북")) return "메타";
    if (raw === "네이버" || raw.includes("네이버")) return "네이버";
    if (raw === "구글" || raw.includes("google") || raw.includes("구글")) return "구글";
    if (raw === "유튜브" || raw.includes("youtube") || raw.includes("유튜브")) return "유튜브";
    if (raw === "인스타그램" || raw.includes("instagram") || raw.includes("인스타")) return "인스타그램";
    if (raw === "쓰레드" || raw.includes("threads") || raw.includes("thread") || raw.includes("쓰레드")) return "쓰레드";
    if (raw === "지인소개" || raw.includes("지인") || raw.includes("소개")) return "지인소개";
    return "기타";
  }

  // Google Sheet 자동연동(DB가공 과거자료 / Raw2 현재자료)은 Meta 인스턴트양식 DB 파이프라인입니다.
  // source가 비어있는 과거 자동연동 DB도 메타로 집계합니다.
  const sourceSheet = String(lead.sourceSheet ?? "").replace(/\s/g, "").trim().toLowerCase();
  if (sourceSheet === "db가공" || sourceSheet === "raw2") return "메타";

  return "기타";
}

function LeadSourceFilterBar({
  counts,
  total,
  active,
  onSelect,
}: {
  counts: Partial<Record<LeadSource, number>>;
  total: number;
  active: LeadSource | "전체";
  onSelect: (source: LeadSource | "전체") => void;
}) {
  return (
    <Card className="mb-3 overflow-x-auto p-2.5">
      <div className="flex min-w-max items-center gap-1.5">
        <button
          type="button"
          onClick={() => onSelect("전체")}
          className={`h-8 rounded-md border px-3 text-xs font-bold transition ${
            active === "전체"
              ? "border-blue-600 bg-blue-600 text-white"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          전체 {total}건
        </button>
        {LEAD_SOURCE_OPTIONS.map((source) => (
          <button
            key={source}
            type="button"
            onClick={() => onSelect(active === source ? "전체" : source)}
            className={`h-8 rounded-md border px-3 text-xs font-bold transition ${
              active === source
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {source} {counts[source] ?? 0}건
          </button>
        ))}
      </div>
    </Card>
  );
}

// 단계별 컨택 관리 주기. 미상담/착수금 안내는 하루 1회, 부재는 하루 2회,
// 장기부재는 최근 컨택 후 3일이 지나면 다시 알림을 띄웁니다.
const CALL_WARNING_STAGES = new Set<DbDetailStage>(["미상담", "부재", "착수금 안내", "장기부재"]);

type StageContactWarning = {
  active: boolean;
  label: string;
  title: string;
};

function getStageContactWarning(lead: DbLead, todayIso: string): StageContactWarning {
  const stage = effectiveStage(lead);
  if (stage === "장기부재") {
    const warning = checkPeriodicContactWarning(lead.consultation?.memoLog, todayIso, 3);
    const recent = warning.lastContactDate ? ` · 최근 ${warning.lastContactDate}` : " · 최근 컨택 없음";
    return {
      active: warning.active,
      label: `컨택 알림 · 3일 주기${recent}`,
      title: "장기부재 고객은 3일에 한 번 컨택이 필요합니다.",
    };
  }

  const threshold = dailyContactThreshold(stage);
  const warning = checkCallWarning(lead.consultation?.memoLog, todayIso, threshold);
  return {
    active: warning.active,
    label: `콜 관리 경고 · 부재중 ${warning.noAnswerCountToday}/${warning.threshold}`,
    title: `${stage} 고객은 하루 ${threshold}회 컨택이 필요합니다.`,
  };
}

// 화면을 밤새 열어둔 경우에도 KST 00:00에 콜 경고를 즉시 새 날짜 기준으로 다시 계산합니다.
// 다음 한국시간 자정의 실제 epoch를 구해 setTimeout을 한 번 걸고, 실행 뒤 다음 자정을 다시 예약합니다.
function msUntilNextKstMidnight(now = new Date()): number {
  const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const kstNow = new Date(now.getTime() + KST_OFFSET_MS);
  const nextKstMidnightAsUtc = Date.UTC(
    kstNow.getUTCFullYear(),
    kstNow.getUTCMonth(),
    kstNow.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  const nextKstMidnightEpoch = nextKstMidnightAsUtc - KST_OFFSET_MS;
  return Math.max(250, nextKstMidnightEpoch - now.getTime());
}

// 기존 status는 전환/콜경고 등 내부 호환에 계속 쓰므로, 사용자가 통합 진행단계를 바꾸면
// 가장 가까운 기존 status도 함께 갱신합니다. 화면의 실질 관리값은 detailStage입니다.
function legacyStatusForStage(stage: DbDetailStage, current: DbLeadStatus): DbLeadStatus {
  // 본인취소 is a separate display/filter stage. Do not silently map it to a
  // legacy status that may trigger the firm's existing Meta automation rules.
  if (stage === "본인취소") return current;
  if (stage === "미상담" || stage === "신규디비" || stage === "문자발송완료") return "신규접수";
  if (stage === "예약") return "상담예정";
  if (stage === "상담") return "상담완료";
  if (stage === "부재") return "부재중";
  if (stage === "착수금 안내") return "재통화필요";
  if (stage === "설득필요") return "재통화필요";
  if (stage === "장기부재") return "종결_중단";
  if (stage === "불가") return "부적합";
  if (DB_DETAIL_STAGE_GROUPS.서류.includes(stage)) return "서류검토중";
  if (DB_DETAIL_STAGE_GROUPS.착수.includes(stage) || DB_DETAIL_STAGE_GROUPS.법원.includes(stage) || DB_DETAIL_STAGE_GROUPS.워크아웃.includes(stage)) {
    return current === "수임전환" ? current : "계약진행중";
  }
  return current;
}

// 계약 전환된 DB의 진행단계도 계속 관리할 수 있어야 합니다.
// 수임전환 상태값은 전환/매출 집계의 기준이므로 상세 단계만 변경하고 보존합니다.
function stageUpdatePatch(lead: DbLead, detailStage: DbDetailStage): Partial<DbLead> {
  return lead.convertedClientId
    ? { detailStage }
    : { detailStage, status: legacyStatusForStage(detailStage, lead.status) };
}

function StageBoard({
  counts,
  warningCounts,
  total,
  active,
  onSelect,
  writingOnly = false,
}: {
  counts: Partial<Record<DbDetailStage, number>>;
  warningCounts: Partial<Record<DbDetailStage, number>>;
  total: number;
  active: DbDetailStage | "전체";
  onSelect: (stage: DbDetailStage | "전체") => void;
  writingOnly?: boolean;
}) {
  return (
    <Card className="mb-3 overflow-x-auto p-2">
      <div className="mb-1.5 flex items-center gap-2">
        <button
          type="button"
          onClick={() => onSelect("전체")}
          className={`h-8 rounded-md border px-3 text-xs font-bold transition ${
            active === "전체" ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          전체 {total}건
        </button>
      </div>
      <div className={writingOnly ? "grid min-w-[860px] grid-cols-4 gap-1.5" : "grid min-w-[1080px] grid-cols-5 gap-1.5"}>
        {DB_DETAIL_STAGE_TRACKS.filter(track => !writingOnly || track !== "상담").map((track) => (
          <div key={track} className="overflow-hidden rounded-md border border-slate-200 bg-white">
            <div
              className="px-2 py-1.5 text-center text-[11px] font-black text-white"
              style={{ backgroundColor: DB_DETAIL_STAGE_TRACK_COLOR[track] }}
            >
              {track}
            </div>
            <div className="space-y-0.5 p-1">
              {DB_DETAIL_STAGE_GROUPS[track].map((stage) => {
                const count = counts[stage] ?? 0;
                const pct = total > 0 ? (count / total) * 100 : 0;
                const selected = active === stage;
                return (
                  <button
                    key={stage}
                    type="button"
                    onClick={() => onSelect(selected ? "전체" : stage)}
                    className={`flex h-7 w-full items-center justify-between rounded px-2 text-[10px] font-semibold transition ${
                      selected ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="truncate">{stage}</span>
                      {CALL_WARNING_STAGES.has(stage) && (warningCounts[stage] ?? 0) > 0 && (
                        <span
                          title={`컨택 관리가 필요한 DB ${(warningCounts[stage] ?? 0)}건`}
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${
                            selected ? "bg-white text-red-600" : "bg-red-500 text-white"
                          }`}
                        >
                          !
                        </span>
                      )}
                    </span>
                    <span className={`ml-2 shrink-0 ${selected ? "text-white/80" : "text-slate-400"}`}>
                      {count}건{count > 0 ? ` (${pct.toFixed(pct < 1 ? 1 : 0)}%)` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

// ---- 메모 게시판 미리보기 셀 ----
// "리스트 맨 우측 메모부분 텍스트란을 누르면 여태 했던 메모들이 보이게" 요청 반영.
// 상담일지에서 작성한 메모 게시판(memoLog)의 최신 항목을 미리 보여주고, 클릭하면
// 지금까지 쌓인 메모 전체를 팝오버로 펼쳐 보여줍니다. 새 메모 작성은 상담일지 팝업에서.
function LeadMemoCell({ lead, onOpenConsultation }: { lead: DbLead; onOpenConsultation?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(() => setOpen(false));
  const log = visibleMemoEntries(lead.consultation?.memoLog);
  const latest = log[0];

  return (
    <div ref={ref} className="relative w-full min-w-[180px] max-w-[220px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-xs whitespace-normal hover:bg-slate-50"
      >
        {latest ? (
          <>
            <span className="line-clamp-2 text-slate-700">{latest.pinned ? "[고정] " : ""}{latest.text || `[${latest.tag}]`}</span>
            <span className="mt-0.5 block text-[10px] text-slate-400">메모 {log.length}{latest.pinned ? "건 · 고정 " : "건 · 최근 "}{fmtDateTime(latest.at)}</span>
          </>
        ) : (
          <span className="text-slate-300">메모 없음</span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
          {log.length === 0 ? (
            <div className="px-2 py-4 text-center text-xs text-slate-400">작성된 메모가 없습니다.</div>
          ) : (
            <ul className="max-h-64 space-y-1.5 overflow-y-auto">
              {log.map((entry) => (
                <li key={entry.id} className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-1">
                    {entry.pinned && <span className="text-[10px] font-bold text-blue-600">고정</span>}
                    <span className="font-semibold text-slate-900">{entry.staff}</span>
                    <span className="text-[10px] text-slate-400">{fmtDateTime(entry.at)}</span>
                    {entry.tag !== "일반" && (
                      <span
                        className={`rounded px-1 py-0.5 text-[9px] font-bold text-white ${
                          entry.tag === "재통화" ? "bg-emerald-500" : "bg-red-500"
                        }`}
                      >
                        {entry.tag}
                      </span>
                    )}
                  </div>
                  {entry.text && <div className="mt-0.5 whitespace-pre-wrap text-slate-600">{entry.text}</div>}
                </li>
              ))}
            </ul>
          )}
          {onOpenConsultation && <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenConsultation();
            }}
            className="mt-2 w-full rounded-lg bg-blue-50 px-2 py-1.5 text-center text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
          >
            상담일지 열기 →
          </button>}
        </div>
      )}
    </div>
  );
}

// ---- 상담일지 작성 팝업 (DB 단계) ----
// v17: 진행단계는 DB관리 상단 통합 보드/리스트에서 직접 관리하므로 상담일지 팝업의
// 중복 "상세 단계" 드롭다운은 더 이상 띄우지 않습니다. 상담일지는 상담 내용 자체에 집중.
function LeadConsultationModal({ open, lead, onClose }: { open: boolean; lead: DbLead; onClose: () => void }) {
  const { updateLead, cases, can: baseCan, profile, currentStaff, syncError } = useStore();
  const can = (permission: PermissionKey) => canLeadPermission(profile, lead, baseCan, permission, currentStaff);
  // Keep the opened draft baseline even when realtime refreshes the current row.
  // Saving an old draft must conflict, not overwrite another colleague's edits.
  const [editBase] = useState(lead);
  const [applicationType, setApplicationType] = useState<ConsultDirection | undefined>(editBase.applicationType);
  const [reservationChoice, setReservationChoice] = useState<boolean | undefined>(
    !!editBase.reservationAt
  );
  const [reservationAt, setReservationAt] = useState<string | undefined>(editBase.reservationAt);

  useEffect(() => {
    if (!open) return;
    setApplicationType(editBase.applicationType);
    setReservationChoice(!!editBase.reservationAt);
    setReservationAt(editBase.reservationAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lead.id]);

  // 전환된 리드에 연결된 계약이 한 건 이상일 수 있으므로 관련 CaseRecord 금액을 합산합니다.
  // 연결 계약이 아직 없으면 모두 0원으로 표시되어 상담 단계에서도 같은 UI를 유지합니다.
  const relatedCases = cases.filter(
    (c) =>
      c.fromLeadId === lead.id ||
      c.id === lead.convertedCaseId ||
      (!!lead.convertedClientId && c.clientId === lead.convertedClientId)
  );
  const contractAmount = relatedCases.reduce((sum, c) => sum + (c.contractAmount || 0), 0);
  const paidAmount = relatedCases.reduce((sum, c) => sum + (c.paidAmount || 0), 0);
  const outstandingAmount = Math.max(0, contractAmount - paidAmount);

  return (
    <ConsultationModal
      open={open}
      resetKey={lead.id}
      sourceVersion={isSharedLongAbsentLead(profile, editBase, baseCan) ? JSON.stringify(editBase) : undefined}
      saveErrorMessage={syncError}
      onClose={onClose}
      displayName={editBase.name}
      allowNameEdit={can("db.edit_basic") && can("db.edit_consultation")}
      displayPhone={editBase.phone}
      allowPhoneEdit={can("db.edit_basic") && can("db.edit_consultation")}
      joinedAtLabel={fmtDate(editBase.receivedAt)}
      caseNumberLabel="- (법원 접수 전)"
      applicationType={applicationType}
      onApplicationTypeChange={setApplicationType}
      allowApplicationTypeEdit={can("db.edit_basic")}
      initialConsultation={editBase.consultation}
      contractAmount={contractAmount}
      paidAmount={paidAmount}
      outstandingAmount={outstandingAmount}
      showFinanceSummary={can("db.view_finance")}
      readOnly={!can("db.edit_consultation")}
      reservationChoice={reservationChoice}
      reservationAt={reservationAt}
      onReservationChoiceChange={can("db.manage_reservation") ? (value) => {
        setReservationChoice(value);
        if (value !== true) setReservationAt(undefined);
      } : undefined}
      onReservationAtChange={can("db.manage_reservation") ? setReservationAt : undefined}
      onSave={async (consultation, customerName, customerPhone) => {
        if (!can("db.edit_consultation")) return false;
        const patch: Partial<DbLead> = { consultation };
        // 계약 전환된 DB도 이름 수정 허용. DB 트리거가 같은 로펌의 연결된
        // app_clients 이름을 동일 트랜잭션에서 변경하여 계약관리까지 일치시킵니다.
        if (can("db.edit_basic") && customerName !== undefined && customerName !== editBase.name) {
          patch.name = customerName;
        }
        // The phone-sync trigger updates only the linked client, in the same
        // transaction. Do not issue a second client write with broader rights.
        if (can("db.edit_basic") && customerPhone !== undefined && customerPhone !== editBase.phone) {
          patch.phone = customerPhone;
        }
        if (can("db.edit_basic")) patch.applicationType = applicationType;
        if (can("db.manage_reservation")) {
          // 예약은 진행단계와 독립적인 일정입니다. 기존 상태/전환 기록을 변경하지 않습니다.
          patch.reservationAt = reservationChoice === true ? reservationAt : undefined;
        }
        // v28.25: 서버 저장 성공을 확인한 뒤에만 상담일지 모달이 닫히고 임시본이 삭제됩니다.
        return await updateLead(lead.id, patch, editBase);
      }}
    />
  );
}


// 예약일시 입력은 DB관리와 상담일지가 동일 UX를 쓰도록 공용 컴포넌트로 분리했습니다.

// ---- 콜 관리 경고 인라인 뱃지 ----
// v12: 별도 상단 배너 대신 고객(DB) 리스트 각 행에 직접 뜨도록 요청 반영. 이미 전환됐거나
// 거절/부적합/종결 처리된 리드는 표시하지 않고(=더 이상 관리 대상 아님), 오늘 기준으로
// checkCallWarning이 활성(=아직 오늘 몫의 통화 관리가 안 된 상태)일 때만 렌더링합니다.
function CallWarningBadge({ lead, todayIso }: { lead: DbLead; todayIso: string }) {
  const stage = effectiveStage(lead);
  const done =
    !!lead.convertedClientId ||
    lead.status === "거절" ||
    lead.status === "부적합" ||
    (lead.status === "종결_중단" && stage !== "장기부재");
  if (done || !CALL_WARNING_STAGES.has(stage)) return null;
  const warning = getStageContactWarning(lead, todayIso);
  if (!warning.active) return null;
  return (
    <span title={warning.title} className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-600">
      <ShieldAlert size={11} className="shrink-0" />
      {warning.label}
    </span>
  );
}


function NewLeadModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { addLead, workStaffNames, currentStaff, isAdmin } = useStore();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [adName, setAdName] = useState("");
  const [email, setEmail] = useState("");
  const assignedStaff = manualLeadAssignee(currentStaff, workStaffNames, isAdmin);
  const assigneeOptions = assignedStaff && !workStaffNames.includes(assignedStaff) ? [assignedStaff, ...workStaffNames] : workStaffNames;
  const [source, setSource] = useState<LeadSource | "">("");
  const [debtRange, setDebtRange] = useState<DebtRange | "">("");
  const [incomeRange, setIncomeRange] = useState<IncomeRange | "">("");
  const [consultTime, setConsultTime] = useState<ConsultTimeSlot | "">("");
  const [memo, setMemo] = useState("");

  function save() {
    if (!name.trim() || !phone.trim() || !assignedStaff) return;
    const leadId = addLead({
      name: name.trim(),
      phone: phone.trim(),
      adName: adName.trim() || undefined,
      email: email.trim() || undefined,
      status: "신규접수",
      assignedStaff,
      detailStage: "신규디비",
      source: source || undefined,
      debtRange: debtRange || undefined,
      incomeRange: incomeRange || undefined,
      consultTime: consultTime || undefined,
      memo: memo.trim() || undefined,
    });
    if (!leadId) return;
    setName("");
    setPhone("");
    setAdName("");
    setEmail("");
    setSource("");
    setDebtRange("");
    setIncomeRange("");
    setConsultTime("");
    setMemo("");
    onClose();
  }

  return (
    <Modal open={open} title="DB 수기 추가" onClose={onClose} size="md">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-600">
          이름 *
          <Input className="mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="고객명" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          연락처 *
          <Input className="mt-1" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="010-0000-0000" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          광고명
          <Input className="mt-1" value={adName} onChange={(e) => setAdName(e.target.value)} placeholder="광고명" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          이메일
          <Input className="mt-1" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="example@email.com" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          담당자
          <Select className="mt-1 w-full" value={assignedStaff} disabled>
            {!assignedStaff && <option value="">담당자 확인 중</option>}
            {assigneeOptions.map((staff) => <option key={staff} value={staff}>{staff}</option>)}
          </Select>
          <span className="mt-1 block text-[10px] font-normal text-slate-400">{!assignedStaff ? "담당자 정보를 확인한 뒤 등록할 수 있습니다." : isAdmin ? "수기로 추가한 DB는 표시된 담당자에게 배정됩니다." : "직원이 직접 등록한 DB는 등록한 직원 본인에게 배정됩니다."}</span>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          유입경로
          <Select className="mt-1 w-full" value={source} onChange={(e) => setSource(e.target.value as LeadSource | "")}>
            <option value="">미지정</option>
            {LEAD_SOURCE_OPTIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          채무 총금액
          <Select className="mt-1 w-full" value={debtRange} onChange={(e) => setDebtRange(e.target.value as DebtRange | "")}>
            <option value="">미지정</option>
            {DEBT_RANGE_OPTIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          실 월소득
          <Select className="mt-1 w-full" value={incomeRange} onChange={(e) => setIncomeRange(e.target.value as IncomeRange | "")}>
            <option value="">미지정</option>
            {INCOME_RANGE_OPTIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">
          상담가능시간
          <Select className="mt-1 w-full" value={consultTime} onChange={(e) => setConsultTime(e.target.value as ConsultTimeSlot | "")}>
            <option value="">미지정</option>
            {CONSULT_TIME_OPTIONS.map((item) => <option key={item} value={item}>{item}</option>)}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">
          메모
          <textarea
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            className="mt-1 min-h-24 w-full rounded-lg border border-slate-200 p-3 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            placeholder="초기 상담 메모"
          />
        </label>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>취소</Button>
        <Button onClick={save} disabled={!name.trim() || !phone.trim() || !assignedStaff}>추가</Button>
      </div>
    </Modal>
  );
}

type CallTag = "재통화" | "부재중";
type CallRecordState = {
  scope: string;
  entry: MemoLogEntry;
  source: DbLead;
  status: "saving" | "saved" | "failed";
};

function LeadCallButtons({ state, onRecord }: { state?: CallRecordState; onRecord: (tag: CallTag) => void }) {
  const failed = state?.status === "failed";
  return <div data-call-record-actions className="flex flex-col items-end gap-1">
    <div className="flex items-center gap-1">
      {(["재통화", "부재중"] as const).map(tag => <Button key={tag} variant="secondary" className="px-2.5 py-1.5"
        disabled={state?.status === "saving" || (failed && state.entry.tag !== tag)}
        onClick={() => onRecord(tag)}>{tag === "재통화" ? "통화완료" : tag}</Button>)}
    </div>
    {state && <span role="status" className={`text-[10px] ${failed ? "text-red-600" : "text-slate-500"}`}>
      {state.status === "saving" ? "기록 저장 중…" : failed ? "저장 실패 · 같은 버튼으로 재시도" : `${state.entry.tag === "재통화" ? "통화완료" : "부재중"} 기록 저장됨`}
    </span>}
  </div>;
}

type LeadRowProps = {
  writingOnly?: boolean;
  profile: ReturnType<typeof useStore>["profile"]; currentStaff: ReturnType<typeof useStore>["currentStaff"];
  lead: DbLead; globalSuperView: boolean; todayIso: string;
  can: ReturnType<typeof useStore>["can"]; workStaffNames: StaffName[];
  updateLead: ReturnType<typeof useStore>["updateLead"];
  callState?: CallRecordState;
  onRecordCall: (leadId: string, tag: CallTag) => void;
  onOpenConsultation: (lead: DbLead) => void; onOpenMemo: (lead: DbLead) => void;
  onConvert: (lead: DbLead) => void; onDelete: (lead: DbLead) => void; onSms: (lead: DbLead) => void; onWork: (lead: DbLead) => void;
};

// CSS 반응형 트리를 유지해 화면 너비가 바뀌어도 메모 팝오버와 입력 DOM을 보존합니다.
// 행과 무관한 모달·안내 상태 변경에서는 같은 행의 렌더링을 건너뜁니다.
const MobileLeadRow = memo(function MobileLeadRow({ lead, globalSuperView, todayIso, can, workStaffNames, profile, currentStaff, updateLead, callState, onRecordCall, onOpenConsultation, onOpenMemo, onConvert, onDelete, onSms, onWork, writingOnly = false }: LeadRowProps) {
  const baseCan = can;
  can = permission => canLeadPermission(profile, lead, baseCan, permission, currentStaff);
  const canOpenConsultation = can("db.view_consultation") || can("db.edit_consultation");
  return (
    <div className="space-y-3 p-4" style={leadStageRowStyle(lead)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-base font-bold text-slate-900">{lead.name}</span>
            {globalSuperView && <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-bold text-violet-700">{lead._lawFirmName ?? "-"}</span>}
            <CallWarningBadge lead={lead} todayIso={todayIso} />
          </div>
          <a href={`tel:${lead.phone.replace(/[^0-9+]/g, "")}`} className="mt-1 inline-block text-sm font-semibold text-blue-700">
            {lead.phone}
          </a>
          <div className="mt-1 text-[11px] text-slate-400">{fmtDate(lead.receivedAt)}</div>
        </div>
      </div>
      <LeadTags lead={lead} />
      <select
        value={lead.applicationType ?? ""}
        disabled={!can("db.edit_basic")}
        onChange={(e: ChangeEvent<HTMLSelectElement>) =>
          updateLead(lead.id, { applicationType: (e.target.value || undefined) as ConsultDirection | undefined }, lead)
        }
        className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm disabled:opacity-60"
      >
        <option value="">상담 후 방향 미지정</option>
        {CONSULT_DIRECTIONS.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
      <select
        value={lead.assignedStaff}
        disabled={!can("db.change_assignee")}
        onChange={(e: ChangeEvent<HTMLSelectElement>) => updateLead(lead.id, { assignedStaff: e.target.value as StaffName }, lead)}
        className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm disabled:opacity-60"
      >
        {!workStaffNames.includes(lead.assignedStaff) && <option value={lead.assignedStaff}>담당 {lead.assignedStaff} (기존)</option>}
        {workStaffNames.map((s) => (
          <option key={s} value={s}>
            담당 {s}
          </option>
        ))}
      </select>
      <select
        value={effectiveStage(lead)}
        disabled={!can("db.change_stage")}
        onChange={(e: ChangeEvent<HTMLSelectElement>) => {
          const detailStage = e.target.value as DbDetailStage;
          void updateLead(lead.id, stageUpdatePatch(lead, detailStage), lead);
        }}
        className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm disabled:opacity-60"
      >
        {DB_DETAIL_STAGE_TRACKS.filter(track => !writingOnly || track !== "상담").map((track) => (
          <optgroup key={track} label={track}>
            {DB_DETAIL_STAGE_GROUPS[track].map((stage) => <option key={stage} value={stage}>{stage}</option>)}
          </optgroup>
        ))}
      </select>
      {can("db.manage_reservation") && (
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-amber-700">예약일시</span>
          <ReservationDateTimeEditor
            value={lead.reservationAt}
            disabled={!can("db.manage_reservation")}
            onChange={(reservationAt) => updateLead(lead.id, { reservationAt }, lead)}
          />
        </label>
      )}
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-500">상담일지 메모</div>
        {canOpenConsultation ? <LeadMemoCell lead={lead} onOpenConsultation={() => onOpenMemo(lead)} /> : <span className="text-xs text-slate-300">권한없음</span>}
      </div>
      {!lead.convertedClientId && !checkConsultationRequired(lead.applicationType, lead.consultation).ok && (
        <div className="flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-semibold text-sky-700">
          <ShieldAlert size={13} className="shrink-0" />
          상담일지 필수 항목 미입력 — 임시 전환 허용
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!globalSuperView && can("db.edit_consultation") && <LeadCallButtons state={callState} onRecord={tag => onRecordCall(lead.id, tag)} />}
        {!globalSuperView && can("sms.send") && <Button variant="secondary" className="px-2.5 py-1.5" onClick={() => onSms(lead)}><MessageSquareText size={14}/>문자발송</Button>}
        {canOpenConsultation && <Button variant="secondary" className="px-2.5 py-1.5" onClick={() => onWork(lead)}>컨택 · 사유</Button>}
        <Button
          variant="secondary"
          className="px-2.5 py-1.5"
          disabled={!canOpenConsultation}
          onClick={() => onOpenConsultation(lead)}
        >
          <ClipboardList size={14} />
          {can("db.edit_consultation") ? "상담일지 작성" : "상담일지 조회"}
        </Button>
        {lead.convertedClientId && lead.convertedCaseId ? (
          <Link href={`/cases/${lead.convertedCaseId}`} className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
            계약관리로 이동
          </Link>
        ) : lead.convertedClientId ? (
          can("db.convert") ? <Button className="px-2.5 py-1.5" onClick={() => onConvert(lead)}>
            계약 생성
          </Button> : null
        ) : (
          can("db.convert") ? <Button className="px-2.5 py-1.5" onClick={() => onConvert(lead)}>
            고객 전환
          </Button> : null
        )}
        {can("db.delete") && (
          <Button variant="danger" className="px-2.5 py-1.5" onClick={() => onDelete(lead)}>
            <Trash2 size={14} />
            삭제
          </Button>
        )}
      </div>
    </div>
  );
});

const DesktopLeadRow = memo(function DesktopLeadRow({ lead, globalSuperView, todayIso, can, workStaffNames, profile, currentStaff, updateLead, callState, onRecordCall, onOpenConsultation, onOpenMemo, onConvert, onDelete, onSms, onWork, writingOnly = false }: LeadRowProps) {
  const baseCan = can;
  can = permission => canLeadPermission(profile, lead, baseCan, permission, currentStaff);
  const canOpenConsultation = can("db.view_consultation") || can("db.edit_consultation");
  return (
    <tr className="border-t border-slate-100 align-top transition-colors" style={leadStageRowStyle(lead)}>
      {globalSuperView && <td className="whitespace-nowrap px-4 py-3"><span className="rounded-md bg-violet-50 px-2 py-1 text-[11px] font-bold text-violet-700">{lead._lawFirmName ?? "-"}</span></td>}
      <td className="whitespace-nowrap px-4 py-3 text-slate-500">{fmtDate(lead.receivedAt)}</td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-slate-900">{lead.name}</span>
          <CallWarningBadge lead={lead} todayIso={todayIso} />
        </div>
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-slate-500">{lead.phone}</td>
      <td className="min-w-[200px] max-w-[240px] px-4 py-3">
        <LeadTags lead={lead} />
      </td>
      <td className="whitespace-nowrap px-4 py-3">
        <select
          value={lead.applicationType ?? ""}
          disabled={!can("db.edit_basic")}
          onChange={(e: ChangeEvent<HTMLSelectElement>) =>
            updateLead(lead.id, { applicationType: (e.target.value || undefined) as ConsultDirection | undefined }, lead)
          }
          className="min-w-[100px] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 disabled:opacity-60"
        >
          <option value="">미지정</option>
          {CONSULT_DIRECTIONS.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </td>
      <td className="whitespace-nowrap px-4 py-3">
        <select
          value={lead.assignedStaff}
          disabled={!can("db.change_assignee")}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => updateLead(lead.id, { assignedStaff: e.target.value as StaffName }, lead)}
          className="min-w-[90px] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 disabled:opacity-60"
        >
          {!workStaffNames.includes(lead.assignedStaff) && <option value={lead.assignedStaff}>{lead.assignedStaff} (기존)</option>}
          {workStaffNames.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </td>
      <td className="px-4 py-3">
        <select
          value={effectiveStage(lead)}
          disabled={!can("db.change_stage")}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => {
            const detailStage = e.target.value as DbDetailStage;
            void updateLead(lead.id, stageUpdatePatch(lead, detailStage), lead);
          }}
          className="min-w-[130px] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 disabled:opacity-60"
        >
          {DB_DETAIL_STAGE_TRACKS.filter(track => !writingOnly || track !== "상담").map((track) => (
            <optgroup key={track} label={track}>
              {DB_DETAIL_STAGE_GROUPS[track].map((stage) => <option key={stage} value={stage}>{stage}</option>)}
            </optgroup>
          ))}
        </select>
      </td>
      <td className="min-w-[320px] px-4 py-3">
        <ReservationDateTimeEditor
          value={lead.reservationAt}
          disabled={!can("db.manage_reservation")}
          onChange={(reservationAt) => updateLead(lead.id, { reservationAt }, lead)}
          compact
        />
      </td>
      <td className="min-w-[220px] px-4 py-3">
        {canOpenConsultation ? <LeadMemoCell lead={lead} onOpenConsultation={() => onOpenMemo(lead)} /> : <span className="text-xs text-slate-300">권한없음</span>}
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-right">
        <div className="flex flex-col items-end gap-1.5">
          {!lead.convertedClientId && !checkConsultationRequired(lead.applicationType, lead.consultation).ok && (
            <span className="flex items-center gap-1 whitespace-normal rounded-md bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
              <ShieldAlert size={11} className="shrink-0" />
              필수항목 미입력 · 전환가능
            </span>
          )}
          <div className="flex items-center justify-end gap-1.5">
            {!globalSuperView && can("db.edit_consultation") && <LeadCallButtons state={callState} onRecord={tag => onRecordCall(lead.id, tag)} />}
            {!globalSuperView && can("sms.send") && <Button variant="secondary" className="px-2.5 py-1.5" onClick={() => onSms(lead)}><MessageSquareText size={14}/>문자발송</Button>}
            {canOpenConsultation && <Button variant="secondary" className="px-2.5 py-1.5" onClick={() => onWork(lead)}>컨택 · 사유</Button>}
            <Button
              variant="secondary"
              className="px-2.5 py-1.5"
              disabled={!canOpenConsultation}
              onClick={() => onOpenConsultation(lead)}
            >
              <ClipboardList size={14} />
              상담일지
            </Button>
            {lead.convertedClientId && lead.convertedCaseId ? (
              <Link href={`/cases/${lead.convertedCaseId}`} className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
                계약관리로 이동
              </Link>
            ) : lead.convertedClientId ? (
              can("db.convert") ? <Button className="px-2.5 py-1.5" onClick={() => onConvert(lead)}>
                계약 생성
              </Button> : null
            ) : (
              can("db.convert") ? <Button className="px-2.5 py-1.5" onClick={() => onConvert(lead)}>
                고객 전환
              </Button> : null
            )}
            {can("db.delete") && (
              <Button variant="danger" className="px-2.5 py-1.5" onClick={() => onDelete(lead)}>
                <Trash2 size={14} />
                삭제
              </Button>
            )}
          </div>
        </div>
      </td>
    </tr>
  );
});

export default function DbManagementPage() {
  const customerTableScrollRef = useRef<HTMLDivElement>(null);
  const { leads, cases, updateLead, deleteLead, convertLeadToClient, workStaffNames, currentStaff, currentUser, isAdmin, can, profile, superAdminFirmScope } = useStore();
  const globalSuperView = profile?.platformRole === "super_admin" && !superAdminFirmScope;
  const writer = isWritingStaff(profile);
  const [newLeadOpen, setNewLeadOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<LeadSource | "전체">("전체");
  const [stageFilter, setStageFilter] = useState<DbDetailStage | "전체">("전체");
  const [staffFilter, setStaffFilter] = useState<StaffName | "전체">("전체");
  const [timeFilter, setTimeFilter] = useState<ConsultTimeSlot | "전체">("전체");
  const [debtFilter, setDebtFilter] = useState<DebtRange | "전체">("전체");
  const [incomeFilter, setIncomeFilter] = useState<IncomeRange | "전체">("전체");
  const [page, setPage] = useState(1);
  const [justConverted, setJustConverted] = useState<string | null>(null);
  const [blockedNotice, setBlockedNotice] = useState<string[] | null>(null);
  const [consultTarget, setConsultTarget] = useState<DbLead | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DbLead | null>(null);
  const [smsTarget, setSmsTarget] = useState<DbLead | null>(null);
  const [workTarget, setWorkTarget] = useState<DbLead | null>(null);
  const smsFirmId = profile?.platformRole === "super_admin" ? superAdminFirmScope?.id : profile?.lawFirmId;
  const callScope = JSON.stringify([profile?.id, smsFirmId, currentStaff, globalSuperView]);
  const [callStates, setCallStates] = useState<Record<string, CallRecordState>>({});
  const callRecords = useRef(new Map<string, CallRecordState>());
  const callContext = useRef({ callScope, leads, updateLead, profile, currentStaff, currentUser, can, globalSuperView });
  callContext.current = { callScope, leads, updateLead, profile, currentStaff, currentUser, can, globalSuperView };
  useEffect(() => {
    callRecords.current.clear();
    setCallStates({});
  }, [callScope]);
  const recordCall = useCallback(async (leadId: string, tag: CallTag) => {
    const context = callContext.current;
    const lead = context.leads.find(row => row.id === leadId);
    if (!lead || context.globalSuperView || !canLeadPermission(context.profile, lead, context.can, "db.edit_consultation", context.currentStaff)) return;
    const previous = callRecords.current.get(leadId);
    const prior = previous?.scope === context.callScope ? previous : undefined;
    if (prior?.status === "saving" || (prior?.status === "failed" && prior.entry.tag !== tag)) return;
    const memoLog = lead.consultation?.memoLog ?? [];
    // Wait for the persisted row before another action, including the shared
    // endpoint's server-normalized memo and expected snapshot.
    if (prior?.status === "saved" && lead === prior.source) return;
    const entry: MemoLogEntry = prior?.status === "failed" ? prior.entry : {
      id: `MEMO-${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
      staff: context.profile?.displayName || context.currentUser?.email || context.currentStaff || "사용자",
      at: new Date().toISOString(), text: "", tag,
    };
    const action: CallRecordState = { scope: context.callScope, entry, source: lead, status: "saving" };
    callRecords.current.set(leadId, action);
    setCallStates(prev => ({ ...prev, [leadId]: action }));
    let saved = false;
    try {
      saved = await context.updateLead(leadId, { consultation: {
        ...lead.consultation,
        memoLog: memoLog.some(row => row.id === entry.id) ? memoLog : [entry, ...memoLog],
      } }, lead);
    } catch { /* Report rejected promises through the same retryable UI. */ }
    if (callContext.current.callScope !== context.callScope || callRecords.current.get(leadId) !== action) return;
    const result: CallRecordState = { ...action, status: saved ? "saved" : "failed" };
    callRecords.current.set(leadId, result);
    setCallStates(prev => ({ ...prev, [leadId]: result }));
  }, []);
  const openSms = useCallback((lead: DbLead) => { if (smsFirmId && !isSharedLeadReadOnly(profile, lead, can, currentStaff)) setSmsTarget({...lead, _lawFirmId: smsFirmId}); }, [smsFirmId, profile, can, currentStaff]);
  const closeSms = useCallback(() => setSmsTarget(null), []);
  useEffect(() => {setSmsTarget(null);setWorkTarget(null);}, [profile?.id, profile?.lawFirmId, superAdminFirmScope?.id]);

  const canViewAllDb = can("db.view_all");

  // 같은 로펌 장기부재는 일반 관리 권한도 공유하되 별도 관리자 권한은 유지합니다.
  const accessibleLeads = useMemo(() => {
    if (writer) return leads.filter(lead => canReadLeadForProfile(profile, lead, can, currentStaff));
    if (canViewAllDb) return leads;
    const myNames = new Set([currentStaff, profile?.staffName, profile?.displayName].map(value => String(value ?? "").trim()).filter(Boolean));
    return leads.filter(lead => myNames.has(String(lead.assignedStaff ?? "").trim()) || isSharedLongAbsentLead(profile, lead, can));
  }, [canViewAllDb, leads, currentStaff, profile, can, writer]);

  const currentConsultLead = consultTarget ? accessibleLeads.find(lead => lead.id === consultTarget.id) : undefined;

  // 최상단 통합검색에서 DB를 선택한 경우 DB관리 검색창으로 검색어를 넘겨받습니다.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const pending = window.sessionStorage.getItem("lawpower_db_search");
    if (!pending) return;
    window.sessionStorage.removeItem("lawpower_db_search");
    setQuery(pending);
    setSourceFilter("전체");
    setStageFilter("전체");
    setTimeFilter("전체");
    setDebtFilter("전체");
    setIncomeFilter("전체");
    if (canViewAllDb) setStaffFilter("전체");
    setPage(1);
  }, [canViewAllDb]);

  useEffect(() => {
    if (!canViewAllDb && currentStaff) {
      setStaffFilter(currentStaff);
      setPage(1);
    }
  }, [canViewAllDb, currentStaff]);

  // v27.10 임시 운영: 필수 상담항목이 비어 있어도 고객 전환을 허용합니다.
  // 필수항목 체크 표시는 계속 보여주되, 전환 자체를 막지는 않습니다.
  const tryConvert = useCallback((lead: DbLead) => {
    setBlockedNotice(null);
    const clientId = convertLeadToClient(lead.id);
    if (clientId) setJustConverted(lead.id);
  }, [convertLeadToClient]);

  const openConsultation = useCallback((lead: DbLead) => {
    setBlockedNotice(null);
    setConsultTarget(lead);
  }, []);

  // 검색 중에는 원본 데이터가 바뀔 때만 검색 문자열과 사건 연결을 계산합니다.
  // 검색을 비우면 캐시를 해제하며, 입력 글자마다 전체 사건을 다시 순회하지 않습니다.
  const hasSearchQuery = !!query.trim();
  const leadSearchIndex = useMemo(
    () => hasSearchQuery ? buildLeadSearchIndex(accessibleLeads, cases) : null,
    [accessibleLeads, cases, hasSearchQuery]
  );

  // 검색어·담당자까지 적용한 집합에서 유입경로 건수를 먼저 계산합니다.
  // 유입경로 버튼을 선택하면 진행단계 보드와 아래 고객리스트가 함께 해당 경로로 필터됩니다.
  const sourceUniverse = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const compactNeedle = needle.replace(/[\s\-().]/g, "");

    return accessibleLeads
      .filter((l) => !canViewAllDb || staffFilter === "전체" || l.assignedStaff === staffFilter)
      .filter((l) => {
        if (!needle) return true;

        // 이름/연락처/기초메모/상담메모/사건번호를 모두 한 검색창에서 부분검색합니다.
        // 같은 문자열(예: 전화번호 중간 1111)을 가진 고객이 여러 명이면 모두 남깁니다.
        const searchable = leadSearchIndex!.get(l)!;
        if (searchable.text.includes(needle)) return true;
        if (!compactNeedle) return false;

        // 하이픈/공백을 빼고도 비교해 0101111 또는 사건번호 일부 입력도 동작하게 합니다.
        return searchable.compactText.includes(compactNeedle);
      });
  }, [accessibleLeads, leadSearchIndex, canViewAllDb, staffFilter, query]);

  const sourceCounts = useMemo(() => {
    const map: Partial<Record<LeadSource, number>> = {};
    for (const lead of sourceUniverse) {
      const source = leadSourceCategory(lead);
      map[source] = (map[source] ?? 0) + 1;
    }
    return map;
  }, [sourceUniverse]);

  const stageUniverse = useMemo(
    () => sourceUniverse.filter((lead) => sourceFilter === "전체" || leadSourceCategory(lead) === sourceFilter),
    [sourceUniverse, sourceFilter]
  );

  const stageCounts = useMemo(() => {
    const map: Partial<Record<DbDetailStage, number>> = {};
    for (const lead of stageUniverse) {
      const stage = effectiveStage(lead);
      map[stage] = (map[stage] ?? 0) + 1;
    }
    return map;
  }, [stageUniverse]);

  const baseRows = useMemo(
    () => stageUniverse.filter((lead) => stageFilter === "전체" || effectiveStage(lead) === stageFilter),
    [stageUniverse, stageFilter]
  );

  const { timeCounts, debtCounts, incomeCounts, pivotCategories } = useMemo(() => {
    const timeCounts: Partial<Record<ConsultTimeSlot, number>> = {};
    const debtCounts: Partial<Record<DebtRange, number>> = {};
    const incomeCounts: Partial<Record<IncomeRange, number>> = {};
    const pivotCategories = new Map<DbLead, { time: ConsultTimeSlot | undefined; debt: DebtRange | undefined; income: IncomeRange | undefined }>();
    for (const lead of baseRows) {
      const time = leadTimeCategory(lead), debt = leadDebtCategory(lead), income = leadIncomeCategory(lead);
      if (time) timeCounts[time] = (timeCounts[time] ?? 0) + 1;
      if (debt) debtCounts[debt] = (debtCounts[debt] ?? 0) + 1;
      if (income) incomeCounts[income] = (incomeCounts[income] ?? 0) + 1;
      pivotCategories.set(lead, { time, debt, income });
    }
    return { timeCounts, debtCounts, incomeCounts, pivotCategories };
  }, [baseRows]);

  const rows = useMemo(() => {
    return baseRows
      .filter((lead) => {
        const category = pivotCategories.get(lead)!;
        return (timeFilter === "전체" || category.time === timeFilter)
          && (debtFilter === "전체" || category.debt === debtFilter)
          && (incomeFilter === "전체" || category.income === incomeFilter);
      })
      .sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1));
  }, [baseRows, pivotCategories, timeFilter, debtFilter, incomeFilter]);

  const visibleRows = useMemo(() => pageRows(rows, page, 10), [rows, page]);

  // DB관리 상단 재무 요약. 담당자 버튼을 선택하면 해당 담당자의 계약만 집계하고,
  // 전체 상태에서는 전사 계약을 집계합니다. 계약금액/납부금/미수금을 한눈에 확인하도록
  // 계약관리의 실제 CaseRecord 값을 사용하며 미수금은 항상 빨간색으로 강조합니다.
  const financeSummary = useMemo(() => {
    const scopedCases = staffFilter === "전체" ? cases : cases.filter((c) => c.assignedStaff === staffFilter);
    const contractAmount = scopedCases.reduce((sum, c) => sum + c.contractAmount, 0);
    const paidAmount = scopedCases.reduce((sum, c) => sum + c.paidAmount, 0);
    const receivable = scopedCases.reduce((sum, c) => sum + Math.max(0, c.contractAmount - c.paidAmount), 0);
    return { contractAmount, paidAmount, receivable };
  }, [cases, staffFilter]);


  // ---- 오늘 콜 관리 경고 ----
  // 콜 경고는 KST 기준 오늘의 상담메모만 사용합니다. 과거 날짜의 통화완료/부재중 로그는
  // 판정에서 제외하며, 화면을 계속 열어둔 상태에서도 한국시간 00:00이 되면 todayIso를
  // 새 날짜로 갱신해 즉시 다시 초기 상태로 계산합니다.
  const [todayIso, setTodayIso] = useState(() => kstDateStr());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const scheduleNextReset = () => {
      timer = setTimeout(() => {
        setTodayIso(kstDateStr());
        scheduleNextReset();
      }, msUntilNextKstMidnight() + 50);
    };

    scheduleNextReset();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, []);

  // 상단 상담 진행판과 고객 행은 동일한 단계별 컨택 주기 규칙을 사용합니다.
  const stageWarningCounts = useMemo(() => {
    const map: Partial<Record<DbDetailStage, number>> = {};
    for (const lead of stageUniverse) {
      const stage = effectiveStage(lead);
      const done =
        !!lead.convertedClientId ||
        lead.status === "거절" ||
        lead.status === "부적합" ||
        (lead.status === "종결_중단" && stage !== "장기부재");
      if (done || !CALL_WARNING_STAGES.has(stage)) continue;
      if (!getStageContactWarning(lead, todayIso).active) continue;
      map[stage] = (map[stage] ?? 0) + 1;
    }
    return map;
  }, [stageUniverse, todayIso]);

  return (
    <>
      <PageHeader title="DB관리" />

      {can("db.view_finance") && <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-xs font-semibold text-slate-500">계약금</div>
          <div className="mt-2 text-xl font-bold text-slate-900">{fmtWon(financeSummary.contractAmount)}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-semibold text-slate-500">납부금</div>
          <div className="mt-2 text-xl font-bold text-slate-900">{fmtWon(financeSummary.paidAmount)}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-semibold text-slate-500">미수금</div>
          <div className="mt-2 text-xl font-bold text-red-600">{fmtWon(financeSummary.receivable)}</div>
        </Card>
      </div>}

      <Card className="mb-4 space-y-3 p-3">
        <SearchBox
          value={query}
          onChange={(v) => {
            setQuery(v);
            // 검색은 현재 선택된 피벗에 갇히지 않고, 현재 계정이 볼 수 있는 DB 전체에서 찾습니다.
            if (v.trim()) {
              setSourceFilter("전체");
              setStageFilter("전체");
              setTimeFilter("전체");
              setDebtFilter("전체");
              setIncomeFilter("전체");
              if (canViewAllDb) setStaffFilter("전체");
            }
            setPage(1);
          }}
          onReset={() => {
            setQuery("");
            setPage(1);
          }}
          placeholder="고객명 · 연락처 · 이메일 · 광고명 · 메모 · 사건번호 검색"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold text-slate-500">담당자</span>
          {canViewAllDb && <button
            type="button"
            onClick={() => {
              setStaffFilter("전체");
              setPage(1);
            }}
            className={`h-8 rounded-md border px-3 text-xs font-semibold transition ${
              staffFilter === "전체"
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            전체
          </button>}
          {(canViewAllDb ? workStaffNames : workStaffNames.filter((staff) => staff === currentStaff)).map((staff) => (
            <button
              key={staff}
              type="button"
              onClick={() => {
                if (!canViewAllDb) return;
                setStaffFilter(staffFilter === staff ? "전체" : staff);
                setPage(1);
              }}
              className={`h-8 rounded-md border px-3 text-xs font-semibold transition ${
                staffFilter === staff
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              {staff}
            </button>
          ))}
        </div>
      </Card>

      <LeadSourceFilterBar
        counts={sourceCounts}
        total={sourceUniverse.length}
        active={sourceFilter}
        onSelect={(source) => {
          setSourceFilter(source);
          setStageFilter("전체");
          setPage(1);
        }}
      />

      <StageBoard
        writingOnly={writer}
        counts={stageCounts}
        warningCounts={stageWarningCounts}
        total={stageUniverse.length}
        active={stageFilter}
        onSelect={(stage) => {
          setStageFilter(stage);
          setPage(1);
        }}
      />

      <Card className="mb-4 space-y-2.5 p-3">
        <PivotBar
          label="상담가능시간"
          options={CONSULT_TIME_OPTIONS}
          counts={timeCounts}
          total={baseRows.length}
          active={timeFilter}
          onSelect={(v) => {
            setTimeFilter(v);
            setPage(1);
          }}
        />
        <PivotBar
          label="채무 총금액"
          options={DEBT_RANGE_OPTIONS}
          counts={debtCounts}
          total={baseRows.length}
          active={debtFilter}
          onSelect={(v) => {
            setDebtFilter(v);
            setPage(1);
          }}
        />
        <PivotBar
          label="실 월소득"
          options={INCOME_RANGE_OPTIONS}
          counts={incomeCounts}
          total={baseRows.length}
          active={incomeFilter}
          onSelect={(v) => {
            setIncomeFilter(v);
            setPage(1);
          }}
        />
      </Card>

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 bg-white px-4 py-3">
          <div>
            <div className="text-sm font-bold text-slate-900">고객리스트</div>
            <div className="mt-0.5 text-[11px] text-slate-400">현재 조건 {rows.length}건</div>
          </div>
          {can("db.create") && (
            <Button onClick={() => setNewLeadOpen(true)} className="shrink-0">
              <Plus size={15} />
              추가
            </Button>
          )}
        </div>

        {/* 모바일: 카드 리스트 */}
        <div className="divide-y divide-slate-100 md:hidden">
          {rows.length === 0 && <div className="px-4 py-10 text-center text-sm text-slate-400">조건에 맞는 DB가 없습니다.</div>}
          {visibleRows.map((lead) => <MobileLeadRow key={lead.id} lead={lead} profile={profile} currentStaff={currentStaff} writingOnly={writer} globalSuperView={globalSuperView} todayIso={todayIso} can={can} workStaffNames={workStaffNames} updateLead={updateLead} callState={callStates[lead.id]?.scope === callScope ? callStates[lead.id] : undefined} onRecordCall={recordCall} onOpenConsultation={openConsultation} onOpenMemo={setConsultTarget} onConvert={tryConvert} onDelete={setDeleteTarget} onSms={openSms} onWork={setWorkTarget}/>)}
        </div>

        {/* 데스크톱: 테이블 */}
        <div ref={customerTableScrollRef} id="db-customer-table-scroll" role="region" aria-label="DB 고객리스트" tabIndex={0} className="hidden overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 md:block">
          <table className="admin-responsive-table w-full min-w-[1680px] text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                {[...(globalSuperView ? ["로펌"] : []), "접수일", "이름", "연락처", "리드정보(인스턴트양식)", "상담후방향", "담당자", "진행단계", "예약일시", "메모", ""].map((h) => (
                  <th key={h} className="px-4 py-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((lead) => <DesktopLeadRow key={lead.id} lead={lead} profile={profile} currentStaff={currentStaff} writingOnly={writer} globalSuperView={globalSuperView} todayIso={todayIso} can={can} workStaffNames={workStaffNames} updateLead={updateLead} callState={callStates[lead.id]?.scope === callScope ? callStates[lead.id] : undefined} onRecordCall={recordCall} onOpenConsultation={openConsultation} onOpenMemo={setConsultTarget} onConvert={tryConvert} onDelete={setDeleteTarget} onSms={openSms} onWork={setWorkTarget}/>)}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={globalSuperView ? 11 : 10} className="px-4 py-10 text-center text-slate-400">
                    조건에 맞는 DB가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination page={page} total={rows.length} onChange={setPage} pageSize={10} />
      </Card>

      {justConverted && (
        <Card className="mt-4 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          계약관리로 전환되었습니다.{" "}
          <Link href="/cases" className="font-semibold underline">
            계약관리에서 확인하기
          </Link>
        </Card>
      )}

      {blockedNotice && (
        <Card className="mt-4 border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-700">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 font-semibold">
                <ShieldAlert size={15} />
                상담일지 필수 항목이 비어있습니다. 현재는 임시로 고객 전환이 허용됩니다.
              </div>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs font-normal">
                {blockedNotice.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              <div className="mt-1.5 text-xs font-normal">가능하면 아래 상담일지 팝업에서 하늘색 필수 항목을 보완해 주세요.</div>
            </div>
            <button type="button" onClick={() => setBlockedNotice(null)} className="shrink-0 text-sky-400 hover:text-sky-700">
              ✕
            </button>
          </div>
        </Card>
      )}

      {workTarget && <LeadWorkDialog key={workTarget.id} leadId={workTarget.id} onClose={() => setWorkTarget(null)}/>}
      <LeadSmsDialog lead={can("sms.send") && smsTarget && !isSharedLeadReadOnly(profile, smsTarget, can, currentStaff) ? smsTarget : null} onClose={closeSms}/>
      <NewLeadModal open={newLeadOpen} onClose={() => setNewLeadOpen(false)} />

      {consultTarget && currentConsultLead && (
        <LeadConsultationModal
          key={consultTarget.id}
          open={!!consultTarget}
          lead={currentConsultLead}
          onClose={() => setConsultTarget(null)}
        />
      )}

      <ConfirmDelete
        open={!!deleteTarget}
        name={deleteTarget?.name ?? ""}
        label="DB 고객정보"
        description={
          deleteTarget?.convertedClientId
            ? "DB관리의 리드 정보만 삭제됩니다. 이미 계약관리로 전환된 고객·계약 데이터는 유지되며, 삭제한 DB 정보는 복구할 수 없습니다."
            : "상담일지·메모·예약정보를 포함한 해당 DB 고객정보가 영구 삭제되며 복구할 수 없습니다."
        }
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!deleteTarget) return;
          deleteLead(deleteTarget.id);
          if (consultTarget?.id === deleteTarget.id) setConsultTarget(null);
          setBlockedNotice(null);
          setJustConverted((id) => (id === deleteTarget.id ? null : id));
        }}
      />
      <BottomHorizontalScrollbar
        targetRef={customerTableScrollRef}
        targetId="db-customer-table-scroll"
        label="고객리스트 좌우 이동"
        hideWhen={Boolean(newLeadOpen || consultTarget || deleteTarget || smsTarget || workTarget)}
      />
    </>
  );
}
