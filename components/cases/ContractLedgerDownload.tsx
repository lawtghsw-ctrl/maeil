"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { DateInput } from "@/components/ui/DateInput";
import { Button, Modal } from "@/components/ui/Primitives";
import { calendarDateParts } from "@/lib/calendar-date";
import type { ContractLedgerSource } from "@/lib/contract-ledger";
import { authJson } from "@/lib/platform/client";
import { useStoreSession } from "@/lib/store";
import { isWritingStaff } from "@/lib/writing-staff";

function currentPeriod() {
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { start: `${today.slice(0, 7)}-01`, end: today };
}

export default function ContractLedgerDownload() {
  const { profile, currentStaff, can, superAdminFirmScope } = useStoreSession();
  const firmId = profile?.platformRole === "super_admin" ? superAdminFirmScope?.id : profile?.lawFirmId;
  const manager = profile?.platformRole === "super_admin" || profile?.platformRole === "firm_admin" || profile?.role === "admin";
  const canViewAllCases = manager || can("cases.view_all");
  const writer = isWritingStaff(profile);
  const allowed = !!profile?.isActive && !!firmId && can("cases.view") && can("cases.view_finance");
  const scope = JSON.stringify([profile?.id, profile?.lawFirmId, firmId, profile?.role, profile?.platformRole, currentStaff, writer, canViewAllCases, allowed]);
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState(currentPeriod);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const context = useRef({ scope, allowed });
  context.current = { scope, allowed };

  useEffect(() => {
    setOpen(false);
    setBusy(false);
    setError("");
    setPeriod(currentPeriod());
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [scope]);

  async function download() {
    if (!allowed || !firmId || pending.current) return;
    if (!calendarDateParts(period.start) || !calendarDateParts(period.end) || period.start > period.end) {
      setError("입금내역 시작일과 종료일을 올바르게 선택해주세요.");
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError("");
    const stillAllowed = () => pending.current === request && context.current.scope === scope && context.current.allowed;
    try {
      const source = await authJson<ContractLedgerSource>("/api/cases/ledger", {
        method: "POST", body: JSON.stringify({ ...period, firmId }), signal: request.signal,
      });
      if (!stillAllowed()) return;
      if (source.firmId !== firmId || source.start !== period.start || source.end !== period.end || source.manager !== canViewAllCases) {
        throw new Error("원장 조회 범위가 변경되었습니다. 다시 다운로드해주세요.");
      }
      const { downloadContractLedger } = await import("@/lib/contract-ledger-excel");
      if (!stillAllowed()) return;
      await downloadContractLedger(source, stillAllowed);
      if (stillAllowed()) setOpen(false);
    } catch (failure) {
      if (stillAllowed()) setError(failure instanceof Error ? failure.message : "원장을 다운로드하지 못했습니다. 다시 시도해주세요.");
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  if (!allowed) return null;
  return <>
    <Button variant="secondary" onClick={() => { setError(""); setOpen(true); }}><Download size={15} /> 원장 다운</Button>
    <Modal open={open} title="입금내역 원장 다운로드" onClose={() => { if (!busy) setOpen(false); }} size="md">
      <div className="space-y-4">
        <p className="text-sm leading-6 text-slate-600">납부상태가 ‘완료’이고 실제 입금일이 선택 기간에 포함된 회차를 집계합니다. 미수금은 종료일까지의 완료 회차 누적 입금액을 기준으로 계산합니다.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">입금 시작일
            <DateInput aria-label="원장 입금 시작일" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" value={period.start} onValueChange={start => setPeriod(value => ({ ...value, start }))} disabled={busy} />
          </label>
          <label className="text-xs font-semibold text-slate-600">입금 종료일
            <DateInput aria-label="원장 입금 종료일" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" value={period.end} onValueChange={end => setPeriod(value => ({ ...value, end }))} disabled={busy} />
          </label>
        </div>
        <p className="text-xs text-slate-500">{canViewAllCases ? "전체와 직원별 원장을 각각의 시트로 다운로드합니다." : "본인 담당 계약의 입금내역만 다운로드합니다."}</p>
        <p className="text-xs leading-5 text-slate-500">금액은 계약관리의 실납부금액 표시 기준을 따릅니다. 미수 경과일은 마지막 납부일부터 종료일까지 계산하며, 입금일이 없는 기록은 기간 집계에서 제외됩니다.</p>
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>취소</Button>
          <Button disabled={busy} onClick={() => void download()}>{busy ? "원장 생성 중…" : "엑셀 다운로드"}</Button>
        </div>
      </div>
    </Modal>
  </>;
}
