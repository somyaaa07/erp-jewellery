// src/pages/pos/POSBilling.jsx
// Complete Production-Grade Jewellery POS Billing Workstation.
// Features barcode scanning, customer quick-add, old-gold exchange, split payments, and instant invoice printing.

import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';
import useBranchScope, { BranchPicker } from '../../hooks/useBranchScope';
import InvoiceBill from '../../components/InvoiceBill';
import {
  PageHeader,
  Card,
  Modal,
  TableWrap,
  money,
  grams,
  errorMessage,
} from '../../components/ui';

export default function POSBilling() {
  const { user } = useAuth();
  const branchScope = useBranchScope();
  const activeBranchId = branchScope.isAdmin
    ? branchScope.branchId
    : user?.branch_id
    ? String(user.branch_id)
    : '';
  const barcodeInputRef = useRef(null);

  // Core State
  const [barcodeInput, setBarcodeInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [cart, setCart] = useState([]); // [{ item, quantity, manual_weight_removed, source, priceQuote }]
  const [customers, setCustomers] = useState([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState(null);

  // Clear cart if active branch changes
  const prevBranchIdRef = useRef(activeBranchId);
  useEffect(() => {
    if (prevBranchIdRef.current && prevBranchIdRef.current !== activeBranchId && cart.length > 0) {
      setCart([]);
      setQuote(null);
      toast.info('Active branch changed. Cart was reset.');
    }
    prevBranchIdRef.current = activeBranchId;
  }, [activeBranchId, cart.length]);

  // Quick Customer Creation Modal
  const [showCustModal, setShowCustModal] = useState(false);
  const [newCust, setNewCust] = useState({
    name: '',
    phone: '',
    email: '',
    address: '',
    gstin: '',
    pan_number: '',
  });
  const [creatingCust, setCreatingCust] = useState(false);

  // Old Gold Exchange State
  const [showOldGold, setShowOldGold] = useState(false);
  const [oldGoldItems, setOldGoldItems] = useState([]); // [{ metal_type, purity, gross_weight, stone_weight, melting_loss_percent, rate_per_gram, credit_amount, description }]
  const [oldGoldForm, setOldGoldForm] = useState({
    metal_type: 'GOLD',
    purity: '22K',
    gross_weight: '',
    stone_weight: '0',
    melting_loss_percent: '2',
    rate_per_gram: '',
    description: '',
  });

  // Discounts & Notes
  const [discountAmount, setDiscountAmount] = useState('');
  const [notes, setNotes] = useState('');

  // Split Payments State
  const [payments, setPayments] = useState([
    { payment_method: 'CASH', amount: '', reference_number: '', card_last4: '', upi_vpa: '' },
  ]);

  // Pricing Quote from Backend
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);

  // Checkout & Invoice Modal
  const [checkingOut, setCheckingOut] = useState(false);
  const [invoice, setInvoice] = useState(null);

  // Initial Data Load
  useEffect(() => {
    loadCustomers();
    focusBarcode();
  }, []);

  const focusBarcode = () => {
    setTimeout(() => {
      if (barcodeInputRef.current) barcodeInputRef.current.focus();
    }, 100);
  };

  const loadCustomers = async () => {
    try {
      const res = await api.get('/customers');
      setCustomers(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Error loading customers:', err);
    }
  };

  // Sync selected customer object
  useEffect(() => {
    if (!selectedCustomerId) {
      setSelectedCustomer(null);
    } else {
      const found = customers.find((c) => String(c.id) === String(selectedCustomerId));
      setSelectedCustomer(found || null);
    }
  }, [selectedCustomerId, customers]);

  // Recalculate Quote whenever cart, old gold, or discount changes
  useEffect(() => {
    if ((cart.length === 0 && oldGoldItems.length === 0) || !activeBranchId) {
      setQuote(null);
      return;
    }

    const timer = setTimeout(async () => {
      setQuoting(true);
      try {
        const payload = {
          branch_id: Number(activeBranchId),
          items: cart.map((c) => ({
            item_id: c.item.id,
            source: c.source,
            quantity: c.quantity,
            manual_weight_removed: c.manual_weight_removed,
          })),
          old_gold_entries: oldGoldItems,
          discount_amount: Number(discountAmount) || 0,
        };

        const res = await api.post('/sales/pricing-preview', payload);
        setQuote(res.data);
      } catch (err) {
        console.error('Pricing preview error:', err);
        setQuote(null);
      } finally {
        setQuoting(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [cart, oldGoldItems, discountAmount, activeBranchId]);

  // Handle Barcode Scanner / Manual Lookup
  const handleBarcodeSubmit = async (e) => {
    if (e) e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) return;

    if (!activeBranchId) {
      toast.warning('Please select an active branch before scanning items.');
      return;
    }

    // Check if already in cart by barcode, design code, HUID, or item ID
    const upperCode = code.toUpperCase();
    const existingIndex = cart.findIndex(
      (c) =>
        c.item.barcode_value?.toUpperCase() === upperCode ||
        c.item.product?.design_code?.toUpperCase() === upperCode ||
        c.item.huid_code?.toUpperCase() === upperCode ||
        String(c.item.id) === code
    );

    if (existingIndex >= 0) {
      const existing = cart[existingIndex];
      if (existing.item.mode === 'PIECE') {
        toast.info(`Unique piece #${existing.item.id} is already in the cart.`);
        setBarcodeInput('');
        return;
      } else {
        // Bulk item - increment piece quantity
        const next = [...cart];
        next[existingIndex].quantity += 1;
        setCart(next);
        setBarcodeInput('');
        toast.success(`Incremented quantity for ${existing.item.product?.name}`);
        return;
      }
    }

    setLookingUp(true);
    try {
      const params = { branch_id: activeBranchId };
      const res = await api.get(`/sales/item/barcode/${encodeURIComponent(code)}`, { params });
      const itemData = res.data;

      if (itemData.status !== 'IN_STOCK') {
        toast.error(`Item is not available for sale (status: ${itemData.status}).`);
        return;
      }

      if (itemData.pricing_error) {
        toast.error(`Pricing error for item: ${itemData.pricing_error}`);
        return;
      }

      if (!itemData.pricing || Number(itemData.pricing.final_price) <= 0) {
        toast.error(`Authoritative pricing is missing or zero for ${itemData.product?.name || 'this item'}. Cannot add to bill.`);
        return;
      }

      // Check if item was already in cart by resolved item.id
      const existingByIdx = cart.findIndex((c) => c.item.id === itemData.id);
      if (existingByIdx >= 0) {
        const existing = cart[existingByIdx];
        if (existing.item.mode === 'PIECE') {
          toast.info(`Unique piece #${existing.item.id} is already in the cart.`);
          setBarcodeInput('');
          return;
        } else {
          // Bulk item - increment piece quantity
          const next = [...cart];
          next[existingByIdx].quantity += 1;
          setCart(next);
          setBarcodeInput('');
          toast.success(`Incremented quantity for ${existing.item.product?.name}`);
          return;
        }
      }

      const defaultSource = itemData.default_source || 'TRAY';
      setCart((prev) => [
        ...prev,
        {
          item: itemData,
          quantity: 1,
          manual_weight_removed: null,
          source: defaultSource,
          linePrice: itemData.pricing?.final_price || 0,
        },
      ]);

      setBarcodeInput('');
      toast.success(`Added ${itemData.product?.name} to bill.`);
    } catch (err) {
      toast.error(errorMessage(err, `No item found for barcode "${code}".`));
    } finally {
      setLookingUp(false);
      focusBarcode();
    }
  };

  // Modify cart line
  const updateCartLine = (index, updates) => {
    setCart((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], ...updates };
      return next;
    });
  };

  const removeCartLine = (index) => {
    setCart((prev) => prev.filter((_, i) => i !== index));
    focusBarcode();
  };

  // Old Gold Addition
  const handleAddOldGold = (e) => {
    e.preventDefault();
    const gross = Number(oldGoldForm.gross_weight);
    const stones = Number(oldGoldForm.stone_weight || 0);
    if (!gross || gross <= 0) {
      toast.warning('Enter a valid gross weight.');
      return;
    }
    if (stones >= gross) {
      toast.warning('Stone weight cannot exceed gross weight.');
      return;
    }

    setOldGoldItems((prev) => [...prev, { ...oldGoldForm }]);
    setOldGoldForm({
      metal_type: 'GOLD',
      purity: '22K',
      gross_weight: '',
      stone_weight: '0',
      melting_loss_percent: '2',
      rate_per_gram: '',
      description: '',
    });
    setShowOldGold(false);
    toast.success('Old gold item recorded for exchange deduction.');
  };

  const removeOldGold = (index) => {
    setOldGoldItems((prev) => prev.filter((_, i) => i !== index));
  };

  // Split Payments Management
  const addPaymentRow = () => {
    setPayments((prev) => [
      ...prev,
      { payment_method: 'CASH', amount: '', reference_number: '', card_last4: '', upi_vpa: '' },
    ]);
  };

  const updatePaymentRow = (index, field, value) => {
    setPayments((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const removePaymentRow = (index) => {
    if (payments.length === 1) {
      setPayments([{ payment_method: 'CASH', amount: '', reference_number: '', card_last4: '', upi_vpa: '' }]);
      return;
    }
    setPayments((prev) => prev.filter((_, i) => i !== index));
  };

  const fillRemainingBalance = (index) => {
    if (!quote) return;
    const totalPaidBeforeThis = payments.reduce(
      (sum, p, i) => (i === index ? sum : sum + (Number(p.amount) || 0)),
      0
    );
    const remaining = Math.max(0, quote.net_payable_amount - totalPaidBeforeThis);
    updatePaymentRow(index, 'amount', remaining);
  };

  // Quick Customer Creation
  const handleCreateCustomer = async (e) => {
    e.preventDefault();
    if (!newCust.name.trim() || !newCust.phone.trim()) {
      toast.warning('Name and phone are required.');
      return;
    }
    setCreatingCust(true);
    try {
      const res = await api.post('/customers', newCust);
      toast.success(`Customer ${res.data.name} added.`);
      setCustomers((prev) => [res.data, ...prev]);
      setSelectedCustomerId(String(res.data.id));
      setShowCustModal(false);
      setNewCust({ name: '', phone: '', email: '', address: '', gstin: '', pan_number: '' });
    } catch (err) {
      toast.error(errorMessage(err, 'Failed to create customer.'));
    } finally {
      setCreatingCust(false);
    }
  };

  // Complete Checkout
  const handleCheckout = async () => {
    if (!activeBranchId) {
      toast.warning('Please select an active branch before checking out.');
      return;
    }

    if (cart.length === 0) {
      toast.warning('Add at least one item to bill before checking out.');
      return;
    }

    if (!quote || !quote.lines || quote.lines.length === 0) {
      toast.error('Authoritative pricing quote is missing. Please wait for pricing calculation.');
      return;
    }

    const hasInvalidLine = quote.lines.some((l) => Number(l.line_total) <= 0);
    if (hasInvalidLine) {
      toast.error('One or more items in the cart have zero or invalid price. Checkout blocked.');
      return;
    }

    const netPayable = quote ? quote.net_payable_amount : 0;
    if (netPayable <= 0 && oldGoldItems.length === 0) {
      toast.error('Sale net payable amount cannot be zero.');
      return;
    }

    const totalPaid = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    // If walk-in customer, payments must cover entire payable amount
    if (!selectedCustomerId && totalPaid < netPayable) {
      toast.error(
        `Walk-in customers must pay full balance (₹${netPayable}). Select or create a customer to record credit.`
      );
      return;
    }

    // Statutory PAN check if total exceeds threshold
    const panThreshold = quote?.tax_config?.pan_mandatory_threshold || 200000;
    if (netPayable >= panThreshold && selectedCustomer && !selectedCustomer.pan_number) {
      toast.warn(
        `Transactions exceeding ₹${panThreshold.toLocaleString('en-IN')} legally require customer PAN.`
      );
    }

    setCheckingOut(true);
    try {
      const payload = {
        branch_id: Number(activeBranchId),
        customer_id: selectedCustomerId ? Number(selectedCustomerId) : null,
        items: cart.map((c) => ({
          item_id: c.item.id,
          source: c.source,
          quantity: c.quantity,
          manual_weight_removed: c.manual_weight_removed,
        })),
        old_gold: oldGoldItems,
        payments: payments.filter((p) => Number(p.amount) > 0),
        discount_amount: Number(discountAmount) || 0,
        notes,
      };

      const res = await api.post('/sales/checkout', payload);
      setInvoice(res.data);
      toast.success(`Invoice ${res.data.invoice_number} created successfully!`);

      // Reset cart and billing inputs
      setCart([]);
      setOldGoldItems([]);
      setDiscountAmount('');
      setNotes('');
      setPayments([{ payment_method: 'CASH', amount: '', reference_number: '', card_last4: '', upi_vpa: '' }]);
      setSelectedCustomerId('');
    } catch (err) {
      toast.error(errorMessage(err, 'Checkout failed. Please inspect errors.'));
    } finally {
      setCheckingOut(false);
    }
  };

  const totalPaymentsEntered = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const netPayable = quote?.net_payable_amount || 0;
  const balanceDifference = netPayable - totalPaymentsEntered;

  return (
    <div>
      <PageHeader
        title="POS Billing"
        subtitle="Counter Sales Workstation — Barcode scanning, live gold-rate pricing, old-gold exchange & split tenders."
        actions={
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <BranchPicker scope={branchScope} />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowOldGold(true)}
            >
              + Old Gold Exchange
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCustModal(true)}
            >
              + Quick Add Customer
            </button>
          </div>
        }
      />

      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 20, alignItems: 'start' }}>
        {/* Left Column: Barcode Scan, Cart Table, Old Gold Items */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Barcode Search Bar */}
          <Card bodyClass="tight">
            <form
              onSubmit={handleBarcodeSubmit}
              style={{ display: 'flex', gap: 12, padding: '12px 16px', alignItems: 'center' }}
            >
              <div style={{ flex: 1, position: 'relative' }}>
                <input
                  ref={barcodeInputRef}
                  type="text"
                  placeholder="Scan barcode or enter item code / HUID (Press Enter)"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    fontSize: 15,
                    border: '1.5px solid var(--border-strong)',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--pearl)',
                  }}
                  disabled={lookingUp}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={lookingUp || !barcodeInput.trim()}
                style={{ padding: '10px 20px', whiteSpace: 'nowrap' }}
              >
                {lookingUp ? 'Scanning…' : 'Add Item'}
              </button>
            </form>
          </Card>

          {/* Cart Table */}
          <Card
            title={`Cart (${cart.length} item${cart.length === 1 ? '' : 's'})`}
            note="Live authoritative pricing from today's locked metal rates."
            bodyClass="tight"
          >
            {cart.length === 0 ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <p style={{ fontSize: 16, fontWeight: 500, margin: '0 0 6px' }}>Cart is empty</p>
                <p style={{ fontSize: 13, margin: 0 }}>
                  Scan a jewellery barcode above or enter product codes to begin billing.
                </p>
              </div>
            ) : (
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 30 }}>#</th>
                      <th>Product</th>
                      <th>Purity</th>
                      <th>Source</th>
                      <th className="num">Net Wt</th>
                      <th style={{ width: 110 }}>Qty / Grams</th>
                      <th className="num">Line Total</th>
                      <th style={{ width: 40 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {cart.map((line, idx) => {
                      const quoteLine = quote?.lines?.[idx];
                      const b = quoteLine?.breakdown;
                      return (
                        <tr key={line.item.id}>
                          <td>{idx + 1}</td>
                          <td>
                            <div className="strong" style={{ fontSize: 14 }}>
                              {line.item.product?.name}
                            </div>
                            <div className="cell-sub" style={{ display: 'flex', gap: 8 }}>
                              <span>Code: {line.item.product?.design_code || line.item.barcode_value || line.item.id}</span>
                              {line.item.huid_code && <span>HUID: {line.item.huid_code}</span>}
                            </div>
                          </td>
                          <td>
                            <span className="badge">{line.item.metal?.purity || '—'}</span>
                          </td>
                          <td>
                            <select
                              value={line.source}
                              onChange={(e) => updateCartLine(idx, { source: e.target.value })}
                              style={{ padding: '4px 8px', fontSize: 12, borderRadius: 4 }}
                            >
                              <option value="TRAY">Tray (Retail)</option>
                              <option value="WHOLESALE">Box (Wholesale)</option>
                            </select>
                          </td>
                          <td className="num">{grams(b?.net_weight || line.item.metal?.net_weight)}</td>
                          <td>
                            {line.item.mode === 'BULK' ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input
                                  type="number"
                                  min="1"
                                  style={{ width: 60, padding: 4, textAlign: 'center' }}
                                  value={line.quantity}
                                  onChange={(e) =>
                                    updateCartLine(idx, {
                                      quantity: Math.max(1, parseInt(e.target.value, 10) || 1),
                                    })
                                  }
                                />
                                <span className="subtle" style={{ fontSize: 11 }}>pcs</span>
                              </div>
                            ) : (
                              <span className="badge badge-subtle">1 Piece</span>
                            )}
                          </td>
                          <td className="num strong" style={{ fontSize: 14 }}>
                            {quoting ? (
                              <span className="subtle">…</span>
                            ) : (
                              money(quoteLine?.line_total || line.linePrice)
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => removeCartLine(idx)}
                              className="btn btn-secondary btn-sm"
                              style={{ color: 'var(--danger)', padding: '2px 8px' }}
                              title="Remove item"
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Card>

          {/* Old Gold Receipts Added */}
          {oldGoldItems.length > 0 && (
            <Card
              title={`Old Gold Exchange (${oldGoldItems.length} piece${oldGoldItems.length === 1 ? '' : 's'})`}
              note="Calculated scrap value will be credited against this bill."
              bodyClass="tight"
            >
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Description</th>
                      <th>Purity</th>
                      <th className="num">Gross Wt</th>
                      <th className="num">Melting %</th>
                      <th className="num">Pure Wt</th>
                      <th className="num">Rate / g</th>
                      <th className="num">Credit Amount</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {oldGoldItems.map((og, idx) => {
                      const ev = quote?.old_gold?.[idx];
                      return (
                        <tr key={idx}>
                          <td>{idx + 1}</td>
                          <td>{og.description || `${og.purity} ${og.metal_type} Scrap`}</td>
                          <td>{og.purity}</td>
                          <td className="num">{grams(og.gross_weight)}</td>
                          <td className="num">{og.melting_loss_percent}%</td>
                          <td className="num">{ev ? grams(ev.pure_weight) : '—'}</td>
                          <td className="num">{ev ? money(ev.rate_per_gram) : '—'}</td>
                          <td className="num strong" style={{ color: 'var(--success)' }}>
                            − {ev ? money(ev.final_credit_amount) : '…'}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => removeOldGold(idx)}
                              className="btn btn-secondary btn-sm"
                              style={{ color: 'var(--danger)', padding: '2px 8px' }}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          )}
        </div>

        {/* Right Column: Customer Selector, Totals, Split Payments, Checkout */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Customer Selection */}
          <Card title="Customer Details">
            <div className="form-group" style={{ marginBottom: 8 }}>
              <label htmlFor="customer-select">Select Customer</label>
              <select
                id="customer-select"
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
              >
                <option value="">Walk-in Customer (No credit)</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} — {c.phone}
                  </option>
                ))}
              </select>
            </div>

            {selectedCustomer && (
              <div
                style={{
                  background: 'var(--surface-2)',
                  padding: 10,
                  borderRadius: 'var(--radius-sm)',
                  fontSize: 13,
                  marginTop: 6,
                }}
              >
                <div style={{ fontWeight: 600 }}>{selectedCustomer.name}</div>
                <div className="muted">{selectedCustomer.phone}</div>
                {selectedCustomer.gstin && <div>GSTIN: {selectedCustomer.gstin}</div>}
                {selectedCustomer.pan_number && <div>PAN: {selectedCustomer.pan_number}</div>}
                <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between' }}>
                  <span>Current Balance:</span>
                  <span
                    className="strong"
                    style={{
                      color: Number(selectedCustomer.current_balance) > 0 ? 'var(--danger)' : 'var(--success)',
                    }}
                  >
                    {money(selectedCustomer.current_balance)}
                  </span>
                </div>
              </div>
            )}
          </Card>

          {/* Pricing Summary */}
          <Card title="Invoice Summary">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5 }}>
              <div className="split">
                <span className="muted">Items Subtotal</span>
                <span>{money(quote?.subtotal || 0)}</span>
              </div>

              <div className="split">
                <span className="muted">GST Tax</span>
                <span>{money(quote?.gst_total || 0)}</span>
              </div>

              <div className="split" style={{ alignItems: 'center' }}>
                <span className="muted">Discount (₹)</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  placeholder="0"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  style={{ width: 90, textAlign: 'right', padding: 4 }}
                />
              </div>

              {quote?.old_gold_amount > 0 && (
                <div className="split" style={{ color: 'var(--success)' }}>
                  <span>Old Gold Credit</span>
                  <span>− {money(quote.old_gold_amount)}</span>
                </div>
              )}

              {quote?.round_off_amount !== 0 && quote?.round_off_amount !== undefined && (
                <div className="split">
                  <span className="muted">Round Off</span>
                  <span>{quote.round_off_amount > 0 ? `+${quote.round_off_amount}` : quote.round_off_amount}</span>
                </div>
              )}

              <div
                className="split"
                style={{
                  borderTop: '1.5px solid var(--border-strong)',
                  paddingTop: 10,
                  fontSize: 18,
                  fontWeight: 700,
                  color: 'var(--gold-ink)',
                }}
              >
                <span>Net Payable</span>
                <span>{money(quote?.net_payable_amount || 0)}</span>
              </div>
            </div>
          </Card>

          {/* Split Payments */}
          <Card
            title="Payment Split"
            note={`Payable: ${money(netPayable)}`}
            actions={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={addPaymentRow}
              >
                + Split
              </button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {payments.map((p, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: 8,
                    background: 'var(--surface-2)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <select
                      value={p.payment_method}
                      onChange={(e) => updatePaymentRow(idx, 'payment_method', e.target.value)}
                      style={{ flex: 1, padding: 6, fontSize: 13 }}
                    >
                      <option value="CASH">Cash</option>
                      <option value="UPI">UPI / QR</option>
                      <option value="CARD">Card</option>
                      <option value="ADVANCE">Advance Balance</option>
                      <option value="CREDIT">Customer Credit</option>
                      <option value="BANK_TRANSFER">Bank Transfer</option>
                      <option value="CHEQUE">Cheque</option>
                    </select>

                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="Amount ₹"
                      value={p.amount}
                      onChange={(e) => updatePaymentRow(idx, 'amount', e.target.value)}
                      style={{ flex: 1, padding: 6, fontSize: 13, textAlign: 'right' }}
                    />

                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => fillRemainingBalance(idx)}
                      title="Auto fill balance"
                    >
                      Auto
                    </button>

                    {payments.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => removePaymentRow(idx)}
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  {(p.payment_method === 'CARD' || p.payment_method === 'UPI') && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="text"
                        placeholder={p.payment_method === 'CARD' ? 'Last 4 digits / Auth Code' : 'UPI Ref / UTR No.'}
                        value={p.reference_number || ''}
                        onChange={(e) => updatePaymentRow(idx, 'reference_number', e.target.value)}
                        style={{ flex: 1, padding: 4, fontSize: 12 }}
                      />
                    </div>
                  )}
                </div>
              ))}

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 13,
                  marginTop: 6,
                  padding: '6px 8px',
                  background: balanceDifference === 0 ? 'var(--success-soft)' : 'var(--warning-soft)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <span>Total Paid: <strong>{money(totalPaymentsEntered)}</strong></span>
                <span>
                  {balanceDifference === 0 ? (
                    <span style={{ color: 'var(--success)', fontWeight: 600 }}>Settled</span>
                  ) : balanceDifference > 0 ? (
                    <span style={{ color: 'var(--warning)', fontWeight: 600 }}>
                      Remaining: {money(balanceDifference)}
                    </span>
                  ) : (
                    <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                      Excess: {money(Math.abs(balanceDifference))}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </Card>

          {/* Checkout Button */}
          <button
            type="button"
            className="btn btn-lg btn-block"
            onClick={handleCheckout}
            disabled={
              checkingOut ||
              cart.length === 0 ||
              !activeBranchId ||
              !quote ||
              quoting ||
              (quote.net_payable_amount <= 0 && oldGoldItems.length === 0) ||
              quote.lines?.some((l) => Number(l.line_total) <= 0)
            }
            style={{ padding: '14px 20px', fontSize: 16 }}
          >
            {!activeBranchId
              ? 'Select Branch to Checkout'
              : checkingOut
              ? 'Generating Invoice…'
              : `Confirm Checkout (${money(netPayable)})`}
          </button>
        </div>
      </div>

      {/* Old Gold Modal */}
      <Modal
        open={showOldGold}
        title="Add Old Gold Scrap for Exchange"
        onClose={() => setShowOldGold(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowOldGold(false)}
            >
              Cancel
            </button>
            <button type="submit" form="old-gold-form" className="btn">
              Add to Bill
            </button>
          </>
        }
      >
        <form id="old-gold-form" onSubmit={handleAddOldGold}>
          <div className="form-group">
            <label>Description</label>
            <input
              type="text"
              placeholder="e.g. 22K Old Necklace with stones"
              value={oldGoldForm.description}
              onChange={(e) => setOldGoldForm({ ...oldGoldForm, description: e.target.value })}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label>Precious Metal</label>
              <select
                value={oldGoldForm.metal_type}
                onChange={(e) => setOldGoldForm({ ...oldGoldForm, metal_type: e.target.value })}
              >
                <option value="GOLD">Gold</option>
                <option value="SILVER">Silver</option>
                <option value="PLATINUM">Platinum</option>
              </select>
            </div>

            <div className="form-group">
              <label>Estimated Purity</label>
              <input
                type="text"
                placeholder="22K"
                value={oldGoldForm.purity}
                onChange={(e) => setOldGoldForm({ ...oldGoldForm, purity: e.target.value })}
                required
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label>Gross Weight (Grams)</label>
              <input
                type="number"
                step="0.001"
                min="0.001"
                placeholder="10.500"
                value={oldGoldForm.gross_weight}
                onChange={(e) => setOldGoldForm({ ...oldGoldForm, gross_weight: e.target.value })}
                required
              />
            </div>

            <div className="form-group">
              <label>Stone / Dust Weight (Grams)</label>
              <input
                type="number"
                step="0.001"
                min="0"
                placeholder="0.000"
                value={oldGoldForm.stone_weight}
                onChange={(e) => setOldGoldForm({ ...oldGoldForm, stone_weight: e.target.value })}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label>Melting Loss (%)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="50"
                value={oldGoldForm.melting_loss_percent}
                onChange={(e) =>
                  setOldGoldForm({ ...oldGoldForm, melting_loss_percent: e.target.value })
                }
                required
              />
            </div>

            <div className="form-group">
              <label>Agreed Rate / g (Optional)</label>
              <input
                type="number"
                step="0.01"
                placeholder="Leave blank for today's rate"
                value={oldGoldForm.rate_per_gram}
                onChange={(e) => setOldGoldForm({ ...oldGoldForm, rate_per_gram: e.target.value })}
              />
            </div>
          </div>
        </form>
      </Modal>

      {/* Quick Add Customer Modal */}
      <Modal
        open={showCustModal}
        title="Quick Add Customer"
        onClose={() => setShowCustModal(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCustModal(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="quick-cust-form"
              className="btn"
              disabled={creatingCust}
            >
              {creatingCust ? 'Creating…' : 'Save Customer'}
            </button>
          </>
        }
      >
        <form id="quick-cust-form" onSubmit={handleCreateCustomer}>
          <div className="form-group">
            <label>Customer Full Name *</label>
            <input
              type="text"
              required
              placeholder="e.g. Ramesh Kumar"
              value={newCust.name}
              onChange={(e) => setNewCust({ ...newCust, name: e.target.value })}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label>Phone Number *</label>
              <input
                type="tel"
                required
                placeholder="10-digit mobile"
                value={newCust.phone}
                onChange={(e) => setNewCust({ ...newCust, phone: e.target.value })}
              />
            </div>

            <div className="form-group">
              <label>PAN Number (Mandatory &ge; ₹2L)</label>
              <input
                type="text"
                placeholder="ABCDE1234F"
                value={newCust.pan_number}
                onChange={(e) => setNewCust({ ...newCust, pan_number: e.target.value.toUpperCase() })}
              />
            </div>
          </div>

          <div className="form-group">
            <label>Email Address</label>
            <input
              type="email"
              placeholder="customer@email.com"
              value={newCust.email}
              onChange={(e) => setNewCust({ ...newCust, email: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label>Address / City</label>
            <input
              type="text"
              placeholder="City, State"
              value={newCust.address}
              onChange={(e) => setNewCust({ ...newCust, address: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label>GSTIN (Optional)</label>
            <input
              type="text"
              placeholder="22AAAAA0000A1Z5"
              value={newCust.gstin}
              onChange={(e) => setNewCust({ ...newCust, gstin: e.target.value.toUpperCase() })}
            />
          </div>
        </form>
      </Modal>

      {/* Final Printable Invoice Modal */}
      <Modal
        open={Boolean(invoice)}
        size="lg"
        title={`Tax Invoice #${invoice?.invoice_number || ''}`}
        onClose={() => setInvoice(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setInvoice(null)}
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
        <InvoiceBill invoice={invoice} />
      </Modal>
    </div>
  );
}
