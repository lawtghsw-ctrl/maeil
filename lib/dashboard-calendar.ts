import type { AppUserProfile } from "./store";
import type { CaseRecord, Client, Installment, ScheduleItem, TenantStamped } from "./types";

/** Dashboard calendars always follow the signed-in person's assignments. */
export function ownDashboardCalendarData(
  profile: Pick<AppUserProfile, "id" | "isActive" | "lawFirmId" | "staffName" | "displayName"> | null,
  data: { cases: CaseRecord[]; clients: Client[]; installments: Installment[]; scheduleItems: ScheduleItem[] },
) {
  const staff = profile?.staffName?.trim() || profile?.displayName?.trim();
  const firmId = profile?.lawFirmId;
  const sameFirm = (row: TenantStamped) => !!firmId && row._lawFirmId === firmId;
  const clients = data.clients.filter(sameFirm);
  const clientById = new Map(clients.map(client => [client.id, client]));
  const enabled = !!profile?.id && profile.isActive && !!staff && staff !== "전체" && !!firmId;
  const cases = enabled ? data.cases.filter(record => sameFirm(record)
    && record.assignedStaff?.trim() === staff && clientById.has(record.clientId)) : [];
  const caseById = new Map(cases.map(record => [record.id, record]));
  const installments = data.installments.filter(payment => sameFirm(payment) && caseById.has(payment.caseId));
  const scheduleItems = enabled ? data.scheduleItems.filter(schedule => {
    if (!sameFirm(schedule)) return false;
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
