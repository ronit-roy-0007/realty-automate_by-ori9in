import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';

export default function Receptionist() {
  const [form, setForm] = useState<any>({ name: '', business_email: '', business_phone: '', timezone: 'America/Chicago', configuration: {} });
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [chat, setChat] = useState<any[]>([]);
  const [draft, setDraft] = useState('');
  const [sessionId, setSessionId] = useState(() => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())));
  const [chatMeta, setChatMeta] = useState<any>(null);

  useEffect(() => {
    api('/api/receptionist').then((d) => setForm({ ...d.tenant, configuration: d.tenant.configuration || {} })).catch((e) => setError(e.message || 'Unable to load receptionist'));
  }, []);

  function cfg(path: string, value: string) {
    setForm((f: any) => ({ ...f, configuration: { ...f.configuration, [path]: value } }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/receptionist', { method: 'PUT', body: JSON.stringify(form) });
      setSaved('Receptionist settings saved. n8n does not need to be opened.');
      setError('');
    } catch (err: any) {
      setError(err.message || 'Save failed');
    }
  }

  const c = form.configuration || {};
  return (
    <>
    <form className="max-w-3xl space-y-4" onSubmit={onSubmit}>
      <h1 className="font-display text-3xl font-semibold">AI receptionist</h1>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <p className="text-sm text-zinc-400">Greeting, agency facts, hours and escalation. The AI never invents policies that are not saved here.</p>
      <div className="grid gap-4 md:grid-cols-2">
        <div><label className="label">Agency name</label><input className="input" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div><label className="label">Business email</label><input className="input" value={form.business_email || ''} onChange={(e) => setForm({ ...form, business_email: e.target.value })} /></div>
        <div><label className="label">Business phone</label><input className="input" value={form.business_phone || ''} onChange={(e) => setForm({ ...form, business_phone: e.target.value })} /></div>
        <div><label className="label">Timezone</label><input className="input" value={form.timezone || ''} onChange={(e) => setForm({ ...form, timezone: e.target.value })} /></div>
      </div>
      <div><label className="label">Greeting</label><textarea className="input min-h-24" value={c.greeting || ''} onChange={(e) => cfg('greeting', e.target.value)} /></div>
      <div><label className="label">Fallback / after-hours message</label><textarea className="input min-h-24" value={c.fallback_message || ''} onChange={(e) => cfg('fallback_message', e.target.value)} /></div>
      <div><label className="label">Agency information (JSON)</label><textarea className="input min-h-32 font-mono text-xs" value={JSON.stringify(c.agency_profile || {}, null, 2)} onChange={(e) => {
        try { setForm((f: any) => ({ ...f, configuration: { ...f.configuration, agency_profile: JSON.parse(e.target.value) } })); } catch { /* keep typing */ }
      }} /></div>
      <div><label className="label">Business hours (JSON)</label><textarea className="input min-h-24 font-mono text-xs" value={JSON.stringify(c.business_hours || {}, null, 2)} onChange={(e) => {
        try { setForm((f: any) => ({ ...f, configuration: { ...f.configuration, business_hours: JSON.parse(e.target.value) } })); } catch { /* keep typing */ }
      }} /></div>
      {saved && <div className="rounded-xl border border-lime-400/30 bg-lime-400/10 px-3 py-2 text-sm text-lime-200">{saved}</div>}
      <button className="btn-primary">Save receptionist</button>
    </form>
      <section className="card mt-6 max-w-3xl space-y-3 p-5">
        <h2 className="font-medium">Local playground</h2>
        <p className="text-sm text-zinc-400">Test BUY, SELL, RENT, RENT_OUT and INVEST here. Replies use Gemini when configured, otherwise DEMO_MODE extraction.</p>
        <div className="max-h-72 space-y-2 overflow-y-auto rounded-xl border border-white/10 p-3 text-sm">
          {chat.length === 0 && <div className="text-zinc-500">No messages yet. Try: I want to buy a 3 bedroom in Dallas around 425000.</div>}
          {chat.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'ml-8 rounded-xl bg-violet-600/30 px-3 py-2' : 'mr-8 rounded-xl bg-white/10 px-3 py-2'}>{m.text}</div>
          ))}
        </div>
        {chatMeta && (
          <div className="space-y-1 rounded-lg bg-white/5 p-2.5 text-xs text-zinc-400">
            <div>
              <span className="font-semibold text-zinc-300">Intent:</span> {chatMeta.lead_intent || 'UNKNOWN'} ·{' '}
              <span className="font-semibold text-zinc-300">Temperature:</span> {chatMeta.lead_temperature || 'PENDING'} ·{' '}
              <span className="font-semibold text-zinc-300">Score:</span> {chatMeta.lead_score ?? '—'}
            </div>
            {chatMeta.facts && (
              <div className="text-[11px] text-zinc-400">
                <span>Location: {chatMeta.facts.preferred_location || '—'}</span> ·{' '}
                <span>Beds: {chatMeta.facts.bedrooms ?? '—'}</span> ·{' '}
                <span>Budget: {chatMeta.facts.budget_max ? `$${Number(chatMeta.facts.budget_max).toLocaleString()}` : (chatMeta.facts.budget_min ? `$${Number(chatMeta.facts.budget_min).toLocaleString()}` : '—')}</span> ·{' '}
                <span>Type: {chatMeta.facts.property_type || '—'}</span> ·{' '}
                <span>Timeline: {chatMeta.facts.timeline || chatMeta.facts.purchase_timeline || '—'}</span>
              </div>
            )}
          </div>
        )}
        <div className="flex gap-2">
          <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message the receptionist" />
          <button type="button" className="btn-primary" onClick={async () => {
            const text = draft.trim();
            if (!text) return;
            setDraft('');
            setChat((rows) => [...rows, { role: 'user', text }]);
            try {
              const d = await api('/api/receptionist/chat', { method: 'POST', body: JSON.stringify({ message: text, session_id: sessionId }) });
              setSessionId(d.session_id || sessionId);
              setChatMeta(d);
              setChat((rows) => [...rows, { role: 'bot', text: d.reply || 'No reply' }]);
            } catch (err: any) {
              setChat((rows) => [...rows, { role: 'bot', text: err.message || 'Chat failed' }]);
            }
          }}>Send</button>
        </div>
      </section>
    </>
  );
}
