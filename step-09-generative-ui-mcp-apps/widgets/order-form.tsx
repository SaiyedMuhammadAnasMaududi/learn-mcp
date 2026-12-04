import {
  useApp,
  useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

function OrderFormApp() {
  const [customerId, setCustomerId] = useState("cust-kf");
  const [productId, setProductId] = useState("prod-rice");
  const [quantity, setQuantity] = useState(1);
  const [status, setStatus] = useState<string | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomOrderForm", version: "0.1.0" },
    capabilities: {},
  });

  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Order Form...</div>;

  return (
    <form
      style={{
        fontFamily: "system-ui, sans-serif",
        padding: "12px",
        display: "grid",
        gap: "10px",
        maxWidth: "360px",
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        setStatus("Submitting...");
        const today = new Date().toISOString().slice(0, 10);
        const res = await app?.callServerTool({
          name: "create_order",
          arguments: {
            customerId,
            orderDate: today,
            items: [{ productId, quantity }],
          },
        });
        const firstText = res?.content?.find((c) => c.type === "text");
        setStatus(
          firstText && "text" in firstText ? firstText.text : "Submitted.",
        );
      }}
    >
      <h2 style={{ margin: 0, fontSize: "16px" }}>New Sales Order</h2>
      <label>
        Customer ID
        <input
          value={customerId}
          onChange={(e) => setCustomerId(e.target.value)}
          required
          style={{ display: "block", width: "100%" }}
        />
      </label>
      <label>
        Product ID
        <input
          value={productId}
          onChange={(e) => setProductId(e.target.value)}
          required
          style={{ display: "block", width: "100%" }}
        />
      </label>
      <label>
        Quantity
        <input
          type="number"
          min={1}
          value={quantity}
          onChange={(e) => setQuantity(Number(e.target.value))}
          required
          style={{ display: "block", width: "100%" }}
        />
      </label>
      <button type="submit">Create Order</button>
      {status && <p role="status">{status}</p>}
    </form>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<OrderFormApp />);
}
