import { useState, useEffect, useCallback, useMemo } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import {
  ReactFlow,
  Background,
  Controls,
  Panel,
  addEdge,
  useNodesState,
  useEdgesState
} from "@xyflow/react";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import SimpleNodeInspector from "../components/SimpleNodeInspector.jsx";
import {
  getFriendlyNodeMeta,
  formatFriendlyCanvasLabel,
  extractTriggerInputFields,
  buildPayloadFromFields,
  buildVariableChips,
  computeLeftToRightLayout
} from "../lib/workflow-ui.js";

const formatEdgeLabel = (sourceHandle, uiMode) => {
  if (!sourceHandle) return undefined;
  if (uiMode === "developer") return sourceHandle;
  return sourceHandle === "true" ? "Yes" : "No";
};

const toFlowNodes = (defNodes = [], triggerNodeId, uiMode = "simple") =>
  defNodes.map((n, index) => {
    const hasSavedPosition =
      n.position &&
      typeof n.position.x === "number" &&
      Number.isFinite(n.position.x) &&
      typeof n.position.y === "number" &&
      Number.isFinite(n.position.y);

    return {
      id: n.id,
      position: hasSavedPosition
        ? { x: n.position.x, y: n.position.y }
        : { x: 180 + (index % 3) * 240, y: 120 + Math.floor(index / 3) * 140 },
      data: {
        label: formatFriendlyCanvasLabel({
          name: n.name,
          nodeType: n.type,
          isTrigger: n.id === triggerNodeId,
          uiMode
        }),
        nodeType: n.type,
        name: n.name,
        config: n.config || {}
      }
    };
  });

const toFlowEdges = (defEdges = [], uiMode = "simple") =>
  defEdges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    label: formatEdgeLabel(e.sourceHandle, uiMode),
    data: { sourceHandle: e.sourceHandle }
  }));

export default function WorkflowBuilderPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { canEditWorkflows } = useAuth();

  const [uiMode, setUiMode] = useState("simple");
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [catalog, setCatalog] = useState([]);
  const [credentials, setCredentials] = useState([]);
  const [connectors, setConnectors] = useState([]);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [triggerNodeId, setTriggerNodeId] = useState("");

  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState(null);
  const [configText, setConfigText] = useState("{}");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  // Friendly Run Workflow Modal
  const [showRunModal, setShowRunModal] = useState(false);
  const [runAsJson, setRunAsJson] = useState(false);
  const [runFieldValues, setRunFieldValues] = useState({});
  const [runKvRows, setRunKvRows] = useState([{ key: "", value: "" }]);
  const [runInputText, setRunInputText] = useState("{}");
  const [runError, setRunError] = useState("");
  const [running, setRunning] = useState(false);

  // Version History Modal
  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [restoringVersionId, setRestoringVersionId] = useState(null);

  // Edit with AI Modal
  const [showAiEdit, setShowAiEdit] = useState(false);
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiProvider, setAiProvider] = useState("groq");
  const [aiCredentialId, setAiCredentialId] = useState("");
  const [aiEditError, setAiEditError] = useState("");
  const [aiEditing, setAiEditing] = useState(false);

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;
  const selectedEdge = edges.find((e) => e.id === selectedEdgeId) || null;
  const detectedRunFields = useMemo(() => extractTriggerInputFields(nodes), [nodes]);
  const variableChips = useMemo(
    () => buildVariableChips(nodes, selectedNodeId, edges, connectors),
    [nodes, selectedNodeId, edges, connectors]
  );

  const handleAutoLayout = useCallback(() => {
    setNodes((nds) => computeLeftToRightLayout(nds, edges, triggerNodeId));
    setError("");
    setMessage("Layout arranged left-to-right. Click Save to persist.");
  }, [edges, triggerNodeId, setNodes]);

  // Sync labels when toggling Simple <-> Developer or changing triggerNodeId
  useEffect(() => {
    setNodes((nds) =>
      nds.map((n) => ({
        ...n,
        data: {
          ...n.data,
          label: formatFriendlyCanvasLabel({
            name: n.data.name,
            nodeType: n.data.nodeType,
            isTrigger: n.id === triggerNodeId,
            uiMode
          })
        }
      }))
    );
    setEdges((eds) =>
      eds.map((e) => ({
        ...e,
        label: formatEdgeLabel(e.data?.sourceHandle, uiMode)
      }))
    );
  }, [uiMode, triggerNodeId, setNodes, setEdges]);

  const loadCredentials = useCallback(async () => {
    try {
      const res = await apiRequest("/credentials");
      const list = res.data || [];
      setCredentials(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const loadConnectors = useCallback(async () => {
    try {
      const res = await apiRequest("/connectors");
      setConnectors(res.data || []);
    } catch {
      setConnectors([]);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [wfRes, nodesRes] = await Promise.all([
        apiRequest(`/workflows/${id}`),
        apiRequest("/nodes", { skipAuth: true, skipOrg: true })
      ]);
      const wf = wfRes.data;
      setName(wf.name);
      setDescription(wf.description || "");
      setIsActive(Boolean(wf.isActive));
      setTriggerNodeId(wf.definition?.triggerNodeId || "");
      setNodes(toFlowNodes(wf.definition?.nodes, wf.definition?.triggerNodeId, "simple"));
      setEdges(toFlowEdges(wf.definition?.edges, "simple"));
      setCatalog(nodesRes.nodes || []);
      loadCredentials();
      loadConnectors();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id, setNodes, setEdges, loadCredentials, loadConnectors]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (selectedNode) {
      setConfigText(JSON.stringify(selectedNode.data.config || {}, null, 2));
    }
  }, [selectedNodeId, uiMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const buildCurrentDefinition = () => ({
    schemaVersion: 1,
    name,
    description: description || undefined,
    triggerNodeId,
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      name: n.data.name,
      config: n.data.config || {},
      position: {
        x: Math.round(n.position.x * 100) / 100,
        y: Math.round(n.position.y * 100) / 100
      }
    })),
    edges: edges.map((e) => {
      const edgeObj = { id: e.id, source: e.source, target: e.target };
      if (e.data?.sourceHandle) {
        edgeObj.sourceHandle = e.data.sourceHandle;
      }
      return edgeObj;
    })
  });

  const onConnect = useCallback(
    (connection) => {
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            id: `edge_${Date.now()}`
          },
          eds
        )
      );
    },
    [setEdges]
  );

  const handleAddNode = (template) => {
    const newId = `${template.category}_${Date.now().toString(36)}`;
    const friendly = getFriendlyNodeMeta(template.type, template.name);
    const displayName = uiMode === "simple" ? friendly.label : template.name;
    const isTrigger = !triggerNodeId && template.category === "trigger";

    const newNode = {
      id: newId,
      position: { x: 180 + (nodes.length % 4) * 60, y: 120 + (nodes.length % 4) * 60 },
      data: {
        label: formatFriendlyCanvasLabel({
          name: displayName,
          nodeType: template.type,
          isTrigger,
          uiMode
        }),
        nodeType: template.type,
        name: displayName,
        config:
          template.type === "action.log"
            ? { message: "Hello from Orkiva" }
            : template.type === "trigger.schedule"
              ? { cron: "0 9 * * *", timezone: "UTC" }
              : template.type === "action.llm"
                ? { provider: "mock", prompt: "Summarize: {{trigger.body.message}}" }
                : template.type === "logic.merge"
                  ? { mode: "wait_all" }
                  : template.type === "logic.loop"
                    ? { itemsPath: "trigger.items", itemAlias: "item" }
                    : template.type === "action.connector"
                      ? { slug: "", config: {} }
                      : {}
      }
    };
    setNodes((nds) => [...nds, newNode]);
    if (isTrigger) {
      setTriggerNodeId(newId);
    }
    setSelectedNodeId(newId);
    setSelectedEdgeId(null);
  };

  const applyNodeName = (newName) => {
    setNodes((nds) =>
      nds.map((n) =>
        n.id === selectedNodeId
          ? {
              ...n,
              data: {
                ...n.data,
                name: newName,
                label: formatFriendlyCanvasLabel({
                  name: newName,
                  nodeType: n.data.nodeType,
                  isTrigger: n.id === triggerNodeId,
                  uiMode
                })
              }
            }
          : n
      )
    );
  };

  const updateSelectedNodeConfig = (nextConfig) => {
    setConfigText(JSON.stringify(nextConfig, null, 2));
    setNodes((nds) =>
      nds.map((n) =>
        n.id === selectedNodeId
          ? { ...n, data: { ...n.data, config: nextConfig } }
          : n
      )
    );
  };

  const applyNodeConfig = () => {
    setError("");
    try {
      const parsed = JSON.parse(configText);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        setError("Node config must be a JSON object.");
        return;
      }
      updateSelectedNodeConfig(parsed);
      setMessage("Node config updated locally. Click Save to persist.");
    } catch {
      setError("Node config contains invalid JSON.");
    }
  };

  const deleteSelectedNode = () => {
    setNodes((nds) => nds.filter((n) => n.id !== selectedNodeId));
    setEdges((eds) =>
      eds.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId)
    );
    setSelectedNodeId(null);
  };

  const applyEdgeBranch = (sourceHandle) => {
    setEdges((eds) =>
      eds.map((e) =>
        e.id === selectedEdgeId
          ? {
              ...e,
              label: formatEdgeLabel(sourceHandle, uiMode),
              data: { ...e.data, sourceHandle: sourceHandle || undefined }
            }
          : e
      )
    );
  };

  const deleteSelectedEdge = () => {
    setEdges((eds) => eds.filter((e) => e.id !== selectedEdgeId));
    setSelectedEdgeId(null);
  };

  const handleSave = async () => {
    setError("");
    setMessage("");
    setSaving(true);
    try {
      await apiRequest(`/workflows/${id}`, {
        method: "PUT",
        body: {
          name,
          description: description || null,
          isActive,
          definition: buildCurrentDefinition()
        }
      });
      setMessage("Workflow saved successfully.");
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const openAiEdit = async () => {
    setAiEditError("");
    setShowAiEdit(true);
    const list = await loadCredentials();
    const groqCred = list.find((c) => c.provider === "groq");
    const anyLlmCred = list.find((c) =>
      ["groq", "openai", "gemini"].includes(c.provider)
    );
    if (groqCred) {
      setAiProvider("groq");
      setAiCredentialId(groqCred.id);
    } else if (anyLlmCred) {
      setAiProvider(anyLlmCred.provider);
      setAiCredentialId(anyLlmCred.id);
    } else {
      setAiProvider("mock");
      setAiCredentialId("");
    }
  };

  const handleAiEditSubmit = async (e) => {
    e.preventDefault();
    setAiEditError("");
    setAiEditing(true);
    try {
      const body = {
        instruction: aiInstruction,
        definition: buildCurrentDefinition(),
        provider: aiProvider
      };
      if (aiProvider !== "mock" && aiCredentialId) {
        body.credentialId = aiCredentialId;
      }

      const res = await apiRequest(`/workflows/${id}/ai-edit`, {
        method: "POST",
        body
      });

      const nextDef = res.data.definition;
      setTriggerNodeId(nextDef.triggerNodeId || "");
      setNodes(toFlowNodes(nextDef.nodes, nextDef.triggerNodeId, uiMode));
      setEdges(toFlowEdges(nextDef.edges, uiMode));
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setShowAiEdit(false);
      setAiInstruction("");
      setError("");
      setMessage(
        `${res.data.summary} — Review the changes on the canvas and click Save to persist (creates a new version).`
      );
    } catch (err) {
      setAiEditError(err.message);
    } finally {
      setAiEditing(false);
    }
  };

  const openHistory = async () => {
    setShowHistory(true);
    setHistoryError("");
    setHistoryLoading(true);
    try {
      const res = await apiRequest(`/workflows/${id}/versions`);
      setVersions(res.data || []);
    } catch (err) {
      setHistoryError(err.message);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleRestoreVersion = async (version) => {
    if (
      !window.confirm(
        `Restore workflow definition to v${version.version}? A new snapshot will be appended.`
      )
    ) {
      return;
    }
    setHistoryError("");
    setRestoringVersionId(version.id);
    try {
      const res = await apiRequest(
        `/workflows/${id}/versions/${version.id}/rollback`,
        { method: "POST" }
      );
      const wf = res.data.workflow;
      setTriggerNodeId(wf.definition?.triggerNodeId || "");
      setNodes(toFlowNodes(wf.definition?.nodes, wf.definition?.triggerNodeId, uiMode));
      setEdges(toFlowEdges(wf.definition?.edges, uiMode));
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setMessage(res.message || `Restored to v${version.version}.`);
      const listRes = await apiRequest(`/workflows/${id}/versions`);
      setVersions(listRes.data || []);
    } catch (err) {
      setHistoryError(err.message);
    } finally {
      setRestoringVersionId(null);
    }
  };

  const openRunModal = () => {
    setRunError("");
    setRunAsJson(uiMode === "developer");
    setShowRunModal(true);
  };

  const handleRunSubmit = async (e) => {
    e.preventDefault();
    setRunError("");
    let parsedInput;

    if (runAsJson) {
      try {
        parsedInput = JSON.parse(runInputText);
        if (
          parsedInput === null ||
          typeof parsedInput !== "object" ||
          Array.isArray(parsedInput)
        ) {
          setRunError('Test input must be a JSON object (e.g. {"email":"a@b.com"}).');
          return;
        }
      } catch {
        setRunError("Test input contains invalid JSON.");
        return;
      }
    } else if (detectedRunFields.length > 0) {
      parsedInput = buildPayloadFromFields(detectedRunFields, runFieldValues);
    } else {
      parsedInput = {};
      for (const row of runKvRows) {
        const k = row.key.trim();
        if (k) parsedInput[k] = row.value;
      }
    }

    setRunning(true);
    try {
      const res = await apiRequest(`/workflows/${id}/execute`, {
        method: "POST",
        body: { input: parsedInput }
      });
      setShowRunModal(false);
      navigate(`/executions/${res.data.executionId}`);
    } catch (err) {
      setRunError(err.message);
    } finally {
      setRunning(false);
    }
  };

  if (loading) {
    return <div className="main-content muted">Loading workflow builder...</div>;
  }

  return (
    <>
      <div className="builder-topbar">
        <div className="row">
          <Link to="/workflows" className="btn btn-sm">
            ← Back
          </Link>
          <input
            aria-label="Workflow name"
            value={name}
            disabled={!canEditWorkflows}
            onChange={(e) => setName(e.target.value)}
            style={{ fontWeight: 600, minWidth: 200 }}
          />
          <label className="row muted" style={{ gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={isActive}
              disabled={!canEditWorkflows}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            Active
          </label>
        </div>

        <div className="row">
          <div className="mode-toggle" role="group" aria-label="Builder mode">
            <button
              type="button"
              className={uiMode === "simple" ? "active" : ""}
              onClick={() => setUiMode("simple")}
            >
              Simple
            </button>
            <button
              type="button"
              className={uiMode === "developer" ? "active" : ""}
              onClick={() => setUiMode("developer")}
            >
              Developer
            </button>
          </div>
          {canEditWorkflows && (
            <button type="button" className="btn" onClick={openAiEdit}>
              Edit with AI
            </button>
          )}
          <button type="button" className="btn" onClick={openHistory}>
            History
          </button>
          {canEditWorkflows && (
            <>
              <button
                type="button"
                className="btn"
                onClick={handleSave}
                disabled={saving}
              >
                {saving ? "Saving..." : "Save"}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={openRunModal}
                disabled={!isActive}
              >
                Run Workflow
              </button>
            </>
          )}
        </div>
      </div>

      {(error || message) && (
        <div style={{ padding: "8px 18px 0" }}>
          {error && <div className="alert alert-error">{error}</div>}
          {message && <div className="alert alert-success">{message}</div>}
        </div>
      )}

      <div className="builder-grid">
        <div className="builder-palette">
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {uiMode === "simple" ? "Add a Step" : "Node Palette"}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {uiMode === "simple"
              ? "Click a step to add it to your workflow."
              : "Click a node to add it to the canvas."}
          </div>
          {catalog.map((item) => {
            const friendly = getFriendlyNodeMeta(item.type, item.name);
            return (
              <button
                key={item.type}
                type="button"
                className="palette-item"
                disabled={!canEditWorkflows}
                onClick={() => handleAddNode(item)}
              >
                <div className="palette-item-cat">
                  {uiMode === "simple" ? friendly.category : item.category}
                </div>
                <div className="palette-item-name">
                  {uiMode === "simple" ? friendly.label : item.name}
                </div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {uiMode === "simple" ? friendly.summary : item.type}
                </div>
              </button>
            );
          })}
        </div>

        <div className="builder-canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={canEditWorkflows ? onConnect : undefined}
            onNodeClick={(_, node) => {
              setSelectedNodeId(node.id);
              setSelectedEdgeId(null);
            }}
            onEdgeClick={(_, edge) => {
              setSelectedEdgeId(edge.id);
              setSelectedNodeId(null);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
            }}
            fitView
          >
            <Background />
            <Controls />
            <Panel position="top-right">
              <button
                type="button"
                className="btn btn-sm"
                style={{ background: "var(--surface)", boxShadow: "var(--shadow)" }}
                disabled={!canEditWorkflows || nodes.length === 0}
                onClick={handleAutoLayout}
                title="Arrange connected steps cleanly from left to right"
              >
                Auto Layout
              </button>
            </Panel>
          </ReactFlow>
        </div>

        <div className="builder-inspector">
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {uiMode === "simple" ? "Step Settings" : "Inspector"}
          </div>
          <div className="form-field">
            <label htmlFor="wf-desc-inline">Workflow Description</label>
            <input
              id="wf-desc-inline"
              value={description}
              disabled={!canEditWorkflows}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description"
            />
          </div>

          <hr style={{ border: "none", borderTop: "1px solid var(--border)", width: "100%" }} />

          {selectedNode ? (
            <div className="stack">
              {uiMode === "developer" ? (
                <div className="muted">
                  <strong>ID:</strong> {selectedNode.id}
                  <br />
                  <strong>Type:</strong> {selectedNode.data.nodeType}
                </div>
              ) : (
                <div>
                  <span className="badge badge-role">
                    {getFriendlyNodeMeta(selectedNode.data.nodeType).label}
                  </span>
                </div>
              )}

              <div className="form-field">
                <label htmlFor="node-name">
                  {uiMode === "simple" ? "Step Name" : "Label"}
                </label>
                <input
                  id="node-name"
                  value={selectedNode.data.name}
                  disabled={!canEditWorkflows}
                  onChange={(e) => applyNodeName(e.target.value)}
                />
              </div>

              {selectedNode.data.nodeType.startsWith("trigger") && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!canEditWorkflows || triggerNodeId === selectedNode.id}
                  onClick={() => setTriggerNodeId(selectedNode.id)}
                >
                  {triggerNodeId === selectedNode.id
                    ? uiMode === "simple"
                      ? "Current Starting Step"
                      : "Active Trigger Node"
                    : uiMode === "simple"
                      ? "Make Starting Step"
                      : "Set as Trigger Node"}
                </button>
              )}

              {uiMode === "simple" ? (
                <>
                  <SimpleNodeInspector
                    node={selectedNode}
                    chips={variableChips}
                    credentials={credentials}
                    connectors={connectors}
                    canEdit={canEditWorkflows}
                    onUpdateConfig={updateSelectedNodeConfig}
                    onSwitchToDeveloper={() => setUiMode("developer")}
                  />
                  {canEditWorkflows && (
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={deleteSelectedNode}
                      >
                        Remove Step
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="form-field">
                    <label htmlFor="node-config">Config JSON</label>
                    {selectedNode.data.nodeType === "action.llm" && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        Providers: <code>mock</code>, <code>openai</code>, <code>gemini</code>,{" "}
                        <code>groq</code> (non-mock requires <code>credentialId</code>). Output:{" "}
                        <code>{"{{steps.<nodeId>.text}}"}</code>
                      </div>
                    )}
                    {selectedNode.data.nodeType === "action.send_email" && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        Providers: <code>mock</code> (default) or <code>smtp</code> (requires{" "}
                        <code>credentialId</code> pointing to an <code>smtp</code> vault credential).
                      </div>
                    )}
                    <textarea
                      id="node-config"
                      className="code"
                      rows={10}
                      disabled={!canEditWorkflows}
                      value={configText}
                      onChange={(e) => setConfigText(e.target.value)}
                    />
                  </div>
                  {canEditWorkflows && (
                    <div className="row space-between">
                      <button type="button" className="btn btn-sm btn-primary" onClick={applyNodeConfig}>
                        Apply Config
                      </button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={deleteSelectedNode}>
                        Delete Node
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : selectedEdge ? (
            <div className="stack">
              <div className="muted">
                {uiMode === "simple" ? "Connection selected" : (
                  <>
                    <strong>Edge:</strong> {selectedEdge.source} → {selectedEdge.target}
                  </>
                )}
              </div>
              <div className="form-field">
                <label htmlFor="edge-handle">
                  {uiMode === "simple" ? "Follow this path when rule is" : "Branch (for condition.if)"}
                </label>
                <select
                  id="edge-handle"
                  value={selectedEdge.data?.sourceHandle || ""}
                  disabled={!canEditWorkflows}
                  onChange={(e) => applyEdgeBranch(e.target.value)}
                >
                  <option value="">{uiMode === "simple" ? "Always" : "Default (none)"}</option>
                  <option value="true">{uiMode === "simple" ? "Yes (true)" : "true"}</option>
                  <option value="false">{uiMode === "simple" ? "No (false)" : "false"}</option>
                </select>
              </div>
              {canEditWorkflows && (
                <button type="button" className="btn btn-sm btn-danger" onClick={deleteSelectedEdge}>
                  {uiMode === "simple" ? "Remove Connection" : "Delete Edge"}
                </button>
              )}
            </div>
          ) : (
            <div className="muted">
              {uiMode === "simple"
                ? "Select a step or connection to edit its settings."
                : "Select a node or edge on the canvas to configure it."}
            </div>
          )}
        </div>
      </div>

      {showAiEdit && (
        <div className="modal-backdrop" onClick={() => setShowAiEdit(false)}>
          <div className="modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Edit Workflow with AI</h3>
            <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
              Describe the change you want in plain English. Your existing steps and saved
              keys stay intact unless you ask to change them.
            </p>
            {aiEditError && <div className="alert alert-error">{aiEditError}</div>}
            <form onSubmit={handleAiEditSubmit} className="stack">
              <div className="form-field">
                <label htmlFor="ai-edit-instruction">Instruction</label>
                <textarea
                  id="ai-edit-instruction"
                  required
                  minLength={3}
                  maxLength={1000}
                  rows={4}
                  value={aiInstruction}
                  onChange={(e) => setAiInstruction(e.target.value)}
                  placeholder="Add an IF Condition after Summarize and Classify to send email only for HIGH priority..."
                />
              </div>
              <div className="row" style={{ gap: 12 }}>
                <div className="form-field" style={{ flex: 1 }}>
                  <label htmlFor="ai-edit-provider">AI Service</label>
                  <select
                    id="ai-edit-provider"
                    value={aiProvider}
                    onChange={(e) => {
                      const next = e.target.value;
                      setAiProvider(next);
                      if (next === "mock") {
                        setAiCredentialId("");
                      } else {
                        const match = credentials.find((c) => c.provider === next);
                        if (match) setAiCredentialId(match.id);
                      }
                    }}
                  >
                    <option value="groq">Groq (Fast AI)</option>
                    <option value="openai">OpenAI</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="mock">Test Mode (offline preview)</option>
                  </select>
                </div>
                {aiProvider !== "mock" && (
                  <div className="form-field" style={{ flex: 1 }}>
                    <label htmlFor="ai-edit-cred">Saved Key</label>
                    <select
                      id="ai-edit-cred"
                      required
                      value={aiCredentialId}
                      onChange={(e) => setAiCredentialId(e.target.value)}
                    >
                      <option value="">Choose a key...</option>
                      {credentials.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.provider})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowAiEdit(false)}
                  disabled={aiEditing}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={aiEditing}>
                  {aiEditing ? "Applying..." : "Apply Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showHistory && (
        <div className="modal-backdrop" onClick={() => setShowHistory(false)}>
          <div className="modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="row space-between" style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Version History</h3>
              <button type="button" className="btn btn-sm" onClick={() => setShowHistory(false)}>
                Close
              </button>
            </div>
            {historyError && <div className="alert alert-error">{historyError}</div>}
            {historyLoading ? (
              <div className="muted">Loading versions...</div>
            ) : versions.length === 0 ? (
              <div className="muted">No saved versions yet.</div>
            ) : (
              <div className="stack" style={{ maxHeight: 360, overflowY: "auto" }}>
                {versions.map((ver, index) => (
                  <div key={ver.id} className="card" style={{ padding: 12 }}>
                    <div className="row space-between">
                      <div>
                        <strong>v{ver.version}</strong>{" "}
                        {index === 0 && (
                          <span className="badge badge-active" style={{ marginLeft: 4 }}>
                            Current
                          </span>
                        )}
                        <div className="muted" style={{ fontSize: 12 }}>
                          {ver.nodeCount} step{ver.nodeCount === 1 ? "" : "s"} ·{" "}
                          {new Date(ver.createdAt).toLocaleString()}
                        </div>
                        {ver.description && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {ver.description}
                          </div>
                        )}
                      </div>
                      {canEditWorkflows && index > 0 && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={restoringVersionId === ver.id}
                          onClick={() => handleRestoreVersion(ver)}
                        >
                          {restoringVersionId === ver.id ? "Restoring..." : "Restore"}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showRunModal && (
        <div className="modal-backdrop" onClick={() => setShowRunModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="row space-between" style={{ marginBottom: 8 }}>
              <h3 style={{ margin: 0 }}>Run Workflow</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setRunAsJson((prev) => !prev)}
              >
                {runAsJson ? "Switch to Simple Form" : "Switch to JSON"}
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
              {runAsJson
                ? "Pass a JSON object as the starting input payload."
                : "Enter test details below to run your workflow."}
            </p>
            {runError && <div className="alert alert-error">{runError}</div>}
            <form onSubmit={handleRunSubmit} className="stack">
              {runAsJson ? (
                <div className="form-field">
                  <label htmlFor="run-input-json">Input Payload (JSON)</label>
                  <textarea
                    id="run-input-json"
                    className="code"
                    rows={8}
                    value={runInputText}
                    onChange={(e) => setRunInputText(e.target.value)}
                    placeholder={'{\n  "body": {\n    "email": "user@example.com",\n    "message": "Hello"\n  }\n}'}
                  />
                </div>
              ) : detectedRunFields.length > 0 ? (
                detectedRunFields.map((field) => (
                  <div key={field.path} className="form-field">
                    <label htmlFor={`run-${field.path}`}>{field.label}</label>
                    <input
                      id={`run-${field.path}`}
                      value={runFieldValues[field.path] || ""}
                      onChange={(e) =>
                        setRunFieldValues((prev) => ({
                          ...prev,
                          [field.path]: e.target.value
                        }))
                      }
                      placeholder={`Enter ${field.label.toLowerCase()}`}
                    />
                  </div>
                ))
              ) : (
                <div className="stack">
                  {runKvRows.map((row, idx) => (
                    <div key={idx} className="row" style={{ gap: 8 }}>
                      <input
                        aria-label="Field name"
                        style={{ flex: 1 }}
                        placeholder="Field name (e.g. email)"
                        value={row.key}
                        onChange={(e) =>
                          setRunKvRows((rows) =>
                            rows.map((r, i) =>
                              i === idx ? { ...r, key: e.target.value } : r
                            )
                          )
                        }
                      />
                      <input
                        aria-label="Value"
                        style={{ flex: 1 }}
                        placeholder="Value"
                        value={row.value}
                        onChange={(e) =>
                          setRunKvRows((rows) =>
                            rows.map((r, i) =>
                              i === idx ? { ...r, value: e.target.value } : r
                            )
                          )
                        }
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setRunKvRows((rows) => [...rows, { key: "", value: "" }])
                    }
                  >
                    + Add Field
                  </button>
                </div>
              )}

              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowRunModal(false)}
                  disabled={running}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={running}>
                  {running ? "Running..." : "Run Now"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
