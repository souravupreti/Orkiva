import { useState, useEffect, useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import {
  slugifyConnectorName,
  objectToKvRows,
  buildConnectorPayload
} from "../lib/workflow-ui.js";
import {
  CONNECTOR_TEMPLATES,
  getConnectorTemplateBySlug,
  templateToConnectorForm,
  validateConnectorUrlDraft
} from "../lib/connector-templates.js";

const AUTH_HELP_TEXT = {
  none: "No Authorization header injected. You can still attach a Vault credential to use {{vault.token}} in the URL (e.g. Telegram, Discord, Slack webhooks).",
  api_key:
    'Users pick an encrypted Vault credential containing { "apiKey": "..." } (optional "headerName" or "queryParam").',
  bearer:
    'Users pick an encrypted Vault credential containing { "token": "..." } or { "accessToken": "..." } (sent as Authorization: Bearer).',
  http_basic:
    'Users pick an encrypted Vault credential containing { "username": "...", "password": "..." } or { "accountSid": "...", "authToken": "..." } (sent as Authorization: Basic).',
  oauth2:
    'Users pick an encrypted Vault credential containing { "accessToken": "..." } (sent as Authorization: Bearer).'
};

const syncContentTypeHeader = (headers = [], encoding = "json") => {
  const target =
    encoding === "form_urlencoded"
      ? "application/x-www-form-urlencoded"
      : "application/json";
  let found = false;
  const next = headers.map((row) => {
    if (String(row?.key || "").trim().toLowerCase() === "content-type") {
      found = true;
      return { ...row, key: row.key || "Content-Type", value: target };
    }
    return row;
  });
  if (!found) {
    next.push({ key: "Content-Type", value: target });
  }
  return next;
};

const detectBodyEncoding = (requestTemplate = {}) => {
  if (requestTemplate?.bodyEncoding === "form_urlencoded") {
    return "form_urlencoded";
  }
  const headers = requestTemplate?.headers || {};
  for (const [k, v] of Object.entries(headers)) {
    if (
      k.toLowerCase() === "content-type" &&
      String(v || "").toLowerCase().includes("application/x-www-form-urlencoded")
    ) {
      return "form_urlencoded";
    }
  }
  return "json";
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
  bodyEncoding: "json",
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
  bodyEncoding: detectBodyEncoding(conn.requestTemplate),
  bodyTemplate:
    conn.requestTemplate?.bodyTemplate !== undefined
      ? typeof conn.requestTemplate.bodyTemplate === "string"
        ? conn.requestTemplate.bodyTemplate
        : JSON.stringify(conn.requestTemplate.bodyTemplate, null, 2)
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
  const [credentials, setCredentials] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [activeTemplateId, setActiveTemplateId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);
  const [urlCheckTriggered, setUrlCheckTriggered] = useState(false);

  // Quick Vault credential shortcut state
  const [selectedCredId, setSelectedCredId] = useState("");
  const [showQuickCred, setShowQuickCred] = useState(false);
  const [quickCredName, setQuickCredName] = useState("");
  const [quickCredProvider, setQuickCredProvider] = useState("http_bearer");
  const [quickCredData, setQuickCredData] = useState('{\n  "token": ""\n}');
  const [quickCredError, setQuickCredError] = useState("");
  const [quickCredSuccess, setQuickCredSuccess] = useState("");
  const [savingCred, setSavingCred] = useState(false);

  const activeTemplate = useMemo(
    () =>
      activeTemplateId
        ? getConnectorTemplateBySlug(activeTemplateId)
        : getConnectorTemplateBySlug(form.slug),
    [activeTemplateId, form.slug]
  );

  const urlValidation = useMemo(
    () =>
      validateConnectorUrlDraft({
        url: form.url,
        authType: form.authType,
        headers: form.headers,
        query: form.query,
        bodyTemplate: form.bodyTemplate,
        inputFields: form.inputFields,
        expectedVaultKeys: activeTemplate?.vaultKeys || []
      }),
    [form, activeTemplate]
  );

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const [connRes, credRes] = await Promise.all([
        apiRequest("/admin/connectors", { signal }),
        apiRequest("/credentials", { signal }).catch(() => ({ data: [] }))
      ]);
      setConnectors(connRes.data || []);
      setCredentials(credRes.data || []);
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

  const resetQuickCred = (tpl = null) => {
    setShowQuickCred(false);
    setQuickCredError("");
    setQuickCredSuccess("");
    setQuickCredName(tpl ? `${tpl.badge} Credential` : "");
    setQuickCredProvider(tpl?.recommendedProvider || "http_bearer");
    setQuickCredData(JSON.stringify(tpl?.vaultSample || { token: "" }, null, 2));
  };

  const openCreate = () => {
    setEditingId(null);
    setActiveTemplateId(null);
    setForm(emptyForm());
    setFormError("");
    setUrlCheckTriggered(false);
    setCopiedJson(false);
    setSelectedCredId("");
    resetQuickCred(null);
    setShowModal(true);
  };

  const openTemplateGallery = () => {
    setError("");
    setShowTemplatePicker(true);
  };

  const applyTemplate = (tpl) => {
    setEditingId(null);
    setActiveTemplateId(tpl.id);
    setForm(templateToConnectorForm(tpl));
    setFormError("");
    setUrlCheckTriggered(false);
    setCopiedJson(false);
    setSelectedCredId("");
    resetQuickCred(tpl);
    setShowTemplatePicker(false);
    setShowModal(true);
  };

  const openEdit = (conn) => {
    const matched = getConnectorTemplateBySlug(conn.slug);
    setEditingId(conn.id);
    setActiveTemplateId(matched?.id || null);
    setForm(connectorToForm(conn));
    setFormError("");
    setUrlCheckTriggered(false);
    setCopiedJson(false);
    setSelectedCredId("");
    resetQuickCred(matched);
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

  const handleCopyTemplateJson = async () => {
    setFormError("");
    try {
      const payload = buildConnectorPayload(form);
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch (err) {
      setFormError(err.message || "Could not copy template JSON.");
    }
  };

  const handleValidateUrl = () => {
    setUrlCheckTriggered(true);
    setFormError("");
  };

  const handleQuickCreateCredential = async () => {
    setQuickCredError("");
    setQuickCredSuccess("");

    if (quickCredName.trim().length < 2) {
      setQuickCredError("Credential name must be at least 2 characters.");
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(quickCredData);
    } catch {
      setQuickCredError("Credential secret data must be valid JSON.");
      return;
    }

    if (!parsed || typeof parsed !== "object" || Object.keys(parsed).length === 0) {
      setQuickCredError("Provide at least one secret key (e.g. \"token\" or \"accessToken\").");
      return;
    }

    setSavingCred(true);
    try {
      const res = await apiRequest("/credentials", {
        method: "POST",
        body: {
          name: quickCredName.trim(),
          provider: quickCredProvider,
          data: parsed
        }
      });
      const created = res.data;
      setCredentials((prev) => [created, ...prev]);
      setSelectedCredId(created.id);
      setQuickCredSuccess(`Saved "${created.name}" to Vault for ${activeOrg?.name || "current org"}.`);
      setShowQuickCred(false);
    } catch (err) {
      setQuickCredError(err.message);
    } finally {
      setSavingCred(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setFormError("");
    setUrlCheckTriggered(true);

    if (!urlValidation.valid) {
      setFormError(urlValidation.errors[0]);
      return;
    }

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

  const expectedVaultKeys = activeTemplate?.vaultKeys || [];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Connectors Registry</h1>
          <div className="muted">
            Add reusable app integrations from ready-made templates. Secrets stay encrypted in the Credentials Vault.
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={openTemplateGallery}>
            Start from Template
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            + New Connector
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="card muted">Loading connectors...</div>
      ) : connectors.length === 0 ? (
        <div className="card empty-state">
          No connector blueprints registered yet. Click <strong>Start from Template</strong> or{" "}
          <strong>+ New Connector</strong> to add one.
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

      {showTemplatePicker && (
        <div className="modal-backdrop" onClick={() => setShowTemplatePicker(false)}>
          <div
            className="modal"
            style={{ maxWidth: 780, maxHeight: "90vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row space-between" style={{ marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0 }}>Start from Template</h3>
                <div className="muted" style={{ fontSize: 12 }}>
                  Choose a ready-made blueprint. Every field remains editable before saving.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowTemplatePicker(false)}
              >
                Close
              </button>
            </div>

            <div className="template-grid">
              {CONNECTOR_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="template-card"
                  onClick={() => applyTemplate(tpl)}
                >
                  <div className="row space-between" style={{ width: "100%" }}>
                    <span className="badge badge-role">{tpl.badge}</span>
                    <span className="muted" style={{ fontSize: 11 }}>
                      auth: <code>{tpl.authType}</code>
                    </span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text)" }}>
                    {tpl.name}
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {tpl.description}
                  </div>
                  <div className="muted" style={{ fontSize: 11, marginTop: "auto" }}>
                    Vault key{tpl.vaultKeys.length > 1 ? "s" : ""}:{" "}
                    {tpl.vaultKeys.map((k, i) => (
                      <span key={k}>
                        {i > 0 ? ", " : ""}
                        <code>{k}</code>
                      </span>
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div
            className="modal"
            style={{ maxWidth: 740, maxHeight: "90vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row space-between" style={{ marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>
                {editingId ? "Edit Connector Blueprint" : "New Connector Blueprint"}
              </h3>
              <div className="row" style={{ gap: 6 }}>
                {!editingId && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setShowModal(false);
                      setShowTemplatePicker(true);
                    }}
                  >
                    Start from Template
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleCopyTemplateJson}
                >
                  {copiedJson ? "Copied!" : "Copy Template JSON"}
                </button>
              </div>
            </div>

            {formError && <div className="alert alert-error">{formError}</div>}

            {activeTemplate?.setupGuide && (
              <div className="setup-guide-box" style={{ marginBottom: 14 }}>
                <div className="row space-between">
                  <strong>{activeTemplate.setupGuide.title}</strong>
                  <span className="badge badge-role">{activeTemplate.setupGuide.portalLabel}</span>
                </div>
                <ol>
                  {activeTemplate.setupGuide.steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
                <div className="muted" style={{ fontSize: 12 }}>
                  <strong>Permissions:</strong> {activeTemplate.setupGuide.permissions}
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  <strong>Format:</strong> {activeTemplate.setupGuide.tokenFormat}
                </div>
                <div className="alert alert-warning" style={{ marginBottom: 0, padding: "8px 10px", fontSize: 12 }}>
                  <strong>Security reminder:</strong> {activeTemplate.setupGuide.securityReminder}
                </div>

                <div
                  style={{
                    borderTop: "1px solid var(--border)",
                    paddingTop: 8,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8
                  }}
                >
                  <div className="row space-between">
                    <span style={{ fontSize: 12 }}>
                      Expected Vault secret key{expectedVaultKeys.length > 1 ? "s" : ""}:{" "}
                      {expectedVaultKeys.map((k, i) => (
                        <span key={k}>
                          {i > 0 ? ", " : ""}
                          <code>{k}</code>
                        </span>
                      ))}{" "}
                      <span className="muted">
                        (org: {activeOrg?.name || "current"}
                        {activeOrg?.role ? ` (${activeOrg.role})` : ""})
                      </span>
                    </span>
                    <Link to="/credentials" className="btn btn-sm">
                      Open Vault →
                    </Link>
                  </div>

                  <div className="row" style={{ gap: 8 }}>
                    <select
                      style={{ flex: 1, fontSize: 12.5 }}
                      value={selectedCredId}
                      onChange={(e) => setSelectedCredId(e.target.value)}
                    >
                      <option value="">Existing Vault credentials in this org...</option>
                      {credentials.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.provider})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setQuickCredError("");
                        setQuickCredSuccess("");
                        if (!quickCredName && activeTemplate) {
                          setQuickCredName(`${activeTemplate.badge} Credential`);
                        }
                        setShowQuickCred((prev) => !prev);
                      }}
                    >
                      {showQuickCred ? "Cancel" : "+ Create Vault Credential"}
                    </button>
                  </div>

                  {quickCredSuccess && (
                    <div className="alert alert-success" style={{ marginBottom: 0, padding: "6px 10px", fontSize: 12 }}>
                      {quickCredSuccess}
                    </div>
                  )}

                  {showQuickCred && (
                    <div className="card" style={{ padding: 10, background: "var(--surface)" }}>
                      {quickCredError && (
                        <div className="alert alert-error" style={{ marginBottom: 8, padding: "6px 10px", fontSize: 12 }}>
                          {quickCredError}
                        </div>
                      )}
                      <div className="stack" style={{ gap: 8 }}>
                        <div className="row" style={{ gap: 8 }}>
                          <input
                            style={{ flex: 1, fontSize: 12.5 }}
                            placeholder="Credential name"
                            value={quickCredName}
                            onChange={(e) => setQuickCredName(e.target.value)}
                          />
                          <select
                            style={{ fontSize: 12.5 }}
                            value={quickCredProvider}
                            onChange={(e) => {
                              const nextProv = e.target.value;
                              setQuickCredProvider(nextProv);
                              if (nextProv === "http_basic") {
                                setQuickCredData('{\n  "username": "",\n  "password": ""\n}');
                              }
                            }}
                          >
                            <option value="http_bearer">http_bearer</option>
                            <option value="http_basic">http_basic</option>
                            <option value="http_api_key">http_api_key</option>
                            <option value="webhook">webhook</option>
                            <option value="custom">custom</option>
                          </select>
                        </div>
                        <textarea
                          className="code"
                          rows={3}
                          value={quickCredData}
                          onChange={(e) => setQuickCredData(e.target.value)}
                        />
                        <div className="row" style={{ justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={savingCred}
                            onClick={handleQuickCreateCredential}
                          >
                            {savingCred ? "Encrypting..." : "Save to Vault"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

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
                    placeholder="Telegram – Send Message"
                  />
                </div>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="conn-slug">Slug (auto-generated if blank)</label>
                  <input
                    id="conn-slug"
                    value={form.slug}
                    onChange={(e) => patchForm({ slug: e.target.value })}
                    placeholder={slugifyConnectorName(form.name) || "telegram-send-message"}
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
                  placeholder="Posts a message using an encrypted Vault credential"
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
                    <option value="none">None (Public / URL-Token Webhook)</option>
                    <option value="api_key">API Key (from Vault)</option>
                    <option value="bearer">Bearer Token (from Vault)</option>
                    <option value="http_basic">Basic Auth (from Vault)</option>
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
                            placeholder="Key (e.g. chatId)"
                            value={field.key}
                            onChange={(e) => updateInputField(idx, "key", e.target.value)}
                          />
                          <input
                            style={{ flex: 1 }}
                            placeholder="Label (e.g. Chat ID)"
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

              <div className="row" style={{ gap: 10, alignItems: "flex-end" }}>
                <div className="form-field" style={{ width: 120 }}>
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
                  <label htmlFor="conn-url">Request URL (plain HTTPS, no Markdown links)</label>
                  <input
                    id="conn-url"
                    required
                    value={form.url}
                    onChange={(e) => {
                      patchForm({ url: e.target.value });
                      setUrlCheckTriggered(false);
                    }}
                    placeholder="https://api.telegram.org/bot{{vault.token}}/sendMessage"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ height: 36 }}
                  onClick={handleValidateUrl}
                >
                  Validate URL
                </button>
              </div>

              {(urlCheckTriggered || form.url.trim().length > 0) && (
                <div className="stack" style={{ gap: 6 }}>
                  {urlValidation.errors.length > 0 && (
                    <div className="alert alert-error" style={{ marginBottom: 0, padding: "8px 12px", fontSize: 12.5 }}>
                      {urlValidation.errors.map((errMsg, i) => (
                        <div key={i}>{errMsg}</div>
                      ))}
                    </div>
                  )}
                  {urlValidation.valid && urlValidation.warnings.length > 0 && (
                    <div className="alert alert-warning" style={{ marginBottom: 0, padding: "8px 12px", fontSize: 12.5 }}>
                      {urlValidation.warnings.map((warn, i) => (
                        <div key={i}>{warn}</div>
                      ))}
                    </div>
                  )}
                  {urlCheckTriggered && urlValidation.valid && urlValidation.warnings.length === 0 && (
                    <div className="alert alert-success" style={{ marginBottom: 0, padding: "8px 12px", fontSize: 12.5 }}>
                      URL looks clean. Detected placeholders:{" "}
                      {urlValidation.placeholders.vault.length > 0
                        ? `vault (${urlValidation.placeholders.vault.join(", ")})`
                        : "no vault"}
                      {" · "}
                      {urlValidation.placeholders.config.length > 0
                        ? `config (${urlValidation.placeholders.config.join(", ")})`
                        : "no config"}
                    </div>
                  )}
                </div>
              )}

              <KvEditor
                label="Headers (optional)"
                rows={form.headers}
                onChange={(headers) => patchForm({ headers })}
                keyPlaceholder="Header name (e.g. Content-Type)"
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
                <>
                  <div className="form-field">
                    <label htmlFor="conn-body-encoding">Body Encoding</label>
                    <select
                      id="conn-body-encoding"
                      value={form.bodyEncoding || "json"}
                      onChange={(e) => {
                        const nextEncoding = e.target.value;
                        patchForm({
                          bodyEncoding: nextEncoding,
                          headers: syncContentTypeHeader(form.headers, nextEncoding)
                        });
                      }}
                    >
                      <option value="json">JSON (application/json)</option>
                      <option value="form_urlencoded">
                        Form URL-Encoded (application/x-www-form-urlencoded)
                      </option>
                    </select>
                  </div>
                  <div className="form-field">
                    <label htmlFor="conn-body">
                      {form.bodyEncoding === "form_urlencoded"
                        ? "Body Template (key=value&... or JSON object)"
                        : "Body Template (optional JSON)"}
                    </label>
                    <textarea
                      id="conn-body"
                      className="code"
                      rows={5}
                      value={form.bodyTemplate}
                      onChange={(e) => patchForm({ bodyTemplate: e.target.value })}
                      placeholder={
                        form.bodyEncoding === "form_urlencoded"
                          ? 'From={{config.From}}&To={{config.To}}&Body={{config.Body}}\n\nor JSON:\n{\n  "From": "{{config.From}}",\n  "To": "{{config.To}}",\n  "Body": "{{config.Body}}"\n}'
                          : '{\n  "text": "{{config.text}}"\n}'
                      }
                    />
                    {form.bodyEncoding === "form_urlencoded" && (
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        <code>Content-Type</code> is synced to{" "}
                        <code>application/x-www-form-urlencoded</code>. Both{" "}
                        <code>key=value&amp;...</code> strings and JSON objects are encoded safely with{" "}
                        <code>URLSearchParams</code>.
                      </div>
                    )}
                  </div>
                </>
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
