import { FormEvent, useEffect, useState } from 'react';
import { api } from '../api';

export default function Properties() {
  const [rows, setRows] = useState<any[]>([]);
  const [form, setForm] = useState<any>({
    property_name: '',
    address: '',
    city: '',
    property_type: 'single_family',
    price: '',
    bedrooms: '',
    bathrooms: '',
    square_feet: '',
    year_built: '',
    hoa_fee: '',
    mls_id: '',
    listing_broker_name: '',
    availability_status: 'available',
    description: '',
    transaction_type: 'for_sale',
  });
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  async function load() {
    const d = await api<{ properties: any[] }>(`/api/properties?q=${encodeURIComponent(q)}`);
    setRows(d.properties);
    setError('');
  }
  useEffect(() => { load().catch((e) => setError(e.message || 'Unable to load properties')); }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    await api('/api/properties', {
      method: 'POST',
      body: JSON.stringify({
        ...form,
        price: form.price ? Number(form.price) : null,
        bedrooms: form.bedrooms ? Number(form.bedrooms) : null,
        bathrooms: form.bathrooms ? Number(form.bathrooms) : null,
        square_feet: form.square_feet ? Number(form.square_feet) : null,
        year_built: form.year_built ? Number(form.year_built) : null,
        hoa_fee: form.hoa_fee ? Number(form.hoa_fee) : null,
        mls_id: form.mls_id ? String(form.mls_id).trim() : null,
        listing_broker_name: form.listing_broker_name ? String(form.listing_broker_name).trim() : null,
      }),
    });
    setForm({
      property_name: '',
      address: '',
      city: '',
      property_type: 'single_family',
      price: '',
      bedrooms: '',
      bathrooms: '',
      square_feet: '',
      year_built: '',
      hoa_fee: '',
      mls_id: '',
      listing_broker_name: '',
      availability_status: 'available',
      description: '',
      transaction_type: 'for_sale',
    });
    load();
  }

  async function upload(id: string, file: File) {
    const data = new FormData();
    data.append('image', file);
    await api(`/api/properties/${id}/images`, { method: 'POST', body: data });
    load();
  }

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-semibold">Properties</h1>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <form className="card grid gap-3 p-5 md:grid-cols-3" onSubmit={create}>
        {[['property_name', 'Property Name'], ['address', 'Street Address'], ['city', 'City'], ['price', 'Price ($)'], ['bedrooms', 'Beds'], ['bathrooms', 'Baths'], ['square_feet', 'Square Feet'], ['year_built', 'Year Built'], ['hoa_fee', 'Monthly HOA ($)'], ['mls_id', 'MLS #'], ['listing_broker_name', 'Listing Brokerage']].map(([k, label]) => (
          <div key={k}><label className="label">{label}</label><input className="input" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} required={k === 'property_name'} /></div>
        ))}
        <div><label className="label">Property Type</label><input className="input" value={form.property_type} onChange={(e) => setForm({ ...form, property_type: e.target.value })} /></div>
        <div>
          <label className="label">Transaction type</label>
          <select className="input" value={form.transaction_type} onChange={(e) => setForm({ ...form, transaction_type: e.target.value })}>
            <option value="for_sale">For Sale</option>
            <option value="for_rent">For Rent</option>
          </select>
        </div>
        <div className="md:col-span-3"><label className="label">Description</label><textarea className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
        <button className="btn-primary md:col-span-3">Add listing</button>
      </form>
      <div className="flex gap-3">
        <input className="input max-w-sm" placeholder="Search inventory by address, city or name" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-ghost" onClick={() => load()}>Search</button>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((p) => (
          <article key={p.id} className="card overflow-hidden">
            <div className="h-40 bg-ink-700">
              {p.images?.[0]?.storage_path && <img src={p.images[0].storage_path} alt={p.property_name} className="h-40 w-full object-cover" />}
            </div>
            <div className="space-y-2 p-4">
              <div className="flex justify-between items-start gap-2">
                <div>
                  <h2 className="font-medium text-base">{p.property_name}</h2>
                  {p.mls_id && <span className="text-xs text-zinc-400">MLS #{p.mls_id}</span>}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="badge bg-white/10 text-zinc-300">{p.transaction_type === 'for_rent' ? 'Rental' : 'For Sale'}</span>
                  <span className="badge bg-lime-400/15 text-lime-300">{p.availability_status}</span>
                </div>
              </div>
              <p className="text-sm text-zinc-400">
                {p.address ? `${p.address}, ` : ''}{p.city} · {p.bedrooms ?? '—'} bd / {p.bathrooms ?? '—'} ba
                {p.square_feet ? ` · ${Number(p.square_feet).toLocaleString()} sqft` : ''}
                {p.year_built ? ` · Built ${p.year_built}` : ''}
              </p>
              {p.listing_broker_name && (
                <p className="text-xs text-zinc-500 italic">Courtesy of {p.listing_broker_name}</p>
              )}
              <p className="font-display text-xl">{p.price ? `$${Number(p.price).toLocaleString()}` : 'Price on request'}</p>
              <div className="flex flex-wrap gap-2 pt-2">
                <label className="btn-ghost cursor-pointer">
                  Upload image
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && upload(p.id, e.target.files[0])} />
                </label>
                <button className="btn-ghost" type="button" onClick={async () => {
                  const next = p.availability_status === 'available' ? 'pending' : 'available';
                  await api(`/api/properties/${p.id}`, { method: 'PATCH', body: JSON.stringify({ availability_status: next }) });
                  load();
                }}>{p.availability_status === 'available' ? 'Mark pending' : 'Mark available'}</button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
