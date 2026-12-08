// Isolated PostgreSQL/WASM only. No production credentials, network, or SMS trigger.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { fixture, actors, A, B, S, sql, migration: writingMigration, snapshot } = require('./support/long-absent-sql-fixture.cjs');
const migrations = fs.readdirSync(path.resolve(__dirname,'../supabase/migrations')).filter(name=>name.endsWith('_app_leads_read_permission_initplans.sql'));
assert.equal(migrations.length,1,'exactly one versioned lead InitPlan migration');
const patch = sql(migrations[0]);
const original = [{"policyname":"app_leads_long_absent_shared_read","qual":"(is_active_user() AND (law_firm_id = current_law_firm_id()) AND has_permission('db.view'::text) AND (NOT is_writing_staff()) AND (((data ->> 'detailStage'::text) = '장기부재'::text) OR ((((data -> 'detailStage'::text) IS NULL) OR ((data -> 'detailStage'::text) = 'null'::jsonb)) AND ((data ->> 'status'::text) = '종결_중단'::text))))"},{"policyname":"app_leads_select_permissions","qual":"(is_admin_user() OR (has_any_permission(ARRAY['db.view'::text, 'dashboard.view'::text, 'analytics.view'::text]) AND (has_any_permission(ARRAY['db.view_all'::text, 'dashboard.company_metrics'::text, 'dashboard.company_todo'::text, 'analytics.view_all'::text]) OR ((data ->> 'assignedStaff'::text) = current_staff_name()))))"},{"policyname":"app_leads_tenant_guard","qual":"(is_super_admin() OR (is_active_user() AND (law_firm_id = current_law_firm_id())))"}];
const changed = new Set(original.map(row => row.policyname));
const helperPattern = /\b(?:is_admin_user|is_active_user|is_super_admin|current_law_firm_id|has_any_permission|has_permission|current_staff_name|is_writing_staff)\s*\(/i;
const allActors = { ...actors, super: '30000000-0000-4000-8000-000000000001', foreignUser: '30000000-0000-4000-8000-000000000002' };
async function asActor(db, key, run) {
  await db.exec('begin; set local role authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)", [allActors[key]]);
  try { return await run(); } finally { await db.exec('rollback'); }
}
const policyState = async db => (await db.query("select tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies where schemaname='public' order by tablename,policyname")).rows;
const unchangedState = async db => ({
  functions: (await db.query("select p.oid::text,p.proacl::text,pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','writing_staff_private') order by p.oid")).rows,
  rls: (await db.query("select relname,relrowsecurity,relforcerowsecurity,relacl::text from pg_class where relnamespace='public'::regnamespace and relkind='r' order by relname")).rows,
  triggers: (await db.query("select tgrelid::text,tgname,tgenabled,pg_get_triggerdef(oid) as definition from pg_trigger where not tgisinternal order by tgrelid,tgname")).rows,
});
async function reads(db) {
  const result = {};
  for (const key of Object.keys(allActors)) result[key] = await asActor(db,key,async () => (await db.query('select id from app_leads order by id')).rows.map(row=>row.id));
  return result;
}
async function mutations(db) {
  const result = {};
  for (const key of ['normal','all','admin','writer','inactive','suspended','basic','super','foreignUser']) {
    result[key] = await asActor(db,key,async () => {
      const operations = {};
      for (const id of ['consult','work','shared','foreign-shared']) {
        for (const [op,query,params] of [
          ['memo','update app_leads set data=data||$1::jsonb where id=$2 returning id',[JSON.stringify({memo:'local test only'}),id]],
          ['assignee','update app_leads set data=data||$1::jsonb where id=$2 returning id',[JSON.stringify({assignedStaff:'SELF'}),id]],
          ['delete','delete from app_leads where id=$1 returning id',[id]],
        ]) {
          await db.exec('savepoint attempt');
          try { operations[id+':'+op]=(await db.query(query,params)).rows.length; }
          catch (error) { operations[id+':'+op]='denied:'+error.code; }
          finally { await db.exec('rollback to savepoint attempt; release savepoint attempt'); }
        }
      }
      await db.exec('savepoint attempt');
      try { operations.insert=(await db.query("insert into app_leads(id,data,law_firm_id) values('local-new',$1,$2) returning id",[{assignedStaff:'SELF',detailStage:'상담',name:'Synthetic'},A])).rows.length; }
      catch(error) { operations.insert='denied:'+error.code; }
      finally { await db.exec('rollback to savepoint attempt; release savepoint attempt'); }
      return operations;
    });
  }
  return result;
}
function plans(node, list=[]) {
  if (node && typeof node==='object') {
    if (node['Node Type']) list.push(node);
    for (const value of Object.values(node)) if (value && typeof value==='object') {
      if (Array.isArray(value)) value.forEach(item=>plans(item,list)); else plans(value,list);
    }
  }
  return list;
}
async function explain(db, analyze=false) {
  return asActor(db,'all',async () => (await db.query('explain (verbose, costs, format json'+(analyze?',analyze,timing off':'')+') select id,data,law_firm_id from public.app_leads where law_firm_id=$1 limit 1000',[A])).rows[0]['QUERY PLAN'][0]);
}

test('lead read optimization changes only three USING predicates and preserves every real RLS read/write result', async t => {
  const statements=patch.replace(/--[^\n]*/g,'').split(';').map(value=>value.trim()).filter(Boolean);
  assert.equal(statements.length,6);
  assert.ok(statements.every(statement=>/^(BEGIN|COMMIT|SET LOCAL lock_timeout = '2s')$/i.test(statement)||/^ALTER POLICY (app_leads_select_permissions|app_leads_long_absent_shared_read|app_leads_tenant_guard) ON public\.app_leads\s+USING \(/i.test(statement)));
  assert.doesNotMatch(patch.replace(/--[^\n]*/g,''),/\b(?:WITH CHECK|GRANT|REVOKE|CREATE|DROP|INSERT|UPDATE|DELETE|ENABLE|DISABLE)\b/i);
  const db=await fixture();
  try {
    await db.exec(writingMigration);
    await db.exec(sql('004_db_lead_delete_permission.sql'));
    await db.exec(sql('20261027090340_long_absent_shared_read.sql'));
    const latest=sql('20261113095617_private_loan_connection_stage.sql').match(/create or replace function public\.is_writing_lead_data\([\s\S]*?\$\$[\s\S]*?\$\$;/i)[0];
    await db.exec(latest);
    // The baseline expressions are the exact production pg_policies capture.
    for (const row of original) await db.exec('alter policy '+row.policyname+' on app_leads using ('+row.qual+')');
    for (const [key,firm,role,platform] of [['super',null,'admin','super_admin'],['foreignUser',B,'staff','staff']]) {
      await db.query('insert into auth.users values($1)',[allActors[key]]);
      await db.query("insert into profiles(id,law_firm_id,role,platform_role,is_active,permissions,staff_name,display_name) values($1,$2,$3,$4,true,$5,'SELF','SELF')",[allActors[key],firm,role,platform,{'db.view':true,'db.view_all':true}]);
    }
    const rows = [
      ['shared',{detailStage:'장기부재',status:'부재중'},A],
      ['legacy-shared',{status:'종결_중단'},A],
      ['null-shared',{detailStage:null,status:'종결_중단'},A],
      ['explicit-stage',{detailStage:'상담',status:'종결_중단'},A],
      ['empty-stage',{detailStage:'',status:'종결_중단'},A],
      ['malformed-stage',{detailStage:['장기부재'],status:'종결_중단'},A],
      ['foreign-shared',{detailStage:'장기부재'},B],
      ['suspended-shared',{detailStage:'장기부재'},S],
      ['loan-connection',{detailStage:'사채연결'},A],
    ];
    for(let index=0;index<32;index++) rows.push(['perf-'+index,{detailStage:'상담',status:'신규접수'},A]);
    for(const [id,data,firm] of rows) await db.query('insert into app_leads(id,data,law_firm_id) values($1,$2,$3)',[id,{id,name:'Synthetic',assignedStaff:'OTHER',...data},firm]);
    const beforeData=await snapshot(db), beforePolicies=await policyState(db), beforeObjects=await unchangedState(db);
    const beforeReads=await reads(db), beforeWrites=await mutations(db), beforePlan=await explain(db);
    assert.ok(beforeReads.normal.includes('shared')); assert.ok(!beforeReads.normal.includes('work'));
    assert.ok(beforeReads.all.includes('work')); assert.ok(!beforeReads.all.includes('foreign'));
    assert.ok(beforeReads.writer.includes('loan-connection')); assert.ok(!beforeReads.writer.includes('consult')); assert.ok(!beforeReads.writer.includes('shared'));
    assert.deepEqual(beforeReads.inactive,[]); assert.deepEqual(beforeReads.suspended,[]); assert.deepEqual(beforeReads.basic,[]);
    assert.ok(beforeReads.super.includes('foreign')&&beforeReads.super.includes('suspended-shared'));
    await db.exec(patch);
    await t.test('data, functions, triggers, grants, RLS flags and all WITH CHECK clauses remain identical',async () => {
      assert.deepEqual(await snapshot(db),beforeData);
      assert.deepEqual(await unchangedState(db),beforeObjects);
      const after=await policyState(db);
      assert.deepEqual(after.map(row=>changed.has(row.policyname)&&row.tablename==='app_leads'?{...row,qual:null}:row),
        beforePolicies.map(row=>changed.has(row.policyname)&&row.tablename==='app_leads'?{...row,qual:null}:row));
      assert.equal(after.filter(row=>row.tablename==='app_leads'&&changed.has(row.policyname)&&row.qual!==beforePolicies.find(old=>old.tablename===row.tablename&&old.policyname===row.policyname).qual).length,3);
    });
    await t.test('tenant, admin, staff own/all, writer, long-absent, inactive and suspended reads are identical',async () => {
      assert.deepEqual(await reads(db),beforeReads);
      await db.exec('begin; set local role anon');
      try { assert.deepEqual((await db.query('select id from app_leads')).rows,[]); } finally { await db.exec('rollback'); }
    });
    await t.test('actual insert/update/delete outcomes and data remain unchanged',async () => {
      assert.deepEqual(await mutations(db),beforeWrites);
      assert.deepEqual(await snapshot(db),beforeData);
    });
    await t.test('EXPLAIN replaces per-row identity helpers with scalar InitPlans executed at most once',async () => {
      const afterPlan=await explain(db,true), beforeNodes=plans(beforePlan), afterNodes=plans(afterPlan);
      assert.ok(beforeNodes.some(node=>helperPattern.test(node.Filter||'')));
      assert.ok(afterNodes.every(node=>!helperPattern.test(node.Filter||'')));
      const initPlans=afterNodes.filter(node=>node['Parent Relationship']==='InitPlan');
      assert.ok(initPlans.length>beforeNodes.filter(node=>node['Parent Relationship']==='InitPlan').length);
      assert.ok(initPlans.every(node=>node['Actual Loops']<=1));
      assert.ok(afterNodes.some(node=>/is_writing_lead_data/.test(node.Filter||'')),'row-dependent writer stage restriction remains');
    });
    await t.test('the exact original USING expressions are a reversible rollback',async () => {
      for(const row of original) await db.exec('alter policy '+row.policyname+' on app_leads using ('+row.qual+')');
      assert.deepEqual(await policyState(db),beforePolicies);
      assert.deepEqual(await reads(db),beforeReads);
      assert.deepEqual(await snapshot(db),beforeData);
    });
  } finally { await db.close(); }
});
