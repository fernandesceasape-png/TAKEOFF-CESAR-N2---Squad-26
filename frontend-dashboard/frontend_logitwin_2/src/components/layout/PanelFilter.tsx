"use client";

import { useEffect, useState } from "react";
import { PanelIcon } from "@/components/ui/PanelHeader";
import { panels, parseHiddenPanels, togglePanel, type PanelId } from "@/lib/panels";

const storageKey = "logitwin.paineis-ocultos";

export function usePanelFilter() {
  const [hidden, setHidden] = useState<PanelId[]>([]);

  useEffect(() => {
    try {
      setHidden(parseHiddenPanels(localStorage.getItem(storageKey)));
    } catch {
      // O navegador pode restringir o armazenamento local.
    }
  }, []);

  function update(next: PanelId[]) {
    setHidden(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // A seleção continua disponível nesta página.
    }
  }

  return {
    hidden,
    toggle: (id: PanelId) => update(togglePanel(hidden, id)),
    showAll: () => update([]),
  };
}

type PanelFilterProps = {
  hidden: PanelId[];
  onToggle: (id: PanelId) => void;
  onShowAll: () => void;
};

export function PanelFilter({ hidden, onToggle, onShowAll }: PanelFilterProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-5 rounded-xl border border-slate-200 bg-surface text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button type="button" aria-expanded={open} aria-controls="filtro-paineis" onClick={() => setOpen(!open)}
          className="flex items-center gap-2 rounded-lg px-2 py-1 font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className={`transition-transform ${open ? "rotate-90" : ""}`}>
            <path d="m9 6 6 6-6 6" />
          </svg>
          Filtrar painéis
          <span className="font-normal text-slate-500">{panels.length - hidden.length} de {panels.length} marcados</span>
        </button>
        <button type="button" onClick={onShowAll} disabled={hidden.length === 0}
          className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
          Mostrar todos
        </button>
      </div>
      <fieldset id="filtro-paineis" hidden={!open} className="border-t border-slate-200 p-3">
        <legend className="sr-only">Painéis visíveis</legend>
        <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {panels.map(panel => (
            <label key={panel.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-slate-700 hover:bg-slate-100">
              <input type="checkbox" checked={!hidden.includes(panel.id)} onChange={() => onToggle(panel.id)}
                className="h-4 w-4 shrink-0 accent-blue-600" />
              <PanelIcon name={panel.icon} />
              {panel.title}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
