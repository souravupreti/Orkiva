import { useState, useEffect, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";

const makeStarterDefinition = (name) => ({
  schemaVersion: 1,
  name,
  triggerNodeId: "trigger_1",
  nodes: [
    {
      id: "trigger_1",
      type: "trigger.manual",
      name: "Manual Trigger",
      config: {}
    },
    {
      id: "action_1",
      type: "action.log",
      name: "Log Message",
      config: { message: "Workflow executed successfully" }
    }
  ],
  edges: [
    {
      id: "edge_1",
      source: "trigger_1",
      target: "action_1"
    }
  ]
});

export default function WorkflowsPage() {
  const { activeOrg, canEditWorkflows, canManageOrg } = useAuth();
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [creating, setCreating] = useState(false);

  // AI Workflow Generator (P3-2)
  const [showGenerate, setShowGenerate] = useState(false);
  const [genPrompt, setGenPrompt] = useState("");
  const [genProvider, setGenProvider] = useState("groq");
  const [genCredentialId, setGenCredentialId] = useState("");
  const [genModel, setGenModel] = useState("");
  const [genCredentials, setGenCredentials] = useState([]);
  const [genError, setGenError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [draft, setDraft] = useState(null);
  const [draftName, setDraftName] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);

  const loadWorkflows = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest("/workflows?page=1&limit=50");
      setWorkflows(res.data || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeOrg?.id) {
      loadWorkflows();
    }
  }, [activeOrg?.id, loadWorkflows]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setError("");
    setCreating(true);
    try {
      const res = await apiRequest("/workflows", {
        method: "POST",
        body: {
          name: newName,
          description: newDesc || undefined,
          definition: makeStarterDefinition(newName)
        }
      });
      setShowCreate(false);
      setNewName("");
      setNewDesc("");
      navigate(`/workflows/${res.data.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleRun = async (id) => {
    setError("");
    try {
      const res = await apiRequest(`/workflows/${id}/execute`, {
        method: "POST",
        body: { input: {} }
      });
      navigate(`/executions/${res.data.executionId}`);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleToggleActive = async (wf) => {
    setError("");
    try {
      await apiRequest(`/workflows/${wf.id}`, {
        method: "PUT",
        body: { isActive: !wf.isActive }
      });
      await loadWorkflows();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDelete = async (wf) => {
    if (!window.confirm(`Delete workflow "${wf.name}"?`)) return;
    setError("");
    try {
      await apiRequest(`/workflows/${wf.id}`, { method: "DELETE" });
      await loadWorkflows();
    } catch (err) {
      setError(err.message);
    }
  };

  const openGenerateModal = async () => {
    setGenError("");
    setDraft(null);
    setShowGenerate(true);
    try {
      const res = await apiRequest("/credentials");
      const list = res.data || [];
      setGenCredentials(list);
      const groqCred = list.find((c) => c.provider === "groq");
      const anyLlmCred = list.find((c) =>
        ["groq", "openai", "gemini"].includes(c.provider)
      );
      if (groqCred) {
        setGenProvider("groq");
        setGenCredentialId(groqCred.id);
      } else if (anyLlmCred) {
        setGenProvider(anyLlmCred.provider);
        setGenCredentialId(anyLlmCred.id);
      } else {
        setGenProvider("mock");
        setGenCredentialId("");
      }
    } catch {
      setGenCredentials([]);
    }
  };

  const handleGenerate = async (e) => {
    e.preventDefault();
    setGenError("");
    setGenerating(true);
    try {
      const body = {
        prompt: genPrompt,
        provider: genProvider
      };
      if (genProvider !== "mock" && genCredentialId) {
        body.credentialId = genCredentialId;
      }
      if (genModel.trim()) {
        body.model = genModel.trim();
      }
      const res = await apiRequest("/workflows/generate", {
        method: "POST",
        body
      });
      setDraft(res.data);
      setDraftName(res.data.name || "");
      setDraftDesc(res.data.description || "");
    } catch (err) {
      setGenError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    setGenError("");
    setSavingDraft(true);
    try {
      const cleanName = draftName.trim();
      const res = await apiRequest("/workflows", {
        method: "POST",
        body: {
          name: cleanName,
          description: draftDesc.trim() || undefined,
          definition: {
            ...draft.definition,
            name: cleanName
          }
        }
      });
      setShowGenerate(false);
      setDraft(null);
      setGenPrompt("");
      navigate(`/workflows/${res.data.id}`);
    } catch (err) {
      setGenError(err.message);
    } finally {
      setSavingDraft(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Workflows</h1>
          <div className="muted">{activeOrg?.name}</div>
        </div>
        {canEditWorkflows && (
          <div className="row">
            <button
              type="button"
              className="btn"
              onClick={openGenerateModal}
            >
              Generate with AI
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowCreate(true)}
            >
              + New Workflow
            </button>
          </div>
        )}
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="card muted">Loading workflows...</div>
      ) : workflows.length === 0 ? (
        <div className="card empty-state">
          <p>No workflows yet in this organization.</p>
          {canEditWorkflows && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowCreate(true)}
            >
              Create your first workflow
            </button>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {workflows.map((wf) => (
                <tr key={wf.id}>
                  <td>
                    <Link to={`/workflows/${wf.id}`} style={{ fontWeight: 600 }}>
                      {wf.name}
                    </Link>
                    {wf.description && (
                      <div className="muted">{wf.description}</div>
                    )}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        wf.isActive ? "badge-active" : "badge-inactive"
                      }`}
                    >
                      {wf.isActive ? "Active" : "Inactive"}
                    </span>
                  </td>
                  <td className="muted">
                    {new Date(wf.updatedAt).toLocaleString()}
                  </td>
                  <td>
                    <div className="row">
                      <Link className="btn btn-sm" to={`/workflows/${wf.id}`}>
                        Open Builder
                      </Link>
                      {canEditWorkflows && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={!wf.isActive}
                            onClick={() => handleRun(wf.id)}
                          >
                            Run Now
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => handleToggleActive(wf)}
                          >
                            {wf.isActive ? "Disable" : "Enable"}
                          </button>
                        </>
                      )}
                      {canManageOrg && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => handleDelete(wf)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>New Workflow</h3>
            <form onSubmit={handleCreate} className="stack">
              <div className="form-field">
                <label htmlFor="wf-name">Workflow Name</label>
                <input
                  id="wf-name"
                  required
                  minLength={2}
                  maxLength={100}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Lead Intake Automation"
                />
              </div>
              <div className="form-field">
                <label htmlFor="wf-desc">Description (optional)</label>
                <input
                  id="wf-desc"
                  maxLength={500}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Syncs webhook leads to CRM and sends email"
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
                  {creating ? "Creating..." : "Create & Open Builder"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showGenerate && (
        <div className="modal-backdrop" onClick={() => setShowGenerate(false)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Generate Workflow with AI</h3>
            {genError && <div className="alert alert-error">{genError}</div>}

            {!draft ? (
              <form onSubmit={handleGenerate} className="stack">
                <div className="form-field">
                  <label htmlFor="gen-prompt">Describe your workflow</label>
                  <textarea
                    id="gen-prompt"
                    required
                    minLength={5}
                    maxLength={4000}
                    rows={4}
                    value={genPrompt}
                    onChange={(e) => setGenPrompt(e.target.value)}
                    placeholder="When a webhook receives a lead, summarize it with AI and send an email to sales@example.com"
                  />
                </div>
                <div className="row" style={{ gap: 12 }}>
                  <div className="form-field" style={{ flex: 1 }}>
                    <label htmlFor="gen-provider">Provider</label>
                    <select
                      id="gen-provider"
                      value={genProvider}
                      onChange={(e) => {
                        const next = e.target.value;
                        setGenProvider(next);
                        if (next === "mock") {
                          setGenCredentialId("");
                        } else {
                          const match = genCredentials.find((c) => c.provider === next);
                          if (match) setGenCredentialId(match.id);
                        }
                      }}
                    >
                      <option value="groq">groq (Qwen 3.8 27B)</option>
                      <option value="openai">openai (GPT-4o mini)</option>
                      <option value="gemini">gemini (2.5 Flash)</option>
                      <option value="mock">mock (offline preview)</option>
                    </select>
                  </div>
                  <div className="form-field" style={{ flex: 1 }}>
                    <label htmlFor="gen-model">Model (optional)</label>
                    <input
                      id="gen-model"
                      value={genModel}
                      onChange={(e) => setGenModel(e.target.value)}
                      placeholder={
                        genProvider === "groq"
                          ? "qwen/qwen3.8-27b"
                          : genProvider === "openai"
                            ? "gpt-4o-mini"
                            : genProvider === "gemini"
                              ? "gemini-2.5-flash"
                              : "mock-llm-v1"
                      }
                    />
                  </div>
                </div>
                {genProvider !== "mock" && (
                  <div className="form-field">
                    <label htmlFor="gen-cred">Credential (from Vault)</label>
                    <select
                      id="gen-cred"
                      required
                      value={genCredentialId}
                      onChange={(e) => setGenCredentialId(e.target.value)}
                    >
                      <option value="">Select a credential...</option>
                      {genCredentials.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.provider})
                        </option>
                      ))}
                    </select>
                    {genCredentials.length === 0 && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        No credentials found. Add a Groq/OpenAI/Gemini key in{" "}
                        <Link to="/credentials">Credentials</Link> or switch provider to{" "}
                        <code>mock</code>.
                      </div>
                    )}
                  </div>
                )}
                <div className="row" style={{ justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowGenerate(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={generating}>
                    {generating ? "Generating..." : "Generate Draft"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="stack">
                <div className="muted" style={{ fontSize: 12 }}>
                  Generated with <strong>{draft.provider}</strong> ({draft.model})
                  {draft.repaired ? " — auto-repaired once" : ""}. Review before saving.
                </div>
                {draft.warnings?.length > 0 && (
                  <div className="alert" style={{ background: "#fffbeb", borderColor: "#f59e0b", color: "#92400e" }}>
                    {draft.warnings.map((w, idx) => (
                      <div key={idx}>{w}</div>
                    ))}
                  </div>
                )}
                <div className="form-field">
                  <label htmlFor="draft-name">Workflow Name</label>
                  <input
                    id="draft-name"
                    required
                    minLength={2}
                    maxLength={100}
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="draft-desc">Description</label>
                  <input
                    id="draft-desc"
                    maxLength={500}
                    value={draftDesc}
                    onChange={(e) => setDraftDesc(e.target.value)}
                  />
                </div>
                <div className="card" style={{ padding: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                    Nodes ({draft.definition.nodes.length}) &amp; Edges ({draft.definition.edges.length})
                  </div>
                  <div className="stack" style={{ gap: 4 }}>
                    {draft.definition.nodes.map((n) => (
                      <div key={n.id} className="muted" style={{ fontSize: 12 }}>
                        <code>{n.type}</code> — {n.name}
                        {n.id === draft.definition.triggerNodeId ? " [TRIGGER]" : ""}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setDraft(null)}
                    disabled={savingDraft}
                  >
                    Back / Regenerate
                  </button>
                  <div className="row">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setShowGenerate(false)}
                      disabled={savingDraft}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={savingDraft || draftName.trim().length < 2}
                      onClick={handleSaveDraft}
                    >
                      {savingDraft ? "Saving..." : "Save Draft & Open Builder"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
