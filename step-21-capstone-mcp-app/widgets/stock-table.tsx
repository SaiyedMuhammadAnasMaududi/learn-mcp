import { useApp, useHostStyleVariables } from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

interface StockRow {
  id: string;
  sku: string;
  name: string;
  on_hand: number;
  reorder_point: number;
}

function StockTableApp() {
  const [items, setItems] = useState<StockRow[]>([]);
  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomInventoryTable", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as { items?: StockRow[] } | undefined;
        if (sc?.items) setItems(sc.items);
      };
    },
  });
  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Stockroom Inventory...</div>;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "12px" }}>
      <h2 style={{ margin: "0 0 10px", fontSize: "16px" }}>Stockroom Inventory</h2>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">SKU</th>
            <th align="left">Product</th>
            <th align="right">On Hand</th>
            <th align="right">Reorder Pt</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const low = item.on_hand <= item.reorder_point;
            return (
              <tr key={item.id} style={{ borderTop: "1px solid #ddd" }}>
                <td>{item.sku}</td>
                <td>{item.name}</td>
                <td align="right" style={{ color: low ? "#b91c1c" : "inherit", fontWeight: low ? 600 : 400 }}>
                  {item.on_hand}
                </td>
                <td align="right">{item.reorder_point}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<StockTableApp />);
