import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import BrandMark from "../components/BrandMark.jsx";

const INTEGRATIONS = [
  {
    name: "Google Sheets",
    glyph: "GS",
    tone: "#059669",
    bg: "#ecfdf5",
    border: "#a7f3d0",
    auth: "OAuth2 / API Key",
    vaultKey: "accessToken"
  },
  {
    name: "Telegram Bot API",
    glyph: "TG",
    tone: "#0284c7",
    bg: "#f0f9ff",
    border: "#bae6fd",
    auth: "URL Token",
    vaultKey: "token"
  },
  {
    name: "WhatsApp Cloud",
    glyph: "WA",
    tone: "#16a34a",
    bg: "#f0fdf4",
    border: "#bbf7d0",
    auth: "Bearer Token",
    vaultKey: "accessToken"
  },
  {
    name: "Discord Webhooks",
    glyph: "DC",
    tone: "#4f46e5",
    bg: "#eef2ff",
    border: "#c7d2fe",
    auth: "Webhook Secret",
    vaultKey: "webhookId / token"
  },
  {
    name: "Slack Webhooks",
    glyph: "SL",
    tone: "#7c3aed",
    bg: "#f5f3ff",
    border: "#ddd6fe",
    auth: "Webhook Secret",
    vaultKey: "token"
  },
  {
    name: "Custom REST API",
    glyph: "{}",
    tone: "#334155",
    bg: "#f1f5f9",
    border: "#cbd5e1",
    auth: "Any Vault Auth",
    vaultKey: "token / apiKey"
  }
];

const HOW_IT_WORKS = [
  {
    step: "01",
    title: "Save API key in Vault",
    body: "Store tokens once inside your organization's encrypted AES-256-GCM Vault. Keys are isolated per org and never printed in logs or UI previews."
  },
  {
    step: "02",
    title: "Pick a Template or Wire Nodes",
    body: "Start from ready-made blueprints for Telegram, WhatsApp, Discord, Slack, or Sheets — complete with setup guides and URL validation."
  },
  {
    step: "03",
    title: "Dry-Run & Automate on Schedule",
    body: "Inspect a zero-side-effect redacted request preview before launching. Run on cron schedules, webhooks, or manual triggers with retries."
  }
];

export default function LandingPage() {
  const { user, loading } = useAuth();
  const isSignedIn = !loading && Boolean(user);

  return (
    <div className="landing-root">
      {/* Sticky Navbar */}
      <header className="landing-nav">
        <div className="landing-container landing-nav-inner">
          <Link to="/" style={{ textDecoration: "none" }}>
            <BrandMark />
          </Link>

          <nav className="landing-nav-links" aria-label="Primary">
            <a href="#features">Features</a>
            <a href="#integrations">Integrations</a>
            <a href="#how-it-works">How it Works</a>
          </nav>

          <div className="row" style={{ gap: 8 }}>
            {isSignedIn ? (
              <>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {user?.name || user?.email}
                </span>
                <Link to="/workflows" className="btn btn-primary btn-sm">
                  Open Workspace →
                </Link>
              </>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm">
                  Sign In
                </Link>
                <Link to="/register" className="btn btn-primary btn-sm">
                  Get Started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="landing-hero">
        <div className="landing-container">
          <div className="hero-content">
            <div className="hero-eyebrow">
              <span className="hero-eyebrow-dot" aria-hidden="true" />
              Encrypted Vault · Visual Builder · Reliable Workers
            </div>

            <h1 className="hero-title">
              Automate workflows across apps —{" "}
              <span className="hero-title-accent">without glue code</span>
            </h1>

            <p className="hero-subtitle">
              Build scheduled and event-driven pipelines connecting Google Sheets, Telegram,
              WhatsApp Cloud API, Discord, Slack, and custom REST APIs — backed by encrypted
              org secrets, dry-run previews, and resilient worker queues.
            </p>

            <div className="hero-actions">
              {isSignedIn ? (
                <Link to="/workflows" className="btn btn-primary btn-lg">
                  Open Workspace →
                </Link>
              ) : (
                <Link to="/register" className="btn btn-primary btn-lg">
                  Get Started Free →
                </Link>
              )}
              <a href="#how-it-works" className="btn btn-lg">
                See How it Works
              </a>
            </div>
          </div>

          {/* Stylized Live Pipeline Preview */}
          <div className="pipeline-window" aria-label="Sample Orkiva workflow pipeline preview">
            <div className="pipeline-window-bar">
              <div className="row" style={{ gap: 10 }}>
                <span className="window-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <strong style={{ fontSize: 13 }}>Daily Telegram Posts from Sheets</strong>
                <span className="badge badge-active">Active</span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="badge badge-role">0 9 * * * · IST</span>
                <span className="badge badge-COMPLETED">Dry-run verified</span>
              </div>
            </div>

            <div className="pipeline-canvas">
              <div className="pipeline-flow">
                <div className="pipeline-node">
                  <span className="pipeline-node-kind">Trigger</span>
                  <span className="pipeline-node-title">Schedule</span>
                  <span className="pipeline-node-meta">Daily at 09:00</span>
                </div>
                <div className="pipeline-connector" />
                <div className="pipeline-node">
                  <span className="pipeline-node-kind">Connector</span>
                  <span className="pipeline-node-title">Google Sheets</span>
                  <span className="pipeline-node-meta">2 rows fetched</span>
                </div>
                <div className="pipeline-connector" />
                <div className="pipeline-node">
                  <span className="pipeline-node-kind">Logic</span>
                  <span className="pipeline-node-title">Loop Rows</span>
                  <span className="pipeline-node-meta">item.content</span>
                </div>
                <div className="pipeline-connector" />
                <div className="pipeline-node highlight">
                  <span className="pipeline-node-kind">Condition</span>
                  <span className="pipeline-node-title">IF Pending</span>
                  <span className="pipeline-node-meta">status == PENDING</span>
                </div>
                <div className="pipeline-connector" />
                <div className="pipeline-fanout">
                  <div className="pipeline-fanout-row">
                    <div className="pipeline-node">
                      <span className="pipeline-node-kind" style={{ color: "#0284c7" }}>
                        Action
                      </span>
                      <span className="pipeline-node-title">Telegram</span>
                      <span className="pipeline-node-meta">200 OK · Sent</span>
                    </div>
                  </div>
                  <div className="pipeline-fanout-row">
                    <div className="pipeline-node">
                      <span className="pipeline-node-kind" style={{ color: "#16a34a" }}>
                        Action
                      </span>
                      <span className="pipeline-node-title">WhatsApp</span>
                      <span className="pipeline-node-meta">Template ready</span>
                    </div>
                  </div>
                  <div className="pipeline-fanout-row">
                    <div className="pipeline-node">
                      <span className="pipeline-node-kind" style={{ color: "#4f46e5" }}>
                        Action
                      </span>
                      <span className="pipeline-node-title">Discord</span>
                      <span className="pipeline-node-meta">Webhook ready</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="pipeline-window-footer">
              <span>
                <strong style={{ color: "#34d399" }}>POST</strong>{" "}
                https://api.telegram.org/bot
                <span className="pipeline-redacted">[REDACTED]</span>
                /sendMessage
              </span>
              <span style={{ color: "#94a3b8" }}>AES-256-GCM Vault · 0 secrets leaked</span>
            </div>
          </div>
        </div>
      </section>

      {/* Integrations Showcase */}
      <section id="integrations" className="landing-section">
        <div className="landing-container">
          <div className="section-header">
            <div className="section-kicker">Integrations</div>
            <h2 className="section-title">Ready-to-use connector blueprints</h2>
            <p className="muted" style={{ fontSize: 15 }}>
              Launch in seconds with pre-filled templates, inline setup guides, URL validation,
              and exact Vault key hints — no raw JSON guesswork required.
            </p>
          </div>

          <div className="integrations-grid">
            {INTEGRATIONS.map((item) => (
              <div key={item.name} className="integration-card">
                <span
                  className="integration-icon"
                  style={{
                    color: item.tone,
                    background: item.bg,
                    borderColor: item.border
                  }}
                >
                  {item.glyph}
                </span>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{item.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {item.auth}
                  </div>
                </div>
                <div style={{ marginTop: "auto" }}>
                  <code style={{ fontSize: 11 }}>{item.vaultKey}</code>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features Bento Grid */}
      <section id="features" className="landing-section" style={{ background: "#fcfdff" }}>
        <div className="landing-container">
          <div className="section-header">
            <div className="section-kicker">Platform</div>
            <h2 className="section-title">Built for calm, reliable automation</h2>
            <p className="muted" style={{ fontSize: 15 }}>
              Everything your team needs to design, secure, test, and monitor multi-step
              workflows across organizations.
            </p>
          </div>

          <div className="bento-grid">
            <div className="bento-card span-2">
              <span className="badge badge-role" style={{ alignSelf: "flex-start" }}>
                Visual Flow Builder
              </span>
              <h3>Simple mode for teams, full JSON for developers</h3>
              <p>
                Connect triggers, loops, conditional branches, AI assistants, and app actions
                on a clean left-to-right canvas with context-aware variable chips that only show
                relevant upstream outputs.
              </p>
              <div className="bento-preview-light">
                <span className="var-chip">{"{{item.status}}"}</span>
                <span className="var-chip">{"{{item.content}}"}</span>
                <span className="var-chip">{"{{loop.index}}"}</span>
                <span className="var-chip">{"{{steps.sheets_1.body}}"}</span>
                <span className="badge badge-required" style={{ marginLeft: 0 }}>
                  Required
                </span>
                <span className="badge badge-active">Valid URL</span>
              </div>
            </div>

            <div className="bento-card">
              <span className="badge badge-active" style={{ alignSelf: "flex-start" }}>
                AES-256-GCM
              </span>
              <h3>Encrypted Org Vault</h3>
              <p>
                Credentials are encrypted at rest with per-organization isolation, RBAC
                controls, and automatic redaction across errors, logs, and previews.
              </p>
              <div className="bento-preview">
                <div>{`{`}</div>
                <div>
                  {"  "}&quot;token&quot;:{" "}
                  <span className="pipeline-redacted">&quot;[REDACTED]&quot;</span>
                </div>
                <div>{`}`}</div>
              </div>
            </div>

            <div className="bento-card">
              <span className="badge badge-role" style={{ alignSelf: "flex-start" }}>
                Blueprints
              </span>
              <h3>One-click connector templates</h3>
              <p>
                Start from verified blueprints with embedded portal steps, permission
                checklists, token-rotation reminders, and quick Vault credential creation.
              </p>
              <div className="bento-preview-light">
                <span className="badge badge-role">Telegram</span>
                <span className="badge badge-role">WhatsApp</span>
                <span className="badge badge-role">Discord</span>
                <span className="badge badge-role">Slack</span>
              </div>
            </div>

            <div className="bento-card span-2">
              <span className="badge badge-COMPLETED" style={{ alignSelf: "flex-start" }}>
                Zero Side Effects
              </span>
              <h3>Dry-run preview before sending a single message</h3>
              <p>
                Verify interpolated URLs, headers, JSON bodies, Vault keys, and runtime
                placeholders right inside the step inspector — with zero outbound requests and
                full secret scrubbing.
              </p>
              <div className="bento-preview">
                <div>
                  <span style={{ color: "#34d399" }}>POST</span>{" "}
                  https://discord.com/api/webhooks/
                  <span className="pipeline-redacted">[REDACTED]</span>/
                  <span className="pipeline-redacted">[REDACTED]</span>
                </div>
                <div style={{ color: "#94a3b8" }}>
                  # Dry run only — no message was sent and Vault secrets are redacted.
                </div>
              </div>
            </div>

            <div className="bento-card span-2">
              <span className="badge badge-PENDING" style={{ alignSelf: "flex-start" }}>
                BullMQ Workers
              </span>
              <h3>Reliable execution &amp; readable retry timelines</h3>
              <p>
                Background workers execute scheduled and webhook jobs with exponential retry
                backoff, loop iteration grouping, one-click replay, and clear per-step
                status history.
              </p>
              <div className="bento-preview-light">
                <span className="badge badge-active">Completed · 659ms</span>
                <span className="badge badge-PENDING">Loop · 2 items</span>
                <span className="badge badge-role">Attempt 1 of 3</span>
                <span className="badge badge-inactive">Replay ready</span>
              </div>
            </div>

            <div className="bento-card">
              <span className="badge badge-role" style={{ alignSelf: "flex-start" }}>
                Multi-Tenant
              </span>
              <h3>Org-scoped RBAC</h3>
              <p>
                Switch cleanly between organizations with OWNER, ADMIN, MEMBER, and VIEWER
                roles guarding workflows, connectors, and Vault secrets.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="landing-section">
        <div className="landing-container">
          <div className="section-header">
            <div className="section-kicker">How it Works</div>
            <h2 className="section-title">From API key to automated pipeline in 3 steps</h2>
          </div>

          <div className="steps-grid">
            {HOW_IT_WORKS.map((item) => (
              <div key={item.step} className="step-card">
                <span className="step-number">{item.step}</span>
                <h3 style={{ margin: 0, fontSize: 16.5 }}>{item.title}</h3>
                <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
                  {item.body}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section style={{ padding: "64px 0" }}>
        <div className="landing-container">
          <div className="cta-banner">
            <h2>Ready to automate your team&apos;s daily workflows?</h2>
            <p>
              Connect Sheets, Telegram, WhatsApp, Discord, Slack, and custom APIs with
              encrypted credentials and zero-guesswork setup.
            </p>
            <div className="hero-actions">
              {isSignedIn ? (
                <Link to="/workflows" className="btn btn-lg" style={{ background: "#ffffff", color: "#0f172a", borderColor: "#ffffff" }}>
                  Open Workspace →
                </Link>
              ) : (
                <>
                  <Link to="/register" className="btn btn-lg" style={{ background: "#ffffff", color: "#0f172a", borderColor: "#ffffff" }}>
                    Create Free Account →
                  </Link>
                  <Link
                    to="/login"
                    className="btn btn-lg"
                    style={{
                      background: "transparent",
                      color: "#e0e7ff",
                      borderColor: "rgba(255,255,255,0.28)"
                    }}
                  >
                    Sign In
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Minimal Footer */}
      <footer className="landing-footer">
        <div className="landing-container landing-footer-inner">
          <div className="row" style={{ gap: 12 }}>
            <BrandMark />
            <span className="muted" style={{ fontSize: 12.5 }}>
              · Modern workflow automation
            </span>
          </div>
          <div className="row" style={{ gap: 18, fontSize: 13 }}>
            <a href="#features" className="muted">
              Features
            </a>
            <a href="#integrations" className="muted">
              Integrations
            </a>
            <a href="#how-it-works" className="muted">
              How it Works
            </a>
            <Link to={isSignedIn ? "/workflows" : "/login"} className="muted">
              {isSignedIn ? "Workspace" : "Sign In"}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
