import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';

export default function Integrations() {
  const [health, setHealth] = useState<any>({});
  const [gemini, setGemini] = useState({ api_key: '', model: '', fallback_model: '' });
  const [twilio, setTwilio] = useState({ account_sid: '', auth_token: '', whatsapp_from: '', sms_from: '', voice_from: '' });
  const [meta, setMeta] = useState({ phone_number_id: '', access_token: '', graph_version: 'v21.0' });
  const [calendar, setCalendar] = useState({ calendar_id: '', client_id: '', client_secret: '', refresh_token: '' });
  const [deepgram, setDeepgram] = useState({ api_key: '' });
  const [elevenlabs, setElevenlabs] = useState({ api_key: '', voice_id: '', model: 'eleven_flash_v2_5' });
  const [geminiDiscover, setGeminiDiscover] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [keys, setKeys] = useState<any[]>([]);
  const [newKey, setNewKey] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    Promise.all([api('/api/integrations'), api('/api/api-keys').catch(() => ({ api_keys: [] }))])
      .then(([d, k]) => {
        setHealth(d.health || {});
        setKeys(k.api_keys || []);
      })
      .catch((e) => setError(e.message || 'Unable to load integrations'));
  }, []);

  async function save(provider: string, payload: object, e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/integrations/${provider}`, { method: 'PUT', body: JSON.stringify(payload) });
      setMsg(`${provider} credentials stored encrypted on this installation only.`);
      setError('');
      const d = await api('/api/integrations');
      setHealth(d.health || {});
    } catch (err: any) {
      setError(err.message || 'Save failed');
    }
  }

  const statusLabel: Record<string, string> = {
    not_configured: 'not configured',
    configured: 'configured',
    authentication_verified: 'authentication verified',
    operational: 'operational',
    temporarily_unavailable: 'temporarily unavailable',
    failed: 'failed',
  };

  function pill(item: any, label: string) {
    const status = typeof item === 'object' && item ? item.status : (item ? 'configured' : 'not_configured');
    const message = typeof item === 'object' && item ? item.message : '';
    const tone = status === 'operational' || status === 'authentication_verified'
      ? 'border-lime-400/30 bg-lime-400/10 text-lime-200'
      : status === 'configured'
        ? 'border-violet-400/30 bg-violet-400/10 text-violet-100'
        : status === 'temporarily_unavailable'
          ? 'border-amber-400/30 bg-amber-400/10 text-amber-100'
          : status === 'failed'
            ? 'border-red-500/30 bg-red-500/10 text-red-200'
            : 'border-white/10 bg-white/5 text-zinc-400';
    return (
      <div className={`rounded-xl border px-4 py-3 text-sm ${tone}`}>
        <div>{label}: {statusLabel[status] || 'not configured'}</div>
        {message && <div className="mt-1 text-xs opacity-80">{message}</div>}
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <h1 className="font-display text-3xl font-semibold">Integrations</h1>
      <p className="text-sm text-zinc-400">Each client installation stores its own keys. Nothing is shared across agencies. A stored key is configured, not proof the provider is operational. Authentication verified is not the same as a live call, message, or generateContent succeeding.</p>
      <div className="flex items-center gap-3">
        <button className="btn-ghost" type="button" disabled={checking} onClick={async () => {
          setChecking(true);
          try {
            const d = await api('/api/integrations/health', { method: 'POST', body: JSON.stringify({ probe: true }) });
            setHealth(d.health || {});
            setMsg('Authentication probes finished. Stored credentials were not printed.');
            setError('');
          } catch (err: any) {
            setError(err.message || 'Health check failed');
          } finally {
            setChecking(false);
          }
        }}>{checking ? 'Checking providers…' : 'Verify authentication'}</button>
        <span className="text-xs text-zinc-500">Lightweight auth only. Does not place PSTN calls, send WhatsApp, or run generateContent.</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {pill(health.postgresql || health.database, 'PostgreSQL')}
        {pill(health.gemini, 'Gemini')}
        {pill(health.twilio, 'Twilio')}
        {pill(health.whatsapp, 'Meta WhatsApp')}
        {pill(health.google_calendar, 'Google Calendar')}
        {pill(health.deepgram, 'Deepgram')}
        {pill(health.elevenlabs, 'ElevenLabs')}
        {pill(health.resend, 'Resend')}
        {pill(health.n8n, 'n8n')}
      </div>
      {error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</div>}
      {msg && <div className="rounded-xl border border-lime-400/30 bg-lime-400/10 px-3 py-2 text-sm">{msg}</div>}
      <section className="card space-y-3 p-5">
        <h2 className="font-medium">Website ingest API keys</h2>
        <p className="text-sm text-zinc-400">Send the raw key once in the <code>X-Tenant-Api-Key</code> header. Only the hash is stored. Invalid keys are rejected with 401 — there is no default-tenant fallback.</p>
        <p className="text-xs text-zinc-500">Website chat widget: <code>{`<script src="${window.location.origin}/widget/chat-widget.js" data-api="${window.location.origin}" data-api-key="YOUR_INGEST_KEY"></script>`}</code></p>
        {newKey && <div className="rounded-xl border border-lime-400/30 bg-lime-400/10 px-3 py-2 text-sm break-all">Copy now: {newKey}</div>}
        <button className="btn-ghost" type="button" onClick={async () => {
          const d = await api('/api/api-keys', { method: 'POST', body: JSON.stringify({ name: 'Website ingest' }) });
          setNewKey(d.api_key.secret);
          setKeys((k) => [d.api_key, ...k]);
        }}>Generate ingest key</button>
        {keys.map((k) => (
          <div key={k.id} className="flex items-center justify-between text-sm">
            <span>{k.name} · {k.key_prefix}… · {k.status}</span>
            {k.status === 'active' && <button className="btn-ghost" type="button" onClick={async () => {
              await api(`/api/api-keys/${k.id}/revoke`, { method: 'POST' });
              setKeys((list) => list.map((item) => item.id === k.id ? { ...item, status: 'revoked' } : item));
            }}>Revoke</button>}
          </div>
        ))}
      </section>
      <form className="card space-y-3 p-5" onSubmit={(e) => save('gemini', gemini, e)}>
        <h2 className="font-medium">Gemini</h2>
        <input className="input" placeholder="API key" type="password" value={gemini.api_key} onChange={(e) => setGemini({ ...gemini, api_key: e.target.value })} />
        <input className="input" placeholder="Model ID from Gemini Models API" value={gemini.model} onChange={(e) => setGemini({ ...gemini, model: e.target.value })} />
        <input className="input" placeholder="Optional fallback model ID" value={gemini.fallback_model} onChange={(e) => setGemini({ ...gemini, fallback_model: e.target.value })} />
        <p className="text-xs text-zinc-500">Leave model blank to use GEMINI_MODEL from the server env. Do not guess IDs; list them with the Models API for this key. Fallback is used only after 5xx, empty, or parse failure.</p>
        <div className="flex gap-2">
          <button className="btn-primary">Save Gemini</button>
          <button className="btn-ghost" type="button" onClick={async () => {
            try {
              const d = await api('/api/integrations/gemini/discover', { method: 'POST', body: JSON.stringify({ api_key: gemini.api_key || undefined, probe: true }) });
              setGeminiDiscover(d);
              if (d.selected && !gemini.model) setGemini({ ...gemini, model: d.selected, fallback_model: gemini.fallback_model || d.fallback || '' });
              setMsg('Gemini Models API discovery finished for this key.');
              setError('');
            } catch (err: any) {
              setError(err.message || 'Gemini discovery failed');
            }
          }}>Discover models for this key</button>
        </div>
        {geminiDiscover && (
          <div className="text-xs text-zinc-400 space-y-1">
            <div>Selected: {geminiDiscover.selected || 'none'}</div>
            <div>Fallback: {geminiDiscover.fallback || 'none'}</div>
            <div>Flash candidates: {(geminiDiscover.flash_candidates || []).join(', ') || 'none'}</div>
            {(geminiDiscover.limitations || []).map((item: string) => <div key={item}>{item}</div>)}
          </div>
        )}
      </form>
      <form className="card space-y-3 p-5" onSubmit={(e) => save('twilio', twilio, e)}>
        <h2 className="font-medium">Twilio WhatsApp / SMS</h2>
        <input className="input" placeholder="Account SID" value={twilio.account_sid} onChange={(e) => setTwilio({ ...twilio, account_sid: e.target.value })} />
        <input className="input" placeholder="Auth token" type="password" value={twilio.auth_token} onChange={(e) => setTwilio({ ...twilio, auth_token: e.target.value })} />
        <input className="input" placeholder="WhatsApp from number" value={twilio.whatsapp_from} onChange={(e) => setTwilio({ ...twilio, whatsapp_from: e.target.value })} />
        <input className="input" placeholder="SMS from number" value={twilio.sms_from} onChange={(e) => setTwilio({ ...twilio, sms_from: e.target.value })} />
        <input className="input" placeholder="Voice from number" value={twilio.voice_from} onChange={(e) => setTwilio({ ...twilio, voice_from: e.target.value })} />
        <p className="text-xs text-zinc-500">Inbound voice webhook: <code>/webhooks/voice/twilio</code>. Outbound calls require a live Twilio account and are not simulated as real phone reception.</p>
        <button className="btn-primary">Save Twilio</button>
      </form>
      <form className="card space-y-3 p-5" onSubmit={(e) => save('whatsapp', meta, e)}>
        <h2 className="font-medium">Meta WhatsApp Cloud API</h2>
        <input className="input" placeholder="Phone number ID" value={meta.phone_number_id} onChange={(e) => setMeta({ ...meta, phone_number_id: e.target.value })} />
        <input className="input" placeholder="Access token" type="password" value={meta.access_token} onChange={(e) => setMeta({ ...meta, access_token: e.target.value })} />
        <button className="btn-primary">Save Meta</button>
      </form>
      <form className="card space-y-3 p-5" onSubmit={(e) => save('google_calendar', calendar, e)}>
        <h2 className="font-medium">Google Calendar</h2>
        <input className="input" placeholder="Calendar ID" value={calendar.calendar_id} onChange={(e) => setCalendar({ ...calendar, calendar_id: e.target.value })} />
        <input className="input" placeholder="OAuth client ID" value={calendar.client_id} onChange={(e) => setCalendar({ ...calendar, client_id: e.target.value })} />
        <input className="input" placeholder="OAuth client secret" type="password" value={calendar.client_secret} onChange={(e) => setCalendar({ ...calendar, client_secret: e.target.value })} />
        <input className="input" placeholder="Refresh token" type="password" value={calendar.refresh_token} onChange={(e) => setCalendar({ ...calendar, refresh_token: e.target.value })} />
        <button className="btn-primary">Save Google Calendar</button>
      </form>
      <form className="card space-y-3 p-5" onSubmit={(e) => save('deepgram', deepgram, e)}>
        <h2 className="font-medium">Deepgram (voice STT)</h2>
        <input className="input" placeholder="API key" type="password" value={deepgram.api_key} onChange={(e) => setDeepgram({ ...deepgram, api_key: e.target.value })} />
        <p className="text-xs text-zinc-500">Used for Flux streaming speech-to-text on Twilio Media Streams.</p>
        <button className="btn-primary">Save Deepgram</button>
      </form>
      <form className="card space-y-3 p-5" onSubmit={(e) => save('elevenlabs', elevenlabs, e)}>
        <h2 className="font-medium">ElevenLabs (voice TTS)</h2>
        <input className="input" placeholder="API key" type="password" value={elevenlabs.api_key} onChange={(e) => setElevenlabs({ ...elevenlabs, api_key: e.target.value })} />
        <input className="input" placeholder="Voice ID" value={elevenlabs.voice_id} onChange={(e) => setElevenlabs({ ...elevenlabs, voice_id: e.target.value })} />
        <input className="input" placeholder="Model" value={elevenlabs.model} onChange={(e) => setElevenlabs({ ...elevenlabs, model: e.target.value })} />
        <button className="btn-primary">Save ElevenLabs</button>
      </form>
    </div>
  );
}
