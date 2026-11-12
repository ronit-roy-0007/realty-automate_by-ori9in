import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';

export default function Inbox() {
  const [conversations, setConversations] = useState<any[]>([]);
  const [active, setActive] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [draft, setDraft] = useState('');

  const [error, setError] = useState('');
  async function load() {
    const d = await api<{ conversations: any[] }>('/api/inbox');
    setConversations(d.conversations);
  }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load inbox')); }, []);

  async function openConv(row: any) {
    setActive(row);
    const d = await api<{ messages: any[] }>(`/api/inbox/${row.id}/messages`);
    setMessages(d.messages);
  }

  async function reply(e: FormEvent) {
    e.preventDefault();
    if (!active || !draft.trim()) return;
    try {
      const d = await api<{ message: any }>(`/api/inbox/${active.id}/reply`, { method: 'POST', body: JSON.stringify({ message: draft }) });
      setMessages((m) => [...m, d.message]);
      setDraft('');
      setError('');
    } catch (err: any) {
      setError(err.message || 'Reply failed');
    }
  }

  async function takeover(resume: boolean) {
    if (!active) return;
    const d = await api(`/api/inbox/${active.id}/takeover`, { method: 'POST', body: JSON.stringify({ resume_ai: resume }) });
    setActive({ ...active, ...d.conversation });
  }

  return (
    <div className="grid h-[calc(100vh-6rem)] gap-4 lg:grid-cols-[320px_1fr]">
      <section className="card overflow-y-auto">
        <div className="border-b border-white/10 p-4 font-display text-xl">Unified inbox</div>
        {error && !active && <div className="px-4 py-2 text-sm text-red-300">{error}</div>}
        {conversations.length === 0 && <div className="p-4 text-sm text-zinc-500">No conversations yet.</div>}
        {conversations.map((c) => (
          <button key={c.id} className={`block w-full border-b border-white/5 px-4 py-3 text-left hover:bg-white/5 ${active?.id === c.id ? 'bg-white/10' : ''}`} onClick={() => openConv(c)}>
            <div className="flex justify-between text-sm">
              <span className="font-medium">{c.full_name || c.phone || 'Unknown'}</span>
              <span className="text-xs text-zinc-500">{c.channel}</span>
            </div>
            <div className="truncate text-xs text-zinc-500">{c.last_message || 'No messages yet'}</div>
          </button>
        ))}
      </section>
      <section className="card flex min-h-0 flex-col">
        {!active && <div className="grid flex-1 place-items-center text-zinc-500">Select a conversation</div>}
        {active && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 p-4">
              <div>
                <div className="font-medium">{active.full_name || active.phone}</div>
                <div className="text-xs text-zinc-500">{active.channel} · {active.conversation_status}{active.human_takeover ? ' · human' : ' · AI'}</div>
              </div>
              <div className="flex gap-2">
                <button className="btn-ghost" onClick={() => takeover(false)}>Take over</button>
                <button className="btn-primary" onClick={() => takeover(true)}>Resume AI</button>
              </div>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {messages.map((m) => (
                <div key={m.id} className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${m.direction === 'inbound' ? 'bg-white/10' : 'ml-auto bg-violet-600/40'}`}>
                  <div className="text-[10px] uppercase text-zinc-400">{m.direction}</div>
                  {m.message_content}
                </div>
              ))}
            </div>
            {error && <div className="px-4 text-sm text-red-300">{error}</div>}
            <form className="flex gap-2 border-t border-white/10 p-3" onSubmit={reply}>
              <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Write a manual reply" />
              <button className="btn-primary">Send</button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
