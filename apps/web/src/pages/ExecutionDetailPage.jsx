import { useState, useEffect, useCallback } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";

export default function ExecutionDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { canEditWorkflows } = useAuth();
  const [execution, setExecution] = useState(null);
  const [steps, setSteps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [replaying, setReplaying] = useState(false);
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
          <h1 style={{ fontSize: 20 }}>Execution {id.slice(0, 8)}…</h1>
          {execution && (
            <span className={`badge badge-${execution.status}`}>
              {execution.status}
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
              {replaying ? "Replaying..." : "Replay"}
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
                Cancel Execution
              </button>
            )}
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {execution && (
        <>
          <div className="card stack">
            <div className="row space-between">
              <div className="muted">
                <strong>Workflow:</strong>{" "}
                <Link to={`/workflows/${execution.workflowId}`}>
                  {execution.workflowId}
                </Link>
              </div>
              <div className="muted">
                <strong>Started:</strong>{" "}
                {execution.startedAt
                  ? new Date(execution.startedAt).toLocaleString()
                  : "—"}
                {" · "}
                <strong>Completed:</strong>{" "}
                {execution.completedAt
                  ? new Date(execution.completedAt).toLocaleString()
                  : "—"}
              </div>
            </div>

            {execution.error && (
              <div className="alert alert-error" style={{ marginBottom: 0 }}>
                {execution.error}
              </div>
            )}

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

          <h2 style={{ margin: "12px 0 4px", fontSize: 17 }}>
            Step Logs ({steps.length})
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
        </>
      )}
    </div>
  );
}
