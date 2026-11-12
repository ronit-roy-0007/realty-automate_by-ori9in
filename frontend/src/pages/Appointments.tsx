import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';

export default function Appointments() {
  const [rows, setRows] = useState<any[]>([]);
  const [leads, setLeads] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const [form, setForm] = useState({
    lead_id: '',
    agent_id: '',
    appointment_type: 'phone',
    appointment_category: 'consultation',
    buyer_agreement_required: false,
    buyer_agreement_signed: false,
    start_time: '',
    end_time: '',
    timezone: 'America/Chicago',
  });
  const [slots, setSlots] = useState<any[]>([]);
  const [error, setError] = useState('');

  function toLocalInput(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  async function load() {
    const [a, l, ag] = await Promise.all([api<{ appointments: any[] }>('/api/appointments'), api<{ leads: any[] }>('/api/leads'), api<{ agents: any[] }>('/api/agents')]);
    setRows(a.appointments); setLeads(l.leads); setAgents(ag.agents);
    const avail = await api<{ slots?: any[] }>('/api/appointments/availability');
    setSlots(avail.slots || []);
    setError('');
  }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load appointments')); }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    const lead = leads.find((x) => x.id === form.lead_id);
    const isShowing = form.appointment_category === 'showing';
    await api('/api/appointments', {
      method: 'POST',
      body: JSON.stringify({
        ...form,
        customer_id: lead?.customer_id,
        buyer_agreement_required: isShowing ? true : form.buyer_agreement_required,
        booking_source: 'dashboard',
      }),
    });
    setForm({
      lead_id: '',
      agent_id: '',
      appointment_type: 'phone',
      appointment_category: 'consultation',
      buyer_agreement_required: false,
      buyer_agreement_signed: false,
      start_time: '',
      end_time: '',
      timezone: 'America/Chicago',
    });
    load();
  }

  async function update(id: string, updates: Record<string, any>) {
    await api(`/api/appointments/${id}`, { method: 'PATCH', body: JSON.stringify(updates) });
    load();
  }

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-semibold">Appointments</h1>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <form className="card grid gap-3 p-5 md:grid-cols-3" onSubmit={create}>
        <div><label className="label">Lead</label>
          <select className="input" value={form.lead_id} onChange={(e) => setForm({ ...form, lead_id: e.target.value })} required>
            <option value="">Select lead</option>
            {leads.map((l) => <option key={l.id} value={l.id}>{l.full_name || l.email}</option>)}
          </select>
        </div>
        <div><label className="label">Agent</label>
          <select className="input" value={form.agent_id} onChange={(e) => setForm({ ...form, agent_id: e.target.value })}>
            <option value="">Unassigned</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div><label className="label">Medium</label>
          <select className="input" value={form.appointment_type} onChange={(e) => setForm({ ...form, appointment_type: e.target.value })}>
            <option value="phone">phone</option><option value="video">video</option><option value="in_person">in_person</option>
          </select>
        </div>
        <div><label className="label">Category</label>
          <select className="input" value={form.appointment_category} onChange={(e) => {
            const cat = e.target.value;
            setForm({
              ...form,
              appointment_category: cat,
              buyer_agreement_required: cat === 'showing',
            });
          }}>
            <option value="consultation">Consultation</option>
            <option value="showing">Home Tour / Showing (NAR Rule)</option>
            <option value="valuation">Listing Valuation</option>
            <option value="strategy">Investment Strategy</option>
          </select>
        </div>
        <div><label className="label">Start</label><input className="input" type="datetime-local" value={form.start_time} onChange={(e) => setForm({ ...form, start_time: e.target.value })} required /></div>
        <div><label className="label">End</label><input className="input" type="datetime-local" value={form.end_time} onChange={(e) => setForm({ ...form, end_time: e.target.value })} required /></div>
        {form.appointment_category === 'showing' && (
          <div className="md:col-span-3 flex items-center gap-2 text-sm bg-amber-500/10 border border-amber-500/20 p-3 rounded-xl text-amber-200">
            <input
              type="checkbox"
              id="buyer_agreement_signed"
              checked={form.buyer_agreement_signed}
              onChange={(e) => setForm({ ...form, buyer_agreement_signed: e.target.checked })}
              className="rounded"
            />
            <label htmlFor="buyer_agreement_signed" className="cursor-pointer">
              <strong>NAR Settlement Compliance:</strong> Written Buyer Representation Agreement has been signed before this showing.
            </label>
          </div>
        )}
        <button className="btn-primary md:col-span-3">Book appointment</button>
      </form>
      {slots.length > 0 && (
        <div className="card p-4">
          <h2 className="mb-3 font-medium">Open office hours</h2>
          <div className="flex flex-wrap gap-2">
            {slots.slice(0, 8).map((slot: any) => (
              <button key={slot.start} type="button" className="btn-ghost" onClick={() => setForm((f) => ({
                ...f,
                start_time: toLocalInput(slot.start),
                end_time: toLocalInput(slot.end),
                timezone: slot.timezone || f.timezone,
              }))}>
                {new Date(slot.start).toLocaleString()}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="text-zinc-500"><tr>{['Customer','Agent','When','Category','Agreement','Status','Actions'].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/5">
                <td className="px-4 py-3">{r.customer_name}</td>
                <td className="px-4 py-3">{r.agent_name || '—'}</td>
                <td className="px-4 py-3">{new Date(r.start_time).toLocaleString()}</td>
                <td className="px-4 py-3">
                  <span className="capitalize">{r.appointment_category || r.appointment_type}</span>
                </td>
                <td className="px-4 py-3">
                  {r.buyer_agreement_required ? (
                    r.buyer_agreement_signed ? (
                      <span className="badge bg-emerald-500/15 text-emerald-400">Signed</span>
                    ) : (
                      <span className="badge bg-amber-500/20 text-amber-300 font-medium">Required (Unsigned)</span>
                    )
                  ) : (
                    <span className="text-xs text-zinc-500">N/A</span>
                  )}
                </td>
                <td className="px-4 py-3">{r.status}</td>
                <td className="px-4 py-3 space-x-2">
                  <button className="btn-ghost text-xs" onClick={() => update(r.id, { status: 'confirmed' })}>Confirm</button>
                  <button className="btn-ghost text-xs" onClick={() => update(r.id, { status: 'cancelled' })}>Cancel</button>
                  {r.buyer_agreement_required && (
                    <button
                      className="btn-ghost text-xs text-amber-300"
                      onClick={() => update(r.id, { buyer_agreement_signed: !r.buyer_agreement_signed })}
                    >
                      {r.buyer_agreement_signed ? 'Mark Unsigned' : 'Mark Signed'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
