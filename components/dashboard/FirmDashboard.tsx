"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, CheckCircle2, CircleDollarSign, FileSignature, PhoneCall, PhoneMissed, UserPlus } from "lucide-react";
import { useStore } from "@/lib/store";
import { firstByKey } from "@/lib/list-indexes";
import { canViewAllDashboardCalendars, dashboardCalendarData } from "@/lib/dashboard-calendar";
import { isReceiptStatus, installmentRemainingAmount } from "@/lib/installment-payment";
import { DB_LEAD_DEFAULT_STAGE_BY_STATUS, type DbLead } from "@/lib/types";
import { checkCallWarning, dailyContactThreshold, checkPeriodicContactWarning, kstDateStr } from "@/lib/consultation";
import { activeMemoEntries } from "@/lib/consultation-memos";
import {
  DEFAULT_MANAGEMENT_SETTINGS,
  acquisitionCostForRange,
  fixedCostForRange,
  inDateRange,
  isManagerProfile,
  laborCostForRange,
  paymentFeesForRange,
  useManagementSettings,
  type ManagementSettings,
} from "@/lib/management-analytics";
import { fmtWon } from "@/lib/format";
import { Card, PageHeader } from "@/components/ui/Primitives";
import { DateRangePicker } from "@/components/ui/DateRangePicker";
import { KpiCard } from "@/components/ui/KpiCard";
import { MonthCalendar, type CalendarItem } from "@/components/charts/MonthCalendar";

import { actualPayment, isValidRetainer, leadStageDays } from "@/lib/firm-reporting";
import { useFirmSupply } from "@/lib/use-firm-supply";
import { closedTotalsForRange } from "@/lib/management-core";
import { recordManagementExport } from "@/lib/management-export-client";
import { SupplyRetainerConversion } from "@/components/analytics/SupplyRetainerConversion";

function monthRange(){const d=new Date();const y=d.getFullYear(),m=d.getMonth()+1;return{start:`${y}-${String(m).padStart(2,"0")}-01`,end:`${y}-${String(m).padStart(2,"0")}-${String(new Date(y,m,0).getDate()).padStart(2,"0")}`}}
function stageOf(lead:DbLead){return lead.detailStage??DB_LEAD_DEFAULT_STAGE_BY_STATUS[lead.status]}
function terminalLead(lead:DbLead){return !!lead.convertedClientId||["거절","부적합","종결_중단"].includes(lead.status)}
function greetingCompletedToday(lead:DbLead,today:string){const received=new Date(lead.receivedAt);if(!Number.isFinite(received.getTime())||kstDateStr(received)!==today)return false;return activeMemoEntries(lead.consultation?.memoLog).some(e=>{const at=new Date(e.at);return Number.isFinite(at.getTime())&&kstDateStr(at)===today&&/(문자|인사)/.test(e.text)&&/(완료|발송|안내)/.test(e.text)})}
function leadNeedsContact(lead:DbLead,today:string){if(lead.convertedClientId)return false;const s=stageOf(lead);if(s==="장기부재")return checkPeriodicContactWarning(lead.consultation?.memoLog,today,3).active;if(s==="착수금 안내"||s==="미상담"||s==="부재")return checkCallWarning(lead.consultation?.memoLog,today,dailyContactThreshold(s)).active;return false}
function settingsForFirm(map:Record<string,ManagementSettings>,firmId?:string,fallback?:ManagementSettings){return firmId&&map[firmId]?map[firmId]:(fallback||DEFAULT_MANAGEMENT_SETTINGS)}

export default function FirmDashboard(){
  const {clients,cases,installments,scheduleItems,leads,isAdmin,currentStaff,can,profile,superAdminFirmScope,workStaffNames,firmDirectory,staffDirectory=[]}=useStore();
  const allCalendars=canViewAllDashboardCalendars(profile);
  const calendarAccountScope=JSON.stringify([profile?.id,profile?.lawFirmId,profile?.staffName,profile?.displayName,profile?.isActive,profile?.role,profile?.platformRole,superAdminFirmScope?.id,allCalendars]);
  const [calendarFilter,setCalendarFilter]=useState<{scope:string;staff:string}|null>(null);
  // Derive a safe default during the scope-changing render; the effect also
  // discards the old choice so switching back cannot restore a stale filter.
  useEffect(()=>setCalendarFilter(null),[calendarAccountScope]);
  const allCalendarData=useMemo(()=>dashboardCalendarData(profile,{cases,clients,installments,scheduleItems},superAdminFirmScope),[profile,cases,clients,installments,scheduleItems,superAdminFirmScope]);
  const calendarStaffNames=useMemo(()=>{
    if(!allCalendars)return [];
    const superAdmin=profile?.platformRole==="super_admin";
    const firmId=superAdmin?superAdminFirmScope?.id:profile?.lawFirmId;
    const directory=staffDirectory.filter(person=>person.isActive&&person.isWorkStaff&&!!person.lawFirmId&&(firmId?person.lawFirmId===firmId:superAdmin));
    return Array.from(new Set([...directory.map(person=>person.staffName||person.displayName),...allCalendarData.cases.map(record=>record.assignedStaff),...allCalendarData.clients.map(client=>client.assignedStaff)].map(name=>name?.trim()).filter((name):name is string=>!!name&&name!=="전체"))).sort((a,b)=>a.localeCompare(b,"ko"));
  },[allCalendars,profile?.platformRole,profile?.lawFirmId,superAdminFirmScope?.id,staffDirectory,allCalendarData]);
  const selectedCalendarStaff=allCalendars&&calendarFilter?.scope===calendarAccountScope&&calendarStaffNames.includes(calendarFilter.staff)?calendarFilter.staff:"";
  const calendarData=useMemo(()=>selectedCalendarStaff?dashboardCalendarData(profile,{cases,clients,installments,scheduleItems},superAdminFirmScope,selectedCalendarStaff):allCalendarData,[profile,cases,clients,installments,scheduleItems,superAdminFirmScope,selectedCalendarStaff,allCalendarData]);
  const caseById=useMemo(()=>firstByKey(calendarData.cases,c=>c.id),[calendarData.cases]);
  const clientById=useMemo(()=>firstByKey(calendarData.clients,client=>client.id),[calendarData.clients]);
  const calendarCaseByClient=useMemo(()=>firstByKey(calendarData.cases,c=>c.clientId),[calendarData.cases]);
  const calendarScope=JSON.stringify([calendarAccountScope,selectedCalendarStaff]);
  const manager=isManagerProfile(profile);const {globalSuperView,effectiveFirmId,activeSettings,settingsByFirm,loading:settingsLoading,error:settingsError}=useManagementSettings(profile,superAdminFirmScope,workStaffNames);
  const init=monthRange();const[start,setStart]=useState(init.start);const[end,setEnd]=useState(init.end);const[paymentMonth,setPaymentMonth]=useState(init.start.slice(0,7));const[hearingMonth,setHearingMonth]=useState(init.start.slice(0,7));const today=kstDateStr();
  const supply=useFirmSupply(effectiveFirmId,start,end,manager);
  const costKnown=!!supply.data&&supply.data.purchaseCost!==null&&!supply.error&&!settingsError;
  const closed=closedTotalsForRange(activeSettings,start,end);
  const topLeads=useMemo(()=>isAdmin||can("dashboard.company_metrics")?leads:leads.filter(l=>!!currentStaff&&l.assignedStaff===currentStaff),[isAdmin,can,leads,currentStaff]);
  const topCases=useMemo(()=>isAdmin||can("dashboard.company_metrics")?cases:cases.filter(c=>!!currentStaff&&c.assignedStaff===currentStaff),[isAdmin,can,cases,currentStaff]);
  const top=useMemo(()=>({newToday:topLeads.filter(l=>greetingCompletedToday(l,today)).length,contact:topLeads.filter(l=>leadNeedsContact(l,today)).length,recall:topLeads.filter(l=>stageOf(l)==="예약"&&!l.convertedClientId).length,consulting:topLeads.filter(l=>stageOf(l)==="상담"&&!l.convertedClientId).length,completed:topLeads.filter(l=>!!l.convertedClientId||["착수금 안내","설득필요"].includes(stageOf(l))).length}),[topLeads,today]);
  const periodCases=topCases.filter(c=>inDateRange(c.contractDate,start,end)&&isValidRetainer(c));const contractSales=closed?.contractSales??periodCases.filter(isValidRetainer).reduce((s,c)=>s+c.contractAmount,0);const topCaseIds=new Set(topCases.map(c=>c.id));const paid=closed?.cashSales??installments.filter(i=>topCaseIds.has(i.caseId)&&isReceiptStatus(i.status)&&inDateRange(i.paidDate,start,end)).reduce((s,i)=>s+actualPayment(i),0);const receivable=topCases.reduce((s,c)=>s+Math.max(0,c.contractAmount-c.paidAmount),0);

  function aggregateCost(kind:"acq"|"labor"|"fee"|"fixed"){
    if(!manager)return 0;if(!globalSuperView){if(kind==="acq")return acquisitionCostForRange(leads,activeSettings,start,end);if(kind==="labor")return laborCostForRange(cases,installments,activeSettings,start,end);if(kind==="fee")return paymentFeesForRange(cases,installments,activeSettings,start,end);return fixedCostForRange(activeSettings,start,end)}
    const fallbackIds=Array.from(new Set([...leads.map(x=>x._lawFirmId),...cases.map(x=>x._lawFirmId)].filter(Boolean) as string[]));
    const ids=firmDirectory.filter(f=>f.status==="active").map(f=>f.id).length?firmDirectory.filter(f=>f.status==="active").map(f=>f.id):fallbackIds;
    return ids.reduce((sum,id)=>{const s=settingsForFirm(settingsByFirm,id);const fl=leads.filter(x=>x._lawFirmId===id),fc=cases.filter(x=>x._lawFirmId===id),fi=installments.filter(x=>x._lawFirmId===id||fc.some(c=>c.id===x.caseId));if(kind==="acq")return sum+acquisitionCostForRange(fl,s,start,end);if(kind==="labor")return sum+laborCostForRange(fc,fi,s,start,end);if(kind==="fee")return sum+paymentFeesForRange(fc,fi,s,start,end);return sum+fixedCostForRange(s,start,end)},0)
  }
  const acq=closed?.purchaseCost??supply.data?.purchaseCost??0,labor=closed?.laborCost??aggregateCost("labor"),fees=closed?.paymentFees??aggregateCost("fee"),fixed=closed?.fixedCost??aggregateCost("fixed"),cashProfit=paid-acq-labor-fees-fixed,netPer=periodCases.length?(contractSales-acq-labor)/periodCases.length:0;
  const collectionRate=contractSales>0?(paid/contractSales)*100:0;
  const targetContracts=globalSuperView
    ? firmDirectory.filter(f=>f.status==="active").reduce((sum,f)=>sum+settingsForFirm(settingsByFirm,f.id).monthlyContractTarget,0)
    : activeSettings.monthlyContractTarget;
  const currentMonth=monthRange();
  const isCurrentMonthRange=start===currentMonth.start&&end===currentMonth.end;
  const currentDay=Math.max(1,Number(today.slice(8,10))||1);
  const daysInCurrentMonth=Math.max(1,Number(currentMonth.end.slice(8,10))||30);
  const expectedContractsByToday=targetContracts*(currentDay/daysInCurrentMonth);
  const projectedMonthContracts=Math.round((periodCases.length/currentDay)*daysInCurrentMonth);
  const remainingDays=Math.max(1,daysInCurrentMonth-currentDay+1);
  const requiredContractsPerDay=Math.max(0,(targetContracts-periodCases.length)/remainingDays);
  const targetProgress=targetContracts>0?(periodCases.length/targetContracts)*100:0;
  const activeLeads=leads.filter(l=>!terminalLead(l));
  const neglected=activeLeads.filter(l=>(leadStageDays(l)??-1)>=(globalSuperView?settingsForFirm(settingsByFirm,l._lawFirmId).neglectedDays:activeSettings.neglectedDays));
  const stageUnknown=activeLeads.filter(l=>leadStageDays(l)===undefined).length;
  const loadMap=new Map<string,{count:number,cap:number}>();
  activeLeads.forEach(l=>{const k=`${l._lawFirmId??"firm"}::${l.assignedStaff}`;const cap=globalSuperView?settingsForFirm(settingsByFirm,l._lawFirmId).activeDbCap:activeSettings.activeDbCap;const row=loadMap.get(k)??{count:0,cap};row.count+=1;row.cap=cap;loadMap.set(k,row)});
  const overCap=Array.from(loadMap.values()).filter(v=>v.count>v.cap).length;

  const todoLeads=isAdmin||can("dashboard.company_todo")?leads:leads.filter(l=>!!currentStaff&&l.assignedStaff===currentStaff);
  const todos=todoLeads.flatMap(lead=>{
    if(lead.convertedClientId)return [];
    const stage=stageOf(lead);
    let kind="";
    if(stage==="예약")kind="예약콜";
    else if(stage==="착수금 안내"&&leadNeedsContact(lead,today))kind="착수금 안내";
    else if(["미상담","부재"].includes(stage)&&leadNeedsContact(lead,today))kind="부재콜";
    else if(stage==="장기부재"&&leadNeedsContact(lead,today))kind="장기부재 점검";
    else if(stage==="상담")kind="상담 중";
    else if(lead.status==="고려중"||stage==="설득필요")kind="설득 필요";
    return kind?[{kind,lead}]:[];
  }).slice(0,20);
  const overdue=installments.filter(i=>i.status==="연체"||i.status==="실패");
  const paymentItems=useMemo<CalendarItem[]>(()=>calendarData.installments.filter(i=>i.dueDate.startsWith(paymentMonth)).map(i=>{const c=caseById.get(i.caseId);const client=c?clientById.get(c.clientId):undefined;return{id:i.id,date:i.dueDate,label:client?.name??"-",href:c&&can("cases.view")?`/cases/${encodeURIComponent(c.id)}`:undefined,sub:can("dashboard.finance")?`${i.seq===1?"계약금":`${i.seq-1}회차`} · ${i.status==="선납부"?`선납 ${fmtWon(actualPayment(i))} · 잔여 ${fmtWon(installmentRemainingAmount(i))}`:fmtWon(i.amount)}`:(i.seq===1?"계약금":`${i.seq-1}회차`),done:i.status==="완료"||(i.status==="선납부"&&actualPayment(i)>0&&installmentRemainingAmount(i)===0),status:i.status,amount:can("dashboard.finance")?(i.status==="선납부"?installmentRemainingAmount(i):i.amount):0}}),[calendarData.installments,paymentMonth,caseById,clientById,can]);
  const paymentSummary=useMemo(()=>{const rows=calendarData.installments.filter(i=>i.dueDate.startsWith(paymentMonth));const done=rows.filter(i=>isReceiptStatus(i.status)).reduce((s,i)=>s+actualPayment(i),0);const expected=rows.filter(i=>i.status!=="완료").reduce((s,i)=>s+(i.status==="선납부"?installmentRemainingAmount(i):i.amount),0);return{paid:done,expected,total:done+expected}},[calendarData.installments,paymentMonth]);
  const hearingItems=useMemo<CalendarItem[]>(()=>calendarData.scheduleItems.filter(s=>s.date.startsWith(hearingMonth)).map(s=>{const linked=s.caseId?caseById.get(s.caseId):s.clientId?calendarCaseByClient.get(s.clientId):undefined;const c=linked?._lawFirmId===s._lawFirmId&&(!s.clientId||linked?.clientId===s.clientId)?linked:undefined;const candidate=clientById.get(c?.clientId??s.clientId??"");const client=candidate?._lawFirmId===s._lawFirmId?candidate:undefined;return{id:s.id,date:s.date,label:client?.name??"-",href:c&&can("cases.view")?`/cases/${encodeURIComponent(c.id)}`:undefined,sub:`${s.type} · ${s.title}`,done:s.done,amount:0}}),[calendarData.scheduleItems,hearingMonth,caseById,clientById,calendarCaseByClient,can]);

  const topCards=[[UserPlus,"당일신규 DB",top.newToday,"문자인사 완료"],[PhoneMissed,"컨택 필요 DB",top.contact,"단계별 컨택 대상"],[CalendarClock,"재통화약속 DB",top.recall,"예약 일정"],[PhoneCall,"상담중 DB",top.consulting,"현재 상담 단계"],[CheckCircle2,"상담완료 DB",top.completed,"후속 단계 포함"],[FileSignature,"전체 수임 · 계약일",periodCases.length,can("dashboard.finance")?`${fmtWon(contractSales)} · 계약일 기준`:"계약일 기준"]] as const;

  return <>
    <PageHeader title="대시보드" description={manager?(globalSuperView?"전체 로펌 운영 현황과 관리자 핵심지표를 확인합니다.":"영업 현황과 함께 계약 1건당 순이익·회수매출·DB 방치 위험을 바로 확인합니다."):"허용된 담당범위의 영업 현황과 일정을 확인합니다."} action={<DateRangePicker start={start} end={end} onChange={(s,e)=>{setStart(s);setEnd(e)}}/>}/>
    {manager&&(settingsError||supply.error)&&<Card className="mb-4 border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">설정/공급 자료 확인 필요: {settingsError||supply.error} 비용과 이익을 0원으로 해석하지 마세요.</Card>}
    {closed&&<Card className="mb-4 bg-emerald-50 p-3 text-xs text-emerald-800">선택한 완전한 월의 총 수임·입금·비용은 마감 확정값입니다. 상세 원장은 현재 저장된 업무 자료입니다.</Card>}
    {manager&&!globalSuperView&&<div className="mb-4 space-y-2"><SupplyRetainerConversion start={start} end={end} data={supply.data} loading={supply.loading} error={supply.error} compact/><Link href="/analytics" className="inline-flex px-1 text-xs font-semibold text-indigo-700">직원별 공급 DB·수임 전환 비교 →</Link></div>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">{topCards.map(([Icon,label,value,sub])=><Card key={label} className="p-4"><div className="flex items-center justify-between"><span className="text-xs font-bold text-slate-500">{label}</span><Icon size={16} className="text-blue-500"/></div><div className="mt-3 text-2xl font-black">{value}건</div><div className="mt-1 text-[11px] text-slate-400">{sub}</div></Card>)}</div>

    {manager&&<>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-8"><KpiCard label="계약 1건당 순이익" value={costKnown?fmtWon(netPer):"비용 확인 필요"}/><KpiCard label="회수 매출" value={fmtWon(paid)}/><KpiCard label="전체 수임 / 월 목표" value={`${periodCases.length} / ${targetContracts || 0}건`}/><KpiCard label="회수율" value={`${collectionRate.toFixed(1)}%`}/><KpiCard label="DB 구매비" value={supply.data?.serviceMode==="crm_only"?"공급계약 없음":costKnown?fmtWon(acq):"계약 확인 필요"}/><KpiCard label="인건비" value={settingsError?"설정 확인 필요":fmtWon(labor)}/><KpiCard label="현재 미수금" value={fmtWon(receivable)}/><KpiCard label="현금 영업이익" value={costKnown?fmtWon(cashProfit):"비용 확인 필요"}/></div>
      {isCurrentMonthRange&&<Card className="mt-3 p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><div className="text-sm font-black">월 목표 페이스</div><div className="mt-1 text-xs text-slate-500">오늘까지 목표 {expectedContractsByToday.toFixed(1)}건 · 현재 {periodCases.length}건 · 월말 예상 {projectedMonthContracts}건</div></div><div className="text-right"><div className={`text-lg font-black ${periodCases.length<expectedContractsByToday?"text-amber-700":"text-emerald-700"}`}>{targetProgress.toFixed(1)}%</div><div className="text-[11px] text-slate-400">목표 달성률 · 남은 기간 하루 {requiredContractsPerDay.toFixed(1)}건 필요</div></div></div><div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-2 rounded-full ${periodCases.length<expectedContractsByToday?"bg-amber-500":"bg-emerald-500"}`} style={{width:`${Math.min(100,targetProgress)}%`}}/></div></Card>}
      <div className="mt-3 grid gap-3 xl:grid-cols-3"><Card className={`p-4 ${overCap?"border-red-200 bg-red-50":""}`}><div className="flex items-center gap-2 text-sm font-black"><AlertTriangle size={15}/>활성 DB 상한 초과 {overCap}명</div><div className="mt-1 text-xs text-slate-500">{globalSuperView?"각 로펌별 활성 DB 상한 기준":"1인 "+activeSettings.activeDbCap+"건 기준"} · 초과 인원 신규 배정 조정 권장</div></Card><Card className={`p-4 ${neglected.length?"border-amber-200 bg-amber-50":""}`}><div className="flex items-center gap-2 text-sm font-black"><AlertTriangle size={15}/>방치 DB {neglected.length}건</div><div className="mt-1 text-xs text-slate-500">{globalSuperView?"각 로펌별 방치 회수 기준 적용":activeSettings.neglectedDays+"일 이상 현재 단계 체류"} · 기록 없음 {stageUnknown}건 제외 · 재배정 검토</div></Card><Card className={`p-4 ${overdue.length?"border-red-200 bg-red-50":""}`}><div className="flex items-center gap-2 text-sm font-black"><CircleDollarSign size={15}/>연체·결제실패 {overdue.length}건</div><div className="mt-1 text-xs text-slate-500">미수 회수 우선 확인</div></Card></div>
    </>}

    <Card className="mt-4 overflow-hidden"><div className="flex items-center justify-between border-b px-5 py-4"><div className="text-sm font-black">오늘의 투두</div><Link href="/db" className="text-xs font-bold text-blue-700">DB관리 열기</Link></div><div className="overflow-x-auto"><table className="w-full min-w-[850px] text-sm"><thead className="bg-slate-50 text-xs text-slate-500"><tr>{["구분",...(globalSuperView?["로펌"]:[]),"고객명","연락처","담당자","예약/상태","메모"].map(h=><th key={h} className="px-4 py-3 text-left">{h}</th>)}</tr></thead><tbody>{todos.map(({kind,lead})=><tr key={`${kind}-${lead.id}`} className="border-t"><td className="px-4 py-3"><span className="rounded-md bg-blue-50 px-2 py-1 text-[11px] font-bold text-blue-700">{kind}</span></td>{globalSuperView&&<td className="px-4 py-3 text-xs text-violet-700">{lead._lawFirmName??"-"}</td>}<td className="px-4 py-3 font-bold">{lead.name}</td><td className="px-4 py-3">{lead.phone}</td><td className="px-4 py-3">{lead.assignedStaff}</td><td className="px-4 py-3">{lead.reservationAt?.replace("T"," ")??stageOf(lead)}</td><td className="max-w-[320px] truncate px-4 py-3 text-slate-500">{lead.memo||"-"}</td></tr>)}{!todos.length&&<tr><td colSpan={globalSuperView?7:6} className="px-4 py-10 text-center text-slate-400">현재 투두가 없습니다.</td></tr>}</tbody></table></div></Card>

    {(can("dashboard.installment_calendar")||can("dashboard.schedule_calendar"))&&<div className="mt-4">{allCalendars&&<div className="mb-3 flex flex-wrap items-center gap-2"><label htmlFor="dashboard-calendar-staff" className="text-sm font-bold text-slate-600">달력 담당자</label><select id="dashboard-calendar-staff" aria-label="달력 담당자" value={selectedCalendarStaff} onChange={e=>setCalendarFilter({scope:calendarAccountScope,staff:e.target.value})} className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="">전체 담당자</option>{calendarStaffNames.map(staff=><option key={staff} value={staff}>{staff}</option>)}</select></div>}<div className="grid gap-4 xl:grid-cols-2">{can("dashboard.installment_calendar")&&<MonthCalendar key={`payment:${calendarScope}`} title="분납 캘린더" month={paymentMonth} onMonthChange={setPaymentMonth} items={paymentItems} tone="blue" summary={can("dashboard.finance")?paymentSummary:undefined}/>} {can("dashboard.schedule_calendar")&&<MonthCalendar key={`hearing:${calendarScope}`} title="기일·제출기한 캘린더" month={hearingMonth} onMonthChange={setHearingMonth} items={hearingItems} tone="amber"/>}</div></div>}
  </>
}
