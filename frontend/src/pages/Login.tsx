import { FormEvent, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth';

export default function Login() {
  const { user, login } = useAuth();
  const demoPrefill = import.meta.env.DEV;
  const [email, setEmail] = useState(demoPrefill ? 'owner@demo.local' : '');
  const [password, setPassword] = useState(demoPrefill ? 'ChangeMeNow!23' : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try { await login(email, password); }
    catch (err: any) { setError(err.message || 'Login failed'); }
    finally { setBusy(false); }
  }

  return (
    <div className="grid min-h-screen place-items-center p-6">
      <form onSubmit={onSubmit} className="card w-full max-w-md p-8 shadow-glow">
        <div className="mb-6">
          <div className="font-display text-3xl font-semibold">Aether Realty</div>
          <p className="mt-2 text-sm text-zinc-400">Sign in to your independent AI automation workspace.</p>
        </div>
        <label className="label" htmlFor="email">Email</label>
        <input id="email" className="input mb-4" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label className="label" htmlFor="password">Password</label>
        <input id="password" className="input mb-4" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        {error && <div role="alert" className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</div>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Signing in…' : 'Enter workspace'}</button>
      </form>
    </div>
  );
}
