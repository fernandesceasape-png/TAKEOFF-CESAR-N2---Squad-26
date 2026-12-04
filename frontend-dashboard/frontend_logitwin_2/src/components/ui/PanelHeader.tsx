import type { ReactNode } from "react";

const icons = {
  dock: "M2 5h13v11H2z M15 9h4l3 4v3h-7 M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M21 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  shield: "M12 3 4 6v5c0 5 3.5 8 8 10 4.5-2 8-5 8-10V6z M8.5 12l2.5 2.5 4.5-5",
  route: "M5 17V9a4 4 0 0 1 4-4h9 M15 2l3 3-3 3 M19 11v4a4 4 0 0 1-4 4H8 M8 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  database: "M21 6c0 4-18 4-18 0s18-4 18 0z M3 6v12c0 4 18 4 18 0V6 M3 12c0 4 18 4 18 0",
  alert: "M12 3 2 21h20z M12 9v5 M12 17v.5",
  box: "m12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10",
  container: "M2 6h20v12H2z M6 9v6 M10 9v6 M14 9v6 M18 9v6",
  gauge: "M4 18a9 9 0 1 1 16 0 M12 14l4-5 M12 15v-.5",
  weight: "M4 20V4 M4 20h17 M8 16v-4 M13 16V8 M18 16V5",
  warehouse: "M2 10l10-7 10 7 M4 9v12h16V9 M8 21v-8h8v8",
};

export function PanelIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" className="shrink-0">
      <path d={icons[name]} />
    </svg>
  );
}

type PanelHeaderProps = {
  title: string;
  icon: keyof typeof icons;
  id?: string;
  children?: ReactNode;
  className?: string;
};

export function PanelHeader({ title, icon, id, children, className = "" }: PanelHeaderProps) {
  return (
    <header className={`flex flex-wrap items-center gap-3 rounded-t-xl border-b border-navy-700 bg-navy-900 px-4 py-3 text-white sm:px-5 ${className}`}>
      <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-white/10">
        <PanelIcon name={icon} />
      </span>
      <h2 id={id} className="text-sm sm:text-base font-semibold">{title}</h2>
      {children && <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">{children}</div>}
    </header>
  );
}
