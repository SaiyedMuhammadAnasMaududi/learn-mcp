import {
  useApp,
  useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

function TaskStatusApp() {
  const [taskId, setTaskId] = useState<string>("");
  const [status, setStatus] = useState<string>("working");
  const [summary, setSummary] = useState<string>("");

  const { app, isConnected, error } = useApp({
    appInfo: { name: "StockroomTaskStatus", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as
          | { taskId?: string; runId?: string; status?: string; workflowStatus?: string }
          | undefined;
        if (sc?.taskId || sc?.runId) setTaskId(sc.taskId ?? sc.runId ?? "");
        if (sc?.status || sc?.workflowStatus) {
          setStatus(sc.status ?? sc.workflowStatus ?? "working");
        }
        const firstText = result.content?.find((c) => c.type === "text");
        if (firstText && "text" in firstText) setSummary(firstText.text);
      };
    },
  });

  useHostStyleVariables(app);

  if (error) return <div role="alert">Error: {error.message}</div>;
  if (!isConnected) return <div>Loading Task Status...</div>;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "12px" }}>
      <h2 style={{ margin: "0 0 8px", fontSize: "16px" }}>
        Report Task {taskId || "(pending)"}
      </h2>
      <p>
        <strong>Status:</strong> {status}
      </p>
      {summary && <p>{summary}</p>}
      {taskId && (
        <button
          type="button"
          onClick={async () => {
            const res = await app?.callServerTool({
              name: "get_report_status",
              arguments: { runId: taskId },
            });
            const sc = res?.structuredContent as
              | { workflowStatus?: string }
              | undefined;
            if (sc?.workflowStatus) setStatus(sc.workflowStatus);
          }}
        >
          Refresh Status
        </button>
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<TaskStatusApp />);
}
