import { NavLink, Outlet } from 'react-router-dom';
import {
  LayoutDashboard, Users, MessageSquare, Bot, Building2, CalendarDays,
  UserCheck, Repeat, Phone, BarChart3, Plug, LogOut, Briefcase,
} from 'lucide-react';
import { useAuth } from './auth';

const nav = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/crm', label: 'CRM', icon: Users },
  { to: '/inbox', label: 'Inbox', icon: MessageSquare },
  { to: '/company-info', label: 'Company Info', icon: Briefcase },
  { to: '/receptionist', label: 'AI Receptionist', icon: Bot },
  { to: '/properties', label: 'Properties', icon: Building2 },
  { to: '/appointments', label: 'Appointments', icon: CalendarDays },
  { to: '/agents', label: 'Agents', icon: UserCheck },
  { to: '/followups', label: 'Follow-ups', icon: Repeat },
  { to: '/calls', label: 'Calls', icon: Phone },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/integrations', label: 'Integrations', icon: Plug },
];

export default function Layout() {
  const { user, logout } = useAuth();
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[260px_1fr]">
      <aside className="border-b border-white/10 bg-ink-950/80 px-4 py-5 lg:border-b-0 lg:border-r">
        <div className="mb-8 flex items-center gap-3 px-2">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-lime-400 text-ink-950 font-display font-bold">AR</div>
          <div>
            <div className="font-display text-lg font-semibold">Aether Realty</div>
            <div className="text-xs text-zinc-500">AI automation workspace</div>
          </div>
        </div>
        <nav className="grid gap-1">
          {nav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm transition ${isActive ? 'bg-white/10 text-lime-400' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-100'}`
                }
              >
                <Icon size={18} />
                {item.label}
              </NavLink>
            );
          })}
        </nav>
        <div className="mt-8 rounded-2xl border border-white/10 p-3">
          <div className="text-sm font-medium">{user?.name}</div>
          <div className="text-xs text-zinc-500">{user?.email}</div>
          <button className="btn-ghost mt-3 w-full" onClick={() => logout()}>
            <LogOut size={16} /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 p-4 md:p-8">
        <Outlet />
      </main>
    </div>
  );
}
