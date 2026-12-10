// components/SaleSettlement.jsx
// Everything that happens to a bill AFTER it is created: payments, reversals, returns (credit notes), refunds and cancellation.
// All amounts come from the server (payments, advance, exchange credit, returns are records); this screen never computes a balance.
import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../api/axios';
import newRequestId from '../lib/newRequestId';
import {
  Modal, Loading, Alert, StatusBadge, TableWrap, money, formatDate, errorMessage,
} from './ui';

const MODES = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CHEQUE'];
const label = (m) => m.replace('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export default function SaleSettlement({ saleId, onClose, onChanged }) {
  const [inv, setInv] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pay, setPay] = useState({ mode: 'CASH', amount: '', reference: '' });
  const [returnQty, setReturnQty] = useState({});
  const [returnReason, setReturnReason] = useState('');
  const [refund, setRefund] = useState({ mode: 'CASH', toAdvance: false });
  const [cancel, setCancel] = useState({ open: false, reason: '', refundMode: 'CASH', toAdvance: false });

  const load = useCallback(async () => {
    if (!saleId) return;
    try {
      const { data } = await api.get(`/sales/${saleId}/invoice`);
      setInv(data); setError('');
    } catch (err) { setError(errorMessage(err, 'Could not load this bill.')); }
  }, [saleId]);

  useEffect(() => { setInv(null); setReturnQty({}); setPay({ mode: 'CASH', amount: '', reference: '' }); load(); }, [load]);

  const run = async (fn, okMessage) => {
    setBusy(true);
    try { await fn(); toast.success(okMessage); await load(); onChanged?.(); return true; } catch (err) { toast.error(errorMessage(err)); return false; } finally { setBusy(false); }
  };

  const s = inv?.settlement;
  const cancelled = inv?.status === 'CANCELLED';

  const addPayment = () => run(
    () => api.post(`/sales/${saleId}/payments`, { mode: pay.mode, amount: Number(pay.amount), reference: pay.reference || undefined, request_id: newRequestId() }),
    'Payment recorded',
  ).then((ok) => ok && setPay({ mode: pay.mode, amount: '', reference: '' }));

  const reverse = (p) => {
    const reason = window.prompt('Why is this payment being reversed? (e.g. cheque bounced)');
    if (!reason) return;
    run(() => api.post(`/sales/payments/${p.id}/reverse`, { reason }), 'Payment reversed');
  };

  const doReturn = () => {
    const items = Object.entries(returnQty).filter(([, q]) => Number(q) > 0).map(([sale_item_id, q]) => ({ sale_item_id: Number(sale_item_id), quantity: Number(q) }));
    if (!items.length) { toast.error('Choose a quantity to return'); return; }
    if (!returnReason.trim()) { toast.error('A reason is required'); return; }
    run(() => api.post(`/sales/${saleId}/returns`, { items, reason: returnReason.trim(), request_id: newRequestId() }), 'Credit note created').then((ok) => { if (ok) { setReturnQty({}); setReturnReason(''); } });
  };

  const doRefund = () => run(
    () => api.post(`/sales/${saleId}/refunds`, { amount: s.overpaid, mode: refund.mode, to_advance: refund.toAdvance, request_id: newRequestId() }),
    refund.toAdvance ? 'Moved to customer advance' : 'Refund recorded',
  );

  const doCancel = async () => {
    if (!cancel.reason.trim()) { toast.error('A reason is required'); return; }
    const ok = await run(() => api.post(`/sales/${saleId}/cancel`, { reason: cancel.reason.trim(), refund_mode: cancel.refundMode, to_advance: cancel.toAdvance }), 'Bill cancelled');
    if (ok) setCancel({ ...cancel, open: false });
  };

  return (
    <Modal open={Boolean(saleId)} size="lg" title={`Payments & returns ${inv ? `· ${inv.invoice_number}` : ''}`} onClose={onClose}
      footer={<button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>}>
      {error && <Alert tone="error">{error}</Alert>}
      {!inv && !error && <Loading />}
      {inv && s && (
        <>
          <div className="stat-row" style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12 }}>
            <div><div className="muted">Bill total</div><strong>{money(inv.totals.grand_total, { decimals: 2 })}</strong></div>
            <div><div className="muted">Returned</div><strong>{money(s.returned, { decimals: 2 })}</strong></div>
            <div><div className="muted">Received</div><strong>{money(s.paid, { decimals: 2 })}</strong></div>
            {s.advance_applied > 0 && <div><div className="muted">From advance</div><strong>{money(s.advance_applied, { decimals: 2 })}</strong></div>}
            {s.exchange_applied > 0 && <div><div className="muted">Old-gold exchange</div><strong>{money(s.exchange_applied, { decimals: 2 })}</strong></div>}
            <div><div className="muted">Due</div><strong style={{ color: s.due > 0 ? 'var(--danger, #b42318)' : undefined }}>{money(s.due, { decimals: 2 })}</strong></div>
            <div><div className="muted">Status</div><StatusBadge value={cancelled ? 'CANCELLED' : inv.payment_status} /></div>
          </div>
          {inv.document_type === 'BILL_OF_SUPPLY' && <Alert tone="info">This is a bill of supply (no GST).</Alert>}
          {cancelled && <Alert tone="warning" title="This bill is cancelled">{inv.cancelled?.reason}. The invoice and every payment stay on record.</Alert>}

          <h4>Payments</h4>
          <TableWrap>
            <table>
              <thead><tr><th>Date</th><th>Type</th><th>Mode</th><th className="num">Amount</th><th /></tr></thead>
              <tbody>
                {s.payments.length === 0 && <tr><td colSpan={5} className="muted">No payment recorded.</td></tr>}
                {s.payments.map((p) => (
                  <tr key={p.id}>
                    <td>{formatDate(p.paid_on)}</td><td><StatusBadge value={p.kind} tone={p.kind === 'RECEIPT' ? 'green' : 'yellow'} /></td><td>{label(p.mode)}{p.reference ? ` · ${p.reference}` : ''}</td>
                    <td className="num">{money(p.amount, { decimals: 2 })}</td>
                    <td>{p.kind === 'RECEIPT' && !cancelled && <button type="button" className="btn btn-secondary btn-sm" onClick={() => reverse(p)} disabled={busy}>Reverse</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>

          {!cancelled && s.due > 0 && (
            <div className="form-row" style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', margin: '12px 0' }}>
              <div className="form-group"><label>Mode</label>
                <select value={pay.mode} onChange={(e) => setPay({ ...pay, mode: e.target.value })}>{MODES.map((m) => <option key={m} value={m}>{label(m)}</option>)}</select></div>
              <div className="form-group"><label>Amount (due {money(s.due, { decimals: 2 })})</label>
                <input type="number" min="0" step="0.01" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
              <div className="form-group"><label>Reference</label><input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="UTR / cheque no." /></div>
              <button type="button" className="btn" disabled={busy || !(Number(pay.amount) > 0)} onClick={addPayment}>Add payment</button>
              <button type="button" className="btn btn-secondary" onClick={() => setPay({ ...pay, amount: String(s.due) })}>Pay full due</button>
            </div>
          )}

          {s.overpaid > 0 && !cancelled && (
            <Alert tone="warning" title={`${money(s.overpaid, { decimals: 2 })} is owed back to the customer`}>
              <div className="form-row" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <select value={refund.mode} onChange={(e) => setRefund({ ...refund, mode: e.target.value })}>{MODES.map((m) => <option key={m} value={m}>{label(m)}</option>)}</select>
                <label className="check"><input type="checkbox" checked={refund.toAdvance} onChange={(e) => setRefund({ ...refund, toAdvance: e.target.checked })} /> Keep as customer advance</label>
                <button type="button" className="btn" disabled={busy} onClick={doRefund}>{refund.toAdvance ? 'Move to advance' : 'Refund now'}</button>
              </div>
            </Alert>
          )}

          {s.credit_notes.length > 0 && (
            <>
              <h4>Credit notes</h4>
              <TableWrap><table><thead><tr><th>Number</th><th>Type</th><th className="num">Credit</th><th className="num">of which GST</th></tr></thead>
                <tbody>{s.credit_notes.map((c) => (<tr key={c.credit_note_number}><td className="mono">{c.credit_note_number}</td><td>{c.kind}</td><td className="num">{money(c.credit_amount, { decimals: 2 })}</td><td className="num">{money(c.gst_amount, { decimals: 2 })}</td></tr>))}</tbody></table></TableWrap>
            </>
          )}

          {!cancelled && (
            <>
              <h4>Return items</h4>
              <TableWrap>
                <table>
                  <thead><tr><th>Item</th><th className="num">Sold</th><th className="num">Returned</th><th className="num">Return now</th></tr></thead>
                  <tbody>
                    {inv.lines.map((l) => {
                      const left = (l.quantity ?? 1) - (l.returned_quantity ?? 0);
                      return (
                        <tr key={l.sale_item_id}>
                          <td>{l.product_name || l.design_code}</td><td className="num">{l.quantity ?? 1}</td><td className="num">{l.returned_quantity ?? 0}</td>
                          <td className="num"><input type="number" min="0" max={left} style={{ width: 70 }} disabled={left <= 0} value={returnQty[l.sale_item_id] ?? ''}
                            onChange={(e) => setReturnQty({ ...returnQty, [l.sale_item_id]: e.target.value })} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
              <div className="form-row" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input style={{ flex: 1 }} placeholder="Reason for return (required)" value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
                <button type="button" className="btn" disabled={busy} onClick={doReturn}>Create credit note</button>
              </div>
              <div style={{ marginTop: 16 }}>
                <button type="button" className="btn btn-danger" onClick={() => setCancel({ ...cancel, open: true })}>Cancel this bill…</button>
              </div>
            </>
          )}

          <Modal open={cancel.open} title="Cancel this bill?" onClose={() => setCancel({ ...cancel, open: false })}
            footer={<><button type="button" className="btn btn-secondary" onClick={() => setCancel({ ...cancel, open: false })}>Keep the bill</button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={doCancel}>Cancel bill</button></>}>
            <p>Every item goes back into stock and a credit note is created. The invoice and all payments stay on record. Only a manager or admin can do this.</p>
            <div className="form-group"><label>Reason (required)</label><input value={cancel.reason} onChange={(e) => setCancel({ ...cancel, reason: e.target.value })} /></div>
            {s.paid > 0 && (
              <div className="form-group"><label>The {money(s.paid, { decimals: 2 })} received is…</label>
                <select value={cancel.toAdvance ? 'ADV' : cancel.refundMode} onChange={(e) => (e.target.value === 'ADV' ? setCancel({ ...cancel, toAdvance: true }) : setCancel({ ...cancel, toAdvance: false, refundMode: e.target.value }))}>
                  {MODES.map((m) => <option key={m} value={m}>Refunded by {label(m)}</option>)}
                  <option value="ADV">Kept as customer advance</option>
                </select></div>
            )}
          </Modal>
        </>
      )}
    </Modal>
  );
}
