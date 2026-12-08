// src/pages/pos/ReturnExchange.jsx
// Production Sales Return and Exchange Workstation.
// Enforces return quantity/weight limits, inventory dispositions, tax reversals, and store credit.

import React, { useEffect, useState } from 'react';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import {
  PageHeader,
  Card,
  DataState,
  TableWrap,
  Modal,
  money,
  grams,
  formatDate,
  errorMessage,
} from '../../components/ui';

export default function ReturnExchange() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const preselectedSaleId = searchParams.get('sale_id');

  // Search State
  const [searchInput, setSearchInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [selectedSaleId, setSelectedSaleId] = useState(preselectedSaleId || '');

  // Sale Returnable Items Data
  const [saleData, setSaleData] = useState(null);
  const [loadingSale, setLoadingSale] = useState(false);

  // Return Processing Form State
  const [returnType, setReturnType] = useState('RETURN_REFUND'); // RETURN_REFUND or EXCHANGE
  const [refundMethod, setRefundMethod] = useState('STORE_CREDIT');
  const [returnReason, setReturnReason] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedLines, setSelectedLines] = useState({}); // { [sale_item_id]: { selected: boolean, return_quantity, return_weight, disposition } }

  // Confirmation Modal
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [returnResult, setReturnResult] = useState(null);

  // Load sale data when selectedSaleId changes
  useEffect(() => {
    if (!selectedSaleId) {
      setSaleData(null);
      setSelectedLines({});
      return;
    }

    const loadReturnables = async () => {
      setLoadingSale(true);
      try {
        const res = await api.get(`/sales/${selectedSaleId}/returnable-items`);
        setSaleData(res.data);

        // Initialize selection states
        const initialLines = {};
        for (const item of res.data.items || []) {
          initialLines[item.sale_item_id] = {
            selected: false,
            return_quantity: item.returnable_quantity > 0 ? 1 : 0,
            return_weight: item.returnable_weight,
            disposition: 'RESTOCK', // RESTOCK, DAMAGED, SCRAP
          };
        }
        setSelectedLines(initialLines);
      } catch (err) {
        toast.error(errorMessage(err, 'Could not fetch returnable items for this sale.'));
        setSaleData(null);
      } finally {
        setLoadingSale(false);
      }
    };

    loadReturnables();
  }, [selectedSaleId]);

  // Handle Search for Invoice
  const handleSearchInvoice = async (e) => {
    e.preventDefault();
    if (!searchInput.trim()) return;

    setSearching(true);
    try {
      const res = await api.get('/sales', {
        params: { search: searchInput.trim(), limit: 1 },
      });
      const found = res.data.sales?.[0];
      if (found) {
        setSelectedSaleId(String(found.id));
      } else {
        toast.error(`No invoice found matching "${searchInput}".`);
      }
    } catch (err) {
      toast.error(errorMessage(err, 'Search failed.'));
    } finally {
      setSearching(false);
    }
  };

  // Toggle selection for a line item
  const toggleLine = (saleItemId) => {
    setSelectedLines((prev) => {
      const curr = prev[saleItemId] || {};
      return {
        ...prev,
        [saleItemId]: { ...curr, selected: !curr.selected },
      };
    });
  };

  const updateLine = (saleItemId, field, value) => {
    setSelectedLines((prev) => {
      const curr = prev[saleItemId] || {};
      return {
        ...prev,
        [saleItemId]: { ...curr, [field]: value },
      };
    });
  };

  // Calculate live refund total from selected lines
  const selectedItemsList = (saleData?.items || []).filter(
    (it) => selectedLines[it.sale_item_id]?.selected
  );

  let calculatedRefundTotal = 0;
  for (const it of selectedItemsList) {
    const lineConfig = selectedLines[it.sale_item_id];
    const returnWeight = Number(lineConfig?.return_weight || it.returnable_weight);
    const origWeight = Number(it.original_weight) || 1;
    const ratio = origWeight > 0 ? returnWeight / origWeight : 1;
    const lineRefund = Math.round(Number(it.original_price) * ratio * 100) / 100;
    calculatedRefundTotal += lineRefund;
  }
  calculatedRefundTotal = Math.round(calculatedRefundTotal * 100) / 100;

  // Submit Return Action
  const handleSubmitReturn = async () => {
    if (!returnReason.trim()) {
      toast.warning('Please state a valid return reason.');
      return;
    }
    if (selectedItemsList.length === 0) {
      toast.warning('Select at least one item to return.');
      return;
    }

    setProcessing(true);
    try {
      const returnPayload = {
        return_type: returnType,
        refund_method: refundMethod,
        reason: returnReason.trim(),
        notes: notes.trim(),
        return_items: selectedItemsList.map((it) => {
          const cfg = selectedLines[it.sale_item_id];
          return {
            sale_item_id: it.sale_item_id,
            return_quantity: Number(cfg.return_quantity || 1),
            return_weight: Number(cfg.return_weight || it.returnable_weight),
            disposition: cfg.disposition || 'RESTOCK',
            reason: returnReason.trim(),
          };
        }),
      };

      const res = await api.post(`/sales/${selectedSaleId}/return`, returnPayload);
      setReturnResult(res.data);
      setShowConfirmModal(false);
      toast.success(`Return Credit Note #${res.data.return_number} issued successfully!`);
    } catch (err) {
      toast.error(errorMessage(err, 'Return processing failed.'));
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Sales Return & Exchange"
        subtitle="Process customer returns, issue official credit notes, reverse taxes, and restore stock."
        actions={
          <div style={{ display: 'flex', gap: 10 }}>
            <Link to="/pos/sales" className="btn btn-secondary">
              ← Sales Ledger
            </Link>
            <Link to="/pos/billing" className="btn btn-primary">
              POS Billing
            </Link>
          </div>
        }
      />

      {/* Invoice Search Bar */}
      <Card bodyClass="tight" style={{ marginBottom: 20 }}>
        <form
          onSubmit={handleSearchInvoice}
          style={{
            display: 'flex',
            gap: 12,
            padding: '12px 16px',
            alignItems: 'center',
          }}
        >
          <div style={{ flex: 1 }}>
            <input
              type="search"
              placeholder="Enter original Invoice # or Customer Phone to load items"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 14px',
                fontSize: 14,
                border: '1.5px solid var(--border-strong)',
                borderRadius: 'var(--radius-sm)',
              }}
            />
          </div>
          <button
            type="submit"
            className="btn btn-secondary"
            disabled={searching || !searchInput.trim()}
          >
            {searching ? 'Finding…' : 'Find Invoice'}
          </button>
        </form>
      </Card>

      {/* Return Workflow Content */}
      {loadingSale ? (
        <Card>
          <DataState loading={true} />
        </Card>
      ) : !saleData ? (
        <Card bodyClass="tight">
          <div style={{ padding: '50px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <p style={{ fontSize: 16, fontWeight: 500, margin: '0 0 6px' }}>
              No invoice loaded
            </p>
            <p style={{ fontSize: 13, margin: 0 }}>
              Search for an invoice number above or select "Return" from any invoice in the Sales Ledger.
            </p>
          </div>
        </Card>
      ) : returnResult ? (
        /* Successful Return Confirmation Screen */
        <Card title="Return Credit Note Issued Successfully">
          <div style={{ padding: '24px 16px', textAlign: 'center' }}>
            <div style={{ fontSize: 44, color: 'var(--success)', marginBottom: 8 }}>✓</div>
            <h2 style={{ margin: '0 0 6px' }}>Credit Note #{returnResult.return_number}</h2>
            <p className="muted" style={{ fontSize: 14, margin: '0 0 16px' }}>
              Refund amount of <strong>{money(returnResult.total_refund_amount)}</strong> has been processed via{' '}
              <strong>{returnResult.refund_method}</strong>.
            </p>

            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginTop: 24 }}>
              <Link to={`/pos/sales/${selectedSaleId}`} className="btn btn-secondary">
                View Original Sale
              </Link>
              {returnType === 'EXCHANGE' ? (
                <Link to="/pos/billing" className="btn btn-primary">
                  Proceed to Exchange Sale (Billing) →
                </Link>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setReturnResult(null);
                    setSelectedSaleId('');
                    setSearchInput('');
                  }}
                >
                  Process Another Return
                </button>
              )}
            </div>
          </div>
        </Card>
      ) : (
        /* Return Configuration & Line Selection */
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 20 }}>
          {/* Left Column: Returnable Items Table */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <Card
              title={`Invoice #${saleData.invoice_number}`}
              note={`Billed on ${formatDate(saleData.sale_date)} · Customer: ${
                saleData.customer?.name || 'Walk-in'
              }`}
              bodyClass="tight"
            >
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>Select</th>
                      <th>Product</th>
                      <th className="num">Original Wt</th>
                      <th className="num">Prev Returned</th>
                      <th className="num">Returnable Wt</th>
                      <th style={{ width: 100 }}>Return Wt (g)</th>
                      <th>Disposition</th>
                    </tr>
                  </thead>
                  <tbody>
                    {saleData.items.map((it) => {
                      const cfg = selectedLines[it.sale_item_id] || {};
                      const isReturnable = it.can_return;

                      return (
                        <tr
                          key={it.sale_item_id}
                          style={{
                            background: cfg.selected ? 'rgba(212, 175, 55, 0.08)' : undefined,
                            opacity: isReturnable ? 1 : 0.5,
                          }}
                        >
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={Boolean(cfg.selected)}
                              disabled={!isReturnable}
                              onChange={() => toggleLine(it.sale_item_id)}
                            />
                          </td>
                          <td>
                            <div className="strong">{it.product_name}</div>
                            <div className="cell-sub">
                              {it.design_code && <span>Design: {it.design_code} · </span>}
                              <span>Purity: {it.purity}</span>
                            </div>
                          </td>
                          <td className="num">{grams(it.original_weight)}</td>
                          <td className="num">{grams(it.prev_returned_weight)}</td>
                          <td className="num strong">{grams(it.returnable_weight)}</td>
                          <td>
                            <input
                              type="number"
                              step="0.001"
                              min="0.001"
                              max={it.returnable_weight}
                              value={cfg.return_weight}
                              disabled={!cfg.selected}
                              onChange={(e) =>
                                updateLine(
                                  it.sale_item_id,
                                  'return_weight',
                                  Math.min(it.returnable_weight, Number(e.target.value))
                                )
                              }
                              style={{ width: 85, padding: 4, textAlign: 'right' }}
                            />
                          </td>
                          <td>
                            <select
                              value={cfg.disposition}
                              disabled={!cfg.selected}
                              onChange={(e) =>
                                updateLine(it.sale_item_id, 'disposition', e.target.value)
                              }
                              style={{ padding: 4, fontSize: 12 }}
                            >
                              <option value="RESTOCK">Restock (Shelf)</option>
                              <option value="DAMAGED">Damaged Piece</option>
                              <option value="SCRAP">Melt / Scrap</option>
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          </div>

          {/* Right Column: Return Type, Reason, Refund Method & Confirmation */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <Card title="Return Policy & Parameters">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="form-group">
                  <label>Operation Intent</label>
                  <select
                    value={returnType}
                    onChange={(e) => {
                      setReturnType(e.target.value);
                      if (e.target.value === 'EXCHANGE') setRefundMethod('STORE_CREDIT');
                    }}
                  >
                    <option value="RETURN_REFUND">Return for Refund</option>
                    <option value="EXCHANGE">Exchange for Replacement Jewellery</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Refund Settlement Method</label>
                  <select
                    value={refundMethod}
                    onChange={(e) => setRefundMethod(e.target.value)}
                  >
                    <option value="STORE_CREDIT">Store Credit Voucher (Recommended)</option>
                    <option value="CASH">Cash Refund</option>
                    <option value="UPI">UPI Refund</option>
                    <option value="BANK_TRANSFER">Bank Account Transfer</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Return Reason (Mandatory) *</label>
                  <textarea
                    rows={3}
                    placeholder="e.g. Size mismatch, customer preference change, or manufacturing defect."
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label>Internal Notes (Optional)</label>
                  <input
                    type="text"
                    placeholder="Supervisor approval notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>
              </div>
            </Card>

            {/* Refund Total Summary */}
            <Card title="Refund Calculation">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5 }}>
                <div className="split">
                  <span className="muted">Items Selected</span>
                  <span>{selectedItemsList.length} line(s)</span>
                </div>
                <div
                  className="split"
                  style={{
                    borderTop: '1.5px solid var(--border)',
                    paddingTop: 10,
                    fontSize: 18,
                    fontWeight: 700,
                    color: 'var(--danger)',
                  }}
                >
                  <span>Estimated Refund</span>
                  <span>{money(calculatedRefundTotal)}</span>
                </div>
              </div>

              <button
                type="button"
                className="btn btn-lg btn-block"
                onClick={() => setShowConfirmModal(true)}
                disabled={selectedItemsList.length === 0 || !returnReason.trim()}
                style={{ marginTop: 14 }}
              >
                Confirm Return & Issue Credit
              </button>
            </Card>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      <Modal
        open={showConfirmModal}
        title="Confirm Return & Stock Reversal"
        onClose={() => setShowConfirmModal(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowConfirmModal(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSubmitReturn}
              disabled={processing}
            >
              {processing ? 'Processing Return…' : 'Yes, Confirm Return'}
            </button>
          </>
        }
      >
        <p style={{ margin: '0 0 10px' }}>
          You are about to issue a return credit note for <strong>{money(calculatedRefundTotal)}</strong> against
          Invoice <strong>#{saleData?.invoice_number}</strong>.
        </p>
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          Inventory stock levels will be restored according to the selected dispositions, and the customer
          account will be credited.
        </p>
      </Modal>
    </div>
  );
}
