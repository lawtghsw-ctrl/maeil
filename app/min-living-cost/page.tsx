"use client";

// 최저생계비 계산기 — 6개 가구원수(1/1.5/2/2.5/3/4인)의 로펌별 기준을 관리합니다.
// 상담일지에서는 여기 저장된 값을 자동으로 불러와 예상 월 변제금/탕감률 계산에 사용합니다.
import { useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import { lookupMinLivingCost, MIN_LIVING_COST_HOUSEHOLD_SIZES, MIN_LIVING_COST_STANDARD_YEAR, MIN_LIVING_COST_EFFECTIVE_FROM, MIN_LIVING_COST_SOURCE_URL } from "@/lib/consultation";
import { fmtWon } from "@/lib/format";
import { Card, Label, NumberInput, PageHeader } from "@/components/ui/Primitives";

export default function MinLivingCostPage() {
  const { minLivingCostTable, setMinLivingCostForSize, can, profile, superAdminFirmScope } = useStore();
  const globalSuperView = profile?.platformRole === "super_admin" && !superAdminFirmScope;
  const [previewSize, setPreviewSize] = useState<number>(1);

  const previewValue = useMemo(
    () => lookupMinLivingCost(previewSize, minLivingCostTable),
    [previewSize, minLivingCostTable]
  );

  if (globalSuperView) {
    return <>
      <PageHeader title="최저생계비 계산기" description="최저생계비 기준은 로펌별 설정값으로 관리됩니다." />
      <Card className="border-violet-200 bg-violet-50 p-6 text-sm text-violet-900">
        <div className="font-black">전체 로펌 통합보기에서는 로펌별 기준값을 하나로 합치지 않습니다.</div>
        <div className="mt-2 text-xs leading-5 text-violet-700">좌측 관리 범위에서 대상 로펌을 선택하면 해당 로펌의 최저생계비 기준을 조회·수정할 수 있습니다.</div>
      </Card>
    </>;
  }

  return (
    <>
      <PageHeader
        title="최저생계비 계산기"
        description={`기본표: ${MIN_LIVING_COST_STANDARD_YEAR}년 기준 중위소득 60% · ${MIN_LIVING_COST_EFFECTIVE_FROM} 적용. 로펌별 저장 설정을 우선합니다.`}
      />

      <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-800">
        1.5인·2.5인은 인접 가구 기준의 중간값을 적용한 상담용 운영 기준입니다.
        기존 상담일지에 저장된 생계비는 유지되며, 가구원수 버튼을 다시 선택하면 현재 로펌 기준을 적용합니다.
        <a href={MIN_LIVING_COST_SOURCE_URL} target="_blank" rel="noreferrer" className="ml-2 font-semibold underline underline-offset-2">보건복지부 기준 중위소득 자료</a>
      </div>

      <Card className="overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4 text-sm font-semibold text-slate-900">
          가구원수별 최저생계비 설정
        </div>
        <div className="divide-y divide-slate-100">
          {MIN_LIVING_COST_HOUSEHOLD_SIZES.map((size) => {
            const value = minLivingCostTable.sizes[size] ?? 0;
            return (
              <div key={size} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="w-20 shrink-0 text-sm font-semibold text-slate-700">{size}인가구</div>
                <NumberInput
                  className="max-w-[220px]"
                  value={value}
                  disabled={!can("living.edit")}
                  onChange={(v) => setMinLivingCostForSize(size, v)}
                />
                <div className="text-xs text-slate-400">{fmtWon(value)}</div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card className="mt-4 p-5">
        <div className="mb-3 text-sm font-semibold text-slate-900">상담일지 반영 미리보기</div>
        <div className="flex flex-wrap items-end gap-4">
          <Label text="가구원수">
            <div className="flex flex-wrap gap-1">
              {MIN_LIVING_COST_HOUSEHOLD_SIZES.map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPreviewSize(size)}
                  className={`h-10 rounded-lg border px-3 text-sm font-bold ${
                    previewSize === size
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  {size}인
                </button>
              ))}
            </div>
          </Label>
          <div className="rounded-xl bg-slate-50 px-5 py-3">
            <div className="text-xs font-semibold text-slate-500">자동 반영 최저생계비</div>
            <div className="mt-1 text-lg font-bold text-slate-900">{fmtWon(previewValue)}</div>
          </div>
        </div>
      </Card>
    </>
  );
}
