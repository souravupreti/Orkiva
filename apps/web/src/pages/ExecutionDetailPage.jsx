import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { apiRequest, computeBackoffDelayMs } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";

const BASE_POLL_MS = 3000;
import {
  getFriendlyStatusLabel,
  getFriendlyStepSentence,
  getFriendlyNodeMeta,
  groupTimelineEntries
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
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [error, setError] = useState("");
  const inFlightRef = useRef(false);
  const backoffAttemptRef = useRef(0);
  const retryAfterRef = useRef(null);
  const abortRef = useRef(null);

  const toggleGroup = (key) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const load = useCallback(async ({ silent = false } = {}) => {
    if (inFlightRef.current && silent) return;
    inFlightRef.current = true;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const [exRes, stepsRes] = await Promise.all([
        apiRequest(`/executions/${id}`, { signal: controller.signal }),
        apiRequest(`/executions/${id}/steps`, { signal: controller.signal })
      ]);
      setExecution(exRes.data);
      setSteps(stepsRes.data || []);
      backoffAttemptRef.current = 0;
      retryAfterRef.current = null;
      setError("");
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (err?.status === 429) {
        retryAfterRef.current = err.retryAfterMs || null;
        backoffAttemptRef.current = Math.min(backoffAttemptRef.current + 1, 5);
        return; // Debounced toast notifies user
      }
      setError(err.message);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
    return () => {
      abortRef.current?.abort();
    };
  }, [load]);

  // Non-overlapping, visibility-aware polling with 429 exponential backoff + jitter
  useEffect(() => {
    if (
      !execution ||
      (execution.status !== "PENDING" && execution.status !== "RUNNING")
    ) {
      return;
    }

    let cancelled = false;
    let timer = null;

    const scheduleNext = () => {
      if (cancelled) return;
      const delay =
        backoffAttemptRef.current > 0
          ? computeBackoffDelayMs(backoffAttemptRef.current - 1, retryAfterRef.current)
          : BASE_POLL_MS;
      timer = setTimeout(async () => {
        if (cancelled) return;
        if (document.hidden || inFlightRef.current) {
          scheduleNext();
          return;
        }
        await load({ silent: true });
        scheduleNext();
      }, delay);
    };

    const onVisibilityChange = () => {
      if (!document.hidden && !cancelled && !inFlightRef.current) {
        if (timer) clearTimeout(timer);
        load({ silent: true }).finally(scheduleNext);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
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

  const groupedTimeline = useMemo(
    () => groupTimelineEntries(timelineEntries),
    [timelineEntries]
  );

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

            {groupedTimeline.length === 0 ? (
              <div className="muted">Waiting for steps to start...</div>
            ) : (
              <div className="timeline">
                {groupedTimeline.map((row) => {
                  if (row.kind === "single") {
                    const entry = row.entry;
                    return (
                      <div key={row.key} className="timeline-item">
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
                    );
                  }

                  const isExpanded = expandedGroups.has(row.key);
                  const stepLabel = getFriendlyNodeMeta(row.nodeType, row.nodeId).label;
                  const summaryText =
                    row.failedCount > 0
                      ? `Repeated ${row.count} times (${row.completedCount} completed, ${row.failedCount} failed)`
                      : `Repeated ${row.count} times`;

                  return (
                    <div key={row.key} className="timeline-item" style={{ flexDirection: "column", gap: 8 }}>
                      <div className="row space-between" style={{ width: "100%" }}>
                        <div className="row" style={{ gap: 10 }}>
                          <span className={`timeline-dot ${row.status}`} style={{ marginTop: 0 }} />
                          <div style={{ fontSize: 14 }}>
                            <strong>{getFriendlyStatusLabel(row.status)}</strong>
                            {" · "}
                            {stepLabel} — {summaryText}
                          </div>
                        </div>
                        <div className="row" style={{ gap: 8 }}>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {row.totalDurationMs}ms total
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => toggleGroup(row.key)}
                          >
                            {isExpanded ? "Hide items" : `Expand ${row.count} items`}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div
                          className="stack"
                          style={{
                            width: "100%",
                            gap: 6,
                            paddingLeft: 18,
                            borderLeft: "2px solid var(--border)"
                          }}
                        >
                          {row.items.map((item, idx) => (
                            <div key={item.key} className="row space-between" style={{ fontSize: 13 }}>
                              <div>
                                <span className="muted" style={{ marginRight: 6 }}>
                                  #{idx + 1}
                                </span>
                                <strong>{getFriendlyStatusLabel(item.status)}</strong>
                                {" · "}
                                {getFriendlyStepSentence(item)}
                                {item.error && (
                                  <span style={{ color: "var(--danger)", marginLeft: 6 }}>
                                    ({item.error})
                                  </span>
                                )}
                              </div>
                              {item.durationMs !== null && (
                                <span className="muted" style={{ fontSize: 12 }}>
                                  {item.durationMs}ms
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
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
