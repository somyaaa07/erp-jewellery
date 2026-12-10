// pages/accounting/Accounting.jsx - the books. Every figure is derived on the server from posted journal lines or ledgers; nothing on
// this page is an editable total. Entries are append-only: a mistake is fixed with a reversal.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import useBranchScope, { BranchPicker } from '../../hooks/useBranchScope';
import newRequestId from '../../lib/newRequestId';
import {
  PageHeader, Card, Modal, TableWrap, StatusBadge, Alert, Tabs, Loading, money, grams, formatDate, errorMessage,
} from '../../components/ui';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 8)}01`;
const nice = (v) => String(v || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const M = (n) => money(n, { decimals: 2 });

// Small helper: load an endpoint whenever its params change; shows a spinner, never stale data.
function useReport(path, params, enabled = true) {
  const [data, setData] = useState(null); const [error, setError] = useState('');
  const key = JSON.stringify(params);
  const load = useCallback(async () => {
    if (!enabled) return;
    setData(null);
    try { setData((await api.get(path, { params })).data); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [path, key, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  return { data, error, reload: load };
}

function Range({ from, to, setFrom, setTo }) {
  return (<div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 12, flexWrap: 'wrap' }}>
    <div className="form-group" style={{ marginBottom: 0 }}><label>From</label><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
    <div className="form-group" style={{ marginBottom: 0 }}><label>To</label><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
  </div>);
}
const Wait = ({ r }) => (r.error ? <Alert tone="error">{r.error}</Alert> : !r.data ? <Loading /> : null);

function TrialBalance() {
  const [asOf, setAsOf] = useState(today()); const r = useReport('/accounting/trial-balance', { as_of: asOf });
  return (<Card title="Trial balance" actions={<input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />} bodyClass="tight"><Wait r={r} />{r.data && (<>
    <TableWrap><table><thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead><tbody>
      {r.data.rows.length === 0 && <tr><td colSpan={6} className="muted">Nothing posted up to this date.</td></tr>}
      {r.data.rows.map((a) => <tr key={a.account_id}><td className="mono">{a.code}</td><td>{a.name}</td><td>{nice(a.type)}</td><td className="num">{a.debit ? M(a.debit) : ''}</td><td className="num">{a.credit ? M(a.credit) : ''}</td><td className="num strong">{M(a.balance)}</td></tr>)}
      <tr><td colSpan={3} className="strong">Total</td><td className="num strong">{M(r.data.total_debit)}</td><td className="num strong">{M(r.data.total_credit)}</td><td>{r.data.balanced ? <StatusBadge value="BALANCED" tone="green" /> : <StatusBadge value="OUT OF BALANCE" tone="red" />}</td></tr>
    </tbody></table></TableWrap></>)}</Card>);
}

function Journals({ accounts }) {
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today()); const [src, setSrc] = useState('');
  const r = useReport('/accounting/journals', { from, to, source_type: src || undefined, limit: 200 });
  const [open, setOpen] = useState(null); const [manual, setManual] = useState(null); const [busy, setBusy] = useState(false);
  const show = async (e) => { try { setOpen((await api.get(`/accounting/journals/${e.id}`)).data); } catch (err) { toast.error(errorMessage(err)); } };
  const reverse = async () => {
    const reason = window.prompt('Why is this entry being reversed?'); if (!reason) return;
    try { await api.post(`/accounting/journals/${open.id}/reverse`, { reason }); toast.success('Reversed'); setOpen(null); r.reload(); } catch (err) { toast.error(errorMessage(err)); }
  };
  const dr = (manual?.lines || []).reduce((a, l) => a + (Number(l.debit) || 0), 0); const cr = (manual?.lines || []).reduce((a, l) => a + (Number(l.credit) || 0), 0);
  const post = async () => {
    setBusy(true);
    try { await api.post('/accounting/journals', { date: manual.date, memo: manual.memo, request_id: manual.rid, lines: manual.lines.filter((l) => l.account_id && (Number(l.debit) || Number(l.credit))).map((l) => ({ account_id: Number(l.account_id), debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })) });
      toast.success('Journal posted'); setManual(null); r.reload(); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  return (<Card title="Journal entries" actions={<button type="button" className="btn" onClick={() => setManual({ date: today(), memo: '', rid: newRequestId(), lines: [{ account_id: '', debit: '', credit: '' }, { account_id: '', debit: '', credit: '' }] })}>Manual journal</button>} bodyClass="tight">
    <div style={{ padding: '0 16px' }}><Range from={from} to={to} setFrom={setFrom} setTo={setTo} />
      <div className="form-group" style={{ maxWidth: 220 }}><label>Source</label><select value={src} onChange={(e) => setSrc(e.target.value)}><option value="">All</option>{['SALE', 'SALE_PAYMENT', 'SALE_RETURN', 'CUSTOMER_ADVANCE', 'SUPPLIER_ENTRY', 'KARIGAR_ENTRY', 'OLD_GOLD', 'MANUAL'].map((s) => <option key={s} value={s}>{nice(s)}</option>)}</select></div></div>
    <Wait r={r} />{r.data && <TableWrap><table><thead><tr><th>No.</th><th>Date</th><th>Source</th><th>Memo</th><th className="num">Amount</th><th /></tr></thead><tbody>
      {r.data.length === 0 && <tr><td colSpan={6} className="muted">No entries in this period.</td></tr>}
      {r.data.map((e) => <tr key={e.id}><td className="mono">{e.entry_number}</td><td>{formatDate(e.entry_date)}</td><td>{nice(e.source_type)}</td><td>{e.memo}{e.reverses_id ? ' (reversal)' : ''}</td><td className="num">{M(e.amount)}</td><td><button type="button" className="btn btn-secondary btn-sm" onClick={() => show(e)}>View</button></td></tr>)}</tbody></table></TableWrap>}
    <Modal open={Boolean(open)} size="lg" title={open ? `${open.entry_number} · ${formatDate(open.entry_date)}` : ''} onClose={() => setOpen(null)}
      footer={open && (<><button type="button" className="btn btn-secondary" onClick={() => setOpen(null)}>Close</button>{!open.reverses_id && !open.reversed_by && <button type="button" className="btn btn-danger" onClick={reverse}>Reverse entry</button>}</>)}>
      {open && (<><p>{open.memo}</p>{open.reversed_by && <Alert tone="info">Reversed by {open.reversed_by}.</Alert>}<TableWrap><table><thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead><tbody>
        {open.lines.map((l) => <tr key={l.id}><td>{l.account_code} {l.account_name}{l.party_type ? ` · ${nice(l.party_type)} #${l.party_id}` : ''}</td><td className="num">{Number(l.debit) ? M(l.debit) : ''}</td><td className="num">{Number(l.credit) ? M(l.credit) : ''}</td></tr>)}</tbody></table></TableWrap>
        <p className="field-hint">Posted entries are never edited or deleted. A mistake is corrected by reversing it.</p></>)}
    </Modal>
    <Modal open={Boolean(manual)} size="lg" title="Manual journal" onClose={() => setManual(null)}
      footer={<><button type="button" className="btn btn-secondary" onClick={() => setManual(null)}>Cancel</button><button type="button" className="btn" disabled={busy || Math.round(dr * 100) !== Math.round(cr * 100) || dr === 0} onClick={post}>Post</button></>}>
      {manual && (<><Alert tone="info">Use for opening balances, a period-end stock adjustment, or corrections. It must balance, and it cannot be dated inside a locked period.</Alert>
        <div style={{ display: 'flex', gap: 12 }}><div className="form-group"><label>Date</label><input type="date" value={manual.date} onChange={(e) => setManual({ ...manual, date: e.target.value })} /></div>
          <div className="form-group" style={{ flex: 1 }}><label>Memo (required)</label><input value={manual.memo} onChange={(e) => setManual({ ...manual, memo: e.target.value })} /></div></div>
        {manual.lines.map((l, i) => (<div key={i} style={{ display: 'grid', gridTemplateColumns: '3fr 1fr 1fr', gap: 8, marginBottom: 6 }}>
          <select value={l.account_id} onChange={(e) => setManual({ ...manual, lines: manual.lines.map((x, k) => (k === i ? { ...x, account_id: e.target.value } : x)) })}><option value="">Account</option>{accounts.filter((a) => a.is_active).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
          <input type="number" step="0.01" placeholder="Debit" value={l.debit} onChange={(e) => setManual({ ...manual, lines: manual.lines.map((x, k) => (k === i ? { ...x, debit: e.target.value, credit: '' } : x)) })} />
          <input type="number" step="0.01" placeholder="Credit" value={l.credit} onChange={(e) => setManual({ ...manual, lines: manual.lines.map((x, k) => (k === i ? { ...x, credit: e.target.value, debit: '' } : x)) })} /></div>))}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setManual({ ...manual, lines: [...manual.lines, { account_id: '', debit: '', credit: '' }] })}>Add line</button>
        <div className="split" style={{ marginTop: 8 }}><span>Debits {M(dr)} · Credits {M(cr)}</span>{Math.round(dr * 100) === Math.round(cr * 100) && dr > 0 ? <StatusBadge value="BALANCED" tone="green" /> : <StatusBadge value="NOT BALANCED" tone="red" />}</div></>)}
    </Modal>
  </Card>);
}

function Ledgers({ accounts }) {
  const [mode, setMode] = useState('book'); const [book, setBook] = useState('cash'); const [accountId, setAccountId] = useState('');
  const [partyType, setPartyType] = useState('CUSTOMER'); const [parties, setParties] = useState([]); const [partyId, setPartyId] = useState('');
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today());
  useEffect(() => {
    const path = { CUSTOMER: '/customers', SUPPLIER: '/suppliers', KARIGAR: '/karigars' }[partyType];
    api.get(path).then((r) => { setParties(r.data); setPartyId(r.data[0]?.id ? String(r.data[0].id) : ''); }).catch(() => setParties([]));
  }, [partyType]);
  const path = mode === 'book' ? `/accounting/books/${book}` : mode === 'account' ? `/accounting/accounts/${accountId}/ledger` : '/accounting/party-ledger';
  const params = mode === 'party' ? { party_type: partyType, party_id: partyId, from, to } : { from, to };
  const ready = mode === 'book' || (mode === 'account' && accountId) || (mode === 'party' && partyId);
  const r = useReport(path, params, Boolean(ready));
  return (<Card title="Ledgers and books" bodyClass="tight"><div style={{ padding: '0 16px' }}>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 8 }}>
      <div className="form-group" style={{ marginBottom: 0 }}><label>View</label><select value={mode} onChange={(e) => setMode(e.target.value)}><option value="book">Cash / bank book</option><option value="account">Account ledger</option><option value="party">Customer / supplier / karigar ledger</option></select></div>
      {mode === 'book' && <div className="form-group" style={{ marginBottom: 0 }}><label>Book</label><select value={book} onChange={(e) => setBook(e.target.value)}><option value="cash">Cash book</option><option value="bank">Bank and digital book</option></select></div>}
      {mode === 'account' && <div className="form-group" style={{ marginBottom: 0 }}><label>Account</label><select value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Choose</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></div>}
      {mode === 'party' && <><div className="form-group" style={{ marginBottom: 0 }}><label>Type</label><select value={partyType} onChange={(e) => setPartyType(e.target.value)}><option value="CUSTOMER">Customer</option><option value="SUPPLIER">Supplier</option><option value="KARIGAR">Karigar</option></select></div>
        <div className="form-group" style={{ marginBottom: 0 }}><label>Name</label><select value={partyId} onChange={(e) => setPartyId(e.target.value)}>{parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div></>}
      <Range from={from} to={to} setFrom={setFrom} setTo={setTo} /></div>
    {r.data?.meaning && <p className="field-hint">{r.data.meaning}</p>}</div>
    {!ready ? <p className="muted" style={{ padding: 16 }}>Choose what to view.</p> : <><Wait r={r} />{r.data && <TableWrap><table><thead><tr><th>Date</th><th>Entry</th><th>Memo</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead><tbody>
      <tr><td colSpan={5} className="muted">Opening balance</td><td className="num">{M(r.data.opening_balance)}</td></tr>
      {r.data.lines.map((l, i) => <tr key={i}><td>{formatDate(l.date)}</td><td className="mono">{l.entry_number}</td><td>{l.memo}{l.account ? ` · ${l.account}` : ''}</td><td className="num">{l.debit ? M(l.debit) : ''}</td><td className="num">{l.credit ? M(l.credit) : ''}</td><td className="num">{M(l.running_balance)}</td></tr>)}
      <tr><td colSpan={5} className="strong">Closing balance</td><td className="num strong">{M(r.data.closing_balance)}</td></tr></tbody></table></TableWrap>}</>}
  </Card>);
}

function Outstanding() {
  const r = useReport('/accounting/outstanding', {});
  const block = (title, rows, total, note) => (<Card title={title} note={`Total ${M(total)}`} bodyClass="tight"><TableWrap><table><thead><tr><th>Name</th><th className="num">Balance</th></tr></thead><tbody>
    {rows.length === 0 && <tr><td colSpan={2} className="muted">Nothing outstanding.</td></tr>}{rows.map((x) => <tr key={x.party_id}><td>{x.name}</td><td className="num strong">{M(x.balance)}</td></tr>)}</tbody></table></TableWrap>{note && <p className="field-hint" style={{ padding: '0 16px 12px' }}>{note}</p>}</Card>);
  return (<><Wait r={r} />{r.data && (<div style={{ display: 'grid', gap: 16 }}>
    {block('Receivable from customers', r.data.receivables, r.data.totals.receivable, 'Net of customer advances. A negative figure means we owe the customer.')}
    {block('Payable to suppliers', r.data.payables_suppliers, r.data.totals.payable_suppliers)}
    {block('Payable to karigars', r.data.payables_karigars, r.data.totals.payable_karigars)}</div>)}</>);
}

function Statements() {
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today());
  const gst = useReport('/accounting/gst-summary', { from, to }); const pnl = useReport('/accounting/profit-and-loss', { from, to }); const bs = useReport('/accounting/balance-sheet', { as_of: to });
  return (<div style={{ display: 'grid', gap: 16 }}><Range from={from} to={to} setFrom={setFrom} setTo={setTo} />
    <Card title="GST summary (from the books)">{gst.data ? (<><div className="split"><span>Taxable sales (net of returns)</span><strong>{M(gst.data.taxable_sales)}</strong></div>
      <div className="split"><span>Output CGST / SGST / IGST</span><span>{M(gst.data.output_gst.cgst)} / {M(gst.data.output_gst.sgst)} / {M(gst.data.output_gst.igst)}</span></div>
      {gst.data.output_gst.combined_unsplit !== 0 && <div className="split"><span>Output GST (no state split)</span><span>{M(gst.data.output_gst.combined_unsplit)}</span></div>}
      <div className="split"><span>Input GST claimed</span><span>{M(gst.data.input_gst)}</span></div><div className="split" style={{ fontWeight: 700 }}><span>Net GST payable</span><span>{M(gst.data.net_payable)}</span></div>
      <p className="field-hint">{gst.data.note}</p></>) : <Wait r={gst} />}</Card>
    <Card title="Profit and loss">{pnl.data ? (<><TableWrap><table><tbody>
      <tr><td colSpan={2} className="strong">Income</td></tr>{pnl.data.income.map((x) => <tr key={x.code}><td>{x.name}</td><td className="num">{M(x.amount)}</td></tr>)}
      <tr><td colSpan={2} className="strong">Expenses</td></tr>{pnl.data.expenses.map((x) => <tr key={x.code}><td>{x.name}</td><td className="num">{M(x.amount)}</td></tr>)}
      <tr><td className="strong">Net profit</td><td className="num strong">{M(pnl.data.net_profit)}</td></tr></tbody></table></TableWrap><Alert tone="info">{pnl.data.note}</Alert></>) : <Wait r={pnl} />}</Card>
    <Card title={`Balance sheet as at ${formatDate(to)}`}>{bs.data ? (<><TableWrap><table><tbody>
      <tr><td colSpan={2} className="strong">Assets</td></tr>{bs.data.assets.map((x) => <tr key={x.code}><td>{x.name}</td><td className="num">{M(x.amount)}</td></tr>)}<tr><td className="strong">Total assets</td><td className="num strong">{M(bs.data.total_assets)}</td></tr>
      <tr><td colSpan={2} className="strong">Liabilities</td></tr>{bs.data.liabilities.map((x) => <tr key={x.code}><td>{x.name}</td><td className="num">{M(x.amount)}</td></tr>)}
      <tr><td colSpan={2} className="strong">Equity</td></tr>{bs.data.equity.map((x) => <tr key={x.code}><td>{x.name}</td><td className="num">{M(x.amount)}</td></tr>)}<tr><td>Current period earnings</td><td className="num">{M(bs.data.current_period_earnings)}</td></tr></tbody></table></TableWrap>
      {bs.data.balanced ? <StatusBadge value="BALANCED" tone="green" /> : <StatusBadge value="OUT OF BALANCE" tone="red" />}</>) : <Wait r={bs} />}</Card></div>);
}

function Reconciliation() {
  const r = useReport('/accounting/reconciliation', {});
  return (<Card title="Books vs sub-ledgers" bodyClass="tight"><Wait r={r} />{r.data && (<>
    <div style={{ padding: '0 16px 8px' }}>{r.data.ok ? <Alert tone="success">Everything agrees.</Alert> : <Alert tone="warning" title="Differences found">Nothing was changed automatically. Review each line below.</Alert>}</div>
    <TableWrap><table><thead><tr><th>Control account</th><th className="num">Books</th><th className="num">Sub-ledger</th><th className="num">Difference</th><th className="num">Not in books yet</th><th /></tr></thead><tbody>
      {r.data.checks.map((c) => <tr key={c.name}><td>{c.name}</td><td className="num">{M(c.gl)}</td><td className="num">{M(c.subledger)}</td><td className="num strong">{M(c.difference)}</td><td className="num">{c.unposted_records ? `${c.unposted_records} record(s) · ${M(c.unposted_amount)}` : '—'}</td><td>{c.ok ? <StatusBadge value="OK" tone="green" /> : <StatusBadge value="CHECK" tone="red" />}</td></tr>)}</tbody></table></TableWrap>
    <p className="field-hint" style={{ padding: '0 16px 12px' }}>{r.data.note}</p></>)}</Card>);
}

function Settings() {
  const r = useReport('/accounting/settings', {}); const [busy, setBusy] = useState(false);
  const [lock, setLock] = useState(null);
  const save = async (patch) => { setBusy(true); try { await api.put('/accounting/settings', patch); toast.success('Saved'); r.reload(); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); } };
  return (<Card title="Accounting settings"><Wait r={r} />{r.data && (<>
    <label className="check" style={{ display: 'block', marginBottom: 12 }}><input type="checkbox" checked={r.data.claim_input_gst} disabled={busy} onChange={(e) => save({ claim_input_gst: e.target.checked })} /> Claim GST on purchases as Input GST (otherwise the tax is part of the purchase cost). Ask your accountant before turning this on.</label>
    <div className="form-group" style={{ maxWidth: 260 }}><label>Books locked up to (inclusive)</label><input type="date" value={lock ?? r.data.lock_date ?? ''} onChange={(e) => setLock(e.target.value)} /></div>
    <button type="button" className="btn" disabled={busy} onClick={() => save({ lock_date: (lock ?? r.data.lock_date) || null })}>Save lock date</button>
    <p className="field-hint">Nothing can be posted dated on or before the lock date, so closed periods cannot be changed. Leave it empty to keep the books open.</p></>)}</Card>);
}

function StockReports({ scopeParams }) {
  const items = useReport('/accounting/stock/items', scopeParams); const val = useReport('/accounting/stock/valuation', scopeParams); const integ = useReport('/accounting/stock/integrity', scopeParams);
  return (<div style={{ display: 'grid', gap: 16 }}>
    <Card title="Stock check: item balances vs the stock ledger" note={integ.data ? `${integ.data.checked} items checked` : ''} bodyClass="tight"><Wait r={integ} />{integ.data && (<>
      <div style={{ padding: '0 16px 8px' }}>{integ.data.ok ? <Alert tone="success">Every item's stored stock equals its ledger.</Alert> : <Alert tone="warning" title="Some items do not match their ledger">{integ.data.note}</Alert>}</div>
      {!integ.data.ok && <TableWrap><table><thead><tr><th>Item</th><th>Design</th><th className="num">Pieces on item</th><th className="num">Pieces in ledger</th><th className="num">Weight on item</th><th className="num">Weight in ledger</th></tr></thead><tbody>{integ.data.mismatches.map((m) => <tr key={m.item_id}><td>#{m.item_id}</td><td>{m.design_code}</td><td className="num">{m.pieces_on_item}</td><td className="num">{m.pieces_in_ledger}</td><td className="num">{m.gross_on_item ?? '—'}</td><td className="num">{m.gross_in_ledger ?? '—'}</td></tr>)}</tbody></table></TableWrap>}</>)}</Card>
    <Card title="Raw metal at cost" note={val.data ? M(val.data.metal_at_cost) : ''} bodyClass="tight"><Wait r={val} />{val.data && (<><TableWrap><table><thead><tr><th>Purity</th><th className="num">Gross (g)</th><th className="num">Fine (g)</th><th className="num">At cost</th></tr></thead><tbody>
      {val.data.by_purity.map((x) => <tr key={x.key}><td>{x.key}</td><td className="num">{grams(x.gross_weight)}</td><td className="num">{grams(x.fine_weight)}</td><td className="num">{M(x.cost_value)}</td></tr>)}</tbody></table></TableWrap><p className="field-hint" style={{ padding: '0 16px 12px' }}>{val.data.note}</p></>)}</Card>
    <Card title="Finished jewellery in stock" note={items.data ? `${items.data.total_pieces} pieces` : ''} bodyClass="tight"><Wait r={items} />{items.data && (<TableWrap><table><thead><tr><th>Category</th><th className="num">Pieces</th><th className="num">Gross (g)</th><th className="num">Net (g)</th></tr></thead><tbody>
      {items.data.by_category.length === 0 && <tr><td colSpan={4} className="muted">No stock.</td></tr>}{items.data.by_category.map((x) => <tr key={x.key}><td>{x.key}</td><td className="num">{x.pieces}</td><td className="num">{grams(x.gross_weight)}</td><td className="num">{grams(x.net_weight)}</td></tr>)}</tbody></table></TableWrap>)}</Card></div>);
}

function AuditTrail() {
  const [table, setTable] = useState(''); const r = useReport('/accounting/audit-log', { table_name: table || undefined, limit: 100 });
  return (<Card title="Audit trail" actions={<select value={table} onChange={(e) => setTable(e.target.value)}><option value="">All records</option>{['sales', 'purchases', 'suppliers', 'locations', 'accounting_settings', 'accounts', 'tax_rules', 'items'].map((t) => <option key={t} value={t}>{nice(t)}</option>)}</select>} bodyClass="tight"><Wait r={r} />
    {r.data && <TableWrap><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Record</th></tr></thead><tbody>{r.data.length === 0 && <tr><td colSpan={4} className="muted">No audit entries.</td></tr>}
      {r.data.map((a) => <tr key={a.id}><td>{formatDate(a.created_at)}</td><td>#{a.operator_id ?? '—'}</td><td>{nice(a.action)}</td><td>{a.table_name} #{a.record_id}</td></tr>)}</tbody></table></TableWrap>}</Card>);
}

export default function Accounting() {
  const scope = useBranchScope(); const [tab, setTab] = useState('tb');
  const accountsR = useReport('/accounting/accounts', {}); const accounts = useMemo(() => accountsR.data || [], [accountsR.data]);
  return (<div>
    <PageHeader title="Accounts" subtitle="Double-entry books, ledgers and reports. Every sale, payment, purchase, return and karigar entry posts here automatically." actions={<BranchPicker scope={scope} />} />
    <Tabs tabs={[{ key: 'tb', label: 'Trial balance' }, { key: 'journals', label: 'Journals' }, { key: 'ledgers', label: 'Ledgers & books' }, { key: 'outstanding', label: 'Outstanding' }, { key: 'statements', label: 'GST, P&L, Balance sheet' }, { key: 'recon', label: 'Reconciliation' }, { key: 'stock', label: 'Stock reports' }, { key: 'audit', label: 'Audit trail' }, { key: 'settings', label: 'Settings' }]} active={tab} onChange={setTab} />
    {tab === 'tb' && <TrialBalance />}{tab === 'journals' && <Journals accounts={accounts} />}{tab === 'ledgers' && <Ledgers accounts={accounts} />}{tab === 'outstanding' && <Outstanding />}
    {tab === 'statements' && <Statements />}{tab === 'recon' && <Reconciliation />}{tab === 'stock' && scope.ready && <StockReports scopeParams={scope.params} />}{tab === 'audit' && <AuditTrail />}{tab === 'settings' && <Settings />}
  </div>);
}
