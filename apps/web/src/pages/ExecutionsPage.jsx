import { useState, useEffect, useCallback, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest, computeBackoffDelayMs } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";

const BASE_POLL_MS = 4000;

export default function ExecutionsPage() {
  const { activeOrg, canEditWorkflows } = useAuth();
  const navigate = useNavigate();
  const [executions, setExecutions] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [replayingId, setReplayingId] = useState(null);
  const [error, setError] = useState("");
  const inFlightRef = useRef(false);
  const backoffAttemptRef = useRef(0);
  const retryAfterRef = useRef(null);
  const abortRef = useRef(null);

  const handleReplay = async (execId) => {
    setError("");
    setReplayingId(execId);
    try {
      const res = await apiRequest(`/executions/${execId}/replay`, {
        method: "POST"
      });
      navigate(`/executions/${res.data.executionId}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setReplayingId(null);
    }
  };

  const loadExecutions = useCallback(async ({ silent = false } = {}) => {
    if (inFlightRef.current && silent) return;
    inFlightRef.current = true;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    if (!silent) setError("");
    try {
      const params = new URLSearchParams({ page: String(page), limit: "20" });
      if (statusFilter) params.set("status", statusFilter);
      const res = await apiRequest(`/executions?${params.toString()}`, {
        signal: controller.signal
      });
      setExecutions(res.data || []);
      setPagination(res.pagination || { page: 1, totalPages: 1, total: 0 });
      backoffAttemptRef.current = 0;
      retryAfterRef.current = null;
      setError("");
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (err?.status === 429) {
        retryAfterRef.current = err.retryAfterMs || null;
        backoffAttemptRef.current = Math.min(backoffAttemptRef.current + 1, 5);
        return; // Single debounced toast already notifies the user
      }
      setError(err.message);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [page, statusFilter]);

  useEffect(() => {
    if (activeOrg?.id) {
      setLoading(true);
      loadExecutions();
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [activeOrg?.id, loadExecutions]);

  // Non-overlapping, visibility-aware polling with 429 exponential backoff + jitter
  useEffect(() => {
    const hasActive = executions.some(
      (ex) => ex.status === "PENDING" || ex.status === "RUNNING"
    );
    if (!hasActive) return;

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
        await loadExecutions({ silent: true });
        scheduleNext();
      }, delay);
    };

    const onVisibilityChange = () => {
      if (!document.hidden && !cancelled && !inFlightRef.current) {
        if (timer) clearTimeout(timer);
        loadExecutions({ silent: true }).finally(scheduleNext);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [executions, loadExecutions]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Executions</h1>
          <div className="muted">Total: {pagination.total}</div>
        </div>
        <div className="row">
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
          >
            <option value="">All statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="RUNNING">RUNNING</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="FAILED">FAILED</option>
            <option value="CANCELLED">CANCELLED</option>
          </select>
          <button type="button" className="btn" onClick={loadExecutions}>
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="card muted">Loading executions...</div>
      ) : executions.length === 0 ? (
        <div className="card empty-state">No executions found.</div>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Execution ID</th>
                  <th>Workflow</th>
                  <th>Status</th>
                  <th>Tokens / Cost</th>
                  <th>Started</th>
                  <th>Error</th>
                  {canEditWorkflows && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {executions.map((ex) => (
                  <tr key={ex.id}>
                    <td>
                      <Link to={`/executions/${ex.id}`}>
                        {ex.id.slice(0, 8)}…
                      </Link>
                    </td>
                    <td>
                      <Link to={`/workflows/${ex.workflowId}`}>
                        {ex.workflowId.slice(0, 8)}…
                      </Link>
                    </td>
                    <td>
                      <span className={`badge badge-${ex.status}`}>
                        {ex.status}
                      </span>
                    </td>
                    <td className="muted">
                      {ex.telemetry?.llmStepCount > 0
                        ? `${ex.telemetry.totalTokens} · $${Number(
                            ex.telemetry.estimatedCostUsd
                          ).toFixed(6)}`
                        : "—"}
                    </td>
                    <td className="muted">
                      {ex.startedAt
                        ? new Date(ex.startedAt).toLocaleString()
                        : "Queued"}
                    </td>
                    <td className="muted">{ex.error || "—"}</td>
                    {canEditWorkflows && (
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={replayingId === ex.id}
                          onClick={() => handleReplay(ex.id)}
                        >
                          {replayingId === ex.id ? "Replaying..." : "Replay"}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="row space-between" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <span className="muted">
              Page {pagination.page} of {Math.max(1, pagination.totalPages)}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={page >= pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </>
      )}
    </div>
  );
}
