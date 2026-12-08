// src/pages/pos/SaleDetail.jsx
// Detailed Audit View for a single Sales Invoice with frozen rate snapshots, payments, and returns.

import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import InvoiceBill from '../../components/InvoiceBill';
import {
  PageHeader,
  Card,
  DataState,
  TableWrap,
  Modal,
  money,
  grams,
  formatDate,
  formatDateTime,
  errorMessage,
} from '../../components/ui';

export default function SaleDetail() {
  const { id } = useParams();

  const [sale, setSale] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showPrintModal, setShowPrintModal] = useState(false);

  const loadSaleDetail = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get(`/sales/${id}`);
      setSale(res.data);
    } catch (err) {
      setError(err);
      toast.error(errorMessage(err, 'Failed to load sale details.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSaleDetail();
  }, [id]);

  if (loading || error || !sale) {
    return (
      <div>
        <PageHeader title="Sale Detail" subtitle={`Invoice #${id}`} />
        <Card>
          <DataState loading={loading} error={error} onRetry={loadSaleDetail} />
        </Card>
      </div>
    );
  }

  const { shop = {}, customer = {}, lines = [], payments = [], old_gold = [], returns = [], totals = {} } = sale;

  return (
    <div>
      <PageHeader
        title={`Invoice #${sale.invoice_number}`}
        subtitle={`Created on ${formatDate(sale.invoice_date)} · Status: ${sale.status} · Payment: ${sale.payment_status}`}
        actions={
          <div style={{ display: 'flex', gap: 10 }}>
            <Link to="/pos/sales" className="btn btn-secondary">
              ← Back to Sales
            </Link>
            <Link to={`/pos/returns?sale_id=${sale.id}`} className="btn btn-secondary">
              Process Return
            </Link>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowPrintModal(true)}
            >
              Print Tax Invoice
            </button>
          </div>
        }
      />

      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 20 }}>
        {/* Left Column: Lines, Payments, Old Gold, Returns */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Line Items Table */}
          <Card
            title={`Purchased Items (${lines.length})`}
            note="Immutable price snapshot captured at the moment of sale."
            bodyClass="tight"
          >
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th>Purity</th>
                    <th className="num">Net Wt</th>
                    <th className="num">Rate / g</th>
                    <th className="num">Making</th>
                    <th className="num">Stones</th>
                    <th className="num">GST</th>
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={l.sale_item_id || i}>
                      <td>{i + 1}</td>
                      <td>
                        <div className="strong">{l.product_name}</div>
                        <div className="cell-sub">
                          {l.design_code && <span>Design: {l.design_code} · </span>}
                          {l.huid_code && <span>HUID: {l.huid_code} · </span>}
                          <span>HSN: {l.hsn_code}</span>
                        </div>
                      </td>
                      <td>
                        <span className="badge">{l.purity}</span>
                      </td>
                      <td className="num">{grams(l.net_weight)}</td>
                      <td className="num">{money(l.gold_rate_used)}</td>
                      <td className="num">{money(l.making_charge)}</td>
                      <td className="num">{l.stone_value > 0 ? money(l.stone_value) : '—'}</td>
                      <td className="num">{money(l.gst_amount)}</td>
                      <td className="num strong">{money(l.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Card>

          {/* Split Payments Ledger */}
          <Card
            title="Split Payment Receipts"
            note={`${payments.length} payment transaction(s) recorded for this sale`}
            bodyClass="tight"
          >
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>Payment Method</th>
                    <th className="num">Amount</th>
                    <th>Date</th>
                    <th>Reference / Auth</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="strong">{p.payment_method}</td>
                      <td className="num strong">{money(p.amount)}</td>
                      <td>{formatDate(p.payment_date)}</td>
                      <td>{p.reference_number || (p.card_last4 ? `Card ending ${p.card_last4}` : '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Card>

          {/* Old Gold Exchange Details if any */}
          {old_gold.length > 0 && (
            <Card
              title="Old Gold Scrap Exchange Credit"
              note={`${old_gold.length} piece(s) surrendered by customer`}
              bodyClass="tight"
            >
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>Receipt #</th>
                      <th>Description</th>
                      <th>Purity</th>
                      <th className="num">Gross Wt</th>
                      <th className="num">Melting %</th>
                      <th className="num">Pure Wt</th>
                      <th className="num">Credit Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {old_gold.map((og) => (
                      <tr key={og.id}>
                        <td className="mono">{og.receipt_number}</td>
                        <td>{og.description}</td>
                        <td>{og.purity}</td>
                        <td className="num">{grams(og.gross_weight)}</td>
                        <td className="num">{og.melting_loss_percent}%</td>
                        <td className="num">{grams(og.pure_weight)}</td>
                        <td className="num strong" style={{ color: 'var(--success)' }}>
                          − {money(og.credit_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          )}

          {/* Return History if any */}
          {returns.length > 0 && (
            <Card
              title="Return / Credit Note History"
              note="Reversals and refunds issued against this invoice"
              bodyClass="tight"
            >
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>Credit Note #</th>
                      <th>Date</th>
                      <th>Reason</th>
                      <th>Method</th>
                      <th className="num">Refund Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {returns.map((r) => (
                      <tr key={r.id}>
                        <td className="mono strong">{r.return_number}</td>
                        <td>{formatDate(r.return_date)}</td>
                        <td>{r.reason}</td>
                        <td>
                          <span className="badge badge-subtle">{r.refund_method}</span>
                        </td>
                        <td className="num strong" style={{ color: 'var(--danger)' }}>
                          − {money(r.total_refund_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          )}
        </div>

        {/* Right Column: Customer Info, Shop Info, Totals Card */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Customer Card */}
          <Card title="Customer Information">
            <div style={{ fontSize: 13.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontWeight: 600, fontSize: 15 }}>{customer.name || 'Walk-in Customer'}</div>
              {customer.phone && <div className="muted">Phone: {customer.phone}</div>}
              {customer.address && <div>Address: {customer.address}</div>}
              {customer.gstin && <div>GSTIN: {customer.gstin}</div>}
              {customer.pan_number && <div>PAN: {customer.pan_number}</div>}
            </div>
          </Card>

          {/* Store & Branch Info */}
          <Card title="Branch & Cashier">
            <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontWeight: 600 }}>{shop.name}</div>
              <div className="muted">{shop.branch_name}</div>
              <div>{shop.address}</div>
              {shop.gstin && <div>GSTIN: {shop.gstin}</div>}
              {sale.salesman && <div style={{ marginTop: 6 }}>Billed by: <strong>{sale.salesman.name}</strong></div>}
            </div>
          </Card>

          {/* Totals Summary */}
          <Card title="Payment & Accounting Summary">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5 }}>
              <div className="split">
                <span className="muted">Items Subtotal</span>
                <span>{money(totals.subtotal)}</span>
              </div>

              <div className="split">
                <span className="muted">GST Amount</span>
                <span>{money(totals.gst_total)}</span>
              </div>

              {totals.discount > 0 && (
                <div className="split">
                  <span className="muted">Discount Applied</span>
                  <span>− {money(totals.discount)}</span>
                </div>
              )}

              {totals.old_gold > 0 && (
                <div className="split" style={{ color: 'var(--success)' }}>
                  <span>Old Gold Credit</span>
                  <span>− {money(totals.old_gold)}</span>
                </div>
              )}

              {totals.round_off !== 0 && (
                <div className="split">
                  <span className="muted">Round Off</span>
                  <span>{totals.round_off > 0 ? `+${totals.round_off}` : totals.round_off}</span>
                </div>
              )}

              <div
                className="split"
                style={{
                  borderTop: '1.5px solid var(--border-strong)',
                  paddingTop: 10,
                  fontSize: 16,
                  fontWeight: 700,
                }}
              >
                <span>Net Payable</span>
                <span>{money(totals.net_payable)}</span>
              </div>

              <div className="split" style={{ color: 'var(--success)', fontWeight: 600 }}>
                <span>Amount Paid</span>
                <span>{money(totals.paid_amount)}</span>
              </div>

              <div className="split">
                <span className="muted">Remaining Balance</span>
                <span
                  style={{
                    color: totals.balance_amount > 0 ? 'var(--danger)' : 'var(--text-muted)',
                    fontWeight: 600,
                  }}
                >
                  {money(totals.balance_amount)}
                </span>
              </div>
            </div>
          </Card>
        </div>
      </div>

      {/* Printable Modal */}
      <Modal
        open={showPrintModal}
        size="lg"
        title={`Tax Invoice #${sale.invoice_number}`}
        onClose={() => setShowPrintModal(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowPrintModal(false)}
            >
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.print()}
            >
              Print Bill
            </button>
          </>
        }
      >
        <InvoiceBill invoice={sale} />
      </Modal>
    </div>
  );
}
