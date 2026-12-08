// src/pages/pos/SalesList.jsx
// Comprehensive Sales Ledger: Filterable, paginated, with metrics and quick bill printing.

import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import InvoiceBill from '../../components/InvoiceBill';
import {
  PageHeader,
  Card,
  Stat,
  DataState,
  TableWrap,
  Modal,
  money,
  formatDate,
  errorMessage,
} from '../../components/ui';

export default function SalesList() {
  const navigate = useNavigate();

  const [sales, setSales] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Filters
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [saleType, setSaleType] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');

  // Invoice Modal for reprint
  const [invoice, setInvoice] = useState(null);
  const [openingInvoice, setOpeningInvoice] = useState(null);

  const loadSales = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = {
        page,
        limit: 25,
      };
      if (search.trim()) params.search = search.trim();
      if (startDate) params.start_date = startDate;
      if (endDate) params.end_date = endDate;
      if (saleType) params.sale_type = saleType;
      if (paymentStatus) params.payment_status = paymentStatus;

      const res = await api.get('/sales', { params });
      const data = res.data;
      setSales(data.sales || []);
      setTotalCount(data.total || 0);
      setTotalPages(data.pages || 1);
    } catch (err) {
      setError(err);
      toast.error(errorMessage(err, 'Failed to load sales list.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSales();
  }, [page, saleType, paymentStatus, startDate, endDate]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    loadSales();
  };

  const handleOpenInvoice = async (saleId) => {
    setOpeningInvoice(saleId);
    try {
      const res = await api.get(`/sales/${saleId}/invoice`);
      setInvoice(res.data);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not fetch invoice data.'));
    } finally {
      setOpeningInvoice(null);
    }
  };

  // Metrics aggregation
  const totalBilledValue = sales.reduce((sum, s) => sum + (Number(s.total_amount) || 0), 0);
  const totalPaidValue = sales.reduce((sum, s) => sum + (Number(s.paid_amount) || 0), 0);
  const totalBalanceDue = sales.reduce((sum, s) => sum + (Number(s.balance_amount) || 0), 0);

  return (
    <div>
      <PageHeader
        title="Sales Invoices"
        subtitle="Chronological register of all customer invoices, payments, and credit transactions."
        actions={
          <div style={{ display: 'flex', gap: 10 }}>
            <Link to="/pos/returns" className="btn btn-secondary">
              Returns & Exchanges
            </Link>
            <Link to="/pos/billing" className="btn btn-primary">
              + New Sale Bill
            </Link>
          </div>
        }
      />

      {/* Metrics Row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 20 }}>
        <Stat label="Total Invoices" value={totalCount} note="Recorded in system" />
        <Stat label="Page Total Billed" value={money(totalBilledValue)} note="This page" />
        <Stat label="Amount Collected" value={money(totalPaidValue)} note="Cash, UPI & Card" />
        <Stat label="Outstanding Credit" value={money(totalBalanceDue)} note="Customer receivables" />
      </div>

      {/* Filter Bar */}
      <Card bodyClass="tight" style={{ marginBottom: 18 }}>
        <form
          onSubmit={handleSearchSubmit}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 12,
            padding: '12px 16px',
            alignItems: 'center',
          }}
        >
          <input
            type="search"
            placeholder="Search invoice #, customer name or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ flex: '2 1 220px', padding: '8px 12px', fontSize: 13 }}
          />

          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <label className="subtle" style={{ fontSize: 12 }}>From:</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              style={{ padding: '6px 10px', fontSize: 13 }}
            />
          </div>

          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <label className="subtle" style={{ fontSize: 12 }}>To:</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              style={{ padding: '6px 10px', fontSize: 13 }}
            />
          </div>

          <select
            value={saleType}
            onChange={(e) => {
              setSaleType(e.target.value);
              setPage(1);
            }}
            style={{ padding: '8px 10px', fontSize: 13 }}
          >
            <option value="">All Types</option>
            <option value="RETAIL">Retail</option>
            <option value="WHOLESALE">Wholesale</option>
          </select>

          <select
            value={paymentStatus}
            onChange={(e) => {
              setPaymentStatus(e.target.value);
              setPage(1);
            }}
            style={{ padding: '8px 10px', fontSize: 13 }}
          >
            <option value="">All Payments</option>
            <option value="PAID">Paid</option>
            <option value="PARTIAL">Partial</option>
            <option value="UNPAID">Unpaid (Credit)</option>
          </select>

          <button type="submit" className="btn btn-secondary btn-sm" style={{ padding: '8px 14px' }}>
            Filter
          </button>
        </form>
      </Card>

      {/* Main Sales Table */}
      <Card bodyClass="tight">
        <DataState
          loading={loading}
          error={error}
          onRetry={loadSales}
          empty={!loading && sales.length === 0}
          emptyProps={{
            title: 'No sales found',
            text: search ? 'Try clearing or modifying your filter criteria.' : 'No invoices generated yet.',
            action: (
              <Link to="/pos/billing" className="btn btn-primary">
                Create First Bill
              </Link>
            ),
          }}
        >
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Invoice No</th>
                  <th>Date</th>
                  <th>Customer</th>
                  <th>Branch</th>
                  <th>Type</th>
                  <th>Payment Status</th>
                  <th className="num">Grand Total</th>
                  <th className="num">Paid</th>
                  <th className="num">Balance</th>
                  <th style={{ textAlign: 'center' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <div className="cell-title mono" style={{ fontWeight: 600 }}>
                        {s.invoice_number || s.Invoice?.invoice_number || s.sale_number}
                      </div>
                      <div className="cell-sub">{s.sale_number}</div>
                    </td>
                    <td>{formatDate(s.sale_date)}</td>
                    <td>
                      {s.Customer ? (
                        <>
                          <div className="strong">{s.Customer.name}</div>
                          <div className="cell-sub">{s.Customer.phone}</div>
                        </>
                      ) : (
                        <span className="subtle">Walk-in Customer</span>
                      )}
                    </td>
                    <td>{s.Branch?.name || 'Main Branch'}</td>
                    <td>
                      <span className={`badge ${s.sale_type === 'WHOLESALE' ? 'badge-info' : 'badge-subtle'}`}>
                        {s.sale_type}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          s.payment_status === 'PAID'
                            ? 'badge-success'
                            : s.payment_status === 'PARTIAL'
                            ? 'badge-warning'
                            : 'badge-danger'
                        }`}
                      >
                        {s.payment_status}
                      </span>
                    </td>
                    <td className="num strong">{money(s.total_amount)}</td>
                    <td className="num">{money(s.paid_amount || s.total_amount)}</td>
                    <td className="num">
                      {Number(s.balance_amount) > 0 ? (
                        <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                          {money(s.balance_amount)}
                        </span>
                      ) : (
                        <span className="muted">₹0</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <Link
                          to={`/pos/sales/${s.id}`}
                          className="btn btn-secondary btn-sm"
                          title="View sale detail"
                        >
                          View
                        </Link>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleOpenInvoice(s.id)}
                          disabled={openingInvoice === s.id}
                          title="Print Tax Invoice"
                        >
                          {openingInvoice === s.id ? '…' : 'Print'}
                        </button>
                        <Link
                          to={`/pos/returns?sale_id=${s.id}`}
                          className="btn btn-secondary btn-sm"
                          title="Return or Exchange Items"
                        >
                          Return
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>

          {/* Pagination */}
          {totalPages > 1 && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '12px 16px',
                borderTop: '1px solid var(--border)',
                alignItems: 'center',
              }}
            >
              <div className="muted" style={{ fontSize: 13 }}>
                Showing page {page} of {totalPages} ({totalCount} total invoices)
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </DataState>
      </Card>

      {/* Invoice Modal for View / Print */}
      <Modal
        open={Boolean(invoice)}
        size="lg"
        title={`Invoice #${invoice?.invoice_number || ''}`}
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
