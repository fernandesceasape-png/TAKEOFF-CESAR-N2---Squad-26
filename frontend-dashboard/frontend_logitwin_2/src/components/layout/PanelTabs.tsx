"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

const topics = ["Todos", "Administração", "Descarga", "Controle", "Dados"] as const;
type Topic = typeof topics[number];
const storageKey = "logitwin.topico";

export function usePanelTopic() {
  const [topic, setTopic] = useState<Topic>("Todos");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      const storedTopic = topics.find(item => item === saved);
      if (storedTopic) setTopic(storedTopic);
    } catch {
      // O navegador pode restringir o armazenamento local.
    }
  }, []);

  function selectTopic(next: Topic) {
    setTopic(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // A seleção continua disponível nesta página.
    }
  }

  return { topic, selectTopic };
}

export function PanelTabs({ topic, onChange }: { topic: Topic; onChange: (value: Topic) => void }) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = (index + 1) % topics.length; break;
      case "ArrowLeft": next = (index + topics.length - 1) % topics.length; break;
      case "Home": next = 0; break;
      case "End": next = topics.length - 1; break;
      default: return;
    }
    event.preventDefault();
    onChange(topics[next]);
    buttons.current[next]?.focus();
  }

  return (
    <div role="tablist" aria-label="Tópicos do painel" className="mb-5 flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1">
      {topics.map((item, index) => (
        <button key={item} type="button" role="tab" id={`topico-${item}`} aria-controls="paineis"
          aria-selected={topic === item} tabIndex={topic === item ? 0 : -1}
          ref={element => { buttons.current[index] = element; }}
          onClick={() => onChange(item)} onKeyDown={event => navigate(event, index)}
          className={`shrink-0 rounded-lg px-4 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-500 ${topic === item ? "bg-navy-900 text-white" : "text-slate-700 hover:bg-slate-100"}`}>
          {item}
        </button>
      ))}
    </div>
  );
}
