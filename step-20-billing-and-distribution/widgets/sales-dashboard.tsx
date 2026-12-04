import {
  useApp,
  useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

interface DashboardData {
  focus: string;
  kpis: {
    totalOrders: number;
    revenueCents: number;
    draftItems: number;
  };
  recentOrders: Array<{ id: string; customer_name?: string; status?: string }>;
}

function SalesDashboardApp() {
  const [data, setData] = useState<DashboardData | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomSalesDashboard", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as DashboardData | undefined;
        if (sc?.kpis) setData(sc);
      };
    },
  });

  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Stockroom Dashboard...</div>;
  if (!data) return <div>Waiting for dashboard data...</div>;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "12px", display: "grid", gap: "12px" }}>
      <h2 style={{ margin: 0, fontSize: "16px" }}>
        Stockroom Sales Dashboard ({data.focus})
      </h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px" }}>
        <div style={{ border: "1px solid #ddd", borderRadius: "6px", padding: "8px" }}>
          <div style={{ fontSize: "11px", color: "#666" }}>Orders</div>
          <div style={{ fontSize: "18px", fontWeight: 600 }}>{data.kpis.totalOrders}</div>
        </div>
        <div style={{ border: "1px solid #ddd", borderRadius: "6px", padding: "8px" }}>
          <div style={{ fontSize: "11px", color: "#666" }}>Revenue</div>
          <div style={{ fontSize: "18px", fontWeight: 600 }}>
            {(data.kpis.revenueCents / 100).toFixed(2)}
          </div>
        </div>
        <div style={{ border: "1px solid #ddd", borderRadius: "6px", padding: "8px" }}>
          <div style={{ fontSize: "11px", color: "#666" }}>Draft Items</div>
          <div style={{ fontSize: "18px", fontWeight: 600 }}>{data.kpis.draftItems}</div>
        </div>
      </div>
      <section>
        <h3 style={{ margin: "0 0 6px", fontSize: "13px" }}>Recent Orders</h3>
        <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "13px" }}>
          {data.recentOrders.map((o) => (
            <li key={o.id}>
              {o.id} — {o.customer_name ?? "Customer"} ({o.status ?? "pending"})
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<SalesDashboardApp />);
}
