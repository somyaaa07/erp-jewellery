// components/SupplierAccount.jsx - a supplier's account: statement, payments / advances / adjustments, and per-purchase actions
// (pay, receive the metal into stock as a lot, return metal). Balances come from the supplier ledger on the server.
import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../api/axios';
import newRequestId from '../lib/newRequestId';
import {
  Modal, Loading, Alert, StatusBadge, TableWrap, money, grams, formatDate, errorMessage,
} from './ui';

const MODES = [['CASH', 'Cash'], ['BANK_TRANSFER', 'Bank transfer'], ['UPI', 'UPI'], ['CARD', 'Card'], ['CHEQUE', 'Cheque']];
const nice = (v) => String(v).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export default function SupplierAccount({ supplier, purchases, locations, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null); // { kind: 'pay'|'advance'|'adjust'|'receive'|'return', purchase?, ... }

  const load = useCallback(async () => {
    if (!supplier) return;
    try { setData((await api.get(`/suppliers/${supplier.id}/ledger`)).data); } catch (err) { toast.error(errorMessage(err)); }
  }, [supplier]);
  useEffect(() => { setData(null); setForm(null); load(); }, [load]);

  const run = async (fn, msg) => {
    setBusy(true);
    try { await fn(); toast.success(msg); setForm(null); await load(); onChanged?.(); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };

  const submit = () => {
    const f = form; const rid = newRequestId();
    if (f.kind === 'pay') return run(() => api.post(`/purchases/${f.purchase.id}/payments`, { amount: Number(f.amount), payment_mode: f.mode, reference: f.reference || undefined, request_id: rid }), 'Payment recorded');
    if (f.kind === 'advance') return run(() => api.post(`/suppliers/${supplier.id}/payments`, { amount: Number(f.amount), payment_mode: f.mode, reference: f.reference || undefined, request_id: rid }), 'Advance recorded');
    if (f.kind === 'adjust') return run(() => api.post(`/suppliers/${supplier.id}/adjustments`, { direction: f.direction, amount: Number(f.amount), reason: f.reason, request_id: rid }), 'Adjustment posted');
    if (f.kind === 'receive') return run(() => api.post(`/purchases/${f.purchase.id}/receive-metal`, { location_id: f.location_id || undefined, material_class: f.material_class }), 'Metal received into stock');
    return run(() => api.post(`/purchases/${f.purchase.id}/returns`, { gross_weight: Number(f.weight), reason: f.reason, request_id: rid }), 'Return recorded');
  };

  const mine = (purchases || []).filter((p) => p.supplier_id === supplier?.id);
  const f = form;
  return (
    <Modal open={Boolean(supplier)} size="lg" title={supplier ? `${supplier.name} · account` : ''} onClose={onClose}
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-secondary" onClick={() => setForm({ kind: 'adjust', direction: 'CREDIT', amount: '', reason: '' })}>Adjustment</button>
        <button type="button" className="btn" onClick={() => setForm({ kind: 'advance', amount: '', mode: 'CASH', reference: '' })}>Pay in advance</button></>}>
      {!data && <Loading />}
      {data && (<>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12 }}>
          <div><div className="muted">We owe the supplier</div><strong>{money(data.balance.money, { decimals: 2 })}</strong></div>
          <div><div className="muted">Fine metal received</div><strong>{grams(data.balance.fine_metal)}</strong></div>
        </div>
        {data.balance.money < 0 && <Alert tone="info">The supplier owes us {money(Math.abs(data.balance.money), { decimals: 2 })} (advance paid or credit due).</Alert>}

        <h4>Purchases</h4>
        <TableWrap><table><thead><tr><th>No.</th><th>Date</th><th>Metal</th><th className="num">Total</th><th className="num">Paid</th><th>Payment</th><th>Stock</th><th /></tr></thead><tbody>
          {mine.length === 0 && <tr><td colSpan={8} className="muted">No purchases.</td></tr>}
          {mine.map((p) => (<tr key={p.id}><td className="mono">{p.purchase_number}</td><td>{formatDate(p.purchase_date)}</td><td>{p.metal_type} {Number(p.gross_weight)} g</td><td className="num">{money(p.total_amount, { decimals: 2 })}</td><td className="num">{money(p.paid_amount, { decimals: 2 })}</td>
            <td><StatusBadge value={p.payment_status} tone={p.payment_status === 'PAID' ? 'green' : p.payment_status === 'PARTIAL' ? 'yellow' : undefined} /></td>
            <td>{p.metal_lot_id ? <StatusBadge value="IN METAL STOCK" tone="green" /> : p.received_into_inventory ? <StatusBadge value="IN DESIGN STOCK" tone="green" /> : <span className="subtle">Not received</span>}</td>
            <td><div className="row-actions">
              {p.verification_status === 'VERIFIED' && p.payment_status !== 'PAID' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ kind: 'pay', purchase: p, amount: '', mode: 'BANK_TRANSFER', reference: '' })}>Pay</button>}
              {p.verification_status === 'VERIFIED' && !p.metal_lot_id && !p.received_into_inventory && p.purchase_kind !== 'READY_JEWELLERY' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ kind: 'receive', purchase: p, location_id: '', material_class: 'BULLION' })}>Receive as metal</button>}
              {p.metal_lot_id && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ kind: 'return', purchase: p, weight: '', reason: '' })}>Return metal</button>}
            </div></td></tr>))}
        </tbody></table></TableWrap>

        <h4>Statement</h4>
        <TableWrap><table><thead><tr><th>Date</th><th>Entry</th><th className="num">Amount</th><th className="num">Fine (g)</th><th className="num">Balance</th><th>Note</th></tr></thead><tbody>
          {data.opening.money !== 0 && <tr><td /><td>Opening balance</td><td className="num">{money(data.opening.money, { decimals: 2 })}</td><td className="num">{grams(data.opening.fine_metal)}</td><td /><td /></tr>}
          {data.entries.map((e) => (<tr key={e.id}><td>{formatDate(e.entry_date)}</td><td>{nice(e.entry_type)}{e.payment_mode ? ` · ${nice(e.payment_mode)}` : ''}</td><td className="num">{money(e.money_amount, { decimals: 2 })}</td><td className="num">{Number(e.fine_metal) ? grams(e.fine_metal) : ''}</td><td className="num">{money(e.running_money, { decimals: 2 })}</td><td>{e.reason}</td></tr>))}
          {data.entries.length === 0 && <tr><td colSpan={6} className="muted">No entries yet.</td></tr>}
        </tbody></table></TableWrap>
      </>)}

      <Modal open={Boolean(f)} title={f ? ({ pay: `Pay ${f.purchase?.purchase_number}`, advance: 'Advance to supplier', adjust: 'Debit / credit adjustment', receive: `Receive ${f.purchase?.purchase_number} as metal`, return: `Return metal from ${f.purchase?.purchase_number}` })[f.kind] : ''} onClose={() => setForm(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={submit}>Save</button></>}>
        {f && (f.kind === 'pay' || f.kind === 'advance') && (<>
          <div className="form-group"><label>Amount (₹)</label><input type="number" step="0.01" value={f.amount} onChange={(e) => setForm({ ...f, amount: e.target.value })} /></div>
          <div className="form-group"><label>Paid by</label><select value={f.mode} onChange={(e) => setForm({ ...f, mode: e.target.value })}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="form-group"><label>Reference</label><input value={f.reference} onChange={(e) => setForm({ ...f, reference: e.target.value })} placeholder="UTR / cheque no." /></div>
          {f.kind === 'pay' && <p className="field-hint">You cannot pay more than is still due on this purchase. Extra money is an advance.</p>}
        </>)}
        {f && f.kind === 'adjust' && (<>
          <div className="form-group"><label>Direction</label><select value={f.direction} onChange={(e) => setForm({ ...f, direction: e.target.value })}><option value="CREDIT">We owe the supplier more</option><option value="DEBIT">We owe the supplier less</option></select></div>
          <div className="form-group"><label>Amount (₹)</label><input type="number" step="0.01" value={f.amount} onChange={(e) => setForm({ ...f, amount: e.target.value })} /></div>
          <div className="form-group"><label>Reason (required)</label><input value={f.reason} onChange={(e) => setForm({ ...f, reason: e.target.value })} /></div>
        </>)}
        {f && f.kind === 'receive' && (<>
          <Alert tone="info">The metal goes into stock as a lot with its purity, fine weight and cost. It can be received once; it cannot also be received into design stock.</Alert>
          <div className="form-group"><label>Store in</label><select value={f.location_id} onChange={(e) => setForm({ ...f, location_id: e.target.value })}><option value="">No specific place</option>{(locations || []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
          <div className="form-group"><label>Class</label><select value={f.material_class} onChange={(e) => setForm({ ...f, material_class: e.target.value })}><option value="BULLION">Bullion</option><option value="RAW">Raw</option><option value="SCRAP">Scrap</option></select></div>
        </>)}
        {f && f.kind === 'return' && (<>
          <Alert tone="info">Stock and the supplier's account are both reversed. You can return only what was received and is still in stock.</Alert>
          <div className="form-group"><label>Weight to return (g)</label><input type="number" step="0.001" value={f.weight} onChange={(e) => setForm({ ...f, weight: e.target.value })} /></div>
          <div className="form-group"><label>Reason (required)</label><input value={f.reason} onChange={(e) => setForm({ ...f, reason: e.target.value })} /></div>
        </>)}
      </Modal>
    </Modal>
  );
}
