"use client";

import { PanelHeader } from "@/components/ui/PanelHeader";
import { useEffect, useRef } from "react";
import type { Order } from "@/types";
import { topOrdersByWeight } from "@/lib/stats";
import { useTheme } from "@/hooks/useTheme";

interface WeightChartProps {
  orders: Order[];
}

export function WeightChart({ orders }: WeightChartProps) {
  const dark = useTheme() === "dark";
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chartRef  = useRef<any>(null);

  useEffect(() => {
    if (!canvasRef.current || orders.length === 0) return;

    const data = topOrdersByWeight(orders, 8);

    async function init() {
      const { Chart, registerables } = await import("chart.js");
      Chart.register(...registerables);

      if (chartRef.current) chartRef.current.destroy();

      chartRef.current = new Chart(canvasRef.current!, {
        type: "bar",
        data: {
          labels: data.map((d) => d.label),
          datasets: [
            {
              label:           "Peso (kg)",
              data:            data.map((d) => d.weight),
              backgroundColor: dark ? "rgba(96, 165, 250, 0.25)" : "rgba(37, 99, 235, 0.12)",
              borderColor:     dark ? "rgba(96, 165, 250, 0.9)" : "rgba(37, 99, 235, 0.75)",
              borderWidth:     1.5,
              borderRadius:    4,
              borderSkipped:   false,
            },
          ],
        },
        options: {
          indexAxis:   "y",
          responsive:  true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (ctx) => ` ${Number(ctx.parsed.x).toFixed(1)} kg`,
              },
            },
          },
          scales: {
            x: {
              grid:   { color: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.04)" },
              border: { display: false },
              ticks: {
                font:  { size: 10 },
                color: dark ? "#a3b1c6" : "#94a3b8",
                callback: (v) => {
                  const n = Number(v);
                  return n >= 1000 ? `${(n / 1000).toFixed(1)}t` : `${n}kg`;
                },
              },
            },
            y: {
              grid:   { display: false },
              border: { display: false },
              ticks: { font: { size: 10 }, color: dark ? "#c3cddb" : "#64748b" },
            },
          },
        },
      });
    }

    init();
    return () => { if (chartRef.current) chartRef.current.destroy(); };
  }, [orders, dark]);

  const chartHeight = Math.max(orders.slice(0, 8).length * 40 + 60, 200);

  return (
    <div className="bg-surface rounded-2xl border border-slate-200 shadow-sm p-4">
      <PanelHeader title="Peso por Pedido" icon="weight" className="-mx-4 -mt-4 mb-3" />
      <p className="text-xs text-slate-400 mb-4">Pedidos com maior peso</p>
      <div className="relative min-w-0 overflow-hidden" style={{ height: chartHeight }}>
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}