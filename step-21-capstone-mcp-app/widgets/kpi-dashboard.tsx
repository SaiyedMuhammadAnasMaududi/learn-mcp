import { useApp, useHostStyleVariables } from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

interface Kpis {
  skus: number;
  lowStock: number;
  stockValueCents: number;
  pendingApproval: number;
  awaitingDelivery: number;
}

function Tile({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <div style={{ border: "1px solid #ddd", borderRadius: 8, padding: "10px 12px" }}>
      <div style={{ fontSize: 12, opacity: 0.75 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color: alert ? "#b91c1c" : "inherit" }}>{value}</div>
    </div>
  );
}

function KpiDashboardApp() {
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomKpiDashboard", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as Kpis | undefined;
        if (sc && typeof sc.skus === "number") setKpis(sc);
      };
    },
  });
  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected || !kpis) return <div>Loading inventory dashboard...</div>;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 12 }}>
      <h2 style={{ margin: "0 0 10px", fontSize: 16 }}>Inventory at a glance</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
        <Tile label="Products (SKUs)" value={String(kpis.skus)} />
        <Tile label="Low on stock" value={String(kpis.lowStock)} alert={kpis.lowStock > 0} />
        <Tile label="Stock value" value={(kpis.stockValueCents / 100).toFixed(2)} />
        <Tile label="POs awaiting approval" value={String(kpis.pendingApproval)} alert={kpis.pendingApproval > 0} />
        <Tile label="POs awaiting delivery" value={String(kpis.awaitingDelivery)} />
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<KpiDashboardApp />);
