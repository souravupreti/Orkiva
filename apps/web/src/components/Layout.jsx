import { useState, useEffect } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { setRateLimitHandler } from "../lib/api.js";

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
        <div className="brand-mark">
          <span className="brand-dot" />
          Orkiva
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

        <nav>
          <NavLink to="/workflows" className="nav-link">
            Workflows
          </NavLink>
          <NavLink to="/executions" className="nav-link">
            Executions
          </NavLink>
          <NavLink to="/credentials" className="nav-link">
            Credentials
          </NavLink>
          {canManageOrg && (
            <NavLink to="/admin/connectors" className="nav-link">
              Connectors
            </NavLink>
          )}
          <NavLink to="/settings/members" className="nav-link">
            Org Members
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <div>
            <div style={{ fontWeight: 600 }}>{user?.name}</div>
            <div className="muted">{user?.email}</div>
            {role && (
              <span className="badge badge-role" style={{ marginTop: 4 }}>
                {role}
              </span>
            )}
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
              border: "1px solid var(--warning)",
              borderRadius: 10,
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
