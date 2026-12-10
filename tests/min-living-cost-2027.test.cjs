// Synthetic-only calculation, actual consultation UI and store/RLS fixtures.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),runtime=path.resolve(root,'../store-test-runtime/node_modules');
const React=require(path.join(runtime,'react')),Renderer=require(path.join(runtime,'react-test-renderer')),{act}=Renderer;
const {load}=require('./helpers/consultation-pdf.cjs'),api=load('lib/consultation.ts');
const clone=value=>JSON.parse(JSON.stringify(value));
const text=node=>typeof node==='string'?node:Array.isArray(node)?node.map(text).join(''):node?text(node.children):'';
const legacy=()=>({sizes:{1:1538543,1.5:2029059,2:2519575,2.5:2867498,3:3215422,4:3896843},extraPerPerson:0});
const expected={1:1641625,1.5:2165006,2:2688387,2.5:3059621,3:3430855,4:4157931};
// Reuse the existing real Modal harness and opt into the real PlanSection.
const source=ts.createSourceFile('fixture.js',fs.readFileSync(path.join(__dirname,'consultation-pdf-ui.test.cjs'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='harness');
const harness=vm.runInNewContext(`(${declaration.getText(source)})`,{fs,path,vm,ts,root,React,Renderer,act,text,Date,structuredClone,Blob,setTimeout,clearTimeout,console});
const save=h=>h.tree.root.findAllByType('button').find(button=>text(button)==='저장');

test('2027 integer and half-person defaults use rounded 60% income amounts and independent versioned tables',()=>{
  const median={1:2736042,2:4480645,3:5718091,4:6929885};
  for(const [size,amount]of Object.entries(median))assert.equal(api.MIN_LIVING_COST_DEFAULTS[size],Math.round(amount*.6));
  assert.equal(api.MIN_LIVING_COST_DEFAULTS[1.5],Math.round((median[1]+median[2])/2*.6));
  assert.equal(api.MIN_LIVING_COST_DEFAULTS[2.5],Math.round((median[2]+median[3])/2*.6));
  assert.deepEqual(clone(api.MIN_LIVING_COST_DEFAULTS),expected);
  assert.equal(api.MIN_LIVING_COST_STANDARD_YEAR,2027);assert.equal(api.MIN_LIVING_COST_EFFECTIVE_FROM,'2027-01-01');
  assert.equal(new URL(api.MIN_LIVING_COST_SOURCE_URL).hostname,'www.mohw.go.kr');
  const one=api.defaultMinLivingCostTable(),two=api.defaultMinLivingCostTable();one.sizes[1]=0;
  assert.equal(two.sizes[1],1641625);assert.equal(two.basisYear,2027);assert.equal(two.extraPerPerson,0);
});

test('only the exact unversioned complete legacy table upgrades in memory, preserving custom, zero and metadata tables',()=>{
  const old=legacy(),before=JSON.stringify(old),resolved=api.resolveMinLivingCostTable(old);
  assert.deepEqual(clone(resolved.sizes),expected);assert.equal(resolved.basisYear,2027);assert.equal(JSON.stringify(old),before);
  const variants=[
    {...legacy(),sizes:{...legacy().sizes,1:0}}, {...legacy(),sizes:{...legacy().sizes,2:2700000}},
    {...legacy(),extraPerPerson:1}, {...legacy(),basisYear:2026}, {...legacy(),basisYear:2027},
    {...legacy(),metadata:null}, {...legacy(),sizes:{...legacy().sizes,5:4000000}},
    {...legacy(),sizes:{1:1538543}}, {...legacy(),sizes:{...legacy().sizes,1:'1538543'}},
  ];
  for(const custom of variants){const snapshot=JSON.stringify(custom);assert.equal(api.resolveMinLivingCostTable(custom),custom);assert.equal(JSON.stringify(custom),snapshot);}
  for(const missing of [undefined,null])assert.deepEqual(clone(api.resolveMinLivingCostTable(missing).sizes),expected);
});

test('new plan inputs honor firm overrides including zero and retained old plan amounts keep their original repayment calculation',()=>{
  const custom={...api.defaultMinLivingCostTable(),sizes:{...expected,1:0,2:2222222}},before=JSON.stringify(custom);
  assert.equal(api.emptyPlanInput().minLivingCost,1641625);assert.equal(api.emptyPlanInput(custom).minLivingCost,0);
  assert.equal(api.lookupMinLivingCost(2,custom),2222222);assert.equal(JSON.stringify(custom),before);
  const old={...api.emptyPlanInput(),minLivingCost:1538543},snapshot=JSON.stringify(old);
  const result=api.computeRepaymentPlan(3000000,0,0,[],[],old,{totalDebt:100000000,securedDebt:0,unsecuredDebt:100000000});
  assert.equal(result.finalMonthlyRepayment,1461457);assert.equal(JSON.stringify(old),snapshot);
  assert.equal(api.computeRepaymentPlan(3000000,0,0,[],[],api.emptyPlanInput()).finalMonthlyRepayment,1358375);
});

test('opening, updating firm settings and saving an unrelated field preserve each saved amount, including zero',async()=>{
  for(const amount of [1538543,0,2200000]){
    const plan={...api.emptyPlanInput(),minLivingCost:amount},initial={plan,personal:{basicIncomeNote:'원본'}},before=JSON.stringify(initial);
    const options={realPlan:true,table:api.defaultMinLivingCostTable(),props:{initialConsultation:initial}};
    const h=harness(options);await h.mount();
    try{
      assert.equal(h.captures.PlanSection.plan.minLivingCost,amount);assert.equal(h.saved.length,0);
      options.table={...api.defaultMinLivingCostTable(),sizes:{...expected,1:2500000}};await h.update({});
      assert.equal(h.captures.PlanSection.plan.minLivingCost,amount);
      if(amount===0)assert.match(text(h.tree.toJSON()),/최저생계비0원/);
      await act(async()=>h.captures.BasicInfoSection.patchPersonal({basicIncomeNote:'다른 항목 수정'}));
      await act(async()=>save(h).props.onClick());assert.equal(h.saved[0][0].plan.minLivingCost,amount);
      assert.equal(JSON.stringify(initial),before);
    }finally{h.close();}
  }
});

test('new drafts use the firm table, restored zero drafts remain zero and an explicit same-household click applies the current table',async()=>{
  const options={realPlan:true,table:{...api.defaultMinLivingCostTable(),sizes:{...expected,1:2300000}}};
  const fresh=harness(options);await fresh.mount();
  try{
    assert.equal(fresh.captures.PlanSection.plan.minLivingCost,2300000);
    options.table=api.defaultMinLivingCostTable();await fresh.update({resetKey:'synthetic-next',initialConsultation:{personal:{}}});
    assert.equal(fresh.captures.PlanSection.plan.minLivingCost,1641625);
  }finally{fresh.close();}
  const restored=harness({realPlan:true,table:api.defaultMinLivingCostTable()});
  restored.storage.set('lawpower:consultation-draft:v1:synthetic-one',JSON.stringify({version:1,resetKey:'synthetic-one',updatedAt:'2026-12-10T00:00:00Z',expiresAt:'2099-12-31T00:00:00Z',consultation:{plan:{...api.emptyPlanInput(),minLivingCost:0}}}));
  await restored.mount();
  try{
    assert.equal(restored.captures.PlanSection.plan.minLivingCost,0);assert.equal(restored.saved.length,0);
    await act(async()=>restored.tree.root.findAllByType('button').find(button=>text(button)==='1인').props.onClick());
    assert.equal(restored.captures.PlanSection.plan.minLivingCost,1641625);
    await act(async()=>save(restored).props.onClick());assert.equal(restored.saved[0][0].plan.minLivingCost,1641625);
  }finally{restored.close();}
});

test('actual store resolves legacy settings without any write to settings or customer records',async()=>{
  const h=require('./store-performance.test.cjs');
  try{
    for(const settings of [legacy(),{...legacy(),sizes:{...legacy().sizes,1:0}},{...legacy(),basisYear:2026}]){
      let original;
      await h.mount(false,'/',f=>{
        f.db.firm_settings.push({law_firm_id:'firm-1',key:'min_living_cost',value:clone(settings)});
        f.db.app_leads[0].data.consultation={plan:{householdSize:1,minLivingCost:1538543,otherDeduction:0,repaymentMonths:36,smallLeaseNote:''}};
        original=JSON.stringify(f.db);
      });
      assert.deepEqual(clone(h.store.minLivingCostTable),clone(api.resolveMinLivingCostTable(settings)));
      assert.equal(h.store.leads[0].consultation.plan.minLivingCost,1538543);assert.equal(JSON.stringify(h.fixture.db),original);
      assert.ok(h.fixture.calls.every(call=>!call.operation||call.operation==='select'));await h.unmount();
    }
  }finally{h.restoreRuntime();}
});

test('explicit household and extra saves add a basis marker while retaining existing markers and customer values',async()=>{
  const h=require('./store-performance.test.cjs');
  try{
    for(const kind of ['size','extra'])for(const basisYear of [undefined,2026]){
      let customers;
      await h.mount(false,'/',f=>{
        f.db.firm_settings.push({law_firm_id:'firm-1',key:'min_living_cost',value:{...legacy(),sizes:{...legacy().sizes,1:2000000},...(basisYear===undefined?{}:{basisYear})}});
        customers=JSON.stringify([f.db.app_leads,f.db.app_clients,f.db.app_cases]);
      });
      await h.act(async()=>kind==='size'?h.store.setMinLivingCostForSize(1,1538543):h.store.setMinLivingCostExtraPerPerson(0));await h.tick();
      const saved=h.fixture.db.firm_settings.filter(row=>row.key==='min_living_cost').at(-1).value;
      assert.equal(saved.basisYear,basisYear??2027);assert.equal(api.resolveMinLivingCostTable(saved),saved);
      assert.equal(JSON.stringify([h.fixture.db.app_leads,h.fixture.db.app_clients,h.fixture.db.app_cases]),customers);
      assert.ok(h.fixture.calls.filter(call=>call.operation&&call.operation!=='select').every(call=>['firm_settings','app_change_logs'].includes(call.table)));
      await h.unmount();
    }
  }finally{h.restoreRuntime();}
});
