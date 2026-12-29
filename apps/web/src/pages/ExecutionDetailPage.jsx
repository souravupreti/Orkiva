import { useState, useEffect, useCallback, useMemo } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import {
  getFriendlyStatusLabel,
  getFriendlyStepSentence
} from "../lib/workflow-ui.js";

export default function ExecutionDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { canEditWorkflows } = useAuth();
  const [execution, setExecution] = useState(null);
  const [steps, setSteps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [replaying, setReplaying] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [exRes, stepsRes] = await Promise.all([
        apiRequest(`/executions/${id}`),
        apiRequest(`/executions/${id}/steps`)
      ]);
      setExecution(exRes.data);
      setSteps(stepsRes.data || []);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  useEffect(() => {
    if (
      !execution ||
      (execution.status !== "PENDING" && execution.status !== "RUNNING")
    ) {
      return;
    }
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [execution, load]);

  const timelineEntries = useMemo(() => {
    const items = steps.map((step) => ({
      key: step.id,
      nodeId: step.nodeId,
      nodeType: step.nodeType,
      status: step.status,
      output: step.output,
      error: step.error,
      durationMs: step.durationMs
    }));

    // Include skipped conditional branches recorded in executionLogs
    const seenNodeIds = new Set(items.map((item) => item.nodeId));
    const logs = execution?.output?.executionLogs;
    if (Array.isArray(logs)) {
      logs.forEach((log, idx) => {
        if (log?.status === "SKIPPED" && !seenNodeIds.has(log.nodeId)) {
          items.push({
            key: `skipped-${log.nodeId}-${idx}`,
            nodeId: log.nodeId,
            nodeType: log.nodeType,
            status: "SKIPPED",
            output: null,
            error: null,
            durationMs: null
          });
        }
      });
    }

    return items;
  }, [steps, execution]);

  const handleCancel = async () => {
    setError("");
    try {
      await apiRequest(`/executions/${id}/cancel`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleReplay = async () => {
    setError("");
    setReplaying(true);
    try {
      const res = await apiRequest(`/executions/${id}/replay`, { method: "POST" });
      navigate(`/executions/${res.data.executionId}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setReplaying(false);
    }
  };

  if (loading) {
    return <div className="card muted">Loading execution details...</div>;
  }

  return (
    <div className="stack">
      <div className="page-header" style={{ marginBottom: 4 }}>
        <div className="row">
          <Link to="/executions" className="btn btn-sm">
            ← Back
          </Link>
          <h1 style={{ fontSize: 20 }}>Run Details</h1>
          {execution && (
            <span className={`badge badge-${execution.status}`}>
              {getFriendlyStatusLabel(execution.status)}
            </span>
          )}
          {execution?.telemetry?.llmStepCount > 0 && (
            <span
              className="badge badge-role"
              title={`Prompt: ${execution.telemetry.promptTokens} | Completion: ${execution.telemetry.completionTokens} | LLM steps: ${execution.telemetry.llmStepCount}`}
            >
              {execution.telemetry.totalTokens} tokens · $
              {Number(execution.telemetry.estimatedCostUsd).toFixed(6)}
            </span>
          )}
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={load}>
            Refresh
          </button>
          {canEditWorkflows && execution && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={replaying}
              onClick={handleReplay}
            >
              {replaying ? "Replaying..." : "Run Again"}
            </button>
          )}
          {canEditWorkflows &&
            execution &&
            (execution.status === "PENDING" ||
              execution.status === "RUNNING") && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={handleCancel}
              >
                Cancel Run
              </button>
            )}
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {execution && (
        <>
          {/* Plain-English Summary Timeline */}
          <div className="card stack">
            <div className="row space-between">
              <div>
                <h2 style={{ margin: 0, fontSize: 16 }}>Summary Timeline</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  <Link to={`/workflows/${execution.workflowId}`}>
                    Open Workflow
                  </Link>
                  {" · "}
                  Started{" "}
                  {execution.startedAt
                    ? new Date(execution.startedAt).toLocaleString()
                    : "queued"}
                  {execution.completedAt && (
                    <>
                      {" · "}Finished{" "}
                      {new Date(execution.completedAt).toLocaleString()}
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowTechnical((prev) => !prev)}
              >
                {showTechnical ? "Hide Technical Details" : "Show Technical Details"}
              </button>
            </div>

            {execution.error && (
              <div className="alert alert-error" style={{ marginBottom: 0 }}>
                {execution.error}
              </div>
            )}

            {timelineEntries.length === 0 ? (
              <div className="muted">Waiting for steps to start...</div>
            ) : (
              <div className="timeline">
                {timelineEntries.map((entry) => (
                  <div key={entry.key} className="timeline-item">
                    <span className={`timeline-dot ${entry.status}`} />
                    <div style={{ flex: 1 }}>
                      <div className="row space-between">
                        <div style={{ fontSize: 14 }}>
                          <strong>{getFriendlyStatusLabel(entry.status)}</strong>
                          {" · "}
                          {getFriendlyStepSentence(entry)}
                        </div>
                        {entry.durationMs !== null && (
                          <span className="muted" style={{ fontSize: 12 }}>
                            {entry.durationMs}ms
                          </span>
                        )}
                      </div>
                      {entry.error && (
                        <div
                          className="muted"
                          style={{ color: "var(--danger)", fontSize: 12, marginTop: 4 }}
                        >
                          {entry.error}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Expandable Raw Technical Details */}
          {showTechnical && (
            <div className="stack">
              <div className="card stack">
                <h3 style={{ margin: 0, fontSize: 15 }}>
                  Raw Execution Payload (ID: {id})
                </h3>
                <div className="form-field">
                  <label>Input</label>
                  <pre className="json-view">
                    {JSON.stringify(execution.input, null, 2)}
                  </pre>
                </div>
                <div className="form-field">
                  <label>Output</label>
                  <pre className="json-view">
                    {JSON.stringify(execution.output, null, 2)}
                  </pre>
                </div>
              </div>

              <h2 style={{ margin: "4px 0 0", fontSize: 16 }}>
                Technical Step Logs ({steps.length})
              </h2>

              {steps.length === 0 ? (
                <div className="card muted">No step logs recorded yet.</div>
              ) : (
                <div className="stack">
                  {steps.map((step) => (
                    <div key={step.id} className="card stack">
                      <div className="row space-between">
                        <div className="row">
                          <strong>{step.nodeId}</strong>
                          <span className="muted">({step.nodeType})</span>
                          <span className={`badge badge-${step.status}`}>
                            {step.status}
                          </span>
                        </div>
                        <div className="muted">
                          Attempt {step.attempt} ·{" "}
                          {step.durationMs !== null ? `${step.durationMs}ms` : "—"}
                        </div>
                      </div>
                      {step.error && (
                        <div className="alert alert-error" style={{ marginBottom: 0 }}>
                          {step.error}
                        </div>
                      )}
                      <div className="form-field">
                        <label>Input</label>
                        <pre className="json-view">
                          {JSON.stringify(step.input, null, 2)}
                        </pre>
                      </div>
                      <div className="form-field">
                        <label>Output</label>
                        <pre className="json-view">
                          {JSON.stringify(step.output, null, 2)}
                        </pre>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
