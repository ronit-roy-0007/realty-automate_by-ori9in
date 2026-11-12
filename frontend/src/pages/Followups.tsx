import { useEffect, useState } from 'react';
import { api } from '../api';

export default function Followups() {
  const [data, setData] = useState<{ sequences: any[]; logs: any[] }>({ sequences: [], logs: [] });
  const [leads, setLeads] = useState<any[]>([]);
  const [leadId, setLeadId] = useState('');
  const [error, setError] = useState('');
  async function load() {
    const [follow, crm] = await Promise.all([api('/api/followups'), api('/api/leads')]);
    setData(follow);
    setLeads(crm.leads || []);
    setError('');
  }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load follow-ups')); }, []);
  async function pause(id: string, status: string) {
    await api(`/api/followups/${id}`, { method: 'PATCH', body: JSON.stringify({ sequence_status: status, pause_reason: status === 'paused' ? 'manual' : null }) });
    load();
  }
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-semibold">Follow-ups</h1>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <form className="card flex flex-wrap gap-3 p-4" onSubmit={async (e) => {
        e.preventDefault();
        if (!leadId) return;
        await api('/api/followups', { method: 'POST', body: JSON.stringify({ lead_id: leadId, channel: 'sms' }) });
        setLeadId('');
        load();
      }}>
        <select className="input max-w-sm" value={leadId} onChange={(e) => setLeadId(e.target.value)} required>
          <option value="">Select lead</option>
          {leads.map((l) => <option key={l.id} value={l.id}>{l.full_name || l.email || l.phone}</option>)}
        </select>
        <button className="btn-primary">Start follow-up sequence</button>
        <button type="button" className="btn-ghost" onClick={async () => {
          await api('/api/followups/run', { method: 'POST' });
          load();
        }}>Run due follow-ups now</button>
      </form>
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card overflow-x-auto">
          <h2 className="p-4 font-medium">Sequences</h2>
          <table className="w-full text-sm">
            <tbody>
              {data.sequences.map((s) => (
                <tr key={s.id} className="border-t border-white/5">
                  <td className="px-4 py-3">{s.full_name}<div className="text-xs text-zinc-500">{s.channel} · {s.sequence_status}</div></td>
                  <td className="px-4 py-3 text-xs">{s.next_followup_at ? new Date(s.next_followup_at).toLocaleString() : '—'}</td>
                  <td className="px-4 py-3"><button className="btn-ghost" onClick={() => pause(s.id, s.sequence_status === 'paused' ? 'active' : 'paused')}>{s.sequence_status === 'paused' ? 'Resume' : 'Pause'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card overflow-x-auto">
          <h2 className="p-4 font-medium">Activity log</h2>
          <table className="w-full text-sm">
            <tbody>
              {data.logs.map((l) => (
                <tr key={l.id} className="border-t border-white/5">
                  <td className="px-4 py-3">{l.full_name}<div className="text-xs text-zinc-500">{l.channel} · {l.status}</div></td>
                  <td className="px-4 py-3 text-xs">{new Date(l.scheduled_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
