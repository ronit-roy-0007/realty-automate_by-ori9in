import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';
import { Building2, Sparkles, Send, CheckCircle2, AlertCircle } from 'lucide-react';

export default function CompanyInfo() {
  const [form, setForm] = useState<any>({
    name: '',
    business_email: '',
    business_phone: '',
    timezone: 'America/Chicago',
    configuration: {
      license_number: '',
      office_address: '',
      about_us: '',
      service_areas: '',
      specialties: '',
      custom_guidelines: '',
      greeting: '',
      business_hours_text: 'Mon-Fri 9:00 AM - 6:00 PM, Sat by appointment',
    },
  });

  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Playground chat state
  const [chat, setChat] = useState<{ role: string; text: string }[]>([]);
  const [draft, setDraft] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [sessionId] = useState(() => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())));

  useEffect(() => {
    api('/api/company-info')
      .then((d) => {
        const tenant = d.tenant || {};
        const config = tenant.configuration || {};
        setForm({
          name: tenant.name || '',
          business_email: tenant.business_email || '',
          business_phone: tenant.business_phone || '',
          timezone: tenant.timezone || 'America/Chicago',
          configuration: {
            license_number: config.license_number || '',
            office_address: config.office_address || config.business_address || '',
            about_us: config.about_us || config.company_bio || '',
            service_areas: config.service_areas || 'Dallas, Plano, Frisco, Fort Worth',
            specialties: config.specialties || 'Single-family homes, luxury estates, relocation',
            custom_guidelines: config.custom_guidelines || '',
            greeting: config.greeting || '',
            business_hours_text: config.business_hours_text || 'Mon-Fri 9am-6pm, Sat by appointment',
            ...config,
          },
        });
      })
      .catch((e) => setError(e.message || 'Unable to load company information'));
  }, []);

  function setCfg(field: string, value: string) {
    setForm((prev: any) => ({
      ...prev,
      configuration: {
        ...prev.configuration,
        [field]: value,
      },
    }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved('');
    try {
      await api('/api/company-info', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      setSaved('Company info and custom AI guidelines saved successfully! All AI channels updated.');
    } catch (err: any) {
      setError(err.message || 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  }

  async function sendTestMessage(e: FormEvent) {
    e.preventDefault();
    if (!draft.trim() || chatLoading) return;
    const msg = draft.trim();
    setDraft('');
    const updated = [...chat, { role: 'user', text: msg }];
    setChat(updated);
    setChatLoading(true);
    try {
      const res = await api('/api/receptionist/chat', {
        method: 'POST',
        body: JSON.stringify({ message: msg, session_id: sessionId }),
      });
      setChat([...updated, { role: 'assistant', text: res.reply || 'No response.' }]);
    } catch (err: any) {
      setChat([...updated, { role: 'assistant', text: `Error: ${err.message || 'Unable to reach assistant'}` }]);
    } finally {
      setChatLoading(false);
    }
  }

  const c = form.configuration || {};

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <div>
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-lime-400/20 text-lime-400">
            <Building2 size={22} />
          </div>
          <div>
            <h1 className="font-display text-3xl font-semibold">Company Info & AI Guidelines</h1>
            <p className="text-sm text-zinc-400">
              Configure your brokerage details and provide custom instructions that your AI strictly follows across Website, WhatsApp, and Voice.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      )}

      {saved && (
        <div className="flex items-center gap-2 rounded-xl border border-lime-400/30 bg-lime-400/10 p-4 text-sm text-lime-200">
          <CheckCircle2 size={18} />
          <span>{saved}</span>
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-[1.2fr_0.8fr]">
        {/* Main Settings Form */}
        <form onSubmit={onSubmit} className="space-y-6">
          <div className="card space-y-4 p-6">
            <h2 className="font-display text-lg font-medium text-zinc-100">1. Brokerage Profile</h2>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className="label">Company / Brokerage Name</label>
                <input
                  className="input"
                  value={form.name || ''}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Aether Realty Group"
                />
              </div>
              <div>
                <label className="label">Brokerage License Number</label>
                <input
                  className="input"
                  value={c.license_number || ''}
                  onChange={(e) => setCfg('license_number', e.target.value)}
                  placeholder="e.g. TREC #01928374"
                />
              </div>
              <div>
                <label className="label">Business Phone</label>
                <input
                  className="input"
                  value={form.business_phone || ''}
                  onChange={(e) => setForm({ ...form, business_phone: e.target.value })}
                  placeholder="+1 (214) 555-0100"
                />
              </div>
              <div>
                <label className="label">Business Email</label>
                <input
                  className="input"
                  value={form.business_email || ''}
                  onChange={(e) => setForm({ ...form, business_email: e.target.value })}
                  placeholder="contact@aetherrealty.com"
                />
              </div>
              <div className="md:col-span-2">
                <label className="label">Office Address</label>
                <input
                  className="input"
                  value={c.office_address || ''}
                  onChange={(e) => setCfg('office_address', e.target.value)}
                  placeholder="e.g. 100 Crescent Ct, Suite 700, Dallas, TX 75201"
                />
              </div>
              <div>
                <label className="label">Primary Timezone</label>
                <input
                  className="input"
                  value={form.timezone || ''}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  placeholder="America/Chicago"
                />
              </div>
              <div>
                <label className="label">Business Hours</label>
                <input
                  className="input"
                  value={c.business_hours_text || ''}
                  onChange={(e) => setCfg('business_hours_text', e.target.value)}
                  placeholder="Mon-Fri 9am-6pm, Sat by appt"
                />
              </div>
            </div>
          </div>

          <div className="card space-y-4 p-6">
            <h2 className="font-display text-lg font-medium text-zinc-100">2. About Our Business</h2>
            <div>
              <label className="label">Company Story & Value Proposition</label>
              <textarea
                className="input min-h-24 text-sm"
                value={c.about_us || ''}
                onChange={(e) => setCfg('about_us', e.target.value)}
                placeholder="Describe your agency's background, track record, and value proposition..."
              />
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className="label">Markets & Service Areas</label>
                <input
                  className="input"
                  value={c.service_areas || ''}
                  onChange={(e) => setCfg('service_areas', e.target.value)}
                  placeholder="e.g. Dallas, Plano, Frisco, Southlake"
                />
              </div>
              <div>
                <label className="label">Specialties</label>
                <input
                  className="input"
                  value={c.specialties || ''}
                  onChange={(e) => setCfg('specialties', e.target.value)}
                  placeholder="e.g. Luxury estates, first-time buyers, new construction"
                />
              </div>
            </div>
          </div>

          <div className="card border-lime-400/30 bg-lime-400/5 space-y-4 p-6">
            <div className="flex items-center gap-2 text-lime-400">
              <Sparkles size={20} />
              <h2 className="font-display text-lg font-medium text-zinc-100">3. Custom AI Guidelines & Directives</h2>
            </div>
            <p className="text-xs text-zinc-400">
              Give your AI assistant direct instructions. It will strictly abide by these directives when talking to clients on Website, WhatsApp, and Voice.
            </p>
            <div>
              <textarea
                className="input min-h-36 font-mono text-sm leading-relaxed"
                value={c.custom_guidelines || ''}
                onChange={(e) => setCfg('custom_guidelines', e.target.value)}
                placeholder={`Examples of custom guidelines:\n- Always mention our 1% full-service listing fee for home sellers.\n- We offer complimentary moving truck service for buyers purchasing homes over $500,000.\n- Maintain a warm, polite southern courtesy tone.\n- For luxury inquiries in Highland Park or Preston Hollow, emphasize our private off-market collection.\n- Remind clients that Saturday showings are preferred between 1 PM and 5 PM.`}
              />
            </div>
          </div>

          <button type="submit" disabled={saving} className="btn-primary w-full py-3">
            {saving ? 'Saving updates…' : 'Save Company Info & Guidelines'}
          </button>
        </form>

        {/* Live Playground for Owner Testing */}
        <div className="space-y-4">
          <div className="card sticky top-6 space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-zinc-200">Live AI Guidelines Test</h2>
              <span className="rounded-full bg-lime-400/10 px-2 py-0.5 text-[11px] font-medium text-lime-400">Interactive</span>
            </div>
            <p className="text-xs text-zinc-400">
              Test how the AI uses your company guidelines, checks database inventory, and sets appointments.
            </p>

            <div className="flex h-[360px] flex-col rounded-xl border border-white/10 bg-ink-950/60 p-3">
              <div className="flex-1 space-y-2 overflow-y-auto pr-1 text-xs">
                {chat.length === 0 && (
                  <div className="grid h-full place-items-center text-center text-zinc-500">
                    <div>
                      <p>Type a message below to test.</p>
                      <p className="mt-1 text-[11px] text-zinc-600">Try: &quot;I want to sell my home in Frisco&quot; or &quot;Do you have 3 beds under 600k?&quot;</p>
                    </div>
                  </div>
                )}
                {chat.map((m, i) => (
                  <div
                    key={i}
                    className={`rounded-xl p-2.5 ${
                      m.role === 'user'
                        ? 'ml-6 bg-lime-400/20 text-lime-100'
                        : 'mr-6 bg-white/10 text-zinc-200 leading-relaxed'
                    }`}
                  >
                    {m.text}
                  </div>
                ))}
                {chatLoading && (
                  <div className="mr-6 rounded-xl bg-white/5 p-2 text-xs italic text-zinc-400">
                    AI assistant is thinking…
                  </div>
                )}
              </div>

              <form onSubmit={sendTestMessage} className="mt-3 flex gap-2 border-t border-white/10 pt-2">
                <input
                  className="input h-9 text-xs"
                  placeholder="Ask about listings, selling, or appointments..."
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <button type="submit" disabled={chatLoading} className="btn-primary h-9 px-3">
                  <Send size={14} />
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
