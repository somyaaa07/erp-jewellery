// src/pages/pos/InvoicePrint.jsx
// Dedicated Full-Page Printable Tax Invoice formatted for standard A4 laser and thermal printers.

import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import InvoiceBill from '../../components/InvoiceBill';
import { DataState, errorMessage } from '../../components/ui';

export default function InvoicePrint() {
  const { id } = useParams();

  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadInvoice = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get(`/sales/${id}/invoice`);
      setInvoice(res.data);
    } catch (err) {
      setError(err);
      toast.error(errorMessage(err, 'Failed to load invoice for printing.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInvoice();
  }, [id]);

  if (loading || error || !invoice) {
    return (
      <div style={{ padding: 30 }}>
        <DataState loading={loading} error={error} onRetry={loadInvoice} />
      </div>
    );
  }

  return (
    <div>
      {/* On-screen control bar (Hidden during print) */}
      <div
        className="no-print"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '12px 20px',
          background: 'var(--pearl)',
          borderBottom: '1px solid var(--border)',
          marginBottom: 20,
          borderRadius: 'var(--radius)',
        }}
      >
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <Link to={`/pos/sales/${invoice.id}`} className="btn btn-secondary btn-sm">
            ← Sale Detail
          </Link>
          <Link to="/pos/sales" className="btn btn-secondary btn-sm">
            Sales Ledger
          </Link>
          <span className="muted" style={{ fontSize: 13 }}>
            Invoice #{invoice.invoice_number}
          </span>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => window.print()}
          style={{ padding: '8px 24px' }}
        >
          Print Invoice (Ctrl + P)
        </button>
      </div>

      {/* The Printable Bill Document */}
      <div
        style={{
          background: '#fff',
          maxWidth: 820,
          margin: '0 auto',
          boxShadow: '0 4px 20px rgba(0,0,0,0.06)',
          borderRadius: 8,
          overflow: 'hidden',
        }}
      >
        <InvoiceBill invoice={invoice} />
      </div>
    </div>
  );
}
