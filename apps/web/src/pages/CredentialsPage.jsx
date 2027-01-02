import { useState, useEffect, useCallback } from "react";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";

export default function CredentialsPage() {
  const { activeOrg, canManageOrg } = useAuth();
  const [credentials, setCredentials] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [name, setName] = useState("");
  const [provider, setProvider] = useState("http_bearer");
  const [dataText, setDataText] = useState('{\n  "token": ""\n}');
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState(null);

  const handleCopyId = async (id) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1500);
    } catch {
      setError("Could not copy credential ID to clipboard.");
    }
  };

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest("/credentials", { signal });
      setCredentials(res.data || []);
    } catch (err) {
      if (err?.name === "AbortError" || err?.status === 429) return;
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeOrg?.id) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [activeOrg?.id, load]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setError("");
    let parsed;
    try {
      parsed = JSON.parse(dataText);
    } catch {
      setError("Credential data must be valid JSON.");
      return;
    }

    setCreating(true);
    try {
      await apiRequest("/credentials", {
        method: "POST",
        body: { name, provider, data: parsed }
      });
      setShowCreate(false);
      setName("");
      setDataText('{\n  "token": ""\n}');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (cred) => {
    if (!window.confirm(`Delete credential "${cred.name}"?`)) return;
    setError("");
    try {
      await apiRequest(`/credentials/${cred.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Credentials Vault</h1>
          <div className="muted">
            Secrets are encrypted with AES-256-GCM and never displayed after saving.
          </div>
        </div>
        {canManageOrg && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowCreate(true)}
          >
            + Add Credential
          </button>
        )}
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="card muted">Loading credentials...</div>
      ) : credentials.length === 0 ? (
        <div className="card empty-state">No credentials stored yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>ID</th>
                <th>Provider</th>
                <th>Key Version</th>
                <th>Updated</th>
                {canManageOrg && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {credentials.map((cred) => (
                <tr key={cred.id}>
                  <td style={{ fontWeight: 600 }}>{cred.name}</td>
                  <td>
                    <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                      <code title={cred.id} style={{ fontSize: 12 }}>
                        {cred.id.slice(0, 8)}…
                      </code>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: "2px 8px", fontSize: 11 }}
                        onClick={() => handleCopyId(cred.id)}
                      >
                        {copiedId === cred.id ? "Copied!" : "Copy"}
                      </button>
                    </div>
                  </td>
                  <td>
                    <span className="badge badge-role">{cred.provider}</span>
                  </td>
                  <td className="muted">v{cred.keyVersion}</td>
                  <td className="muted">
                    {new Date(cred.updatedAt).toLocaleString()}
                  </td>
                  {canManageOrg && (
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => handleDelete(cred)}
                      >
                        Delete
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Add Credential</h3>
            <form onSubmit={handleCreate} className="stack">
              <div className="form-field">
                <label htmlFor="cred-name">Name</label>
                <input
                  id="cred-name"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="CRM API Token"
                />
              </div>
              <div className="form-field">
                <label htmlFor="cred-provider">Provider</label>
                <select
                  id="cred-provider"
                  value={provider}
                  onChange={(e) => {
                    const next = e.target.value;
                    setProvider(next);
                    if (next === "smtp") {
                      setDataText(
                        '{\n  "host": "smtp.gmail.com",\n  "port": 587,\n  "secure": false,\n  "user": "",\n  "pass": ""\n}'
                      );
                    } else if (["openai", "gemini", "groq"].includes(next)) {
                      setDataText('{\n  "apiKey": ""\n}');
                    } else if (next === "http_basic") {
                      setDataText('{\n  "username": "",\n  "password": ""\n}');
                    } else if (next === "webhook") {
                      setDataText('{\n  "secret": ""\n}');
                    } else if (next === "http_bearer") {
                      setDataText('{\n  "token": ""\n}');
                    }
                  }}
                >
                  <option value="http_bearer">http_bearer</option>
                  <option value="http_basic">http_basic</option>
                  <option value="http_api_key">http_api_key</option>
                  <option value="openai">openai</option>
                  <option value="gemini">gemini</option>
                  <option value="groq">groq</option>
                  <option value="webhook">webhook</option>
                  <option value="smtp">smtp</option>
                  <option value="custom">custom</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="cred-data">Secret Data (JSON)</label>
                {provider === "smtp" && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    Required fields: <code>host</code>, <code>port</code>, <code>user</code>,{" "}
                    <code>pass</code> (optional <code>secure</code> boolean). For Gmail, use an
                    App Password.
                  </div>
                )}
                {provider === "http_basic" && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    Use <code>{`{ "username": "...", "password": "..." }`}</code> or{" "}
                    <code>{`{ "accountSid": "...", "authToken": "..." }`}</code> (e.g. Twilio).
                  </div>
                )}
                <textarea
                  id="cred-data"
                  className="code"
                  rows={5}
                  value={dataText}
                  onChange={(e) => setDataText(e.target.value)}
                />
              </div>
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowCreate(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={creating}>
                  {creating ? "Encrypting..." : "Save Credential"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
