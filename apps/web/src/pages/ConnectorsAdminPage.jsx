import { useState, useEffect, useCallback } from "react";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import {
  slugifyConnectorName,
  objectToKvRows,
  buildConnectorPayload
} from "../lib/workflow-ui.js";

const AUTH_HELP_TEXT = {
  none: "No credential is required. Use this for public APIs.",
  api_key:
    "Users will pick an encrypted Vault credential containing { \"apiKey\": \"...\" } (optional \"headerName\" or \"queryParam\").",
  bearer:
    "Users will pick an encrypted Vault credential containing { \"token\": \"...\" } (sent as Authorization: Bearer).",
  oauth2:
    "Users will pick an encrypted Vault credential containing { \"accessToken\": \"...\" } (sent as Authorization: Bearer)."
};

const emptyForm = () => ({
  name: "",
  slug: "",
  description: "",
  category: "action",
  authType: "none",
  isActive: true,
  inputFields: [],
  method: "GET",
  url: "",
  headers: [],
  query: [],
  bodyTemplate: "",
  responseTransform: "json"
});

const connectorToForm = (conn) => ({
  name: conn.name || "",
  slug: conn.slug || "",
  description: conn.description || "",
  category: conn.category || "action",
  authType: conn.authType || "none",
  isActive: Boolean(conn.isActive),
  inputFields: Array.isArray(conn.inputFields)
    ? conn.inputFields.map((f) => ({
        key: f.key || "",
        label: f.label || "",
        type: f.type === "text" ? "string" : f.type || "string",
        required: Boolean(f.required),
        defaultValue: f.defaultValue ?? "",
        placeholder: f.placeholder || ""
      }))
    : [],
  method: conn.requestTemplate?.method || "GET",
  url: conn.requestTemplate?.url || "",
  headers: objectToKvRows(conn.requestTemplate?.headers),
  query: objectToKvRows(conn.requestTemplate?.query),
  bodyTemplate:
    conn.requestTemplate?.bodyTemplate !== undefined
      ? JSON.stringify(conn.requestTemplate.bodyTemplate, null, 2)
      : "",
  responseTransform: conn.responseTransform || "json"
});

function KvEditor({ label, rows, onChange, keyPlaceholder, valuePlaceholder }) {
  const updateRow = (idx, field, val) =>
    onChange(rows.map((r, i) => (i === idx ? { ...r, [field]: val } : r)));

  return (
    <div className="form-field">
      <div className="row space-between">
        <label>{label}</label>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onChange([...rows, { key: "", value: "" }])}
        >
          + Add
        </button>
      </div>
      {rows.map((row, idx) => (
        <div key={idx} className="row" style={{ gap: 6 }}>
          <input
            style={{ flex: 1 }}
            placeholder={keyPlaceholder}
            value={row.key}
            onChange={(e) => updateRow(idx, "key", e.target.value)}
          />
          <input
            style={{ flex: 1 }}
            placeholder={valuePlaceholder}
            value={row.value}
            onChange={(e) => updateRow(idx, "value", e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => onChange(rows.filter((_, i) => i !== idx))}
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}

export default function ConnectorsAdminPage() {
  const { activeOrg, canManageOrg } = useAuth();
  const [connectors, setConnectors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest("/admin/connectors", { signal });
      setConnectors(res.data || []);
    } catch (err) {
      if (err?.name === "AbortError" || err?.status === 429) return;
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeOrg?.id && canManageOrg) {
      const controller = new AbortController();
      load(controller.signal);
      return () => controller.abort();
    }
    setLoading(false);
  }, [activeOrg?.id, canManageOrg, load]);

  if (!canManageOrg) {
    return (
      <div className="card" style={{ maxWidth: 500 }}>
        <h2 style={{ marginTop: 0 }}>Admin Access Required</h2>
        <p className="muted" style={{ marginBottom: 0 }}>
          Only organization <strong>OWNER</strong> and <strong>ADMIN</strong> members can
          manage connector blueprints.
        </p>
      </div>
    );
  }

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm());
    setFormError("");
    setShowModal(true);
  };

  const openEdit = (conn) => {
    setEditingId(conn.id);
    setForm(connectorToForm(conn));
    setFormError("");
    setShowModal(true);
  };

  const patchForm = (partial) => setForm((prev) => ({ ...prev, ...partial }));

  const updateInputField = (idx, field, value) => {
    setForm((prev) => ({
      ...prev,
      inputFields: prev.inputFields.map((item, i) =>
        i === idx ? { ...item, [field]: value } : item
      )
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setFormError("");

    let payload;
    try {
      payload = buildConnectorPayload(form);
    } catch (err) {
      setFormError(err.message);
      return;
    }

    setSaving(true);
    try {
      if (editingId) {
        await apiRequest(`/admin/connectors/${editingId}`, {
          method: "PUT",
          body: payload
        });
      } else {
        await apiRequest("/admin/connectors", {
          method: "POST",
          body: payload
        });
      }
      setShowModal(false);
      await load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (conn) => {
    setError("");
    try {
      await apiRequest(`/admin/connectors/${conn.id}`, {
        method: "PUT",
        body: { isActive: !conn.isActive }
      });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDelete = async (conn) => {
    if (!window.confirm(`Delete connector "${conn.name}" (${conn.slug})?`)) {
      return;
    }
    setError("");
    try {
      await apiRequest(`/admin/connectors/${conn.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Connectors Registry</h1>
          <div className="muted">
            Add reusable app integrations without writing code. Secrets stay in the Credentials Vault.
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          + New Connector
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="card muted">Loading connectors...</div>
      ) : connectors.length === 0 ? (
        <div className="card empty-state">
          No connector blueprints registered yet. Click <strong>+ New Connector</strong> to add one.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Slug</th>
                <th>Auth</th>
                <th>Transform</th>
                <th>Fields</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {connectors.map((conn) => (
                <tr key={conn.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{conn.name}</div>
                    {conn.description && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {conn.description}
                      </div>
                    )}
                  </td>
                  <td>
                    <code style={{ fontSize: 12 }}>{conn.slug}</code>
                  </td>
                  <td>
                    <span className="badge badge-role">{conn.authType}</span>
                  </td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {conn.responseTransform}
                  </td>
                  <td className="muted">
                    {Array.isArray(conn.inputFields) ? conn.inputFields.length : 0}
                  </td>
                  <td>
                    <span
                      className={`badge ${conn.isActive ? "badge-active" : "badge-inactive"}`}
                    >
                      {conn.isActive ? "Active" : "Inactive"}
                    </span>
                  </td>
                  <td>
                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => openEdit(conn)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleToggleActive(conn)}
                      >
                        {conn.isActive ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => handleDelete(conn)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div
            className="modal"
            style={{ maxWidth: 680, maxHeight: "90vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ marginTop: 0 }}>
              {editingId ? "Edit Connector Blueprint" : "New Connector Blueprint"}
            </h3>
            {formError && <div className="alert alert-error">{formError}</div>}

            <form onSubmit={handleSave} className="stack">
              <div className="row" style={{ gap: 12 }}>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="conn-name">Name</label>
                  <input
                    id="conn-name"
                    required
                    minLength={2}
                    maxLength={100}
                    value={form.name}
                    onChange={(e) => patchForm({ name: e.target.value })}
                    placeholder="Google Sheets Read"
                  />
                </div>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="conn-slug">Slug (auto-generated if blank)</label>
                  <input
                    id="conn-slug"
                    value={form.slug}
                    onChange={(e) => patchForm({ slug: e.target.value })}
                    placeholder={slugifyConnectorName(form.name) || "google_sheets_read"}
                  />
                </div>
              </div>

              <div className="form-field">
                <label htmlFor="conn-desc">Description</label>
                <input
                  id="conn-desc"
                  maxLength={400}
                  value={form.description}
                  onChange={(e) => patchForm({ description: e.target.value })}
                  placeholder="Reads rows from a spreadsheet range"
                />
              </div>

              <div className="row" style={{ gap: 12 }}>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="conn-category">Category</label>
                  <select
                    id="conn-category"
                    value={form.category}
                    onChange={(e) => patchForm({ category: e.target.value })}
                  >
                    <option value="action">Action</option>
                  </select>
                </div>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="conn-auth">Authentication</label>
                  <select
                    id="conn-auth"
                    value={form.authType}
                    onChange={(e) => patchForm({ authType: e.target.value })}
                  >
                    <option value="none">None (Public API)</option>
                    <option value="api_key">API Key (from Vault)</option>
                    <option value="bearer">Bearer Token (from Vault)</option>
                    <option value="oauth2">OAuth2 Token (from Vault)</option>
                  </select>
                </div>
                <label
                  className="row muted"
                  style={{ gap: 6, marginTop: 18, cursor: "pointer" }}
                >
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => patchForm({ isActive: e.target.checked })}
                  />
                  Active
                </label>
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {AUTH_HELP_TEXT[form.authType]}
              </div>

              <hr style={{ border: "none", borderTop: "1px solid var(--border)", width: "100%" }} />

              <div className="form-field">
                <div className="row space-between">
                  <label>Simple Mode Input Fields</label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      patchForm({
                        inputFields: [
                          ...form.inputFields,
                          {
                            key: "",
                            label: "",
                            type: "string",
                            required: true,
                            defaultValue: "",
                            placeholder: ""
                          }
                        ]
                      })
                    }
                  >
                    + Add Field
                  </button>
                </div>
                {form.inputFields.length === 0 ? (
                  <div className="muted" style={{ fontSize: 12 }}>
                    No custom fields yet. Add fields users will fill in inside the builder.
                  </div>
                ) : (
                  <div className="stack" style={{ gap: 8 }}>
                    {form.inputFields.map((field, idx) => (
                      <div
                        key={idx}
                        className="card"
                        style={{ padding: 10, background: "var(--surface-muted)" }}
                      >
                        <div className="row" style={{ gap: 6, marginBottom: 6 }}>
                          <input
                            style={{ flex: 1 }}
                            placeholder="Key (e.g. spreadsheetId)"
                            value={field.key}
                            onChange={(e) => updateInputField(idx, "key", e.target.value)}
                          />
                          <input
                            style={{ flex: 1 }}
                            placeholder="Label (e.g. Spreadsheet ID)"
                            value={field.label}
                            onChange={(e) => updateInputField(idx, "label", e.target.value)}
                          />
                          <select
                            value={field.type}
                            onChange={(e) => updateInputField(idx, "type", e.target.value)}
                          >
                            <option value="string">string</option>
                            <option value="number">number</option>
                            <option value="boolean">boolean</option>
                          </select>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <input
                            style={{ flex: 1 }}
                            placeholder="Default value (optional)"
                            value={field.defaultValue}
                            onChange={(e) =>
                              updateInputField(idx, "defaultValue", e.target.value)
                            }
                          />
                          <input
                            style={{ flex: 1 }}
                            placeholder="Placeholder (optional)"
                            value={field.placeholder}
                            onChange={(e) =>
                              updateInputField(idx, "placeholder", e.target.value)
                            }
                          />
                          <label className="row muted" style={{ gap: 4, fontSize: 12 }}>
                            <input
                              type="checkbox"
                              checked={field.required}
                              onChange={(e) =>
                                updateInputField(idx, "required", e.target.checked)
                              }
                            />
                            Required
                          </label>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() =>
                              patchForm({
                                inputFields: form.inputFields.filter((_, i) => i !== idx)
                              })
                            }
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <hr style={{ border: "none", borderTop: "1px solid var(--border)", width: "100%" }} />

              <div className="row" style={{ gap: 12 }}>
                <div className="form-field" style={{ width: 130 }}>
                  <label htmlFor="conn-method">Method</label>
                  <select
                    id="conn-method"
                    value={form.method}
                    onChange={(e) => patchForm({ method: e.target.value })}
                  >
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                    <option value="PATCH">PATCH</option>
                    <option value="DELETE">DELETE</option>
                  </select>
                </div>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="conn-url">Request URL</label>
                  <input
                    id="conn-url"
                    required
                    value={form.url}
                    onChange={(e) => patchForm({ url: e.target.value })}
                    placeholder="https://api.example.com/v1/{{config.resourceId}}"
                  />
                </div>
              </div>

              <KvEditor
                label="Headers (optional)"
                rows={form.headers}
                onChange={(headers) => patchForm({ headers })}
                keyPlaceholder="Header name (e.g. Accept)"
                valuePlaceholder="Value (e.g. application/json)"
              />

              <KvEditor
                label="Query Parameters (optional)"
                rows={form.query}
                onChange={(query) => patchForm({ query })}
                keyPlaceholder="Param name"
                valuePlaceholder="Value or {{config.field}}"
              />

              {form.method !== "GET" && form.method !== "DELETE" && (
                <div className="form-field">
                  <label htmlFor="conn-body">Body Template (optional JSON)</label>
                  <textarea
                    id="conn-body"
                    className="code"
                    rows={4}
                    value={form.bodyTemplate}
                    onChange={(e) => patchForm({ bodyTemplate: e.target.value })}
                    placeholder={'{\n  "message": "{{config.text}}"\n}'}
                  />
                </div>
              )}

              <div className="form-field">
                <label htmlFor="conn-transform">Response Transform</label>
                <select
                  id="conn-transform"
                  value={form.responseTransform}
                  onChange={(e) => patchForm({ responseTransform: e.target.value })}
                >
                  <option value="json">Standard JSON (as returned)</option>
                  <option value="sheets_matrix_to_objects">
                    Google Sheets rows → List of Objects (for Repeat Loop)
                  </option>
                </select>
              </div>

              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowModal(false)}
                  disabled={saving}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? "Saving..." : editingId ? "Save Changes" : "Create Connector"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
