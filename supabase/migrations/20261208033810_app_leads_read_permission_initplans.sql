BEGIN;

-- Production policy predicates captured on 2026-12-08. Cache only row-independent
-- STABLE permission helpers as scalar InitPlans. Keep every tenant, assignee,
-- shared long-absent and writing-staff row condition unchanged.
-- ALTER POLICY USING leaves each existing WITH CHECK, command, role and
-- permissive/restrictive classification untouched. No rows/functions/grants change.
SET LOCAL lock_timeout = '2s';

ALTER POLICY app_leads_long_absent_shared_read ON public.app_leads
USING ((((SELECT public.is_active_user())) AND (law_firm_id = ((SELECT public.current_law_firm_id()))) AND ((SELECT public.has_permission('db.view'::text))) AND (NOT ((SELECT public.is_writing_staff()))) AND (((data ->> 'detailStage'::text) = '장기부재'::text) OR ((((data -> 'detailStage'::text) IS NULL) OR ((data -> 'detailStage'::text) = 'null'::jsonb)) AND ((data ->> 'status'::text) = '종결_중단'::text)))));

ALTER POLICY app_leads_select_permissions ON public.app_leads
USING ((((SELECT public.is_admin_user())) OR (((SELECT public.has_any_permission(ARRAY['db.view'::text, 'dashboard.view'::text, 'analytics.view'::text]))) AND (((SELECT public.has_any_permission(ARRAY['db.view_all'::text, 'dashboard.company_metrics'::text, 'dashboard.company_todo'::text, 'analytics.view_all'::text]))) OR ((data ->> 'assignedStaff'::text) = ((SELECT public.current_staff_name())))))));

ALTER POLICY app_leads_tenant_guard ON public.app_leads
USING ((((SELECT public.is_super_admin())) OR (((SELECT public.is_active_user())) AND (law_firm_id = ((SELECT public.current_law_firm_id()))))));

COMMIT;
