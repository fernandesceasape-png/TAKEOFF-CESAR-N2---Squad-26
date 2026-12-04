export const topics = ["Todos", "Administração", "Descarga", "Controle", "Dados"] as const;
export type Topic = typeof topics[number];

export const panels = [
  { id: "docas", title: "Docas e risco de SLA", icon: "dock", topics: ["Descarga"] },
  { id: "protecoes", title: "Proteções da IA", icon: "shield", topics: ["Controle"] },
  { id: "recomendacoes", title: "Recomendações operacionais", icon: "route", topics: ["Descarga"] },
  { id: "alocacao", title: "Sugestões de alocação", icon: "container", topics: ["Descarga"] },
  { id: "sap", title: "Integração SAP", icon: "database", topics: ["Administração"] },
  { id: "indicadores", title: "Indicadores", icon: "gauge", topics: ["Controle"] },
  { id: "pedidos", title: "Pedidos Ativos", icon: "box", topics: ["Controle"] },
  { id: "peso", title: "Peso por Pedido", icon: "weight", topics: ["Dados"] },
  { id: "armazens", title: "Distribuição por Armazém", icon: "warehouse", topics: ["Dados"] },
  { id: "inconsistencias", title: "Inconsistências de dados", icon: "alert", topics: ["Administração", "Dados"] },
] as const;
export type PanelId = typeof panels[number]["id"];

export function isPanelVisible(id: PanelId, topic: Topic, hidden: readonly PanelId[]): boolean {
  // O filtro é uma personalização da visão "Todos": nas abas de tópico, o tópico manda.
  if (topic === "Todos") return !hidden.includes(id);
  const panelTopics: readonly Topic[] = panels.find(panel => panel.id === id)?.topics ?? [];
  return panelTopics.includes(topic);
}

export function togglePanel(hidden: readonly PanelId[], id: PanelId): PanelId[] {
  return hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id];
}

// Guarda os ocultos, e não os visíveis: um painel criado depois já nasce visível.
export function parseHiddenPanels(saved: string | null): PanelId[] {
  try {
    const value: unknown = JSON.parse(saved ?? "[]");
    if (!Array.isArray(value)) return [];
    return panels.filter(panel => value.includes(panel.id)).map(panel => panel.id);
  } catch {
    return [];
  }
}
