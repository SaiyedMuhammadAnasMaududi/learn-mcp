import { useApp, useHostStyleVariables } from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

interface PoLine {
  product_id: string;
  name: string;
  quantity: number;
  unit_cost_cents: number;
}
interface PoData {
  po: { id: string; status: string; supplier_name: string; created_by: string; approved_by: string | null };
  items: PoLine[];
  totalCents: number;
}

const STATUS_LABEL: Record<string, string> = {
  pending_approval: "Waiting for approval",
  approved: "Approved, awaiting delivery",
  received: "Delivered",
  draft: "Draft",
};

const money = (cents: number) => (cents / 100).toFixed(2);

function PoCardApp() {
  const [data, setData] = useState<PoData | null>(null);
  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomPoCard", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as PoData | undefined;
        if (sc?.po) setData(sc);
      };
    },
  });
  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected || !data) return <div>Loading purchase order...</div>;

  return (
    <article style={{ fontFamily: "system-ui, sans-serif", padding: "12px", border: "1px solid #ddd", borderRadius: 8 }}>
      <header style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>{data.po.id}</h2>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{STATUS_LABEL[data.po.status] ?? data.po.status}</span>
      </header>
      <p style={{ margin: "4px 0 10px", fontSize: 13 }}>Supplier: {data.po.supplier_name}</p>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr><th align="left">Product</th><th align="right">Qty</th><th align="right">Unit</th><th align="right">Line</th></tr>
        </thead>
        <tbody>
          {data.items.map((i) => (
            <tr key={i.product_id} style={{ borderTop: "1px solid #eee" }}>
              <td>{i.name}</td>
              <td align="right">{i.quantity}</td>
              <td align="right">{money(i.unit_cost_cents)}</td>
              <td align="right">{money(i.quantity * i.unit_cost_cents)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr style={{ borderTop: "2px solid #ccc" }}><td colSpan={3}><b>Total</b></td><td align="right"><b>{money(data.totalCents)}</b></td></tr>
        </tfoot>
      </table>
    </article>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<PoCardApp />);
