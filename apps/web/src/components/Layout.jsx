import { useState, useEffect } from "react";
import { NavLink, Link, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { setRateLimitHandler } from "../lib/api.js";
import BrandMark from "./BrandMark.jsx";

function NavIcon({ name }) {
  switch (name) {
    case "workflows":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="6" height="6" rx="1.5" />
          <rect x="15" y="15" width="6" height="6" rx="1.5" />
          <rect x="15" y="3" width="6" height="6" rx="1.5" />
          <path d="M9 6h6M12 6v12h3" />
        </svg>
      );
    case "executions":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "credentials":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case "connectors":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
          <circle cx="12" cy="12" r="3.5" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="9" cy="8" r="3.5" />
          <path d="M3 19c0-3 2.7-5.5 6-5.5s6 2.5 6 5.5" />
          <path d="M17 11a2.5 2.5 0 1 0 0-5" />
          <path d="M18 14c2 .6 3.5 2.3 3.5 5" />
        </svg>
      );
  }
}

const getInitials = (name = "", email = "") => {
  const source = (name || email || "U").trim();
  const parts = source.split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return source.slice(0, 2).toUpperCase();
};

export default function Layout() {
  const { user, organizations, activeOrg, role, canManageOrg, switchOrg, createOrganization, logout } =
    useAuth();
  const location = useLocation();
  const isBuilder = /^\/workflows\/[^/]+$/.test(location.pathname);

  const [showNewOrg, setShowNewOrg] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [orgError, setOrgError] = useState("");
  const [creating, setCreating] = useState(false);
  const [rateLimitNotice, setRateLimitNotice] = useState("");

  useEffect(() => {
    let dismissTimer = null;
    setRateLimitHandler((msg) => {
      setRateLimitNotice(msg || "Too many requests — retrying shortly");
      if (dismissTimer) clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => setRateLimitNotice(""), 4000);
    });
    return () => {
      setRateLimitHandler(null);
      if (dismissTimer) clearTimeout(dismissTimer);
    };
  }, []);

  const handleCreateOrg = async (e) => {
    e.preventDefault();
    setOrgError("");
    setCreating(true);
    try {
      await createOrganization(newOrgName);
      setNewOrgName("");
      setShowNewOrg(false);
    } catch (err) {
      setOrgError(err.message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-top">
          <Link to="/" title="Back to Orkiva home" style={{ textDecoration: "none" }}>
            <BrandMark />
          </Link>
        </div>

        <div className="org-switcher">
          <label htmlFor="org-select">Organization</label>
          {organizations.length > 0 ? (
            <select
              id="org-select"
              value={activeOrg?.id || ""}
              onChange={(e) => switchOrg(e.target.value)}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name} ({org.role})
                </option>
              ))}
            </select>
          ) : (
            <div className="muted">No organizations yet</div>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowNewOrg(true)}
          >
            + New Organization
          </button>
        </div>

        <nav aria-label="Workspace navigation">
          <div className="nav-section-label">Workspace</div>
          <NavLink to="/workflows" className="nav-link">
            <NavIcon name="workflows" />
            Workflows
          </NavLink>
          <NavLink to="/executions" className="nav-link">
            <NavIcon name="executions" />
            Executions
          </NavLink>
          <NavLink to="/credentials" className="nav-link">
            <NavIcon name="credentials" />
            Credentials Vault
          </NavLink>

          <div className="nav-section-label" style={{ marginTop: 8 }}>
            Organization
          </div>
          {canManageOrg && (
            <NavLink to="/admin/connectors" className="nav-link">
              <NavIcon name="connectors" />
              Connectors
            </NavLink>
          )}
          <NavLink to="/settings/members" className="nav-link">
            <NavIcon name="members" />
            Members
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="user-avatar" aria-hidden="true">
              {getInitials(user?.name, user?.email)}
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {user?.name}
              </div>
              <div className="muted" style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {user?.email}
              </div>
            </div>
            {role && <span className="badge badge-role" style={{ fontSize: 10 }}>{role}</span>}
          </div>
          <button type="button" className="btn btn-sm" onClick={logout}>
            Log out
          </button>
        </div>
      </aside>

      <main className={isBuilder ? "main-content builder-mode" : "main-content"}>
        {rateLimitNotice && (
          <div
            role="status"
            aria-live="polite"
            style={{
              position: "fixed",
              right: 20,
              bottom: 20,
              zIndex: 1200,
              background: "var(--warning-bg)",
              color: "#92400e",
              border: "1px solid var(--warning-border)",
              borderRadius: "var(--radius)",
              padding: "10px 14px",
              fontSize: 13,
              fontWeight: 500,
              boxShadow: "var(--shadow)"
            }}
          >
            {rateLimitNotice}
          </div>
        )}
        {!activeOrg ? (
          <div className="card" style={{ maxWidth: 460, margin: "40px auto" }}>
            <h2 style={{ marginTop: 0 }}>Create your first organization</h2>
            <p className="muted">
              Workflows, credentials, and executions are isolated inside organizations.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowNewOrg(true)}
            >
              Create Organization
            </button>
          </div>
        ) : (
          <Outlet />
        )}
      </main>

      {showNewOrg && (
        <div className="modal-backdrop" onClick={() => setShowNewOrg(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Create Organization</h3>
            {orgError && <div className="alert alert-error">{orgError}</div>}
            <form onSubmit={handleCreateOrg} className="stack">
              <div className="form-field">
                <label htmlFor="new-org-name">Organization Name</label>
                <input
                  id="new-org-name"
                  required
                  minLength={2}
                  maxLength={100}
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  placeholder="Acme Inc"
                />
              </div>
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowNewOrg(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={creating}>
                  {creating ? "Creating..." : "Create"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
