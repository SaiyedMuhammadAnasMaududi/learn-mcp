import {
  useApp,
  useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

interface SummaryRow {
  key: string;
  label?: string;
  revenue_cents?: number;
}

function SalesChartApp() {
  const [groupBy, setGroupBy] = useState<string>("month");
  const [rows, setRows] = useState<SummaryRow[]>([]);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomSalesChart", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as
          | { groupBy?: string; rows?: SummaryRow[] }
          | undefined;
        if (sc?.groupBy) setGroupBy(sc.groupBy);
        if (sc?.rows) setRows(sc.rows);
      };
    },
  });

  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Sales Chart...</div>;

  const maxRev = Math.max(1, ...rows.map((r) => Number(r.revenue_cents ?? 0)));

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "12px" }}>
      <h2 style={{ margin: "0 0 12px", fontSize: "16px" }}>
        Sales Revenue by {groupBy}
      </h2>
      <div style={{ display: "grid", gap: "8px" }}>
        {rows.map((r) => {
          const val = Number(r.revenue_cents ?? 0);
          const pct = Math.round((val / maxRev) * 100);
          return (
            <div key={r.key}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px" }}>
                <span>{r.label ?? r.key}</span>
                <span>{(val / 100).toFixed(2)}</span>
              </div>
              <div style={{ background: "#e5e7eb", height: "10px", borderRadius: "4px" }}>
                <div
                  style={{
                    width: `${pct}%`,
                    background: "#2563eb",
                    height: "100%",
                    borderRadius: "4px",
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<SalesChartApp />);
}
