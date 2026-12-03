import type { AppUserProfile, SuperAdminFirmScope } from "./store";
import type { CaseRecord, Client, Installment, ScheduleItem, TenantStamped } from "./types";

/** Managers see their firm scope; staff calendars follow personal assignments. */
export function dashboardCalendarData(
  profile: Pick<AppUserProfile, "id" | "isActive" | "lawFirmId" | "staffName" | "displayName" | "role" | "platformRole"> | null,
  data: { cases: CaseRecord[]; clients: Client[]; installments: Installment[]; scheduleItems: ScheduleItem[] },
  superAdminFirmScope?: Pick<SuperAdminFirmScope, "id"> | null,
) {
  const staff = profile?.staffName?.trim() || profile?.displayName?.trim();
  const superAdmin = profile?.platformRole === "super_admin";
  const manager = superAdmin || profile?.platformRole === "firm_admin" || profile?.role === "admin";
  const firmId = superAdmin ? superAdminFirmScope?.id : profile?.lawFirmId;
  const enabled = !!profile?.id && profile.isActive && (superAdmin || !!firmId)
    && (manager || (!!staff && staff !== "전체"));
  const sameFirm = (row: TenantStamped) => enabled && !!row._lawFirmId
    && (firmId ? row._lawFirmId === firmId : superAdmin);
  const clients = data.clients.filter(sameFirm);
  const clientById = new Map(clients.map(client => [client.id, client]));
  const cases = enabled ? data.cases.filter(record => sameFirm(record)
    && (manager || record.assignedStaff?.trim() === staff)
    && clientById.get(record.clientId)?._lawFirmId === record._lawFirmId) : [];
  const caseById = new Map(cases.map(record => [record.id, record]));
  const installments = data.installments.filter(payment => sameFirm(payment)
    && caseById.get(payment.caseId)?._lawFirmId === payment._lawFirmId);
  const scheduleItems = enabled ? data.scheduleItems.filter(schedule => {
    if (!sameFirm(schedule)) return false;
    // Managers also retain firm-owned notices with no customer/case link.
    if (manager) return true;
    if (schedule.caseId) {
      const record = caseById.get(schedule.caseId);
      return !!record && (!schedule.clientId || schedule.clientId === record.clientId);
    }
    // Legacy client-only appointments must have a verified owner. Unlinked
    // entries have no owner field, so they cannot be treated as personal events.
    const client = schedule.clientId ? clientById.get(schedule.clientId) : undefined;
    return !!client && client.assignedStaff?.trim() === staff;
  }) : [];
  return { cases, clients, installments, scheduleItems };
}
