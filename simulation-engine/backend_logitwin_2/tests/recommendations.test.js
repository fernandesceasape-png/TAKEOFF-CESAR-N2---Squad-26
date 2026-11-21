const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Nenhum POST deste arquivo pode gravar o histórico real do repositório.
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(),'p8-env-')),'history.json');
const {buildRecommendations,createRecommendationEvaluator,serverForecast,reservedResources} = require('../services/recommendationService');
const {getContainerSuggestions} = require('../services/containerSuggestionService');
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
  Object.assign(item,{werks:loaded.werks,lfimg:1});
  const run = () => buildRecommendations(s,{active:false},[],null,sample);
  const candidates = () => run().groups.find(g => g.id === 'delivery:'+item.vbeln_delivery).options;
  // Material original diferente: a política estrita elimina e o motivo diz qual filtro eliminou.
  assert.notEqual(item.matnr, loaded.matnr);
  assert.equal(candidates().length,0);
  assert.match(run().groups.find(g => g.id === 'delivery:'+item.vbeln_delivery).reason,/de outro material/);
  // Clone em memória com o mesmo material isola os demais filtros; o aceite no dump real fica no teste do dump versionado.
  item.matnr = loaded.matnr;
  assert.ok(candidates().some(o => o.resource === 'CONT_998878' && /mesmo material e unidade/.test(o.reason)));
  // Carga ainda não chegou: nada a conferir antes da saída.
  assert.ok(!run().warnings.some(w => w.includes('CONT_998878')));
  item.lfimg=20; assert.equal(candidates().length,0);
  assert.match(run().groups.find(g => g.id === 'delivery:'+item.vbeln_delivery).reason,/sem capacidade útil/);
  item.lfimg=1;
  item.werks='SUAPE_P5'; assert.equal(candidates().length,0);
  assert.match(run().groups.find(g => g.id === 'delivery:'+item.vbeln_delivery).reason,/de outra unidade/);
  item.werks=loaded.werks; item.lgort='?'; assert.equal(candidates().length,0);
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

test('doca de menor ocupação vem primeiro mesmo mais distante', () => {
  const s = fixture(), origin = s.visits[0].gateId;
  const layout = require('../config/recommendationLayout.json').gates;
  const others = s.gates.filter(g => g.gateId !== origin && layout[g.gateId]);
  const dist = g => Math.hypot(layout[g.gateId][0]-layout[origin][0], layout[g.gateId][1]-layout[origin][1]);
  const farthest = others.reduce((a,b) => dist(b) > dist(a) ? b : a);
  for (const g of others) Object.assign(g,{queueSize: g === farthest ? 0 : 1, riskLevel:'low', status:'available', loadingDeliveryId:null});
  const [first, second] = buildRecommendations(s,{active:false},[]).groups.find(g => g.id === 'visit:V1').options;
  assert.equal(first.resource, farthest.gateId);
  assert.ok(first.occupancy < second.occupancy);
  assert.ok(first.distance > second.distance);
});

test('previsão P7 chega ao evaluate da API só quando é da mesma sessão, tick e revisão', t => {
  const s = fixture(), gate = s.visits[0].gateId, dir = fs.mkdtempSync(path.join(os.tmpdir(),'p8-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  s.gates.find(g => g.gateId === gate).riskLevel = 'low';
  const risk = (over = {}, breach = s.tick + 2) => ({ sessionId:s.sessionId, tick:s.tick,
    alerts:{ open:[{ gateId:gate, cause:'sla2_forecast', status:'open', forecast:{ predictedBreachTick:breach } }] }, ...over });
  const visits = getForecast => createWorkflow({ file:path.join(dir,'h.json'),
    evaluate:createRecommendationEvaluator({ getState:() => s, getSuspension:() => ({active:false}), getForecast }) })
    .list().groups.filter(g => g.id.startsWith('visit:'));
  const withForecast = visits(st => serverForecast(st, risk()));
  assert.ok(withForecast.some(g => g.id === 'visit:V1' && g.inputs.forecast === true && g.options.length));
  assert.equal(visits(st => ({ ...serverForecast(st, risk()), revision: st.revision - 1 })).length, 0);
  assert.equal(visits(st => serverForecast(st, risk({ tick: s.tick - 1 }))).length, 0);
  assert.equal(visits(st => serverForecast(st, risk({ sessionId: 'outra' }))).length, 0);
  assert.equal(visits(st => serverForecast(st, risk({}, s.tick - 1))).length, 0);
  // Sem P7 (ou com falha nela) a P8 segue pelo risco P4, sem inventar saturação.
  assert.equal(visits(() => { throw new Error('P7 indisponível'); }).length, 0);
  assert.equal(visits(() => null).length, 0);
});

test('dump versionado: cada entrega sem candidato cita o filtro específico que eliminou os contêineres', () => {
  const s = getOperationalState();
  s.source.status = 'healthy';
  const result = buildRecommendations(s,{active:false},[]);
  const groups = result.groups.filter(g => g.id.startsWith('delivery:'));
  assert.ok(groups.length > 0);
  const empty = groups.filter(g => !g.options.length);
  for (const g of empty) assert.match(g.reason, /\d+ (sem capacidade útil|de outro material|de outra unidade|em quarentena P2|já em carregamento|com local fora do grid)|quarentena \(P2\)|só antes do carregamento|fora do grid/);
  assert.ok(new Set(empty.map(g => g.reason)).size > 1, 'um único motivo genérico para todas as entregas');
  // Política estrita: 0080099993 (COBRE_BARRA_CHATA) e CONT_998878 (FERRO_GUSA_TIPO_A) são da mesma unidade, mas de outro material.
  assert.match(groups.find(g => g.id === 'delivery:0080099993').reason, /de outro material/);
  // Em repouso nada está saindo: nenhum aviso de pré-saída.
  assert.equal(result.warnings.length, 0);
});

test('conferência indisponível só é avisada quando a carga está na doca ou liberada', () => {
  const s = getOperationalState();
  s.source.status = 'healthy';
  const quarantined = s.containers.find(c => !c.eligibleForRecommendation);
  const delivery = s.deliveries.find(d => d.deliveryId === quarantined.deliveryId);
  const warned = () => buildRecommendations(s,{active:false},[]).warnings.some(w => w.startsWith(quarantined.containerId+': conferência indisponível'));
  assert.ok(!warned());
  delivery.status = 'queued'; assert.ok(!warned());
  delivery.status = 'loading'; assert.ok(warned());
  delivery.status = 'completed'; assert.ok(warned());
});

test('etapa incompleta: carga em carregamento com peso suficiente é avisada só em loading', () => {
  const s = getOperationalState();
  s.source.status = 'healthy';
  // CONT_998878 tem 21.5 t para 15 t previstas: peso suficiente, sem divergência.
  const delivery = s.deliveries.find(d => d.deliveryId === '0080099888');
  const warnings = () => buildRecommendations(s,{active:false},[]).warnings.filter(w => w.startsWith('CONT_998878:'));
  assert.deepEqual(warnings(), []);
  delivery.status = 'queued'; assert.deepEqual(warnings(), []);
  delivery.status = 'loading';
  assert.equal(warnings().length, 1);
  assert.match(warnings()[0], /etapa incompleta/);
  // Não pode cair no alerta vermelho da tela, que é reservado à divergência de peso.
  assert.doesNotMatch(warnings()[0], /poss[ií]vel carga incompleta/);
  delivery.status = 'completed'; assert.deepEqual(warnings(), []);
});

test('etapa incompleta prevalece sobre peso abaixo enquanto a carga está em loading', () => {
  const s = getOperationalState();
  s.source.status = 'healthy';
  const sample = structuredClone(data);
  const cargo = sample.sap_data_dump.vekp_units.find(u => u.vbeln_delivery === '0080099888');
  assert.ok(cargo, 'carga da entrega de teste não encontrada');
  cargo.brgew = 1;
  const delivery = s.deliveries.find(d => d.deliveryId === '0080099888');
  const warnings = () => buildRecommendations(s,{active:false},[],null,sample).warnings.filter(w => w.startsWith('CONT_998878:'));
  delivery.status = 'loading';
  assert.equal(warnings().length, 1);
  assert.match(warnings()[0], /etapa incompleta/);
  // Em carregamento, peso abaixo do previsto ainda não é divergência: não pode virar alerta vermelho.
  assert.doesNotMatch(warnings()[0], /poss[ií]vel carga incompleta/);
  // Depois da liberação, a comparação de peso volta a valer.
  delivery.status = 'completed';
  assert.equal(warnings().length, 1);
  assert.match(warnings()[0], /poss[ií]vel carga incompleta/);
});

test('endpoint legado não quebra com histórico da P8 corrompido', t => {
  const file = process.env.RECOMMENDATION_DECISIONS_FILE;
  t.after(() => fs.rmSync(file, { force: true }));
  fs.writeFileSync(file, '{corrompido', 'utf8');
  const warn = t.mock.method(console, 'warn', () => {});
  const result = getContainerSuggestions(data);
  assert.ok(result.suggestions.length > 0);
  assert.deepEqual(result.reservedContainers, []);
  assert.equal(warn.mock.callCount(), 1);
  // A P8 continua recusando: sem histórico confiável não decide nem lista.
  assert.throws(() => createWorkflow().list(), { status: 503 });
});

test('reserva da P8 tira o contêiner de /containers/suggestions; reject/ignore não reservam', () => {
  const sid = 'sessao-p8';
  const rows = (action, outcome = null, sessionId = sid) => [{ sessionId, subject:'delivery:0080099993', action, selected:'CONT_998878', outcome }];
  const offered = records => getContainerSuggestions(data, { reserved: reservedResources(records, sid) })
    .suggestions.some(s => s.candidates.some(c => c.containerId === 'CONT_998878'));
  assert.ok(offered([]));
  assert.ok(!offered(rows('accept')));
  assert.ok(!offered(rows('change')));
  assert.ok(!offered(rows('accept','completed')));
  for (const action of ['reject','ignore','another']) assert.ok(offered(rows(action)), action+' não deveria reservar');
  assert.ok(offered(rows('accept','not_applied')));
  assert.ok(offered(rows('accept',null,'sessao-anterior')));
});

test('item 1: getForecast padrão de produção usa o estado de risco P7 e descarta previsão velha', t => {
  const s = fixture(), gate = s.visits[0].gateId, dir = fs.mkdtempSync(path.join(os.tmpdir(),'p8-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  s.gates.find(g => g.gateId === gate).riskLevel = 'low';
  const alert = (over = {}) => ({ gateId:gate, cause:'sla2_forecast', status:'open', forecast:{ predictedBreachTick:s.tick + 2 }, ...over });
  const risk = (over = {}, alerts = [alert()]) => ({ sessionId:s.sessionId, tick:s.tick, alerts:{ open:alerts }, ...over });
  // Só getRisk é trocado: serverForecast + buildRecommendations são o caminho padrão de recommendations().
  const list = getRisk => createWorkflow({ file:path.join(dir,'h.json'),
    evaluate:createRecommendationEvaluator({ getState:() => s, getSuspension:() => ({active:false}), getRisk }) }).list();
  const visits = getRisk => list(getRisk).groups.filter(g => g.id.startsWith('visit:'));
  const ok = list(() => risk());
  assert.deepEqual(ok.forecast, { available:true, revision:s.revision, atRiskGateIds:[gate] });
  assert.ok(ok.groups.some(g => g.id === 'visit:V1' && g.inputs.forecast === true));
  assert.equal(visits(() => risk({ tick:s.tick - 1 })).length, 0, 'risco de outro tick');
  assert.equal(visits(() => risk({ sessionId:'outra' })).length, 0, 'risco de outra sessão');
  assert.equal(visits(() => risk({}, [alert({ forecast:{ predictedBreachTick:s.tick - 1 } })])).length, 0, 'alerta vencido');
  assert.equal(visits(() => risk({}, [alert({ cause:'queue' })])).length, 0, 'alerta que não é de previsão');
  assert.equal(visits(() => risk({}, [])).length, 0, 'sem alerta: vale só o risco P4');
  const down = list(() => { throw new Error('P7 fora'); });
  assert.equal(down.forecast.available, false);
  assert.equal(down.groups.filter(g => g.id.startsWith('visit:')).length, 0);
});
