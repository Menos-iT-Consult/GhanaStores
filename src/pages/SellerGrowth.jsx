import { useEffect, useState } from 'react';
import { api, ghs } from '../api.js';
import { IconAlert, IconUsers } from '../components/icons.jsx';
import ScrollingLoader from '../components/ScrollingLoader.jsx';

const SEGMENTS = [
  { id: 'all', label: 'All customers' },
  { id: 'repeat', label: 'Repeat buyers' },
  { id: 'winback', label: 'Win-back opportunities' },
  { id: 'new', label: 'First-time buyers' },
];

function Metric({ label, value, detail }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <p className="text-xs font-bold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-2 text-3xl font-extrabold text-charcoal">{value}</p>
      <p className="mt-1 text-xs text-slate-500">{detail}</p>
    </section>
  );
}

function customerDate(value) {
  if (!value) return 'No confirmed order';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

export default function SellerGrowth() {
  const [data, setData] = useState(null);
  const [segment, setSegment] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ segment, page: String(page), limit: '20' });
    if (search) params.set('q', search);
    api.get(`/api/analytics/growth?${params.toString()}`)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [segment, search, page, refresh]);

  const selectSegment = (next) => {
    setSegment(next);
    setPage(1);
  };

  const submitSearch = (event) => {
    event.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  };

  const summary = data?.summary;
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-extrabold text-charcoal">Customer growth</h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-500">
          Spot repeat customers and find past buyers who may be ready for a follow-up.
        </p>
      </header>

      {summary ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Customers" value={summary.totalCustomers.toLocaleString()} detail="With a customer record" />
          <Metric label="Repeat buyers" value={summary.repeatCustomers.toLocaleString()} detail={`${summary.repeatRate}% have 2+ confirmed orders`} />
          <Metric label="Win-back opportunities" value={summary.winbackCustomers.toLocaleString()} detail="Last confirmed order was over 30 days ago" />
          <Metric label="First-time buyers" value={summary.newCustomers.toLocaleString()} detail="One confirmed order in the last 30 days" />
        </div>
      ) : null}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className="space-y-4 border-b border-slate-100 p-4 sm:p-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap gap-2" aria-label="Customer segments">
              {SEGMENTS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={segment === item.id}
                  onClick={() => selectSegment(item.id)}
                  className={`rounded-full px-3 py-2 text-xs font-bold transition ${
                    segment === item.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <form onSubmit={submitSearch} className="flex gap-2">
              <input
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search name, phone or email"
                aria-label="Search customers"
                className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-500 lg:w-64"
              />
              <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-700">
                Search
              </button>
            </form>
          </div>
          <p className="text-xs text-slate-500">
            Based on confirmed paid, fulfilled, and delivered orders. This page does not send messages.
          </p>
        </div>

        {error ? (
          <div className="m-5 flex items-center gap-2 rounded-xl bg-red-50 p-4 text-sm font-medium text-red-700">
            <IconAlert size={16} /> {error}
          </div>
        ) : null}

        {loading ? (
          <div className="flex h-48 items-center justify-center text-slate-400" aria-label="Loading customer growth insights">
            <ScrollingLoader size={20} label="Loading customer growth insights" />
          </div>
        ) : error ? null : data?.customers.length ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
                    <th className="px-5 py-3 font-semibold">Customer</th>
                    <th className="px-5 py-3 font-semibold">Phone</th>
                    <th className="px-5 py-3 text-right font-semibold">Paid orders</th>
                    <th className="px-5 py-3 text-right font-semibold">Lifetime spend</th>
                    <th className="px-5 py-3 text-right font-semibold">Last order</th>
                  </tr>
                </thead>
                <tbody>
                  {data.customers.map((customer) => (
                    <tr key={customer.id} className="border-t border-slate-100">
                      <td className="px-5 py-3 font-semibold text-charcoal">
                        <span className="block">{customer.name}</span>
                        {customer.email ? <span className="block text-xs font-normal text-slate-400">{customer.email}</span> : null}
                      </td>
                      <td className="px-5 py-3 text-slate-600">{customer.phone}</td>
                      <td className="px-5 py-3 text-right text-slate-600">{customer.paidOrders.toLocaleString()}</td>
                      <td className="px-5 py-3 text-right font-semibold text-charcoal">{ghs(customer.lifetimeValue)}</td>
                      <td className="px-5 py-3 text-right text-slate-500">{customerDate(customer.lastPaidAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <footer className="flex flex-col gap-3 border-t border-slate-100 px-5 py-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
              <span>{data.total.toLocaleString()} customer{data.total === 1 ? '' : 's'} · Page {data.page} of {pageCount}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                  className="rounded-lg border border-slate-200 px-3 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!data.hasMore}
                  onClick={() => setPage((current) => current + 1)}
                  className="rounded-lg border border-slate-200 px-3 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </footer>
          </>
        ) : (
          <div className="flex min-h-48 flex-col items-center justify-center px-6 text-center">
            <IconUsers size={28} className="text-slate-300" />
            <p className="mt-3 font-bold text-slate-700">No customers in this segment yet</p>
            <p className="mt-1 text-sm text-slate-500">Confirmed orders will appear here as your store grows.</p>
          </div>
        )}
      </section>
    </div>
  );
}
