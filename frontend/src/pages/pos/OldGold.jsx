// pages/pos/OldGold.jsx - old gold bought from a customer (buy-back) or taken in exchange against a new purchase.
// Old metal goes into metal stock as an OLD_METAL lot, never into jewellery stock. Exchange value is kept as credit and is
// applied against a bill as a settlement - it does not reduce the bill's taxable value or GST.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import useBranchScope, { BranchPicker } from '../../hooks/useBranchScope';
import newRequestId from '../../lib/newRequestId';
import {
  PageHeader, Card, DataState, Modal, TableWrap, StatusBadge, Alert, Tabs, money, grams, formatDate, errorMessage,
} from '../../components/ui';

const blankItem = () => ({ description: '', metal_type: 'GOLD', gross_weight: '', deduction_weight: '', tested_purity_percent: '', rate_basis: 'FINE_GRAM', rate_per_gram: '' });
const blankForm = () => ({ kind: 'BUYBACK', customer_id: '', customer_name: '', customer_phone: '', location_id: '', items: [blankItem()], agreed_deductions: '', payment_mode: 'CASH', testing_remarks: '', id_document_type: '', id_document_ref: '' });
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

// A preview only - the server recalculates and is the authority.
function preview(it) {
  const g = Number(it.gross_weight); const d = Number(it.deduction_weight) || 0; const p = Number(it.tested_purity_percent); const rate = Number(it.rate_per_gram);
  if (!(g > 0) || !(p > 0) || !(rate > 0) || d >= g) return null;
  const assessed = r3(g - d); const fine = Math.floor((Math.round(assessed * 1000) * Math.round(p * 100) + 5000) / 10000) / 1000;
  return { assessed, fine, value: Math.round(rate * (it.rate_basis === 'FINE_GRAM' ? fine : assessed) * 100) / 100 };
}

export default function OldGold() {
  const scope = useBranchScope();
  const [rows, setRows] = useState([]); const [customers, setCustomers] = useState([]); const [locations, setLocations] = useState([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [tab, setTab] = useState('ALL');
  const [form, setForm] = useState(null); const [requestId, setRequestId] = useState(null); const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null);

  const load = useCallback(async () => {
    if (!scope.ready) return;
    setLoading(true);
    try {
      const [o, c, l] = await Promise.all([api.get('/old-gold', { params: scope.params }), api.get('/customers'), api.get('/locations', { params: scope.params })]);
      setRows(Array.isArray(o.data) ? o.data : []); setCustomers(Array.isArray(c.data) ? c.data : []); setLocations(Array.isArray(l.data) ? l.data : []); setError('');
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [scope.ready, scope.branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => rows.filter((r) => tab === 'ALL' || r.kind === tab || r.status === tab), [rows, tab]);
  const previews = (form?.items || []).map(preview);
  const totalValue = previews.reduce((a, p) => a + (p?.value || 0), 0);
  const finalValue = Math.max(0, totalValue - (Number(form?.agreed_deductions) || 0));
  const setItem = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) }));

  const submit = async () => {
    if (previews.some((p) => !p)) { toast.error('Fill every item: weight, tested purity and rate'); return; }
    setBusy(true);
    try {
      const { data } = await api.post('/old-gold', {
        ...scope.params, request_id: requestId, kind: form.kind, customer_id: form.customer_id || undefined, customer_name: form.customer_name || undefined, customer_phone: form.customer_phone || undefined,
        location_id: form.location_id || undefined, agreed_deductions: Number(form.agreed_deductions) || 0, payment_mode: form.kind === 'BUYBACK' ? form.payment_mode : undefined,
        testing_remarks: form.testing_remarks || undefined, id_document_type: form.id_document_type || undefined, id_document_ref: form.id_document_ref || undefined,
        items: form.items.map((x) => ({ ...x, gross_weight: Number(x.gross_weight), deduction_weight: Number(x.deduction_weight) || 0, tested_purity_percent: Number(x.tested_purity_percent), rate_per_gram: Number(x.rate_per_gram) })),
      });
      toast.success(`Voucher ${data.purchase.voucher_number} saved`); setForm(null); load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };

  const open = async (r) => { try { setDetail((await api.get(`/old-gold/${r.id}`)).data); } catch (err) { toast.error(errorMessage(err)); } };
  const cancel = async () => {
    const reason = window.prompt('Why is this voucher being cancelled?'); if (!reason) return;
    try { const { data } = await api.post(`/old-gold/${detail.purchase.id}/cancel`, { reason }); toast.success(data.refund_due_from_customer > 0 ? `Cancelled. ${money(data.refund_due_from_customer, { decimals: 2 })} must be recovered from the customer.` : 'Voucher cancelled'); setDetail(null); load(); }
    catch (err) { toast.error(errorMessage(err)); }
  };

  return (
    <div>
      <PageHeader title="Old Gold" subtitle="Buy old jewellery from customers, or take it in exchange against a new purchase."
        actions={<><BranchPicker scope={scope} /><button type="button" className="btn" onClick={() => { setForm(blankForm()); setRequestId(newRequestId()); }}>New voucher</button></>} />
      <Card title={`Vouchers (${shown.length})`} bodyClass="tight">
        <Tabs tabs={[{ key: 'ALL', label: 'All' }, { key: 'BUYBACK', label: 'Buy-back' }, { key: 'EXCHANGE', label: 'Exchange' }, { key: 'CANCELLED', label: 'Cancelled' }]} active={tab} onChange={setTab} />
        <DataState loading={loading} error={error} onRetry={load} empty={!loading && !error && shown.length === 0} emptyProps={{ title: 'No old-gold vouchers', text: 'Record the first one with "New voucher".' }}>
          <TableWrap><table>
            <thead><tr><th>Voucher</th><th>Date</th><th>Customer</th><th>Type</th><th className="num">Fine (g)</th><th className="num">Value</th><th className="num">Credit left</th><th>Status</th><th /></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id}><td className="mono">{r.voucher_number}</td><td>{formatDate(r.purchase_date)}</td><td>{r.customer_name}</td><td><StatusBadge value={r.kind} tone={r.kind === 'EXCHANGE' ? 'teal' : 'blue'} /></td>
                <td className="num">{grams(r.total_fine_weight)}</td><td className="num strong">{money(r.final_amount, { decimals: 2 })}</td>
                <td className="num">{r.kind === 'EXCHANGE' ? money(r.available_credit, { decimals: 2 }) : '—'}</td><td><StatusBadge value={r.status === 'POSTED' ? 'ACTIVE' : r.status} /></td>
                <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => open(r)}>View</button></td></tr>
            ))}</tbody></table></TableWrap>
        </DataState>
      </Card>

      <Modal open={Boolean(form)} size="lg" title="New old-gold voucher" onClose={() => setForm(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Save voucher'}</button></>}>
        {form && (<>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
            <div className="form-group"><label>Type</label><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="BUYBACK">Buy-back (pay the customer)</option><option value="EXCHANGE">Exchange (credit for a new purchase)</option></select></div>
            <div className="form-group"><label>Customer</label><select value={form.customer_id} onChange={(e) => setForm({ ...form, customer_id: e.target.value })}><option value="">Walk-in / not registered</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}</select></div>
            {!form.customer_id && <><div className="form-group"><label>Name</label><input value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} /></div>
              <div className="form-group"><label>Phone {form.kind === 'EXCHANGE' ? '(required)' : ''}</label><input value={form.customer_phone} onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} /></div></>}
            <div className="form-group"><label>Store the metal in</label><select value={form.location_id} onChange={(e) => setForm({ ...form, location_id: e.target.value })}><option value="">No specific place</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
          </div>
          <h4>Items assessed</h4>
          {form.items.map((it, i) => (
            <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 8 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 8 }}>
                <div className="form-group"><label>Description</label><input value={it.description} placeholder="Old bangles" onChange={(e) => setItem(i, { description: e.target.value })} /></div>
                <div className="form-group"><label>Metal</label><select value={it.metal_type} onChange={(e) => setItem(i, { metal_type: e.target.value })}><option>GOLD</option><option>SILVER</option><option>PLATINUM</option><option>OTHER</option></select></div>
                <div className="form-group"><label>Gross (g)</label><input type="number" min="0" step="0.001" value={it.gross_weight} onChange={(e) => setItem(i, { gross_weight: e.target.value })} /></div>
                <div className="form-group"><label>Stone / other (g)</label><input type="number" min="0" step="0.001" value={it.deduction_weight} onChange={(e) => setItem(i, { deduction_weight: e.target.value })} /></div>
                <div className="form-group"><label>Tested purity %</label><input type="number" min="0" max="100" step="0.01" value={it.tested_purity_percent} onChange={(e) => setItem(i, { tested_purity_percent: e.target.value })} /></div>
                <div className="form-group"><label>Rate basis</label><select value={it.rate_basis} onChange={(e) => setItem(i, { rate_basis: e.target.value })}><option value="FINE_GRAM">Per gram of fine gold</option><option value="ASSESSED_GRAM">Per assessed gram</option></select></div>
                <div className="form-group"><label>Rate (₹/g)</label><input type="number" min="0" step="0.01" value={it.rate_per_gram} onChange={(e) => setItem(i, { rate_per_gram: e.target.value })} /></div>
              </div>
              <div className="split"><span className="muted">{previews[i] ? `Assessed ${grams(previews[i].assessed)} · Fine ${grams(previews[i].fine)}` : 'Enter weight, tested purity and rate'}</span><strong>{previews[i] ? money(previews[i].value, { decimals: 2 }) : ''}</strong></div>
              {form.items.length > 1 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ ...form, items: form.items.filter((_, k) => k !== i) })}>Remove item</button>}
            </div>
          ))}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ ...form, items: [...form.items, blankItem()] })}>Add another item</button>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12, marginTop: 12 }}>
            <div className="form-group"><label>Agreed deductions (₹)</label><input type="number" min="0" value={form.agreed_deductions} onChange={(e) => setForm({ ...form, agreed_deductions: e.target.value })} /></div>
            {form.kind === 'BUYBACK' && <div className="form-group"><label>Paid by</label><select value={form.payment_mode} onChange={(e) => setForm({ ...form, payment_mode: e.target.value })}><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CHEQUE">Cheque</option></select></div>}
            <div className="form-group"><label>ID document</label><input placeholder="Aadhaar / PAN / other" value={form.id_document_type} onChange={(e) => setForm({ ...form, id_document_type: e.target.value })} /></div>
            <div className="form-group"><label>ID reference no.</label><input value={form.id_document_ref} onChange={(e) => setForm({ ...form, id_document_ref: e.target.value })} /></div>
          </div>
          <div className="form-group"><label>Testing remarks</label><input value={form.testing_remarks} onChange={(e) => setForm({ ...form, testing_remarks: e.target.value })} placeholder="Acid / XRF / touch result" /></div>
          <div className="split" style={{ fontSize: 16, fontWeight: 700 }}><span>{form.kind === 'BUYBACK' ? 'Pay the customer' : 'Exchange credit'}</span><span>{money(finalValue, { decimals: 2 })}</span></div>
          <p className="field-hint">These figures are a preview. The server recalculates fine weight and value from the tested purity and is the final authority.</p>
        </>)}
      </Modal>

      <Modal open={Boolean(detail)} size="lg" title={detail ? `Voucher ${detail.purchase.voucher_number}` : ''} onClose={() => setDetail(null)}
        footer={detail && (<><button type="button" className="btn btn-secondary" onClick={() => setDetail(null)}>Close</button>{detail.purchase.status === 'POSTED' && <button type="button" className="btn btn-danger" onClick={cancel}>Cancel voucher</button>}</>)}>
        {detail && (<>
          <p><strong>{detail.purchase.customer_name}</strong> · {formatDate(detail.purchase.purchase_date)} · <StatusBadge value={detail.purchase.kind} /> {detail.purchase.status === 'CANCELLED' && <StatusBadge value="CANCELLED" />}</p>
          <TableWrap><table><thead><tr><th>Item</th><th className="num">Gross</th><th className="num">Assessed</th><th className="num">Purity</th><th className="num">Fine</th><th className="num">Value</th></tr></thead><tbody>
            {detail.items.map((i) => (<tr key={i.id}><td>{i.description} <span className="muted">({i.metal_type})</span></td><td className="num">{grams(i.gross_weight)}</td><td className="num">{grams(i.assessed_weight)}</td><td className="num">{Number(i.tested_purity_percent)}%</td><td className="num">{grams(i.fine_weight)}</td><td className="num">{money(i.valuation, { decimals: 2 })}</td></tr>))}
          </tbody></table></TableWrap>
          <div className="split"><span className="muted">Deductions</span><span>− {money(detail.purchase.agreed_deductions, { decimals: 2 })}</span></div>
          <div className="split" style={{ fontWeight: 700 }}><span>Final amount</span><span>{money(detail.purchase.final_amount, { decimals: 2 })}</span></div>
          {detail.purchase.kind === 'EXCHANGE' && <Alert tone="info" title={`Credit left: ${money(detail.available_credit, { decimals: 2 })}`}>Apply it when billing the new purchase (exchange credit). It settles part of the bill; GST is still charged on the full bill value.</Alert>}
          {detail.purchase.testing_remarks && <p className="field-hint">Testing: {detail.purchase.testing_remarks}</p>}
          {detail.credit_uses.length > 0 && (<><h4>Credit used</h4><ul className="plain">{detail.credit_uses.map((u) => <li key={u.id}>{formatDate(u.created_at)} · {money(u.amount, { decimals: 2 })} {u.note ? `· ${u.note}` : ''}</li>)}</ul></>)}
        </>)}
      </Modal>
    </div>
  );
}
