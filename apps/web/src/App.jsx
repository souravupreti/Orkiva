import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./context/AuthContext.jsx";
import Layout from "./components/Layout.jsx";
import LandingPage from "./pages/LandingPage.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import RegisterPage from "./pages/RegisterPage.jsx";
import WorkflowsPage from "./pages/WorkflowsPage.jsx";
import WorkflowBuilderPage from "./pages/WorkflowBuilderPage.jsx";
import ExecutionsPage from "./pages/ExecutionsPage.jsx";
import ExecutionDetailPage from "./pages/ExecutionDetailPage.jsx";
import CredentialsPage from "./pages/CredentialsPage.jsx";
import ConnectorsAdminPage from "./pages/ConnectorsAdminPage.jsx";
import MembersPage from "./pages/MembersPage.jsx";

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return <div className="auth-page muted">Loading Orkiva...</div>;
  }
  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />

      <Route
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route path="/dashboard" element={<Navigate to="/workflows" replace />} />
        <Route path="/workflows" element={<WorkflowsPage />} />
        <Route path="/workflows/:id" element={<WorkflowBuilderPage />} />
        <Route path="/executions" element={<ExecutionsPage />} />
        <Route path="/executions/:id" element={<ExecutionDetailPage />} />
        <Route path="/credentials" element={<CredentialsPage />} />
        <Route path="/admin/connectors" element={<ConnectorsAdminPage />} />
        <Route path="/settings/members" element={<MembersPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
