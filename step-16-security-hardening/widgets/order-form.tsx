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
  // Set when the server wants a yes: what will happen, and what to send back.
  const [pending, setPending] = useState<{
    summary: string;
    confirmationToken: string;
    typeToConfirm: string;
    order: Record<string, unknown>;
  } | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomOrderForm", version: "0.1.0" },
    capabilities: {},
  });

  useHostStyleVariables(app);

  const send = async (order: Record<string, unknown>, confirmation = {}) => {
    setStatus("Submitting...");
    setPending(null);
    const res = await app?.callServerTool({
      name: "create_order",
      arguments: { ...order, ...confirmation },
    });
    const ask = res?.structuredContent as
      | { status?: string; summary?: string; confirmationToken?: string; typeToConfirm?: string }
      | undefined;
    if (ask?.status === "confirmation_required" && ask.confirmationToken) {
      setStatus(null);
      setPending({
        summary: ask.summary ?? "",
        confirmationToken: ask.confirmationToken,
        typeToConfirm: ask.typeToConfirm ?? "",
        order,
      });
      return;
    }
    const firstText = res?.content?.find((c) => c.type === "text");
    setStatus(firstText && "text" in firstText ? firstText.text : "Submitted.");
  };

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
        await send({
          customerId,
          orderDate: new Date().toISOString().slice(0, 10),
          items: [{ productId, quantity }],
        });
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
          max={10000}
          value={quantity}
          onChange={(e) => setQuantity(Number(e.target.value))}
          required
          style={{ display: "block", width: "100%" }}
        />
      </label>
      <button type="submit">Create Order</button>
      {pending && (
        <div role="alert">
          {/* React shows this as plain text, so a customer name can't add markup. */}
          <p>{pending.summary}</p>
          <button
            type="button"
            onClick={() =>
              send(pending.order, {
                confirmationToken: pending.confirmationToken,
                confirmationText: pending.typeToConfirm,
              })
            }
          >
            Yes, create this order
          </button>{" "}
          <button type="button" onClick={() => setPending(null)}>
            Cancel
          </button>
        </div>
      )}
      {status && <p role="status">{status}</p>}
    </form>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<OrderFormApp />);
}
