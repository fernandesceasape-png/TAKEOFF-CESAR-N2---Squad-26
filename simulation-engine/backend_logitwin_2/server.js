const express = require("express");
const cors = require("cors");

const app = express();
const { CONTRACT_VERSION } = require('./validation/primitives');
app.use((req, res, next) => { res.set('X-Contract-Version', CONTRACT_VERSION); next(); });
app.use(cors());
app.use(express.json());

const ordersRoute     = require("./routes/orders");
const sapSyncRoute    = require("./routes/sapSync");
const containersRoute = require("./routes/containers");
const eventsRoute     = require("./routes/events");
const simulationRoute = require("./routes/simulation");
const { startSimulation, recordSourceFailure } = require("./services/simulationService");
const { initDataIssueRegistry, registerAuditReport, registerRejectedTelemetry } = require('./services/dataIssueService');
const { validateOperationalData } = require('./validation/operational');
const { initDecisionLog } = require('./services/riskDecisionLogService');
const { startRiskMonitor } = require('./services/riskMonitorService');

app.get("/", (req, res) => {
  res.json({
    service: "LogiTwin Simulation Engine",
    status: "online",
    endpoints: [
      { method: "GET", path: "/orders",                 description: "Pedidos enriquecidos (VBAK + LIPS + VEKP)" },
      { method: "GET", path: "/operations/state",       description: "Estado operacional consolidado e saúde da fonte simulada" },
      { method: "GET", path: "/data-quality",           description: "Auditoria de inconsistências e operações bloqueadas" },
      { method: "GET", path: "/data-issues",            description: "Registro de inconsistências com filtros (análise SAP/AMS)" },
      { method: "POST", path: "/data-issues/:issueId/actions", description: "Registrar análise, resolução ou reabertura com histórico" },
      { method: "GET", path: "/sap/status",             description: "Status da sincronização S/4HANA" },
      { method: "GET", path: "/containers/suggestions", description: "Sugestão inteligente de alocação de contentores (exclui reservas da P8)" },
      { method: "GET", path: "/recommendations",        description: "Alternativas de contêiner e doca, avisos antes da saída e histórico de decisões" },
      { method: "POST", path: "/recommendations/decisions", description: "Registra a decisão humana (aceitar, ignorar, rejeitar, alterar, pedir outra)" },
      { method: "POST", path: "/recommendations/decisions/:id/outcome", description: "Informa o resultado posterior de uma decisão aceita ou alterada" },
      { method: "GET", path: "/events",                 description: "Eventos recentes da simulação (polling com cursor)" },
      { method: "GET", path: "/events/stream",          description: "Stream SSE de eventos em tempo real" },
      { method: "GET", path: "/simulation/gates",       description: "Situação atual de cada gate (fila, risco, status)" },
      { method: "GET", path: "/simulation/config",      description: "Configuração atual da simulação" },
      { method: "PUT", path: "/simulation/config",      description: "Altera frequência, SLA ou pausa/retoma a simulação" },
      { method: "POST", path: "/simulation/stress",     description: "Aciona pico de fila ou doca indisponível" },
      { method: "POST", path: "/simulation/reset",      description: "Reinicia a simulação a partir da seed" },
      { method: "POST", path: "/events/telemetry",      description: "Recebe evento de telemetria e persiste" },
      { method: "GET", path: "/risk/state",             description: "Referência de risco, confiança, alertas e cenário extremo por gate" },
      { method: "GET", path: "/risk/decisions",         description: "Registro de entradas, resultados e desfechos" },
      { method: "GET", path: "/risk/comparison",        description: "Comparação entre estratégias e métricas de falso positivo/negativo" },
      { method: "POST", path: "/risk/extreme-episodes/:episodeId/decision", description: "Registra a decisão humana sobre um cenário extremo" },
      { method: "GET", path: "/risk/alerts/:alertId",   description: "Alerta com a resposta humana e o desfecho" },
      { method: "POST", path: "/risk/alerts/:alertId/feedback", description: "Registra reconhecimento, descarte ou ação humana sobre um alerta" },
    ],
  });
});

app.use('/recommendations', require('./routes/recommendations'));
app.use("/orders",     ordersRoute);
app.use('/operations', require('./routes/operations'));
app.use('/data-quality', require('./routes/dataQuality'));
app.use('/data-issues', require('./routes/dataIssues'));
app.use("/sap",        sapSyncRoute);
app.use("/containers", containersRoute);
app.use("/events",     eventsRoute);
app.use("/simulation", simulationRoute);
app.use('/risk', require('./routes/risk'));

app.use((req, res) => {
  res.status(404).json({
    error:    "Rota não encontrada",
    method:   req.method,
    path:     req.originalUrl,
    hint:     "Acesse GET / para listar os endpoints disponíveis",
  });
});

// middleware de erro: precisa dos 4 parâmetros para o Express reconhecê-lo
app.use((err, req, res, next) => {
  const status = err.status ?? 500;
  if (err.type === 'entity.parse.failed' && req.method === 'POST'
    && /^\/events(?:\/telemetry)?\/?$/i.test(req.path)) {
    recordSourceFailure('validation');
    registerRejectedTelemetry(null, ['JSON inválido no corpo da requisição']);
  }
  if (status >= 500) console.error("[server] erro interno:", err);

  let message = err.message;
  if (err.type === "entity.parse.failed") message = "JSON inválido no corpo da requisição";
  if (status >= 500) message = "Erro interno do servidor";

  res.status(status).json({ error: message, ...(err.details && { details: err.details }) });
});

if (require.main === module) {
  // P5: registra as inconsistências da fonte carregada antes de abrir a porta.
  initDataIssueRegistry();
  registerAuditReport(validateOperationalData(require('./data/data.json')));
  initDecisionLog();
  app.listen(3001, () => {
    console.log("Servidor rodando na porta 3001");
    startSimulation();
    startRiskMonitor();
  });
}
module.exports = app;
