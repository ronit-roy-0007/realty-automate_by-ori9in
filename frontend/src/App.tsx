import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import Layout from './Layout';
import Login from './pages/Login';
import Overview from './pages/Overview';
import Crm from './pages/Crm';
import Inbox from './pages/Inbox';
import Receptionist from './pages/Receptionist';
import CompanyInfo from './pages/CompanyInfo';
import Properties from './pages/Properties';
import Appointments from './pages/Appointments';
import Agents from './pages/Agents';
import Followups from './pages/Followups';
import Calls from './pages/Calls';
import Reports from './pages/Reports';
import Integrations from './pages/Integrations';

function Guard({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="grid min-h-screen place-items-center text-zinc-400">Loading workspace…</div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/" element={<Guard><Layout /></Guard>}>
        <Route index element={<Overview />} />
        <Route path="crm" element={<Crm />} />
        <Route path="inbox" element={<Inbox />} />
        <Route path="company-info" element={<CompanyInfo />} />
        <Route path="receptionist" element={<Receptionist />} />
        <Route path="properties" element={<Properties />} />
        <Route path="appointments" element={<Appointments />} />
        <Route path="agents" element={<Agents />} />
        <Route path="followups" element={<Followups />} />
        <Route path="calls" element={<Calls />} />
        <Route path="reports" element={<Reports />} />
        <Route path="integrations" element={<Integrations />} />
      </Route>
    </Routes>
  );
}
