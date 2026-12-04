import { useApp, useHostStyleVariables } from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

function ReorderFormApp() {
  const [supplierId, setSupplierId] = useState("sup-1");
  const [productId, setProductId] = useState("prod-rice");
  const [quantity, setQuantity] = useState(50);
  const [status, setStatus] = useState<string | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomReorderForm", version: "0.1.0" },
    capabilities: {},
  });
  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Reorder Form...</div>;

  return (
    <form
      style={{ fontFamily: "system-ui, sans-serif", padding: "12px", display: "grid", gap: "8px", maxWidth: "340px" }}
      onSubmit={async (e) => {
        e.preventDefault();
        setStatus("Creating PO...");
        const res = await app?.callServerTool({
          name: "create_purchase_order",
          arguments: { supplierId, items: [{ productId, quantity }] },
        });
        const first = res?.content?.find((c) => c.type === "text");
        setStatus(first && "text" in first ? first.text : "PO submitted.");
      }}
    >
      <h2 style={{ margin: 0, fontSize: "16px" }}>Reorder Purchase Order</h2>
      <label>Supplier ID<input value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required style={{ display: "block", width: "100%" }} /></label>
      <label>Product ID<input value={productId} onChange={(e) => setProductId(e.target.value)} required style={{ display: "block", width: "100%" }} /></label>
      <label>Quantity<input type="number" min={1} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} required style={{ display: "block", width: "100%" }} /></label>
      <button type="submit">Create Purchase Order</button>
      {status && <p role="status">{status}</p>}
    </form>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<ReorderFormApp />);
