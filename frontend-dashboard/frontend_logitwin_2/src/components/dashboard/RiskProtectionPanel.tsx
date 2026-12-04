"use client";

import { PanelHeader } from "@/components/ui/PanelHeader";
import { useEffect, useState, type FormEvent } from "react";
import { clsx } from "clsx";
import { useRiskState } from "@/hooks/useRiskState";
import {
  alertCauseLabel,
  allowedFeedbackActions,
  buildAlertFeedbackBody,
  buildRiskDecisionBody,
  describePrediction,
  describeRiskCause,
  formatRiskDateTime,
  outcomeLabel,
  responseLabel,
  riskLevelLabel,
  submitAlertFeedback,
  submitRiskDecision,
  telemetryLabel,
} from "@/lib/risk";
import { displayRiskPercent, formatGateName } from "@/lib/simulation";
import type { RiskAlert, RiskDecisionDraft, RiskExtremeEpisode, RiskFeedbackAction, RiskFeedbackDraft, RiskLevel } from "@/types/risk";

const LEVEL_STYLES: Record<RiskLevel, string> = {
  low: "bg-emerald-50 text-emerald-800 border-emerald-200",
  medium: "bg-amber-50 text-amber-900 border-amber-200",
  high: "bg-red-50 text-red-800 border-red-200",
};
const EMPTY_DRAFT: RiskDecisionDraft = { decidedBy: "", decision: "", note: "" };
const EMPTY_FEEDBACK: RiskFeedbackDraft = { actor: "", note: "" };
const FEEDBACK_BUTTONS: Record<RiskFeedbackAction, string> = {
  acknowledged: "Reconhecer", dismissed: "Descartar", action_taken: "Registrar ação",
};

// P7: a coordenação reconhece, descarta ou registra a ação; o resultado (estourou ou não) vem depois.
function AlertFeedback({ alert, onSaved }: { alert: RiskAlert; onSaved: () => void }) {
  const [draft, setDraft] = useState<RiskFeedbackDraft>(EMPTY_FEEDBACK);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<RiskAlert | null>(null);
  // `saved` só cobre o intervalo até o refetch trazer a resposta nova. Quando o alerta vindo do
  // painel já tem a mesma resposta (ou mais), ele manda: assim o desfecho que chega depois
  // (confirmado ou falso positivo) não fica preso no valor antigo.
  const savedEntries = saved?.humanResponse?.entries.length ?? 0;
  const alertEntries = alert.humanResponse?.entries.length ?? 0;
  const current = saved && savedEntries > alertEntries ? saved : alert;
  const actions = allowedFeedbackActions(current.humanResponse?.status);
  const lastEntry = current.humanResponse?.entries.at(-1);

  async function send(action: RiskFeedbackAction) {
    const { body, error: validationError } = buildAlertFeedbackBody(action, draft);
    if (!body) {
      setError(validationError);
      return;
    }
    setSaving(true);
    setError(null);
    const result = await submitAlertFeedback(alert.alertId, body);
    setSaving(false);
    if (!result.alert) {
      setError(result.error);
      return;
    }
    setSaved(result.alert);
    setDraft(EMPTY_FEEDBACK);
    onSaved();
  }

  return (
    <div className="mt-2 border-t border-slate-100 pt-2">
      <p className="text-[11px] text-slate-500">
        Resposta: <strong className="text-slate-700">{responseLabel(current.humanResponse?.status)}</strong>
        {lastEntry && ` por ${lastEntry.actor}`}
        {lastEntry?.note && ` · ${lastEntry.note}`}
        {current.outcome !== "not_applicable" && ` · resultado: ${outcomeLabel(current.outcome)}`}
      </p>
      {actions.length > 0 && (
        <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
          <input
            aria-label="Responsável pela resposta"
            className="w-full rounded-lg border border-slate-300 bg-surface px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            maxLength={120}
            onChange={(event) => setDraft({ ...draft, actor: event.target.value })}
            placeholder="Responsável"
            value={draft.actor}
          />
          <input
            aria-label="Observação ou ação tomada"
            className="w-full rounded-lg border border-slate-300 bg-surface px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            maxLength={500}
            onChange={(event) => setDraft({ ...draft, note: event.target.value })}
            placeholder="Observação ou ação tomada"
            value={draft.note}
          />
          <div className="flex flex-wrap gap-1.5 sm:col-span-2">
            {actions.map(action => (
              <button
                className="rounded-lg border border-slate-300 bg-surface px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300"
                disabled={saving}
                key={action}
                onClick={() => { void send(action); }}
                type="button"
              >
                {FEEDBACK_BUTTONS[action]}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p className="mt-1.5 rounded-lg bg-red-50 px-2 py-1.5 text-[11px] font-medium text-red-800" role="alert">{error}</p>}
    </div>
  );
}

function AlertRow({ alert, onSaved }: { alert: RiskAlert; onSaved: () => void }) {
  return (
    <li className="rounded-lg border border-slate-200 bg-surface px-3 py-2">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-slate-800">
            {formatGateName(alert.gateId)} · {alertCauseLabel(alert.cause)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Aberto na leitura {alert.openedAtTick} · {alert.trigger === "critical_event" ? "evento crítico" : "persistência"}
            {alert.forecast && ` · estouro previsto em ${alert.forecast.minutesToBreach} min (leitura ${alert.forecast.predictedBreachTick})`}
          </p>
        </div>
        <span className={clsx("rounded-full border px-2 py-0.5 text-[11px] font-semibold", LEVEL_STYLES[alert.level])}>
          {riskLevelLabel(alert.level)}
        </span>
      </div>
      {alert.humanResponse && <AlertFeedback alert={alert} onSaved={onSaved} />}
    </li>
  );
}

function DecisionForm({ episode, onSaved, onRefresh }: {
  episode: RiskExtremeEpisode;
  onSaved: (episode: RiskExtremeEpisode) => void;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState<RiskDecisionDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { body, error: validationError } = buildRiskDecisionBody(draft);
    if (!body) {
      setError(validationError);
      return;
    }
    setSaving(true);
    setError(null);
    const result = await submitRiskDecision(episode.episodeId, body);
    setSaving(false);
    if (!result.episode) {
      setError(result.error);
      return;
    }
    setDraft(EMPTY_DRAFT);
    onSaved(result.episode);
    onRefresh();
  }

  return (
    <form className="mt-3 rounded-xl border border-red-200 bg-surface/80 p-3" onSubmit={submit}>
      <p className="text-xs font-semibold text-red-900">Encaminhar decisão humana</p>
      <p className="mt-1 text-[11px] text-red-700">
        A decisão fica registrada no histórico do episódio e não libera as sugestões automaticamente.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-[11px] font-medium text-slate-700">
          Responsável
          <input
            className="mt-1 w-full rounded-lg border border-slate-300 bg-surface px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            maxLength={120}
            onChange={(event) => setDraft({ ...draft, decidedBy: event.target.value })}
            placeholder="Nome ou função"
            required
            value={draft.decidedBy}
          />
        </label>
        <label className="text-[11px] font-medium text-slate-700">
          Decisão
          <textarea
            className="mt-1 w-full resize-y rounded-lg border border-slate-300 bg-surface px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            maxLength={500}
            onChange={(event) => setDraft({ ...draft, decision: event.target.value })}
            placeholder="Ex.: manter a suspensão e priorizar a Doca 02"
            required
            rows={2}
            value={draft.decision}
          />
        </label>
      </div>
      <label className="mt-2 block text-[11px] font-medium text-slate-700">
        Observação <span className="font-normal text-slate-400">(opcional)</span>
        <input
          className="mt-1 w-full rounded-lg border border-slate-300 bg-surface px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          maxLength={500}
          onChange={(event) => setDraft({ ...draft, note: event.target.value })}
          placeholder="Contexto para a equipe"
          value={draft.note}
        />
      </label>
      {error && <p className="mt-2 rounded-lg bg-red-100 px-2.5 py-2 text-[11px] font-medium text-red-800" role="alert">{error}</p>}
      <button
        className="mt-3 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-red-300"
        disabled={saving}
        type="submit"
      >
        {saving ? "Registrando decisão…" : "Registrar decisão"}
      </button>
    </form>
  );
}

function RecordedDecision({ episode }: { episode: RiskExtremeEpisode }) {
  const decision = episode.humanDecision;
  return (
    <div className="mt-3 rounded-xl border border-red-200 bg-surface/80 p-3">
      <p className="text-xs font-semibold text-red-900">Decisão registrada</p>
      <p className="mt-1 text-xs text-slate-700">
        <strong>{decision.decidedBy}</strong>
        {decision.decidedAt && ` · ${formatRiskDateTime(decision.decidedAt)}`}
      </p>
      <p className="mt-1 whitespace-pre-wrap text-xs text-slate-700">{decision.decision}</p>
      {decision.note && <p className="mt-1 text-[11px] text-slate-500">Observação: {decision.note}</p>}
      <p className="mt-2 text-[11px] text-red-700">
        A suspensão continua até o cenário extremo deixar de ser detectado.
      </p>
    </div>
  );
}

export function RiskProtectionPanel() {
  const { data, loading, error, refetch } = useRiskState();
  const [savedEpisode, setSavedEpisode] = useState<RiskExtremeEpisode | null>(null);
  const episodeId = data?.extreme.episode?.episodeId;

  useEffect(() => {
    setSavedEpisode(null);
  }, [episodeId]);

  if (loading && !data) {
    return (
      <section className="mb-6 rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm">
        <PanelHeader icon="shield" title="Proteções da IA" className="-mx-5 -mt-5 mb-4" />
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <span className="h-2 w-2 animate-pulse rounded-full bg-slate-300" />
          Consultando proteções da IA…
        </div>
      </section>
    );
  }

  if (error && !data) {
    return (
      <section className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-xs text-amber-800 shadow-sm">
        <PanelHeader icon="shield" title="Proteções da IA" className="-mx-5 -mt-5 mb-4" />
        <p className="font-semibold">Proteções da IA indisponíveis</p>
        <p className="mt-1">{error}</p>
        <button className="mt-2 font-semibold underline" onClick={refetch} type="button">Tentar novamente</button>
      </section>
    );
  }

  if (!data) return null;

  const { extreme, telemetry, alerts, gates, recommendations } = data;
  const episode = savedEpisode ?? extreme.episode;
  const causes = extreme.causes.length > 0 ? extreme.causes : episode?.causes ?? [];
  const active = extreme.active;
  const pending = episode?.humanDecision.status === "pending";

  return (
    <section className={clsx(
      "mb-6 rounded-2xl border bg-surface p-5 shadow-sm animate-fade-in",
      active ? "border-red-300" : "border-slate-200",
    )}>
      <PanelHeader icon="shield" title="Proteções da IA" className="-mx-5 -mt-5 mb-4">
        <span className={clsx(
          "rounded-full border px-2 py-0.5 text-[11px] font-semibold",
          active ? "border-red-200 bg-red-100 text-red-800" : "border-emerald-200 bg-emerald-50 text-emerald-800",
        )}>
          {active ? "Recomendações suspensas" : "Operação normal"}
        </span>
      </PanelHeader>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="mt-1 max-w-2xl text-xs text-slate-500">
          Referência determinística do risco por doca. Ela é a autoridade sobre alertas e suspensão; uma estratégia externa, quando configurada, roda apenas em paralelo para comparação.
        </p>
        <div className="text-right">
          <p className={clsx("text-xs font-semibold", telemetry.status === "healthy" ? "text-emerald-700" : telemetry.status === "stale" ? "text-amber-700" : "text-red-700")}>
            {telemetryLabel(telemetry.status, telemetry.ageMinutes)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Referência determinística · versão {data.strategy.version}
          </p>
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
          A última atualização falhou. Exibindo os dados anteriores. <button className="font-semibold underline" onClick={refetch} type="button">Atualizar</button>
        </div>
      )}

      {active ? (
        <div className="mt-4 rounded-xl border border-red-300 bg-red-50 p-4">
          <div className="flex items-start gap-2">
            <span className="mt-1 h-2.5 w-2.5 flex-none animate-pulse rounded-full bg-red-600" />
            <div>
              <h3 className="text-sm font-semibold text-red-900">Cenário extremo detectado</h3>
              <p className="mt-1 text-xs text-red-800">
                As recomendações de contêiner estão suspensas. A coordenação precisa registrar uma decisão humana.
              </p>
              {causes.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-red-800">
                  {causes.map((cause, index) => <li key={`${cause.code}-${index}`}>• {describeRiskCause(cause)}</li>)}
                </ul>
              )}
              <p className="mt-2 text-[11px] text-red-700">
                {episode
                  ? `Ocorrência aberta em ${formatRiskDateTime(episode.openedAt)}`
                  : "Ocorrência em preparação. Atualize em alguns instantes para registrar a decisão."}
              </p>
            </div>
          </div>
          {episode && pending && <DecisionForm episode={episode} onRefresh={refetch} onSaved={setSavedEpisode} />}
          {episode && !pending && <RecordedDecision episode={episode} />}
          {!episode && (
            <button className="mt-3 rounded-lg border border-red-300 bg-surface px-3 py-1.5 text-xs font-semibold text-red-800" onClick={refetch} type="button">
              Atualizar ocorrência
            </button>
          )}
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
          <p className="text-xs font-semibold text-emerald-900">Nenhum cenário extremo ativo</p>
          <p className="mt-0.5 text-[11px] text-emerald-800">
            {recommendations.suspended ? "As recomendações continuam suspensas por segurança." : "As recomendações seguem disponíveis."}
          </p>
        </div>
      )}

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-800">Alertas abertos</h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">{alerts.open.length}</span>
          </div>
          {alerts.open.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">Nenhum alerta aberto.</p>
          ) : (
            <ul className="mt-2 space-y-2">{alerts.open.map(alert => <AlertRow alert={alert} key={alert.alertId} onSaved={refetch} />)}</ul>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-800">Registro de decisões</h3>
            <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-semibold", data.monitor.log.degraded ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600")}>
              {data.monitor.log.degraded || data.monitor.log.mode === "degraded" ? "Degradado" : ({ persistent: "Persistente", memory: "Memória" }[data.monitor.log.mode] ?? "Indisponível")}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {data.monitor.log.records} registro(s) nesta sessão.
            {data.monitor.log.droppedRecords > 0 && ` ${data.monitor.log.droppedRecords} descartado(s) pela retenção.`}
          </p>
          {data.monitor.lastFailureAt && (
            <p className="mt-1 text-[11px] text-amber-700">Última falha do monitor: {formatRiskDateTime(data.monitor.lastFailureAt)}</p>
          )}
        </div>
      </div>

      <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
          <h3 className="text-xs font-semibold text-slate-800">Referência por doca</h3>
          <span className="text-[11px] text-slate-400">Leitura {data.tick}</span>
        </div>
        {gates.length === 0 ? (
          <p className="px-3 py-4 text-xs text-slate-500">Aguardando leitura das docas.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-surface text-[11px] uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-semibold">Doca</th>
                  <th className="px-3 py-2 font-semibold">Risco</th>
                  <th className="px-3 py-2 font-semibold">Pontuação</th>
                  <th className="px-3 py-2 font-semibold">Confiança</th>
                  <th className="px-3 py-2 font-semibold">Causa principal</th>
                  <th className="px-3 py-2 font-semibold">Permanência na doca (SLA-2)</th>
                  <th className="px-3 py-2 font-semibold">Leitura</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gates.map(gate => (
                  <tr key={gate.gateId}>
                    <td className="px-3 py-2 font-semibold text-slate-800">{formatGateName(gate.gateId)}</td>
                    <td className="px-3 py-2">
                      <span className={clsx("rounded-full border px-2 py-0.5 text-[11px] font-semibold", gate.level ? LEVEL_STYLES[gate.level] : "border-slate-200 bg-slate-50 text-slate-500")}>
                        {riskLevelLabel(gate.level)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-700">{gate.score === null ? "—" : `${displayRiskPercent(gate.score)}%`}</td>
                    <td className="px-3 py-2 text-slate-700">{Math.round(gate.confidence.value * 100)}%</td>
                    <td className="px-3 py-2 text-slate-700">{gate.primaryCause ? alertCauseLabel(gate.primaryCause) : "—"}</td>
                    <td className="px-3 py-2 text-slate-700">{describePrediction(gate.prediction)}</td>
                    <td className="max-w-[240px] px-3 py-2 text-slate-500">{gate.notice ?? (gate.status === "unavailable" ? "Previsão indisponível" : "Sem aviso")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
