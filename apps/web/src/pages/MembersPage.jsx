import { useState, useEffect, useCallback } from "react";
import { apiRequest } from "../lib/api.js";
import { useAuth } from "../context/AuthContext.jsx";

export default function MembersPage() {
  const { activeOrg, user, canManageOrg, isOwner } = useAuth();
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("MEMBER");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!activeOrg?.id) return;
    setLoading(true);
    setError("");
    try {
      const res = await apiRequest(`/organizations/${activeOrg.id}/members`, {
        skipOrg: true
      });
      setMembers(res.members || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeOrg?.id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAdd = async (e) => {
    e.preventDefault();
    setError("");
    setAdding(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/members`, {
        method: "POST",
        skipOrg: true,
        body: { email, role }
      });
      setEmail("");
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  };

  const handleRoleChange = async (memberUserId, newRole) => {
    setError("");
    try {
      await apiRequest(`/organizations/${activeOrg.id}/members/${memberUserId}`, {
        method: "PATCH",
        skipOrg: true,
        body: { role: newRole }
      });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRemove = async (memberUserId, label) => {
    if (!window.confirm(`Remove ${label} from ${activeOrg.name}?`)) return;
    setError("");
    try {
      await apiRequest(`/organizations/${activeOrg.id}/members/${memberUserId}`, {
        method: "DELETE",
        skipOrg: true
      });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="stack">
      <div className="page-header" style={{ marginBottom: 4 }}>
        <div>
          <h1>Organization Members</h1>
          <div className="muted">{activeOrg?.name}</div>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {canManageOrg && (
        <div className="card">
          <form onSubmit={handleAdd} className="row">
            <input
              type="email"
              required
              placeholder="existing-user@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{ flex: 1, minWidth: 220 }}
            />
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {isOwner && <option value="OWNER">OWNER</option>}
              <option value="ADMIN">ADMIN</option>
              <option value="MEMBER">MEMBER</option>
              <option value="VIEWER">VIEWER</option>
            </select>
            <button type="submit" className="btn btn-primary" disabled={adding}>
              {adding ? "Adding..." : "Add Member"}
            </button>
          </form>
        </div>
      )}

      {loading ? (
        <div className="card muted">Loading members...</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Joined</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const isSelf = m.userId === user?.id;
                const canModifyTarget =
                  canManageOrg && (isOwner || m.role !== "OWNER");
                return (
                  <tr key={m.id}>
                    <td style={{ fontWeight: 600 }}>
                      {m.user?.name} {isSelf && <span className="muted">(you)</span>}
                    </td>
                    <td className="muted">{m.user?.email}</td>
                    <td>
                      {canModifyTarget ? (
                        <select
                          value={m.role}
                          onChange={(e) => handleRoleChange(m.userId, e.target.value)}
                        >
                          {isOwner && <option value="OWNER">OWNER</option>}
                          <option value="ADMIN">ADMIN</option>
                          <option value="MEMBER">MEMBER</option>
                          <option value="VIEWER">VIEWER</option>
                        </select>
                      ) : (
                        <span className="badge badge-role">{m.role}</span>
                      )}
                    </td>
                    <td className="muted">
                      {new Date(m.createdAt).toLocaleDateString()}
                    </td>
                    <td>
                      {(canModifyTarget || isSelf) && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => handleRemove(m.userId, m.user?.email)}
                        >
                          {isSelf ? "Leave" : "Remove"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
