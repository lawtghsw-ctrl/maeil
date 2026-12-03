"use client";
import { DateInput } from "@/components/ui/DateInput";

import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import { CASE_TYPE_OPTIONS, type CaseRecord, type CaseStatus, type CaseType, type PaymentMethod, type StaffName } from "@/lib/types";
import { StatusBadge } from "@/components/ui/Badge";
import { Button, Card, Input, Modal, PageHeader, Pagination, SearchBox, Select, pageRows } from "@/components/ui/Primitives";
import { fmtDate, fmtWon } from "@/lib/format";
import { Plus, Trash2 } from "lucide-react";
import { CaseDetailPopup } from "@/components/cases/CaseDetailPopup";
import { CaseConsultationModal } from "@/components/cases/CaseConsultationModal";
import ContractLedgerDownload from "@/components/cases/ContractLedgerDownload";
import { caseConsultationLead } from "@/lib/case-consultation";
import { countByKey, firstByKey } from "@/lib/list-indexes";
import { canReadLeadForProfile } from "@/lib/writing-staff";

const TYPE_FILTERS: Array<CaseType | "전체"> = ["전체", ...CASE_TYPE_OPTIONS];
const STATUS_FILTERS: Array<CaseStatus | "전체"> = ["전체", "진행중", "보류", "종결", "취하"];

function caseListStatus(record: CaseRecord, canViewFinance: boolean): CaseStatus | "납부완료" {
  return canViewFinance && record.status === "진행중"
    && Number.isFinite(record.contractAmount) && record.contractAmount > 0
    && Number.isFinite(record.paidAmount) && record.paidAmount >= record.contractAmount
    ? "납부완료" : record.status;
}

const PAYMENT_METHODS: PaymentMethod[] = ["일시완납", "단순분납", "로피분납", "신카할부완납", "캐피탈분납"];

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function ContractCreateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { clients, cases, addCase, workStaffNames, currentStaff, can } = useStore();
  const [clientId, setClientId] = useState("");
  const [caseType, setCaseType] = useState<CaseType>("개인회생");
  const [court, setCourt] = useState("");
  const [assignedStaff, setAssignedStaff] = useState<StaffName>((currentStaff && workStaffNames.includes(currentStaff) ? currentStaff : workStaffNames[0]) || "");
  const [contractAmount, setContractAmount] = useState("");
  const [contractDate, setContractDate] = useState(todayIso());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("단순분납");
  const clientsById = useMemo(() => firstByKey(clients, (client) => client.id), [clients]);
  const caseCountsByClient = useMemo(() => countByKey(cases, (record) => record.clientId), [cases]);

  function chooseClient(id: string) {
    setClientId(id);
    const client = clientsById.get(id);
    if (client?.assignedStaff) setAssignedStaff(client.assignedStaff);
    if (client?.applicationType) setCaseType(client.applicationType);
  }

  function save() {
    if (!clientId) return;
    const amount = Number(contractAmount.replace(/[^0-9]/g, "")) || 0;
    const id = addCase({
      caseNumber: `미접수-${Date.now().toString().slice(-6)}`,
      clientId,
      caseType,
      court: court.trim() || "미지정",
      stage: "상담접수",
      stageUpdatedAt: todayIso(),
      status: "진행중",
      assignedStaff,
      totalDebt: 0,
      contractAmount: amount,
      contractDate,
      paidAmount: 0,
      paymentMethod,
      fromLeadId: clientsById.get(clientId)?.fromLeadId,
    });
    onClose();
    router.push(`/cases/${id}`);
  }

  return (
    <Modal open={open} title="계약 등록" onClose={onClose} size="md">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">
          고객 *
          <Select className="mt-1 w-full" value={clientId} onChange={(e) => chooseClient(e.target.value)}>
            <option value="">고객 선택</option>
            {clients.map((client) => {
              const count = caseCountsByClient.get(client.id) ?? 0;
              return <option key={client.id} value={client.id}>{client.name} · {client.phone}{count ? ` · 기존계약 ${count}건` : ""}</option>;
            })}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          사건유형
          <Select className="mt-1 w-full" value={caseType} onChange={(e) => setCaseType(e.target.value as CaseType)}>
            {CASE_TYPE_OPTIONS.map((type) => <option key={type} value={type}>{type}</option>)}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          담당자
          <Select className="mt-1 w-full" value={assignedStaff} disabled={!can("cases.change_assignee") && !!currentStaff} onChange={(e) => setAssignedStaff(e.target.value as StaffName)}>
            {workStaffNames.map((staff) => <option key={staff} value={staff}>{staff}</option>)}
          </Select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          관할법원
          <Input className="mt-1" value={court} onChange={(e) => setCourt(e.target.value)} placeholder="예: 수원회생법원" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          계약일
          <DateInput className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-base sm:h-10 sm:text-sm" aria-label="계약일" value={contractDate} onValueChange={setContractDate} />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          총 수임료(원)
          <Input className="mt-1" value={contractAmount} onChange={(e) => setContractAmount(e.target.value.replace(/[^0-9]/g, ""))} placeholder="예: 3300000" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          결제수단
          <Select className="mt-1 w-full" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
          </Select>
        </label>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>취소</Button>
        <Button onClick={save} disabled={!clientId}>계약 등록</Button>
      </div>
    </Modal>
  );
}

export default function CasesPage() {
  const { cases, clients, leads, installments, workStaffNames, can, currentStaff, profile, superAdminFirmScope, deleteCase } = useStore();
  const globalSuperView = profile?.platformRole === "super_admin" && !superAdminFirmScope;
  const firmId = profile?.platformRole === "super_admin" ? superAdminFirmScope?.id : profile?.lawFirmId;
  const canViewAllCases = can("cases.view_all");
  const [createOpen, setCreateOpen] = useState(false);
  const [detailCaseId, setDetailCaseId] = useState<string | null>(null);
  const [consultationCaseId, setConsultationCaseId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [staffFilter, setStaffFilter] = useState<StaffName | null>(null);
  const [typeFilter, setTypeFilter] = useState<CaseType | "전체">("전체");
  const [statusFilter, setStatusFilter] = useState<CaseStatus | "전체">("진행중");
  const [page, setPage] = useState(1);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const clientsById = useMemo(() => firstByKey(clients, (client) => client.id), [clients]);
  const installmentCountsByCase = useMemo(() => countByKey(installments, (item) => item.caseId), [installments]);
  const scopedCases = useMemo(
    () => canViewAllCases ? cases : cases.filter((record) => !!currentStaff && record.assignedStaff === currentStaff),
    [canViewAllCases, cases, currentStaff]
  );
  const staffOptions = useMemo(() => Array.from(new Set([
    ...(canViewAllCases ? workStaffNames : currentStaff ? [currentStaff] : []),
    ...scopedCases.map((record) => record.assignedStaff),
  ].filter(Boolean))), [canViewAllCases, workStaffNames, currentStaff, scopedCases]);
  const consultationLeads = useMemo(() => {
    const linked = new Map<string, string>();
    if (!can("db.view_consultation") || !can("cases.view")) return linked;
    for (const record of cases) {
      if (!can("cases.view_all") && record.assignedStaff !== currentStaff) continue;
      const lead = caseConsultationLead(record, clientsById.get(record.clientId), leads, firmId);
      if (lead && canReadLeadForProfile(profile, lead, can, currentStaff)) linked.set(record.id, lead.id);
    }
    return linked;
  }, [cases, clientsById, leads, firmId, profile, can, currentStaff]);
  useEffect(() => { setConsultationCaseId(null); }, [profile?.id, firmId]);
  useEffect(() => {
    setStaffFilter(null);
    setPage(1);
  }, [profile?.id, firmId, currentStaff, canViewAllCases]);
  useEffect(() => {
    if (consultationCaseId && !consultationLeads.has(consultationCaseId)) setConsultationCaseId(null);
  }, [consultationCaseId, consultationLeads]);

  async function handleDelete(caseId: string, clientName: string, caseNumber: string) {
    if (!can("cases.delete") || deletingId) return;
    const ok = window.confirm(
      `${clientName}님의 계약(${caseNumber})을 삭제하시겠습니까?\n\n연결된 분납 일정과 계약 일정도 함께 삭제됩니다.\n고객정보와 원본 DB는 삭제되지 않습니다.`
    );
    if (!ok) return;
    setDeletingId(caseId);
    try {
      await deleteCase(caseId);
    } finally {
      setDeletingId(null);
    }
  }

  const rows = useMemo(() => {
    return scopedCases
      .map((c) => ({ c, client: clientsById.get(c.clientId) }))
      .filter(({ c, client }) => {
        if (canViewAllCases && staffFilter !== null && c.assignedStaff !== staffFilter) return false;
        if (typeFilter !== "전체" && c.caseType !== typeFilter) return false;
        if (statusFilter !== "전체" && c.status !== statusFilter) return false;
        if (query.trim()) {
          const q = query.trim();
          const hit = client?.name.includes(q) || c.caseNumber.includes(q) || client?.phone.includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => (a.c.contractDate < b.c.contractDate ? 1 : -1));
  }, [scopedCases, clientsById, canViewAllCases, staffFilter, query, typeFilter, statusFilter]);

  const visibleRows = useMemo(() => pageRows(rows, page, 10), [rows, page]);

  return (
    <>
      <PageHeader
        title="계약관리"
        description={`고객·계약 통합관리 · 현재 조회범위 ${rows.length}건 표시`}
        action={<div className="flex flex-wrap items-center gap-2">
          <ContractLedgerDownload />
          {can("cases.create") && <Button onClick={() => setCreateOpen(true)}><Plus size={15} /> 계약 등록</Button>}
        </div>}
      />

      <Card className="mb-4 space-y-3 p-3">
        <SearchBox
          value={query}
          onChange={(v) => {
            setQuery(v);
            setPage(1);
          }}
          onReset={() => {
            setQuery("");
            setPage(1);
          }}
          placeholder="의뢰인명 · 사건번호 · 연락처 검색"
        />
        <div role="group" aria-label="담당자별 계약 조회" className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold text-slate-500">담당자</span>
          {canViewAllCases && <button
            type="button"
            aria-pressed={staffFilter === null}
            onClick={() => {
              setStaffFilter(null);
              setPage(1);
            }}
            className={`h-8 rounded-md border px-3 text-xs font-semibold transition ${staffFilter === null ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}
          >
            전체
          </button>}
          {staffOptions.map((staff) => (
            <button
              key={staff}
              type="button"
              aria-pressed={!canViewAllCases || staffFilter === staff}
              onClick={() => {
                if (!canViewAllCases) return;
                setStaffFilter(staffFilter === staff ? null : staff);
                setPage(1);
              }}
              className={`h-8 rounded-md border px-3 text-xs font-semibold transition ${!canViewAllCases || staffFilter === staff ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}
            >
              {staff}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {TYPE_FILTERS.map((t) => (
            <button
              key={t}
              onClick={() => {
                setTypeFilter(t);
                setPage(1);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${typeFilter === t ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}
            >
              {t}
            </button>
          ))}
          <span className="mx-1 w-px bg-slate-200" />
          {STATUS_FILTERS.map((s) => (
            <button
              key={s}
              onClick={() => {
                setStatusFilter(s);
                setPage(1);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${statusFilter === s ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"}`}
            >
              {s}
            </button>
          ))}
        </div>
      </Card>

      <Card className="overflow-hidden">
        {/* 모바일: 카드 리스트 */}
        <div className="divide-y divide-slate-100 md:hidden">
          {rows.length === 0 && <div className="px-4 py-10 text-center text-sm text-slate-400">조건에 맞는 사건이 없습니다.</div>}
          {visibleRows.map(({ c, client }) => {
            const receivable = Math.max(0, c.contractAmount - c.paidAmount);
            return (
              <div key={c.id} className="p-4 hover:bg-slate-50">
                <div role="button" tabIndex={0} onClick={() => setDetailCaseId(c.id)} onKeyDown={e => {if(e.key === "Enter" || e.key === " "){e.preventDefault();setDetailCaseId(c.id)}}} className="block cursor-pointer space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-base font-bold text-slate-900">{client?.name ?? "-"}</span>
                        <span className="text-xs font-semibold text-slate-500">{c.caseType}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">{globalSuperView ? `${c._lawFirmName ?? "-"} · ` : ""}{c.caseNumber} · 담당 {c.assignedStaff}</div>
                    </div>
                    <StatusBadge status={caseListStatus(c, can("cases.view_finance"))} />
                  </div>
                  <div className="text-xs text-slate-400">{fmtDate(c.contractDate)} 계약</div>
                  {can("cases.view_finance") && <div className="grid grid-cols-2 gap-1 text-sm">
                    <span className="text-slate-500">총 수임료 {fmtWon(c.contractAmount)}</span>
                    <span className="text-slate-500">납부금액 {fmtWon(c.paidAmount)}</span>
                    <span className="text-slate-500">납부회차 {(c.installmentCount ?? installmentCountsByCase.get(c.id)) || 0}회</span>
                    {receivable > 0 ? <span className="font-semibold text-red-600">미수 {fmtWon(receivable)}</span> : <span className="text-slate-300">미수금 없음</span>}
                  </div>}
                </div>
                {can("db.view_consultation") && <button type="button" aria-label={`${client?.name ?? "고객"} 상담일지`} disabled={!consultationLeads.has(c.id)} title={consultationLeads.has(c.id) ? "연결된 DB 상담일지 열기" : "연결된 DB가 없거나 조회할 수 없습니다."} onClick={() => { if (consultationLeads.has(c.id)) setConsultationCaseId(c.id); }} className="mr-2 mt-3 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40">상담일지</button>}
                {can("cases.delete") && !globalSuperView && (
                  <button type="button" disabled={deletingId === c.id} onClick={() => void handleDelete(c.id, client?.name ?? "고객", c.caseNumber)} className="mt-3 inline-flex items-center gap-1 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50">
                    <Trash2 size={13} /> {deletingId === c.id ? "삭제 중..." : "삭제"}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* 데스크톱: 테이블 */}
        <div className="hidden overflow-x-auto md:block">
          <table className="admin-responsive-table w-full min-w-[960px] text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                {[...(globalSuperView ? ["로펌"] : []), "의뢰인", "사건번호", "유형", "담당자", "계약일", "총 수임료", "납부금액", "납부회차", "미수금", "상태", ""].map((h) => (
                  <th key={h} className="px-4 py-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ c, client }) => {
                const receivable = Math.max(0, c.contractAmount - c.paidAmount);
                return (
                  <tr key={c.id} className="border-t border-slate-100 hover:bg-slate-50">
                    {globalSuperView && <td className="whitespace-nowrap px-4 py-3"><span className="rounded-md bg-violet-50 px-2 py-1 text-[11px] font-bold text-violet-700">{c._lawFirmName ?? "-"}</span></td>}
                    <td className="px-4 py-3 font-semibold text-slate-900">{client?.name ?? "-"}</td>
                    <td className="px-4 py-3 text-slate-500">{c.caseNumber}</td>
                    <td className="px-4 py-3 text-slate-700">{c.caseType}</td>
                    <td className="px-4 py-3 text-slate-500">{c.assignedStaff}</td>
                    <td className="px-4 py-3 text-slate-500">{fmtDate(c.contractDate)}</td>
                    <td className="px-4 py-3 text-slate-900">{can("cases.view_finance") ? fmtWon(c.contractAmount) : "권한없음"}</td>
                    <td className="px-4 py-3 text-slate-700">{can("cases.view_finance") ? fmtWon(c.paidAmount) : "-"}</td>
                    <td className="px-4 py-3 text-slate-500">
                      {can("cases.view_finance") ? `${c.installmentCount ?? installmentCountsByCase.get(c.id) ?? 0}회` : "-"}
                    </td>
                    <td className="px-4 py-3">
                      {can("cases.view_finance") ? (receivable > 0 ? <span className="font-semibold text-red-600">{fmtWon(receivable)}</span> : <span className="text-slate-300">-</span>) : <span className="text-slate-300">-</span>}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={caseListStatus(c, can("cases.view_finance"))} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button type="button" onClick={() => setDetailCaseId(c.id)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                          상세
                        </button>
                        {can("db.view_consultation") && <button type="button" aria-label={`${client?.name ?? "고객"} 상담일지`} disabled={!consultationLeads.has(c.id)} title={consultationLeads.has(c.id) ? "연결된 DB 상담일지 열기" : "연결된 DB가 없거나 조회할 수 없습니다."} onClick={() => { if (consultationLeads.has(c.id)) setConsultationCaseId(c.id); }} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40">상담일지</button>}
                        {can("cases.delete") && !globalSuperView && (
                          <button type="button" disabled={deletingId === c.id} onClick={() => void handleDelete(c.id, client?.name ?? "고객", c.caseNumber)} className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50">
                            <Trash2 size={13} /> {deletingId === c.id ? "삭제 중..." : "삭제"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={globalSuperView ? 12 : 11} className="px-4 py-10 text-center text-slate-400">
                    조건에 맞는 사건이 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination page={page} total={rows.length} onChange={setPage} pageSize={10} />
      </Card>
      <ContractCreateModal open={createOpen} onClose={() => setCreateOpen(false)} />
      <CaseDetailPopup key={detailCaseId ?? "empty"} caseId={detailCaseId} onClose={() => setDetailCaseId(null)} />
      {consultationCaseId && <CaseConsultationModal key={`${profile?.id}:${firmId}:${consultationCaseId}`} caseId={consultationCaseId} onClose={() => setConsultationCaseId(null)} />}
    </>
  );
}
