import { NextRequest, NextResponse } from "next/server";
import { calendarDateParts } from "@/lib/calendar-date";
import type { ContractLedgerSource } from "@/lib/contract-ledger";
import { readFirmRows } from "@/lib/firm-reporting-server";
import { kstPerformanceDate, resolvePerformanceFirmId } from "@/lib/performance/firm";
import type { PermissionMap } from "@/lib/permissions";
import { platformError, requirePlatformUser } from "@/lib/platform/server";
import type { CaseRecord, Client, DbLead, Installment } from "@/lib/types";
import { isWritingStaff, writingPermission, writingWorkspaceData } from "@/lib/writing-staff";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

const headers = { "Cache-Control": "private, no-store" };

function entities<T>(rows: Record<string, any>[], firmId: string, firmName: string): T[] {
  return rows.map(row => {
    if (row.law_firm_id !== firmId || typeof row.id !== "string" || !row.id
      || !row.data || typeof row.data !== "object" || Array.isArray(row.data)) {
      throw new Error("원장 원본 자료를 확인할 수 없습니다.");
    }
    return { ...row.data, id: row.id, _lawFirmId: firmId, _lawFirmName: firmName } as T;
  });
}

export async function POST(request: NextRequest) {
  try {
    const { admin, profile } = await requirePlatformUser(request, ["super_admin", "firm_admin", "staff"]);
    const body = await request.json();
    const start = body.start, end = body.end;
    if (typeof start !== "string" || typeof end !== "string"
      || !calendarDateParts(start) || !calendarDateParts(end) || start > end) {
      throw new Error("입금내역 시작일과 종료일을 올바르게 선택해주세요.");
    }
    const manager = profile.platform_role === "super_admin" || profile.platform_role === "firm_admin" || profile.role === "admin";
    const { data: account, error: accountError } = await admin.from("profiles").select("permissions").eq("id", profile.id).single();
    if (accountError || !account) throw new Error("FORBIDDEN");
    const permissions = (account.permissions ?? {}) as PermissionMap;
    const writer = isWritingStaff({ ...profile, permissions });
    const canViewAllCases = manager || (writer ? writingPermission("cases.view_all") : permissions["cases.view_all"] === true);
    if (!manager && !(writer ? writingPermission("cases.view") && writingPermission("cases.view_finance")
      : permissions["cases.view"] === true && permissions["cases.view_finance"] === true)) throw new Error("FORBIDDEN");

    const requestedFirm = typeof body.firmId === "string" ? body.firmId : undefined;
    const ownStaff = String(profile.staff_name || profile.display_name || "").trim();
    const firmId = manager ? resolvePerformanceFirmId(profile, requestedFirm) : profile.law_firm_id;
    if (!firmId) throw new Error("NO_FIRM");
    if (!manager && ((requestedFirm && requestedFirm !== firmId) || (!canViewAllCases && !ownStaff))) throw new Error("FORBIDDEN");
    const { data: firm, error: firmError } = await admin.from("law_firms").select("id,name,status").eq("id", firmId).maybeSingle();
    if (firmError || !firm || firm.id !== firmId) throw new Error("NO_FIRM");
    if (profile.platform_role !== "super_admin" && firm.status !== "active") throw new Error("FIRM_SUSPENDED");

    const [caseRows, clientRows, installmentRows, staffRows, leadRows] = await Promise.all([
      readFirmRows(admin, "app_cases", firmId, "id,data,law_firm_id"),
      readFirmRows(admin, "app_clients", firmId, "id,data,law_firm_id"),
      readFirmRows(admin, "app_installments", firmId, "id,data,law_firm_id"),
      canViewAllCases ? readFirmRows(admin, "profiles", firmId, "id,law_firm_id,staff_name,display_name,role,platform_role,is_work_staff") : Promise.resolve([]),
      writer ? readFirmRows(admin, "app_leads", firmId, "id,data,law_firm_id") : Promise.resolve([]),
    ]);
    const allCases = entities<CaseRecord>(caseRows, firmId, firm.name);
    const allClients = entities<Client>(clientRows, firmId, firm.name);
    const allInstallments = entities<Installment>(installmentRows, firmId, firm.name);
    const available = writer ? writingWorkspaceData({
      cases: allCases, clients: allClients, installments: allInstallments,
      leads: entities<DbLead>(leadRows, firmId, firm.name), scheduleItems: [],
    }, firmId) : { cases: allCases, clients: allClients, installments: allInstallments };
    // The workbook selects the receipt-date cohort. Old contracts must remain
    // available when they receive money during the requested period.
    const cases = available.cases.filter(record => canViewAllCases || record.assignedStaff === ownStaff);
    const caseIds = new Set(cases.map(record => record.id));
    const clientIds = new Set(cases.map(record => record.clientId));
    const clients = available.clients.filter(client => clientIds.has(client.id));
    const installments = available.installments.filter(payment => {
      const date = kstPerformanceDate(payment.paidDate);
      return caseIds.has(payment.caseId) && payment.status === "완료" && (!date || date <= end);
    });
    const staffNames = canViewAllCases ? Array.from(new Set([
      ...staffRows.filter(row => row.platform_role !== "super_admin" && (row.role === "staff" || row.is_work_staff === true))
        .map(row => String(row.staff_name || row.display_name || "").trim()),
      ...available.cases.map(record => String(record.assignedStaff || "").trim()),
    ].filter(Boolean))) : [ownStaff];
    const source: ContractLedgerSource = { firmId, firmName: firm.name, start, end, manager: canViewAllCases, staffNames, cases, clients, installments };
    return NextResponse.json(source, { headers });
  } catch (error) {
    const failure = platformError(error);
    return NextResponse.json({ error: failure.message }, { status: failure.status, headers });
  }
}
