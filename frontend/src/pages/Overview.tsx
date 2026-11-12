import { useEffect, useState } from 'react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Bar, BarChart } from 'recharts';
import { api } from '../api';

export default function Overview() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/api/overview').then(setData).catch((e) => setError(e.message)); }, []);
  if (error) return <p className="text-red-300">{error}</p>;
  if (!data) return <Skeleton />;
  const cards = [
    ['Total leads', data.total_leads],
    ['HOT', data.hot],
    ['MEDIUM', data.medium],
    ['COLD', data.cold],
    ['PENDING', data.pending],
    ['Buyers', data.buyers],
    ['Sellers', data.sellers],
    ['Renters', data.renters],
    ['Landlords', data.landlords],
    ['Investors', data.investors],
    ['Unclassified', data.unclassified],
    ['Converted', data.converted],
    ['Appointments', data.appointments],
    ['AI messages (7d)', data.messages_7d],
    ['AI calls (7d)', data.calls_7d],
    ['Human takeovers', data.takeovers],
  ];
  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-semibold">Overview</h1>
        <p className="text-sm text-zinc-400">Pipeline snapshot from PostgreSQL. Provider live status is on Integrations.</p>
      </header>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {cards.map(([label, value]) => (
          <div key={String(label)} className="card p-4">
            <div className="text-xs uppercase tracking-wide text-zinc-500">{label}</div>
            <div className="mt-2 font-display text-3xl">{value ?? 0}</div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="mb-4 font-medium">Leads · 14 days</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.trend || []}>
                <XAxis dataKey="day" stroke="#71717a" fontSize={12} />
                <YAxis stroke="#71717a" fontSize={12} allowDecimals={false} />
                <Tooltip contentStyle={{ background: '#12121C', border: '1px solid rgba(255,255,255,0.1)' }} />
                <Area type="monotone" dataKey="leads" stroke="#D4FF3E" fill="rgba(212,255,62,0.15)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="card p-5">
          <h2 className="mb-4 font-medium">By source</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.sources || []}>
                <XAxis dataKey="source" stroke="#71717a" fontSize={12} />
                <YAxis stroke="#71717a" fontSize={12} allowDecimals={false} />
                <Tooltip contentStyle={{ background: '#12121C', border: '1px solid rgba(255,255,255,0.1)' }} />
                <Bar dataKey="n" fill="#8B5CF6" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}

function Skeleton() {
  return <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="card h-24 animate-pulse bg-white/5" />)}</div>;
}
