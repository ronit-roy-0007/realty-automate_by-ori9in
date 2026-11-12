import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api';

export default function Reports() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/api/reports').then(setData).catch((e) => setError(e.message || 'Unable to load reports')); }, []);
  if (error) return <p className="text-red-300">{error}</p>;
  if (!data) return <div className="card h-40 animate-pulse bg-white/5" />;
  const m = data.factual_metrics || {};
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-semibold">Reports</h1>
      <div className="grid gap-4 md:grid-cols-4">
        {[['Leads', m.total_leads], ['Converted', m.converted], ['Appointments', m.appointments_booked], ['AI messages', m.ai_messages]].map(([k, v]) => (
          <div key={String(k)} className="card p-4"><div className="text-xs text-zinc-500">{k}</div><div className="font-display text-3xl">{v ?? 0}</div></div>
        ))}
      </div>
      {(data.reports || []).length > 0 && (
        <div className="card p-5 space-y-2">
          <h2 className="font-medium">Saved AI reports</h2>
          {data.reports.map((report: any) => (
            <div key={report.id} className="rounded-xl border border-white/10 px-3 py-2 text-sm">
              <div className="font-medium">{report.report_type || 'report'}</div>
              <div className="text-xs text-zinc-500">{report.period_end ? new Date(report.period_end).toLocaleDateString() : ''}</div>
            </div>
          ))}
        </div>
      )}
      <div className="card p-5">
        <h2 className="mb-4 font-medium">Agent performance</h2>
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data.agent_performance || []}>
              <XAxis dataKey="name" stroke="#71717a" fontSize={12} />
              <YAxis stroke="#71717a" fontSize={12} allowDecimals={false} />
              <Tooltip contentStyle={{ background: '#12121C', border: '1px solid rgba(255,255,255,0.1)' }} />
              <Bar dataKey="leads" fill="#8B5CF6" radius={[8,8,0,0]} />
              <Bar dataKey="converted" fill="#D4FF3E" radius={[8,8,0,0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
