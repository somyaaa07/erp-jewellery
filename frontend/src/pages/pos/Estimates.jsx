// pages/pos/Estimates.jsx - quotations. An estimate never touches stock, payments or the books; converting one creates the real bill.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import useBranchScope, { BranchPicker } from '../../hooks/useBranchScope';
import {
  PageHeader, Card, DataState, Modal, TableWrap, StatusBadge, Alert, Tabs, money, formatDate, errorMessage,
} from '../../components/ui';

const EMPTY = { customer_id: '', valid_until: '', notes: '', discount_amount: '', lines: [] };
const STATUS_TABS = [{ key: 'ALL', label: 'All' }, { key: 'DRAFT', label: 'Draft' }, { key: 'SENT', label: 'Sent' }, { key: 'CONVERTED', label: 'Converted' }, { key: 'CANCELLED', label: 'Cancelled' }];

export default function Estimates() {
  const scope = useBranchScope();
  const [rows, setRows] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('ALL');
  const [editor, setEditor] = useState(null); // { id?, form }
  const [detail, setDetail] = useState(null);
  const [convert, setConvert] = useState(null); // { estimate, payType, payMode, partAmount, confirm, allowExpired }
  const [busy, setBusy] = useState(false);
  const [itemSearch, setItemSearch] = useState('');

  const load = useCallback(async () => {
    if (!scope.ready) return;
    setLoading(true);
    try {
      const [e, c, i] = await Promise.all([api.get('/estimates', { params: scope.params }), api.get('/customers'), api.get('/items', { params: scope.params })]);
      setRows(Array.isArray(e.data) ? e.data : []); setCustomers(Array.isArray(c.data) ? c.data : []); setItems(Array.isArray(i.data) ? i.data : []); setError('');
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [scope.ready, scope.branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => rows.filter((r) => tab === 'ALL' || r.status === tab), [rows, tab]);
  const itemOptions = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return items.filter((i) => i.status === 'IN_STOCK').filter((i) => !q || [i.ProductMaster?.product_name, i.ProductMaster?.design_code, i.sku].filter(Boolean).some((v) => String(v).toLowerCase().includes(q))).slice(0, 40);
  }, [items, itemSearch]);

  const open = async (r) => {
    try { const { data } = await api.get(`/estimates/${r.id}`); setDetail(data); } catch (err) { toast.error(errorMessage(err)); }
  };

  const startNew = () => setEditor({ form: { ...EMPTY, lines: [] } });
  const startEdit = async (r) => {
    try {
      const { data } = await api.get(`/estimates/${r.id}`);
      setEditor({ id: r.id, form: { customer_id: data.estimate.customer_id || '', valid_until: data.estimate.valid_until || '', notes: data.estimate.notes || '', discount_amount: data.estimate.discount_amount || '',
        lines: data.lines.map((l) => ({ item_id: l.item_id, source: l.source, quantity: l.quantity, name: l.description })) } });
    } catch (err) { toast.error(errorMessage(err)); }
  };
  const addLine = (item) => setEditor((e) => ({ ...e, form: { ...e.form, lines: [...e.form.lines, { item_id: item.id, source: 'WHOLESALE', quantity: 1, name: item.ProductMaster?.product_name || `Item ${item.id}` }] } }));
  const setLine = (idx, patch) => setEditor((e) => ({ ...e, form: { ...e.form, lines: e.form.lines.map((l, i) => (i === idx ? { ...l, ...patch } : l)) } }));
  const dropLine = (idx) => setEditor((e) => ({ ...e, form: { ...e.form, lines: e.form.lines.filter((_, i) => i !== idx) } }));

  const save = async () => {
    const f = editor.form;
    if (!f.lines.length) { toast.error('Add at least one item'); return; }
    setBusy(true);
    const body = { ...scope.params, customer_id: f.customer_id || null, valid_until: f.valid_until || null, notes: f.notes, discount_amount: Number(f.discount_amount) || 0,
      items: f.lines.map((l) => ({ item_id: l.item_id, source: l.source, quantity: Number(l.quantity) || 1 })) };
    try {
      if (editor.id) await api.patch(`/estimates/${editor.id}`, body); else await api.post('/estimates', body);
      toast.success(editor.id ? 'Estimate updated' : 'Estimate saved as draft'); setEditor(null); load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };

  const act = async (fn, msg) => { try { await fn(); toast.success(msg); setDetail(null); load(); } catch (err) { toast.error(errorMessage(err)); } };

  const doConvert = async () => {
    const c = convert; setBusy(true);
    const body = { confirm_price_change: c.confirm, allow_expired: c.allowExpired, payment_status: c.payType === 'FULL' ? 'PAID' : c.payType === 'PART' ? 'PARTIAL' : 'UNPAID', payment_mode: c.payMode,
      ...(c.payType === 'PART' ? { paid_amount: Number(c.partAmount) } : {}) };
    try {
      const { data } = await api.post(`/estimates/${c.estimate.id}/convert`, body);
      toast.success(`Converted to ${data.sale.sale_number}`); setConvert(null); load();
    } catch (err) {
      const msg = errorMessage(err);
      // The server refuses (and sells nothing) when prices moved or the estimate expired; offer an explicit confirmation.
      if (/Prices changed/.test(msg)) setConvert({ ...c, needsConfirm: msg }); else if (/expired/.test(msg)) setConvert({ ...c, needsExpired: msg }); else toast.error(msg);
    } finally { setBusy(false); }
  };

  const f = editor?.form;
  return (
    <div>
      <PageHeader title="Estimates" subtitle="Price quotations. Nothing is deducted from stock or booked until you convert an estimate into a bill."
        actions={<><BranchPicker scope={scope} /><button type="button" className="btn" onClick={startNew}>New estimate</button><Link className="btn btn-secondary" to="/pos/invoices">Invoices</Link></>} />
      <Card title={`Estimates (${shown.length})`} bodyClass="tight">
        <Tabs tabs={STATUS_TABS} active={tab} onChange={setTab} />
        <DataState loading={loading} error={error} onRetry={load} empty={!loading && !error && shown.length === 0} emptyProps={{ title: 'No estimates', text: 'Create one to quote a customer.' }}>
          <TableWrap>
            <table>
              <thead><tr><th>Estimate</th><th>Date</th><th>Customer</th><th>Valid until</th><th>Status</th><th className="num">Total</th><th /></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.estimate_number}</td><td>{formatDate(r.estimate_date)}</td><td>{r.customer_name || <span className="subtle">Walk-in</span>}</td>
                    <td>{r.valid_until ? formatDate(r.valid_until) : '—'}</td><td><StatusBadge value={r.status} tone={r.status === 'SENT' ? 'blue' : r.status === 'CONVERTED' ? 'green' : undefined} /></td>
                    <td className="num strong">{money(r.total_amount, { decimals: 2 })}</td>
                    <td><div className="row-actions">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => open(r)}>View</button>
                      {['DRAFT', 'SENT'].includes(r.status) && <button type="button" className="btn btn-secondary btn-sm" onClick={() => startEdit(r)}>Edit</button>}
                      {['DRAFT', 'SENT'].includes(r.status) && <button type="button" className="btn btn-sm" onClick={() => setConvert({ estimate: r, payType: 'CREDIT', payMode: 'CASH', partAmount: '', confirm: false, allowExpired: false })}>Make bill</button>}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </DataState>
      </Card>

      <Modal open={Boolean(editor)} size="lg" title={editor?.id ? 'Edit estimate' : 'New estimate'} onClose={() => setEditor(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setEditor(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save estimate'}</button></>}>
        {f && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <div className="form-group"><label>Customer</label>
                <select value={f.customer_id} onChange={(e) => setEditor({ ...editor, form: { ...f, customer_id: e.target.value } })}><option value="">Walk-in</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name} {c.phone ? `· ${c.phone}` : ''}</option>)}</select></div>
              <div className="form-group"><label>Valid until</label><input type="date" value={f.valid_until} onChange={(e) => setEditor({ ...editor, form: { ...f, valid_until: e.target.value } })} /></div>
              <div className="form-group"><label>Discount (₹)</label><input type="number" min="0" value={f.discount_amount} onChange={(e) => setEditor({ ...editor, form: { ...f, discount_amount: e.target.value } })} /></div>
            </div>
            <div className="form-group"><label>Notes</label><textarea rows={2} value={f.notes} onChange={(e) => setEditor({ ...editor, form: { ...f, notes: e.target.value } })} /></div>
            <h4>Items</h4>
            <TableWrap><table><thead><tr><th>Item</th><th>Sold from</th><th className="num">Pieces</th><th /></tr></thead><tbody>
              {f.lines.length === 0 && <tr><td colSpan={4} className="muted">No items yet. Search below and click an item to add it.</td></tr>}
              {f.lines.map((l, i) => (
                <tr key={i}><td>{l.name}</td>
                  <td><select value={l.source} onChange={(e) => setLine(i, { source: e.target.value })}><option value="WHOLESALE">Wholesale box</option><option value="TRAY">Display tray</option></select></td>
                  <td className="num"><input type="number" min="1" style={{ width: 70 }} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
                  <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => dropLine(i)}>Remove</button></td></tr>
              ))}
            </tbody></table></TableWrap>
            <div className="form-group" style={{ marginTop: 10 }}><label>Find an item to add</label><input type="search" placeholder="Name, design code or SKU" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} /></div>
            <div style={{ maxHeight: 160, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
              {itemOptions.map((i) => (
                <button key={i.id} type="button" className="btn btn-secondary btn-sm" style={{ display: 'block', width: '100%', textAlign: 'left', borderRadius: 0 }} onClick={() => addLine(i)}>
                  {i.ProductMaster?.product_name} <span className="muted">({i.ProductMaster?.design_code}) · {i.mode}</span>
                </button>
              ))}
              {itemOptions.length === 0 && <div className="muted" style={{ padding: 8 }}>No matching items in stock.</div>}
            </div>
            <p className="field-hint">Prices are calculated by the server from today's metal rate and GST when you save.</p>
          </>
        )}
      </Modal>

      <Modal open={Boolean(detail)} size="lg" title={detail ? `Estimate ${detail.estimate.estimate_number}` : ''} onClose={() => setDetail(null)}
        footer={detail && (<>
          <button type="button" className="btn btn-secondary" onClick={() => setDetail(null)}>Close</button>
          <button type="button" className="btn btn-secondary" onClick={() => window.print()}>Print</button>
          {['DRAFT', 'SENT'].includes(detail.estimate.status) && <button type="button" className="btn btn-secondary" onClick={() => act(() => api.post(`/estimates/${detail.estimate.id}/send`, {}), 'Marked as sent')}>Mark as sent</button>}
          {['DRAFT', 'SENT'].includes(detail.estimate.status) && <button type="button" className="btn btn-danger" onClick={() => { const reason = window.prompt('Reason for cancelling this estimate?'); if (reason !== null) act(() => api.post(`/estimates/${detail.estimate.id}/cancel`, { reason }), 'Estimate cancelled'); }}>Cancel estimate</button>}
        </>)}>
        {detail && (<>
          {detail.expired && <Alert tone="warning">This estimate has passed its validity date.</Alert>}
          <p><strong>{detail.estimate.customer_name || 'Walk-in'}</strong> · {formatDate(detail.estimate.estimate_date)} · <StatusBadge value={detail.estimate.status} /></p>
          <TableWrap><table><thead><tr><th>Item</th><th className="num">Pieces</th><th className="num">Gold</th><th className="num">Making</th><th className="num">GST</th><th className="num">Quoted</th></tr></thead><tbody>
            {detail.lines.map((l) => (<tr key={l.id}><td>{l.description}</td><td className="num">{l.quantity}</td><td className="num">{money(l.quoted_gold_value)}</td><td className="num">{money(l.quoted_making)}</td><td className="num">{money(l.quoted_gst)}</td><td className="num strong">{money(l.quoted_total, { decimals: 2 })}</td></tr>))}
          </tbody></table></TableWrap>
          <div className="split"><span className="muted">Discount</span><span>− {money(detail.estimate.discount_amount, { decimals: 2 })}</span></div>
          <div className="split" style={{ fontWeight: 700, fontSize: 16 }}><span>Estimated total (GST included)</span><span>{money(detail.estimate.total_amount, { decimals: 2 })}</span></div>
          <p className="field-hint">This is an estimate, not a tax invoice. Stock is not reserved.</p>
          <h4>History</h4>
          <ul className="plain">{detail.history.map((h) => <li key={h.id}>{formatDate(h.created_at)} · {h.event}{h.note ? ` — ${h.note}` : ''}</li>)}</ul>
        </>)}
      </Modal>

      <Modal open={Boolean(convert)} title={convert ? `Make a bill from ${convert.estimate.estimate_number}` : ''} onClose={() => setConvert(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setConvert(null)}>Cancel</button>
          <button type="button" className="btn" disabled={busy} onClick={() => { if (convert.needsConfirm && !convert.confirm) setConvert({ ...convert, confirm: true }); else doConvert(); }}>
            {convert?.needsConfirm && !convert.confirm ? 'I accept the new price' : busy ? 'Creating…' : 'Create bill'}</button></>}>
        {convert && (<>
          <p>Stock is checked again and prices are recalculated at today's rate and GST. The bill is created once; converting again is refused.</p>
          {convert.needsConfirm && <Alert tone="warning" title="The price has changed">{convert.needsConfirm}</Alert>}
          {convert.needsExpired && <Alert tone="warning" title="Estimate expired"><label className="check"><input type="checkbox" checked={convert.allowExpired} onChange={(e) => setConvert({ ...convert, allowExpired: e.target.checked })} /> Convert anyway at today's prices</label></Alert>}
          <div className="form-group"><label>Payment</label>
            <select value={convert.payType} onChange={(e) => setConvert({ ...convert, payType: e.target.value })}><option value="CREDIT">Nothing paid yet</option><option value="PART">Part payment</option><option value="FULL">Paid in full</option></select></div>
          {convert.payType !== 'CREDIT' && <div className="form-group"><label>Paid by</label>
            <select value={convert.payMode} onChange={(e) => setConvert({ ...convert, payMode: e.target.value })}><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CARD">Card</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CHEQUE">Cheque</option></select></div>}
          {convert.payType === 'PART' && <div className="form-group"><label>Amount paid now (₹)</label><input type="number" min="0" value={convert.partAmount} onChange={(e) => setConvert({ ...convert, partAmount: e.target.value })} /></div>}
        </>)}
      </Modal>
    </div>
  );
}
