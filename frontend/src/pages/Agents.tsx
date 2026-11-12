import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';

export default function Agents() {
  const [rows, setRows] = useState<any[]>([]);
  const [form, setForm] = useState({ name: '', email: '', phone: '', role: 'agent', intent_focus: 'BUY' });
  const [error, setError] = useState('');
  async function load() { setRows((await api('/api/agents')).agents); setError(''); }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load agents')); }, []);
  async function create(e: FormEvent) {
    e.preventDefault();
    await api('/api/agents', { method: 'POST', body: JSON.stringify({ ...form, intent_focus: [form.intent_focus], specialization: [form.intent_focus] }) });
    setForm({ name: '', email: '', phone: '', role: 'agent', intent_focus: 'BUY' });
    load();
  }
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-semibold">Agents</h1>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <form className="card grid gap-3 p-5 md:grid-cols-4" onSubmit={create}>
        <input className="input" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        <input className="input" placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input className="input" placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <select className="input" value={form.intent_focus} onChange={(e) => setForm({ ...form, intent_focus: e.target.value })}>
          {['BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST'].map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <button className="btn-primary">Add agent</button>
      </form>
      <div className="grid gap-4 md:grid-cols-2">
        {rows.map((a) => (
          <article key={a.id} className="card p-5">
            <div className="flex justify-between"><h2 className="font-medium">{a.name}</h2><span className="badge bg-white/10">{a.status}</span></div>
            <p className="text-sm text-zinc-400">{a.email} · {a.phone}</p>
            <p className="mt-1 text-xs text-zinc-500">Focus {(a.intent_focus || []).join(', ') || 'any intent'}</p>
            <p className="mt-2 text-sm">Open leads {a.open_leads} · Appointments {a.appointments}</p>
            <button className="btn-ghost mt-3" onClick={async () => {
              const next = a.status === 'active' ? 'inactive' : 'active';
              await api(`/api/agents/${a.id}`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
              load();
            }}>{a.status === 'active' ? 'Set inactive' : 'Set active'}</button>
          </article>
        ))}
      </div>
    </div>
  );
}
