const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {buildRecommendations} = require('../services/recommendationService');
const {createWorkflow} = require('../services/recommendationDecisions');
const data = require('../data/data.json');
const {getOperationalState} = require('../services/operationalStateService');

test('API local expõe a consulta e rejeita origem externa e mutações malformadas', async t => {
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/recommendations';
  const response = await fetch(url);
  assert.equal(response.status,200);
  assert.ok(Array.isArray((await response.json()).groups));
  const post = (headers,body) => fetch(url+'/decisions',{method:'POST',headers,body});
  assert.equal((await post({'Content-Type':'application/json', Origin:'https://externo.invalid'},'{}')).status,403);
  assert.equal((await post({'Content-Type':'text/plain'},'{}')).status,415);
  assert.equal((await post({'Content-Type':'application/json'},'{}')).status,400);
});

function fixture() {
  const state = getOperationalState();
  const cargo = state.deliveries.find(d => d.deliveryId === '0080099888');
  const gate = state.gates.find(g => g.gateId === cargo.gateId);
  Object.assign(gate,{queueSize:4,riskLevel:'medium'});
  state.source.status = 'healthy';
  state.visits = [1,2].map(n => ({...cargo, visitId:'V'+n,status:'queued'}));
  return state;
}
test('ordena docas disponíveis; previsão obsoleta não cria oportunidade; suspensão remove opções', () => {
  const s = fixture();
  const evaluate = (active,forecast) => buildRecommendations(s,{active},[],forecast);
  const group = evaluate(false).groups.find(g => g.id === 'visit:V1');
  assert.ok(group.options.length >= 2);
  assert.ok(group.options[0].distance <= group.options[1].distance);
  s.gates.find(g => g.gateId === group.options[0].resource).loadingDeliveryId = 'busy';
  assert.ok(!evaluate(false).groups.find(g => g.id === group.id).options.some(o => o.resource === group.options[0].resource));
  assert.ok(evaluate(true).groups.every(g => !g.options.length));
  s.gates.find(g => g.gateId === s.visits[0].gateId).riskLevel = 'low';
  const forecast = {sessionId:s.sessionId,revision:s.revision,atRiskGateIds:[s.visits[0].gateId]};
  assert.ok(evaluate(false,forecast).groups.some(g => g.id === group.id));
  assert.ok(!evaluate(false,{...forecast,revision:-1}).groups.some(g => g.id === group.id));
});
test('contêiner exige mesmo material, unidade, local válido, disponibilidade e capacidade útil', () => {
  const s = fixture(), sample = structuredClone(data);
  const item = sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === '0080099901');
  const loaded = sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === '0080099888');
  Object.assign(item,{matnr:loaded.matnr,werks:loaded.werks,lfimg:1});
  const run = () => buildRecommendations(s,{active:false},[],null,sample);
  const candidates = () => run().groups.find(g => g.id === 'delivery:'+item.vbeln_delivery).options;
  assert.ok(candidates().some(o => o.resource === 'CONT_998878'));
  assert.ok(run().warnings.some(w => w.includes('CONT_998878')));
  item.lfimg=20; assert.equal(candidates().length,0);
  item.lfimg=1; item.matnr='OUTRO'; assert.equal(candidates().length,0);
  item.matnr=loaded.matnr; item.lgort='?'; assert.equal(candidates().length,0);
  loaded.lfimg=24;
  s.deliveries.find(d=>d.deliveryId === loaded.vbeln_delivery).status='completed';
  assert.ok(run().warnings.some(w=>w.includes('CONT_998878') && w.includes('possível carga incompleta')));
});
test('decisões revalidam, reservam, persistem e vinculam resultado posterior', t => {
  const s=fixture(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'p8-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const settings={file:path.join(dir,'history.json'),evaluate:rows=>buildRecommendations(s,{active:false},rows)};
  const flow=createWorkflow(settings);
  const groups=()=>flow.list().groups.filter(g=>g.id.startsWith('visit:'));
  const request=(g,action,i=0)=>({sessionId:s.sessionId,subject:g.id,selected:g.options[i].resource,version:g.version,action});
  const [a,b]=groups();
  const accepted=flow.decide(request(a,'accept'));
  assert.throws(()=>flow.decide(request(b,'accept')),{status:409});
  assert.ok(groups()[0].options.every(o=>o.resource!==accepted.selected));
  flow.recordOutcome(accepted.id,'not_applied');
  assert.throws(()=>flow.recordOutcome(accepted.id,'completed'),{status:409});
  assert.equal(createWorkflow(settings).list().history[0].outcome,'not_applied');
  const before=groups()[0]; flow.decide(request(before,'another'));
  const next=groups()[0]; assert.notEqual(next.options[0].resource,before.options[0].resource);
  flow.decide(request(next,'change',1));
  assert.equal(groups().length,0);
});
for (const action of ['reject','ignore']) test(action+' encerra a sugestão sem reservar',t=>{
  const s=fixture(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'p8-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const flow=createWorkflow({file:path.join(dir,'log'),evaluate:rows=>buildRecommendations(s,{active:false},rows)});
  const g=flow.list().groups.find(g=>g.id==='visit:V1');
  flow.decide({action,sessionId:s.sessionId,subject:g.id,version:g.version,selected:g.options[0].resource});
  assert.ok(flow.list().groups.find(g=>g.id==='visit:V2').options.some(o=>o.resource===g.options[0].resource));
});
