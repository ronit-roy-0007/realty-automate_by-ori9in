import React, { createContext, useContext, useEffect, useState } from 'react';
import { api, getToken, setToken } from './api';

type User = { id: string; name: string; email: string; role: string; tenantId: string };
type Auth = {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

const Ctx = createContext<Auth>(null as any);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!getToken()) { setLoading(false); return; }
    api<{ user: any }>('/api/me')
      .then((d) => setUser({ id: d.user.userId, name: d.user.name, email: d.user.email, role: d.user.role, tenantId: d.user.tenantId }))
      .catch(() => setToken(null))
      .finally(() => setLoading(false));
  }, []);

  async function login(email: string, password: string) {
    const d = await api<{ token: string; user: any }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    setToken(d.token);
    setUser({ id: d.user.id, name: d.user.name, email: d.user.email, role: d.user.role, tenantId: d.user.tenant_id });
  }

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    setToken(null);
    setUser(null);
  }

  return <Ctx.Provider value={{ user, loading, login, logout }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  return useContext(Ctx);
}
