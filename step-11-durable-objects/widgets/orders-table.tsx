import {
  useApp,
  useDocumentTheme,
  useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

interface OrderRow {
  id: string;
  customer_name?: string;
  order_date?: string;
  status?: string;
  total_cents?: number;
}

function OrdersTableApp() {
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomOrdersTable", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as
          | { orders?: OrderRow[] }
          | undefined;
        if (sc?.orders) {
          setOrders(sc.orders);
        }
      };
    },
  });

  useHostStyleVariables(app);
  const theme = useDocumentTheme();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Stockroom Orders...</div>;

  const visible =
    statusFilter === "all"
      ? orders
      : orders.filter((o) => o.status === statusFilter);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "12px" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "10px",
        }}
      >
        <h2 style={{ margin: 0, fontSize: "16px" }}>Stockroom Orders</h2>
        <div style={{ display: "flex", gap: "8px" }}>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="confirmed">Confirmed</option>
            <option value="fulfilled">Fulfilled</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            onClick={async () => {
              const res = await app?.callServerTool({
                name: "list_orders",
                arguments: { limit: 10 },
              });
              const sc = res?.structuredContent as
                | { orders?: OrderRow[] }
                | undefined;
              if (sc?.orders) setOrders(sc.orders);
            }}
          >
            Refresh
          </button>
        </div>
      </header>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">Order</th>
            <th align="left">Customer</th>
            <th align="left">Date</th>
            <th align="left">Status</th>
            <th align="right">Total</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((o) => (
            <tr key={o.id} style={{ borderTop: "1px solid #ddd" }}>
              <td>{o.id}</td>
              <td>{o.customer_name ?? "-"}</td>
              <td>{o.order_date ?? "-"}</td>
              <td>{o.status ?? "-"}</td>
              <td align="right">
                {((Number(o.total_cents ?? 0)) / 100).toFixed(2)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<OrdersTableApp />);
}
