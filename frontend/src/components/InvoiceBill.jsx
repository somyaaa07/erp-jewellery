// src/components/InvoiceBill.jsx
// Complete Jewellery Tax Invoice Component.
// Formatted for on-screen modal viewing and standard A4 laser/thermal print.

import React from 'react';
import { money, grams, formatDate, titleCase } from './ui';

function amountInWords(num) {
  const n = Math.round(Number(num) || 0);
  if (n === 0) return 'Zero Rupees Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const twoDigits = (x) => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? ` ${ones[x % 10]}` : ''}`);
  const threeDigits = (x) => {
    const h = Math.floor(x / 100);
    const rest = x % 100;
    return `${h ? `${ones[h]} Hundred${rest ? ' ' : ''}` : ''}${rest ? twoDigits(rest) : ''}`;
  };

  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;

  const parts = [];
  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${threeDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${threeDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));

  return `${parts.join(' ')} Rupees Only`;
}

export default function InvoiceBill({ invoice }) {
  if (!invoice) return null;

  const {
    shop = {},
    customer = {},
    lines = [],
    payments = [],
    old_gold = [],
    totals = {},
    tax_snapshot = {},
  } = invoice;

  const finalTotal = Number(totals.net_payable ?? totals.grand_total ?? 0);
  const subtotal = Number(totals.subtotal || 0);
  const gstTotal = Number(totals.gst_total ?? totals.gst ?? 0);
  const discount = Number(totals.discount || 0);
  const oldGoldCredit = Number(totals.old_gold || 0);
  const roundOff = Number(totals.round_off || 0);
  const paidAmount = Number(totals.paid_amount || finalTotal);
  const balanceDue = Number(totals.balance_amount || 0);

  // Split CGST and SGST (each half of GST)
  const isCgstSgst = !tax_snapshot.tax_type || tax_snapshot.tax_type !== 'IGST';
  const halfGst = Math.round((gstTotal / 2) * 100) / 100;

  return (
    <div className="bill">
      <header className="bill-head">
        <div className="bill-shop">{shop.name || 'Jewellery Store'}</div>
        <div className="bill-shop-meta">
          {[shop.branch_name, shop.address].filter(Boolean).join(' · ')}
          {shop.gstin ? <><br />GSTIN: <strong>{shop.gstin}</strong></> : null}
          {shop.phone ? <> · Tel: {shop.phone}</> : null}
        </div>
        <div className="bill-title">Tax Invoice / Bill of Supply</div>
      </header>

      <div className="bill-meta">
        <div className="bill-meta-block">
          <div className="k">Billed to:</div>
          <div><strong>{customer.name || 'Walk-in Customer'}</strong></div>
          {customer.phone && <div>Mobile: {customer.phone}</div>}
          {customer.address && <div>Address: {customer.address}</div>}
          {customer.gstin && <div>GSTIN: {customer.gstin}</div>}
          {customer.pan_number && <div>PAN: {customer.pan_number}</div>}
        </div>
        <div className="bill-meta-block" style={{ textAlign: 'right' }}>
          <div className="k">Invoice Reference:</div>
          <div>Invoice No: <strong>{invoice.invoice_number}</strong></div>
          <div>Date: {formatDate(invoice.invoice_date || invoice.generated_at)}</div>
          <div>Type: {titleCase(invoice.sale_type || 'RETAIL')}</div>
          <div>Payment Status: <strong>{titleCase(invoice.payment_status || 'PAID')}</strong></div>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th style={{ width: 26 }}>#</th>
            <th>Item & Specifications</th>
            <th style={{ width: 50 }}>HSN</th>
            <th style={{ width: 50 }}>Purity</th>
            <th style={{ width: 68, textAlign: 'right' }}>Net wt.</th>
            <th style={{ width: 75, textAlign: 'right' }}>Rate / g</th>
            <th style={{ width: 75, textAlign: 'right' }}>Making</th>
            <th style={{ width: 68, textAlign: 'right' }}>GST</th>
            <th style={{ width: 90, textAlign: 'right' }}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.sale_item_id || i}>
              <td>{i + 1}</td>
              <td>
                <strong>{l.product_name}</strong>
                <div style={{ fontSize: 10.5, color: '#64748b' }}>
                  {[
                    l.design_code ? `Design: ${l.design_code}` : null,
                    l.huid_code ? `HUID: ${l.huid_code}` : null,
                    l.stone_value > 0 ? `Stones: ${money(l.stone_value)}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </td>
              <td>{l.hsn_code || '7113'}</td>
              <td>{l.purity}</td>
              <td style={{ textAlign: 'right' }}>{grams(l.net_weight)}</td>
              <td style={{ textAlign: 'right' }}>{money(l.gold_rate_used)}</td>
              <td style={{ textAlign: 'right' }}>
                {money(Number(l.making_charge || 0) + Number(l.wastage_amount || 0))}
              </td>
              <td style={{ textAlign: 'right' }}>{money(l.gst_amount)}</td>
              <td style={{ textAlign: 'right' }}>
                <strong>{money(l.line_total)}</strong>
              </td>
            </tr>
          ))}
          {lines.length === 0 && (
            <tr>
              <td colSpan={9} style={{ textAlign: 'center', color: '#64748b' }}>
                No items on this invoice
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {/* Old Gold Receipts Section if present */}
      {old_gold.length > 0 && (
        <div style={{ margin: '14px 0', border: '1px solid #e2e8f0', borderRadius: 4, padding: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4, color: '#166534' }}>
            Old Gold Scrap Exchange Deductions
          </div>
          <table style={{ margin: 0, fontSize: 11.5 }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                <th>Receipt #</th>
                <th>Item Description</th>
                <th>Purity</th>
                <th style={{ textAlign: 'right' }}>Gross Wt</th>
                <th style={{ textAlign: 'right' }}>Melting %</th>
                <th style={{ textAlign: 'right' }}>Pure Wt</th>
                <th style={{ textAlign: 'right' }}>Rate / g</th>
                <th style={{ textAlign: 'right' }}>Credit (₹)</th>
              </tr>
            </thead>
            <tbody>
              {old_gold.map((og, idx) => (
                <tr key={idx}>
                  <td>{og.receipt_number}</td>
                  <td>{og.description}</td>
                  <td>{og.purity}</td>
                  <td style={{ textAlign: 'right' }}>{grams(og.gross_weight)}</td>
                  <td style={{ textAlign: 'right' }}>{og.melting_loss_percent}%</td>
                  <td style={{ textAlign: 'right' }}>{grams(og.pure_weight || og.net_weight)}</td>
                  <td style={{ textAlign: 'right' }}>{money(og.rate_per_gram)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 600, color: '#166534' }}>
                    − {money(og.credit_amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Split Payments Section if present */}
      {payments.length > 0 && (
        <div style={{ margin: '10px 0', fontSize: 11.5, color: '#475569' }}>
          <strong>Payment Tender: </strong>
          {payments
            .map((p) => `${p.payment_method}: ${money(p.amount)}${p.reference_number ? ` (${p.reference_number})` : ''}`)
            .join(' · ')}
        </div>
      )}

      {/* Totals Table */}
      <div className="bill-totals">
        <div className="row">
          <span>Items Subtotal</span>
          <span>{money(subtotal, { decimals: 2 })}</span>
        </div>

        {isCgstSgst ? (
          <>
            <div className="row">
              <span>CGST (1.5%)</span>
              <span>{money(halfGst, { decimals: 2 })}</span>
            </div>
            <div className="row">
              <span>SGST (1.5%)</span>
              <span>{money(halfGst, { decimals: 2 })}</span>
            </div>
          </>
        ) : (
          <div className="row">
            <span>IGST (3%)</span>
            <span>{money(gstTotal, { decimals: 2 })}</span>
          </div>
        )}

        {discount > 0 && (
          <div className="row">
            <span>Special Discount</span>
            <span>− {money(discount, { decimals: 2 })}</span>
          </div>
        )}

        {oldGoldCredit > 0 && (
          <div className="row" style={{ color: '#166534' }}>
            <span>Old Gold Exchange Credit</span>
            <span>− {money(oldGoldCredit, { decimals: 2 })}</span>
          </div>
        )}

        {roundOff !== 0 && (
          <div className="row">
            <span>Round Off</span>
            <span>{roundOff > 0 ? `+${roundOff.toFixed(2)}` : roundOff.toFixed(2)}</span>
          </div>
        )}

        <div className="row grand">
          <span>Net Payable Total</span>
          <span>{money(finalTotal, { decimals: 2 })}</span>
        </div>

        {balanceDue > 0 && (
          <>
            <div className="row">
              <span>Amount Paid</span>
              <span>{money(paidAmount, { decimals: 2 })}</span>
            </div>
            <div className="row" style={{ color: '#b91c1c', fontWeight: 600 }}>
              <span>Balance Credit Due</span>
              <span>{money(balanceDue, { decimals: 2 })}</span>
            </div>
          </>
        )}
      </div>

      <div className="bill-note">
        <strong>Amount in Words: </strong> {amountInWords(finalTotal)}
      </div>

      <div className="bill-foot">
        <div>
          1. Gold purity hallmarked as per BIS standards.<br />
          2. Goods once sold are only exchangeable within 7 days against original invoice.<br />
          3. This is an authenticated computer-generated tax invoice.
        </div>
        <div className="bill-sign">
          Authorized Signatory<br />
          <span style={{ fontSize: 10, color: '#94a3b8' }}>For {shop.name || 'Store'}</span>
        </div>
      </div>
    </div>
  );
}
