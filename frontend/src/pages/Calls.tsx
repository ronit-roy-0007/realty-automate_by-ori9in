import { useEffect, useState } from 'react';
import { api } from '../api';

function statusClass(status: string) {
  if (status === 'completed' || status === 'transferred') return 'bg-lime-400/20 text-lime-300';
  if (status === 'failed' || status === 'busy') return 'bg-red-500/20 text-red-200';
  if (status === 'in_progress' || status === 'ringing') return 'bg-violet-500/20 text-violet-200';
  return 'bg-white/10 text-zinc-300';
}

export default function Calls() {
  const [calls, setCalls] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [to, setTo] = useState('');
  const [purpose, setPurpose] = useState('requested_callback');
  const [sim, setSim] = useState('');
  const [simChat, setSimChat] = useState<any[]>([]);
  const [callSid, setCallSid] = useState('');

  async function load() {
    const d = await api<{ calls: any[] }>('/api/calls');
    setCalls(d.calls || []);
    setError('');
  }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load calls')); }, []);

  async function openCall(id: string) {
    const d = await api(`/api/calls/${id}`);
    setSelected(d.call);
    setMessages(d.messages || []);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
      <section>
        <h1 className="font-display text-3xl font-semibold">Calls</h1>
        <p className="mt-1 text-sm text-zinc-400">Inbound receptionist, outbound consent callbacks, transcripts and outcomes.</p>
        {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
        <form className="card mt-4 flex flex-wrap gap-3 p-4" onSubmit={async (e) => {
          e.preventDefault();
          if (!to.trim()) return;
          try {
            await api('/api/voice/outbound', { method: 'POST', body: JSON.stringify({ to, purpose }) });
            setTo('');
            await load();
          } catch (err: any) {
            setError(err.message || 'Outbound call failed');
          }
        }}>
          <input className="input max-w-xs" placeholder="+1 phone with consent" value={to} onChange={(e) => setTo(e.target.value)} />
          <select className="input max-w-[220px]" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
            <option value="requested_callback">Requested callback</option>
            <option value="qualified_follow_up">Qualified follow-up</option>
            <option value="appointment_reminder">Appointment reminder</option>
            <option value="appointment_confirmation">Appointment confirmation</option>
            <option value="missed_call_callback">Missed-call callback</option>
          </select>
          <button className="btn-primary">Queue outbound</button>
          <p className="w-full text-xs text-zinc-500">Places a real Twilio PSTN call when Twilio is configured and DEMO_MODE is false. The simulator on the right never dials the public telephone network.</p>
        </form>
        <div className="mt-4 overflow-x-auto card">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="text-zinc-500">
              <tr>{['When', 'Dir', 'From / To', 'Intent', 'Status', 'Duration', 'Outcome', 'Agent'].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {calls.length === 0 && <tr><td className="px-4 py-6 text-zinc-500" colSpan={8}>No call records yet. Use the voice simulator or a Twilio number.</td></tr>}
              {calls.map((c) => (
                <tr key={c.id} className="cursor-pointer border-t border-white/5 hover:bg-white/5" onClick={() => openCall(c.id)}>
                  <td className="px-4 py-3 text-xs">{c.created_at ? new Date(c.created_at).toLocaleString() : '—'}</td>
                  <td className="px-4 py-3">{c.direction || 'inbound'}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{c.full_name || c.from_phone || 'Unknown'}</div>
                    <div className="text-xs text-zinc-500">{c.from_phone} → {c.to_phone}</div>
                  </td>
                  <td className="px-4 py-3">{c.lead_intent || 'UNKNOWN'}</td>
                  <td className="px-4 py-3"><span className={`badge ${statusClass(c.call_status)}`}>{c.call_status}</span></td>
                  <td className="px-4 py-3 tabular-nums">{c.duration ?? '—'}</td>
                  <td className="px-4 py-3 text-xs">{c.outcome || '—'}</td>
                  <td className="px-4 py-3">{c.agent_name || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <aside className="space-y-4">
        <section className="card space-y-3 p-5">
          <h2 className="font-medium">Voice simulator</h2>
          <p className="text-xs text-zinc-500">Same intelligence as the telephone receptionist. Does not place a live PSTN call.</p>
          <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-white/10 p-3 text-sm">
            {simChat.length === 0 && <div className="text-zinc-500">Try: I want to sell my house in Dallas.</div>}
            {simChat.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'ml-6 rounded-xl bg-violet-600/30 px-3 py-2' : 'mr-6 rounded-xl bg-white/10 px-3 py-2'}>{m.text}</div>
            ))}
          </div>
          <div className="flex gap-2">
            <input className="input" value={sim} onChange={(e) => setSim(e.target.value)} placeholder="Speak as the caller" />
            <button type="button" className="btn-primary" onClick={async () => {
              const text = sim.trim();
              if (!text) return;
              setSim('');
              setSimChat((rows) => [...rows, { role: 'user', text }]);
              try {
                const d = await api('/api/voice/simulate', { method: 'POST', body: JSON.stringify({ message: text, call_sid: callSid || undefined }) });
                setCallSid(d.call_sid);
                setSimChat((rows) => [...rows, { role: 'bot', text: d.reply || 'No reply' }]);
                await load();
              } catch (err: any) {
                setSimChat((rows) => [...rows, { role: 'bot', text: err.message || 'Simulator failed' }]);
              }
            }}>Say</button>
          </div>
        </section>
        <section className="card p-5 text-sm">
          {!selected && <p className="text-zinc-400">Select a call to inspect transcript, summary and CRM outcome.</p>}
          {selected && (
            <div className="space-y-3">
              <h2 className="font-display text-xl">{selected.full_name || selected.from_phone}</h2>
              <p>{selected.direction} · {selected.call_status} · {selected.outcome || 'no outcome yet'}</p>
              <p>Intent {selected.lead_intent || 'UNKNOWN'} · Temp {selected.lead_temperature || 'PENDING'} · Score {selected.intent_score ?? '—'}</p>
              <p>Duration {selected.duration ?? '—'}s · Agent {selected.agent_name || 'unassigned'}</p>
              {selected.summary && <p className="text-zinc-300">{selected.summary}</p>}
              <div>
                <div className="text-xs uppercase text-zinc-500">Transcript</div>
                {messages.length === 0 && <p className="text-zinc-500">{selected.transcript || 'No transcript stored yet.'}</p>}
                {messages.map((m, i) => (
                  <div key={i} className="mt-1 text-zinc-300">{m.direction}: {m.message_content}</div>
                ))}
              </div>
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
