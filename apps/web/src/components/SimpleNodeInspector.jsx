import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../lib/api.js";
import { getFriendlyNodeMeta } from "../lib/workflow-ui.js";
import { getConnectorTemplateBySlug } from "../lib/connector-templates.js";

function VariableChips({ chips, disabled, onInsert }) {
  if (!chips.length) return null;
  return (
    <div className="chip-row" aria-label="Insert variable">
      {chips.map((chip) => (
        <button
          key={chip.token}
          type="button"
          className="var-chip"
          disabled={disabled}
          title={`Inserts ${chip.token}`}
          onClick={() => onInsert(chip.token)}
        >
          {chip.label}
        </button>
      ))}
    </div>
  );
}

const getFirstConditionRule = (condition) => {
  if (!condition || typeof condition !== "object") {
    return {
      isSimple: true,
      rule: { type: "rule", field: "trigger.body.message", comparison: "CONTAINS", value: "" }
    };
  }

  if (condition.type === "rule") {
    return { isSimple: true, rule: condition };
  }

  if (
    condition.type === "group" &&
    Array.isArray(condition.conditions) &&
    condition.conditions.length === 1 &&
    condition.conditions[0]?.type === "rule"
  ) {
    return { isSimple: true, rule: condition.conditions[0] };
  }

  return { isSimple: false, rule: null };
};

function ConnectorInspector({
  nodeId,
  config,
  chips,
  credentials,
  connectors,
  canEdit,
  meta,
  patch
}) {
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunResult, setDryRunResult] = useState(null);
  const [dryRunError, setDryRunError] = useState("");

  useEffect(() => {
    setDryRunResult(null);
    setDryRunError("");
  }, [nodeId, config.slug, config.credentialId]);

  const selectedSlug = config.slug || "";
  const blueprint = connectors.find((c) => c.slug === selectedSlug) || null;
  const templateHint = getConnectorTemplateBySlug(selectedSlug);
  const fieldValues = config.config && typeof config.config === "object" ? config.config : {};
  const fields = Array.isArray(blueprint?.inputFields) ? blueprint.inputFields : [];
  const usesVaultInUrl = Boolean(
    blueprint?.requestTemplate?.url &&
      String(blueprint.requestTemplate.url).includes("{{vault.")
  );
  const needsAuth = Boolean(
    blueprint && ((blueprint.authType && blueprint.authType !== "none") || usesVaultInUrl)
  );
  const expectedVaultKeys = templateHint?.vaultKeys || [];

  const updateFieldValue = (key, value) => {
    setDryRunResult(null);
    patch({
      config: {
        ...fieldValues,
        [key]: value
      }
    });
  };

  const handleDryRun = async () => {
    setDryRunLoading(true);
    setDryRunError("");
    setDryRunResult(null);
    try {
      const res = await apiRequest("/connectors/dry-run", {
        method: "POST",
        body: {
          slug: selectedSlug,
          credentialId: config.credentialId || undefined,
          config: fieldValues
        }
      });
      setDryRunResult(res.data || null);
    } catch (err) {
      setDryRunError(err?.message || "Dry run failed.");
    } finally {
      setDryRunLoading(false);
    }
  };

  return (
    <div className="stack">
      <div className="muted" style={{ fontSize: 12 }}>
        {blueprint?.description || meta.summary}
      </div>
      <div className="form-field">
        <label htmlFor="simple-conn-slug">App Integration</label>
        <select
          id="simple-conn-slug"
          disabled={!canEdit}
          value={selectedSlug}
          onChange={(e) => {
            const nextSlug = e.target.value;
            const nextBp = connectors.find((c) => c.slug === nextSlug);
            const nextDefaults = {};
            if (Array.isArray(nextBp?.inputFields)) {
              for (const f of nextBp.inputFields) {
                if (f.defaultValue !== undefined) {
                  nextDefaults[f.key] = f.defaultValue;
                }
              }
            }
            const nextUsesVault =
              nextBp?.requestTemplate?.url &&
              String(nextBp.requestTemplate.url).includes("{{vault.");
            patch({
              slug: nextSlug,
              config: nextDefaults,
              credentialId:
                nextBp?.authType === "none" && !nextUsesVault
                  ? undefined
                  : config.credentialId
            });
          }}
        >
          <option value="">Choose a connected app...</option>
          {connectors.map((conn) => (
            <option key={conn.id || conn.slug} value={conn.slug}>
              {conn.name}
            </option>
          ))}
        </select>
        {connectors.length === 0 && (
          <div className="muted" style={{ fontSize: 11 }}>
            No active connectors yet. Admins can add them under{" "}
            <Link to="/admin/connectors">Connectors</Link>.
          </div>
        )}
      </div>

      {needsAuth && (
        <div className="form-field">
          <div className="row space-between">
            <label htmlFor="simple-conn-cred">
              Saved Account / Key
              <span className="badge badge-required">Required</span>
            </label>
            <Link to="/credentials" style={{ fontSize: 11 }}>
              Open Vault →
            </Link>
          </div>
          <select
            id="simple-conn-cred"
            disabled={!canEdit}
            value={config.credentialId || ""}
            onChange={(e) => patch({ credentialId: e.target.value || undefined })}
          >
            <option value="">Choose saved key...</option>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.provider})
              </option>
            ))}
          </select>
          {expectedVaultKeys.length > 0 && (
            <div className="muted" style={{ fontSize: 11 }}>
              Expected Vault key{expectedVaultKeys.length > 1 ? "s" : ""}:{" "}
              {expectedVaultKeys.map((k, i) => (
                <span key={k}>
                  {i > 0 ? ", " : ""}
                  <code>{k}</code>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {fields.map((field) => {
        const val = fieldValues[field.key] ?? "";
        const fieldId = `simple-conn-field-${field.key}`;
        const isMissingRequired =
          field.required && (val === "" || val === undefined || val === null);

        if (field.type === "boolean") {
          return (
            <label key={field.key} className="row" style={{ gap: 6, cursor: "pointer" }}>
              <input
                id={fieldId}
                type="checkbox"
                disabled={!canEdit}
                checked={Boolean(val)}
                onChange={(e) => updateFieldValue(field.key, e.target.checked)}
              />
              <span>
                {field.label}
                {field.required && <span className="badge badge-required">Required</span>}
              </span>
            </label>
          );
        }

        return (
          <div key={field.key} className="form-field">
            <label htmlFor={fieldId}>
              {field.label}
              {field.required && (
                <span
                  className={`badge ${isMissingRequired ? "badge-required" : "badge-role"}`}
                  style={{ marginLeft: 6, fontSize: 10, padding: "1px 6px" }}
                >
                  {isMissingRequired ? "Required" : "Filled"}
                </span>
              )}
            </label>
            <input
              id={fieldId}
              type={field.type === "number" ? "number" : "text"}
              disabled={!canEdit}
              value={val}
              placeholder={field.placeholder || ""}
              onChange={(e) =>
                updateFieldValue(
                  field.key,
                  field.type === "number" && e.target.value !== ""
                    ? Number(e.target.value)
                    : e.target.value
                )
              }
            />
            {field.type !== "number" && (
              <VariableChips
                chips={chips}
                disabled={!canEdit}
                onInsert={(token) => updateFieldValue(field.key, token)}
              />
            )}
          </div>
        );
      })}

      {selectedSlug && (
        <div
          style={{
            borderTop: "1px solid var(--border)",
            paddingTop: 10,
            display: "flex",
            flexDirection: "column",
            gap: 8
          }}
        >
          <button
            type="button"
            className="btn btn-sm"
            disabled={dryRunLoading || !blueprint}
            onClick={handleDryRun}
          >
            {dryRunLoading ? "Previewing..." : "Test Connection / Dry Run"}
          </button>

          {dryRunError && (
            <div className="alert alert-error" style={{ marginBottom: 0, padding: "8px 10px", fontSize: 12 }}>
              {dryRunError}
            </div>
          )}

          {dryRunResult && (
            <div className="setup-guide-box" style={{ gap: 6 }}>
              <div className="row space-between">
                <strong>Dry Run Preview</strong>
                <span className="badge badge-active">Secrets Redacted</span>
              </div>
              <div style={{ fontSize: 11.5, wordBreak: "break-all" }}>
                <span className="badge badge-role" style={{ marginRight: 6 }}>
                  {dryRunResult.method}
                </span>
                <code>{dryRunResult.url}</code>
              </div>
              {dryRunResult.headers && Object.keys(dryRunResult.headers).length > 0 && (
                <div>
                  <div className="muted" style={{ fontSize: 11, marginBottom: 2 }}>
                    Headers
                  </div>
                  <pre className="json-view" style={{ fontSize: 11, padding: 8 }}>
                    {JSON.stringify(dryRunResult.headers, null, 2)}
                  </pre>
                </div>
              )}
              {dryRunResult.body !== undefined && (
                <div>
                  <div className="muted" style={{ fontSize: 11, marginBottom: 2 }}>
                    Body Preview
                  </div>
                  <pre className="json-view" style={{ fontSize: 11, padding: 8 }}>
                    {JSON.stringify(dryRunResult.body, null, 2)}
                  </pre>
                </div>
              )}
              {Array.isArray(dryRunResult.warnings) &&
                dryRunResult.warnings.map((w, i) => (
                  <div
                    key={i}
                    className="alert alert-warning"
                    style={{ marginBottom: 0, padding: "6px 8px", fontSize: 11.5 }}
                  >
                    {w}
                  </div>
                ))}
              <div className="muted" style={{ fontSize: 11 }}>
                Dry run only — no message was sent and Vault secrets are redacted.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function SimpleNodeInspector({
  node,
  chips,
  credentials,
  connectors = [],
  canEdit,
  onUpdateConfig,
  onSwitchToDeveloper
}) {
  const nodeType = node.data.nodeType;
  const config = node.data.config || {};
  const meta = getFriendlyNodeMeta(nodeType, node.data.name);

  const patch = (partial) => onUpdateConfig({ ...config, ...partial });
  const appendToken = (field, token) => {
    const current = typeof config[field] === "string" ? config[field] : "";
    patch({ [field]: current ? `${current} ${token}` : token });
  };

  if (nodeType === "action.llm") {
    const provider = config.provider || "mock";
    const matchingCreds = credentials.filter((c) => c.provider === provider);
    const credOptions = matchingCreds.length > 0 ? matchingCreds : credentials;

    return (
      <div className="stack">
        <div className="muted" style={{ fontSize: 12 }}>
          {meta.summary}
        </div>
        <div className="form-field">
          <label htmlFor="simple-llm-provider">AI Service</label>
          <select
            id="simple-llm-provider"
            disabled={!canEdit}
            value={provider}
            onChange={(e) => {
              const next = e.target.value;
              const match = credentials.find((c) => c.provider === next);
              patch({
                provider: next,
                credentialId: next === "mock" ? undefined : match?.id || config.credentialId
              });
            }}
          >
            <option value="mock">Test Mode (no key needed)</option>
            <option value="groq">Groq (Fast AI)</option>
            <option value="openai">OpenAI</option>
            <option value="gemini">Google Gemini</option>
          </select>
        </div>
        {provider !== "mock" && (
          <div className="form-field">
            <label htmlFor="simple-llm-cred">Saved Account / Key</label>
            <select
              id="simple-llm-cred"
              disabled={!canEdit}
              value={config.credentialId || ""}
              onChange={(e) => patch({ credentialId: e.target.value || undefined })}
            >
              <option value="">Choose saved key...</option>
              {credOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="form-field">
          <label htmlFor="simple-llm-system">Role / Instructions (optional)</label>
          <input
            id="simple-llm-system"
            disabled={!canEdit}
            value={config.systemPrompt || ""}
            onChange={(e) => patch({ systemPrompt: e.target.value || undefined })}
            placeholder="You are a helpful customer support assistant"
          />
        </div>
        <div className="form-field">
          <label htmlFor="simple-llm-prompt">What should the AI do?</label>
          <textarea
            id="simple-llm-prompt"
            rows={4}
            disabled={!canEdit}
            value={config.prompt || ""}
            onChange={(e) => patch({ prompt: e.target.value })}
            placeholder="Summarize this customer message in 2 short sentences..."
          />
          <VariableChips
            chips={chips}
            disabled={!canEdit}
            onInsert={(token) => appendToken("prompt", token)}
          />
        </div>
      </div>
    );
  }

  if (nodeType === "action.send_email") {
    const provider = config.provider || "mock";
    const smtpCreds = credentials.filter((c) => c.provider === "smtp");
    const credOptions = smtpCreds.length > 0 ? smtpCreds : credentials;

    return (
      <div className="stack">
        <div className="muted" style={{ fontSize: 12 }}>
          {meta.summary}
        </div>
        <div className="form-field">
          <label htmlFor="simple-email-provider">Delivery Mode</label>
          <select
            id="simple-email-provider"
            disabled={!canEdit}
            value={provider}
            onChange={(e) => {
              const next = e.target.value;
              const match = credentials.find((c) => c.provider === "smtp");
              patch({
                provider: next,
                credentialId: next === "smtp" ? match?.id || config.credentialId : undefined
              });
            }}
          >
            <option value="mock">Test Mode (saves preview only)</option>
            <option value="smtp">Send Real Email (SMTP)</option>
          </select>
        </div>
        {provider === "smtp" && (
          <div className="form-field">
            <label htmlFor="simple-email-cred">Email Account</label>
            <select
              id="simple-email-cred"
              disabled={!canEdit}
              value={config.credentialId || ""}
              onChange={(e) => patch({ credentialId: e.target.value || undefined })}
            >
              <option value="">Choose saved email account...</option>
              {credOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="form-field">
          <label htmlFor="simple-email-to">Send To</label>
          <input
            id="simple-email-to"
            disabled={!canEdit}
            value={config.to || ""}
            onChange={(e) => patch({ to: e.target.value })}
            placeholder="sales@example.com"
          />
          <VariableChips
            chips={chips.filter((c) => c.token.toLowerCase().includes("email"))}
            disabled={!canEdit}
            onInsert={(token) => patch({ to: token })}
          />
        </div>
        <div className="form-field">
          <label htmlFor="simple-email-subject">Subject</label>
          <input
            id="simple-email-subject"
            disabled={!canEdit}
            value={config.subject || ""}
            onChange={(e) => patch({ subject: e.target.value })}
            placeholder="New customer update"
          />
          <VariableChips
            chips={chips.slice(0, 6)}
            disabled={!canEdit}
            onInsert={(token) => appendToken("subject", token)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="simple-email-body">Message</label>
          <textarea
            id="simple-email-body"
            rows={4}
            disabled={!canEdit}
            value={config.body || ""}
            onChange={(e) => patch({ body: e.target.value })}
            placeholder="Write the email body here..."
          />
          <VariableChips
            chips={chips}
            disabled={!canEdit}
            onInsert={(token) => appendToken("body", token)}
          />
        </div>
      </div>
    );
  }

  if (nodeType === "action.log") {
    return (
      <div className="stack">
        <div className="muted" style={{ fontSize: 12 }}>
          {meta.summary}
        </div>
        <div className="form-field">
          <label htmlFor="simple-log-msg">Note to save</label>
          <textarea
            id="simple-log-msg"
            rows={4}
            disabled={!canEdit}
            value={config.message || ""}
            onChange={(e) => patch({ message: e.target.value })}
            placeholder="Message saved in execution history"
          />
          <VariableChips
            chips={chips}
            disabled={!canEdit}
            onInsert={(token) => appendToken("message", token)}
          />
        </div>
      </div>
    );
  }

  if (nodeType === "condition.if") {
    const { isSimple, rule } = getFirstConditionRule(config.condition);

    if (!isSimple) {
      return (
        <div className="stack">
          <div className="muted" style={{ fontSize: 12 }}>
            This rule uses multiple combined conditions.
          </div>
          <button type="button" className="btn btn-sm" onClick={onSwitchToDeveloper}>
            Edit in Developer Mode
          </button>
        </div>
      );
    }

    const updateRule = (partial) => {
      const nextRule = { ...rule, ...partial };
      if (nextRule.comparison === "EXISTS") {
        delete nextRule.value;
      } else if (nextRule.value === undefined) {
        nextRule.value = "";
      }
      patch({ condition: nextRule });
    };

    return (
      <div className="stack">
        <div className="muted" style={{ fontSize: 12 }}>
          Check a rule, then connect the <strong>Yes</strong> and <strong>No</strong> paths.
        </div>
        <div className="form-field">
          <label htmlFor="simple-cond-field">Check value</label>
          <input
            id="simple-cond-field"
            disabled={!canEdit}
            value={rule.field || ""}
            onChange={(e) => updateRule({ field: e.target.value })}
            placeholder="trigger.body.message"
          />
          <VariableChips
            chips={chips}
            disabled={!canEdit}
            onInsert={(token) =>
              updateRule({ field: token.replace(/^\{\{|\}\}$/g, "").trim() })
            }
          />
        </div>
        <div className="form-field">
          <label htmlFor="simple-cond-op">Rule</label>
          <select
            id="simple-cond-op"
            disabled={!canEdit}
            value={rule.comparison || "CONTAINS"}
            onChange={(e) => updateRule({ comparison: e.target.value })}
          >
            <option value="CONTAINS">Contains text</option>
            <option value="EQUALS">Equals exactly</option>
            <option value="NOT_EQUALS">Does not equal</option>
            <option value="GREATER_THAN">Is greater than</option>
            <option value="LESS_THAN">Is less than</option>
            <option value="EXISTS">Has a value</option>
          </select>
        </div>
        {rule.comparison !== "EXISTS" && (
          <div className="form-field">
            <label htmlFor="simple-cond-val">Compare against</label>
            <input
              id="simple-cond-val"
              disabled={!canEdit}
              value={rule.value ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                const op = rule.comparison;
                const shouldBeNum = op === "GREATER_THAN" || op === "LESS_THAN";
                updateRule({
                  value: shouldBeNum && raw !== "" && !Number.isNaN(Number(raw))
                    ? Number(raw)
                    : raw
                });
              }}
              placeholder="HIGH"
            />
          </div>
        )}
      </div>
    );
  }

  if (nodeType === "action.connector") {
    return (
      <ConnectorInspector
        nodeId={node.id}
        config={config}
        chips={chips}
        credentials={credentials}
        connectors={connectors}
        canEdit={canEdit}
        meta={meta}
        patch={patch}
      />
    );
  }

  if (nodeType === "logic.loop") {
    return (
      <div className="stack">
        <div className="muted" style={{ fontSize: 12 }}>
          {meta.summary} (max 50 items per run).
        </div>
        <div className="form-field">
          <label htmlFor="simple-loop-path">List source</label>
          <input
            id="simple-loop-path"
            disabled={!canEdit}
            value={config.itemsPath || ""}
            onChange={(e) => patch({ itemsPath: e.target.value })}
            placeholder="steps.http_1.data"
          />
          <VariableChips
            chips={chips}
            disabled={!canEdit}
            onInsert={(token) =>
              patch({ itemsPath: token.replace(/^\{\{|\}\}$/g, "").trim() })
            }
          />
        </div>
        <div className="form-field">
          <label htmlFor="simple-loop-alias">Item name</label>
          <input
            id="simple-loop-alias"
            disabled={!canEdit}
            value={config.itemAlias ?? "item"}
            onChange={(e) => patch({ itemAlias: e.target.value || "item" })}
            placeholder="item"
          />
          <div className="muted" style={{ fontSize: 11 }}>
            Use <code>{`{{${config.itemAlias || "item"}.email}}`}</code> and{" "}
            <code>{"{{loop.index}}"}</code> in following steps.
          </div>
        </div>
      </div>
    );
  }

  if (nodeType === "logic.merge") {
    return (
      <div className="stack">
        <div className="muted" style={{ fontSize: 12 }}>
          {meta.summary}
        </div>
        <div className="form-field">
          <label htmlFor="simple-merge-mode">When to continue</label>
          <select
            id="simple-merge-mode"
            disabled={!canEdit}
            value={config.mode || "wait_all"}
            onChange={(e) => patch({ mode: e.target.value })}
          >
            <option value="wait_all">Wait for all incoming paths</option>
            <option value="first_completed">Continue after the first path finishes</option>
          </select>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="muted" style={{ fontSize: 12 }}>
        {meta.summary}
      </div>
      <button type="button" className="btn btn-sm" onClick={onSwitchToDeveloper}>
        Configure Advanced Settings
      </button>
    </div>
  );
}
