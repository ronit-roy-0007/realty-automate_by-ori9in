import { useEffect, useState } from 'react';
import { api } from '../api';

const TABS = [
  { id: '', label: 'All' },
  { id: 'BUY', label: 'Buyers' },
  { id: 'SELL', label: 'Sellers' },
  { id: 'RENT', label: 'Renters' },
  { id: 'RENT_OUT', label: 'Landlords' },
  { id: 'INVEST', label: 'Investors' },
  { id: 'UNKNOWN', label: 'Unclassified' },
];

const temps = ['', 'HOT', 'MEDIUM', 'COLD', 'PENDING'];

function tempClass(temp: string) {
  if (temp === 'HOT') return 'bg-lime-400/20 text-lime-300';
  if (temp === 'MEDIUM') return 'bg-violet-500/20 text-violet-200';
  if (temp === 'COLD') return 'bg-sky-500/20 text-sky-200';
  return 'bg-white/10 text-zinc-300';
}

export default function Crm() {
  const [leads, setLeads] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const [pipeline, setPipeline] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [intent, setIntent] = useState('');
  const [temperature, setTemperature] = useState('');
  const [agentId, setAgentId] = useState('');
  const [location, setLocation] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [selected, setSelected] = useState<any>(null);
  const [matches, setMatches] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function load() {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (intent) params.set('intent', intent);
    if (temperature) params.set('temperature', temperature);
    if (agentId) params.set('agent_id', agentId);
    if (location) params.set('location', location);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const [d, a, p] = await Promise.all([
      api<{ leads: any[] }>(`/api/leads?${params}`),
      api<{ agents: any[] }>('/api/agents'),
      api<{ pipelines: any[] }>('/api/pipeline'),
    ]);
    setLeads(d.leads);
    setAgents(a.agents);
    setPipeline(p.pipelines || []);
    setError('');
  }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load CRM')); }, [intent, temperature, agentId]);

  async function openLead(id: string) {
    const [d, m] = await Promise.all([
      api(`/api/leads/${id}`),
      api(`/api/leads/${id}/matches`).catch(() => ({ properties: [] })),
    ]);
    setSelected(d);
    setMatches(m.properties || []);
  }

  const counts = Object.fromEntries((pipeline || []).map((row) => [row.intent, row]));
  const activePipe = intent ? counts[intent] : null;

  return (
    <div className="grid gap-6 lg:grid-cols-[1.3fr_0.9fr]">
      <section>
        <h1 className="font-display text-3xl font-semibold">CRM</h1>
        {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {TABS.map((tab) => (
            <button
              key={tab.id || 'all'}
              className={`rounded-full px-3 py-1.5 text-sm ${intent === tab.id ? 'bg-lime-400 text-ink-950' : 'bg-white/5 text-zinc-300 hover:bg-white/10'}`}
              onClick={() => setIntent(tab.id)}
            >
              {tab.label}
              <span className="ml-2 text-xs opacity-70">{tab.id ? (counts[tab.id]?.total || 0) : leads.length}</span>
            </button>
          ))}
        </div>
        {activePipe && (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="card p-3 text-xs text-zinc-400">Total<div className="font-display text-2xl text-zinc-100">{activePipe.total}</div></div>
            <div className="card p-3 text-xs text-zinc-400">HOT / MED / COLD<div className="font-display text-lg text-zinc-100">{activePipe.hot} / {activePipe.medium} / {activePipe.cold}</div></div>
            <div className="card p-3 text-xs text-zinc-400">Assigned / converted<div className="font-display text-lg text-zinc-100">{activePipe.assigned} / {activePipe.converted}</div></div>
            <div className="card p-3 text-xs text-zinc-400">Avg qualification<div className="font-display text-2xl text-zinc-100">{activePipe.avg_progress || 0}%</div></div>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
          <input className="input max-w-sm" placeholder="Search name, email, phone" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} />
          <input className="input max-w-[160px]" placeholder="Location" value={location} onChange={(e) => setLocation(e.target.value)} />
          <select className="input max-w-[160px]" value={temperature} onChange={(e) => setTemperature(e.target.value)}>
            {temps.map((c) => <option key={c} value={c}>{c || 'All temperatures'}</option>)}
          </select>
          <select className="input max-w-[180px]" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">All agents</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input className="input max-w-[150px]" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input className="input max-w-[150px]" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <button className="btn-ghost" onClick={() => load()}>Search</button>
        </div>
        <div className="mt-4 overflow-x-auto card">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="text-zinc-500">
              <tr>{['Lead', 'Intent', 'Temp', 'Score', 'Progress', 'Agent', 'Follow-up', 'Source'].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id} className="cursor-pointer border-t border-white/5 hover:bg-white/5" onClick={() => openLead(l.id)}>
                  <td className="px-4 py-3">
                    <div className="font-medium">{l.full_name || 'Unknown'}</div>
                    <div className="text-xs text-zinc-500">{l.email || l.phone}</div>
                  </td>
                  <td className="px-4 py-3">{l.lead_intent || 'UNKNOWN'}</td>
                  <td className="px-4 py-3"><span className={`badge ${tempClass(l.lead_temperature || l.intent_category || 'PENDING')}`}>{l.lead_temperature || l.intent_category || 'PENDING'}</span></td>
                  <td className="px-4 py-3 tabular-nums">{l.intent_score ?? '—'}</td>
                  <td className="px-4 py-3">
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/10">
                      <div className="h-full bg-lime-400" style={{ width: `${l.qualification_progress || 0}%` }} />
                    </div>
                    <div className="mt-1 text-[10px] text-zinc-500">{l.qualification_progress || 0}%</div>
                  </td>
                  <td className="px-4 py-3">{l.agent_name || 'Unassigned'}</td>
                  <td className="px-4 py-3 text-xs">{l.followup_status || '—'}</td>
                  <td className="px-4 py-3">{l.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <aside className="card p-5">
        {!selected && <p className="text-sm text-zinc-400">Select a lead to view profile, qualification and assignment.</p>}
        {selected && (
          <div className="space-y-3 text-sm">
            <h2 className="font-display text-xl">{selected.lead.full_name}</h2>
            <p>{selected.lead.email} · {selected.lead.phone}</p>
            <p>Intent {selected.lead.lead_intent || 'UNKNOWN'} · Temp {selected.lead.lead_temperature || selected.lead.intent_category || 'PENDING'} · Score {selected.lead.intent_score ?? '—'}</p>
            <p>{selected.lead.preferred_location || 'no location'} · {selected.lead.property_type || 'any type'}</p>
            <p>Budget {selected.lead.budget_min ?? '?'} – {selected.lead.budget_max ?? '?'}</p>
            <p>Beds {selected.lead.bedrooms ?? '—'} · Baths {selected.lead.bathrooms ?? '—'}</p>
            {selected.lead.lead_intent === 'SELL' && <p>Est. value {selected.lead.estimated_value ?? '—'} · Asking {selected.lead.expected_selling_price ?? '—'} · {selected.lead.property_condition || 'condition unknown'}</p>}
            {selected.lead.lead_intent === 'RENT' && <p>Move-in {selected.lead.move_in_date || '—'} · Lease {selected.lead.lease_duration || '—'}</p>}
            {selected.lead.lead_intent === 'RENT_OUT' && <p>Expected rent {selected.lead.expected_rent ?? '—'} · Available {selected.lead.availability_date || '—'}</p>}
            {selected.lead.lead_intent === 'INVEST' && <p>{selected.lead.investment_strategy || 'strategy unknown'} · {selected.lead.investment_horizon || 'horizon unknown'}</p>}
            <p>Assigned: {selected.lead.agent_name || 'Unassigned'} · Conversations tracked in Inbox</p>
            <label className="label">Assign agent</label>
            <select className="input" defaultValue={selected.lead.assigned_agent_id || ''} onChange={async (e) => {
              setBusy('assign');
              await api(`/api/leads/${selected.lead.id}/assign`, { method: 'POST', body: JSON.stringify({ agent_id: e.target.value || null }) });
              await openLead(selected.lead.id);
              await load();
              setBusy('');
            }}>
              <option value="">Unassigned</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <label className="label">Status</label>
            <select className="input" value={selected.lead.lead_status} onChange={async (e) => {
              setBusy('status');
              await api(`/api/leads/${selected.lead.id}`, { method: 'PATCH', body: JSON.stringify({ lead_status: e.target.value }) });
              await openLead(selected.lead.id);
              await load();
              setBusy('');
            }}>
              {['new','working','qualified','appointment_pending','appointment_booked','nurturing','converted','lost','opted_out','archived'].map((s) => <option key={s}>{s}</option>)}
            </select>
            <button className="btn-primary w-full" disabled={busy === 'qualify'} onClick={async () => {
              setBusy('qualify');
              await api(`/api/qualify/${selected.lead.id}`, { method: 'POST', body: JSON.stringify({}) });
              await openLead(selected.lead.id);
              await load();
              setBusy('');
            }}>{busy === 'qualify' ? 'Scoring…' : 'Re-qualify lead'}</button>
            <div>
              <div className="text-xs uppercase text-zinc-500">Matching inventory</div>
              {matches.length === 0 && <p className="text-zinc-500">No verified listings match this lead yet.</p>}
              {matches.map((p: any) => (
                <div key={p.id} className="mt-1 text-zinc-300">{p.property_name} · {p.city || '—'} · {p.availability_status}</div>
              ))}
            </div>
            <div>
              <div className="text-xs uppercase text-zinc-500">Calls</div>
              {(selected.calls || []).length === 0 && <p className="text-zinc-500">No telephone records for this lead.</p>}
              {(selected.calls || []).map((call: any) => (
                <div key={call.id} className="mt-1 text-zinc-400">{call.direction || 'inbound'} · {call.call_status} · {call.outcome || '—'} · {call.duration ?? 0}s</div>
              ))}
            </div>
            <div>
              <div className="text-xs uppercase text-zinc-500">Score history</div>
              {(selected.score_history || []).map((h: any) => (
                <div key={h.id} className="mt-1 text-zinc-400">{h.old_category || '—'} → {h.new_category} ({h.new_score})</div>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
