// src/pages/inventory/DailyRate.jsx
// Comprehensive Daily Metal Rates Management with Rate Locking and Audited Corrections.

import React, { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import {
  PageHeader,
  Card,
  Modal,
  DataState,
  TableWrap,
  money,
  formatDate,
  formatDateTime,
  errorMessage,
} from '../../components/ui';

export default function DailyRate() {
  const [rates, setRates] = useState([]);
  const [todayRates, setTodayRates] = useState([]);
  const [status, setStatus] = useState({ is_locked: false, any_locked: false, locked_combinations: {}, rates: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Add Rate Form
  const [form, setForm] = useState({
    metal_type: 'GOLD',
    purity: '22K',
    rate_per_gram: '',
    rate_date: new Date().toISOString().slice(0, 10),
  });
  const [submitting, setSubmitting] = useState(false);

  // Lock Confirmation Modal
  const [showLockModal, setShowLockModal] = useState(false);
  const [locking, setLocking] = useState(false);
  const [lockTarget, setLockTarget] = useState(null); // specific rate to lock, or null for selectable/all
  const [selectedLockTargetId, setSelectedLockTargetId] = useState('ALL');

  // Audited Correction Modal
  const [showCorrectionModal, setShowCorrectionModal] = useState(false);
  const [correctionForm, setCorrectionForm] = useState({
    metal_type: 'GOLD',
    purity: '22K',
    new_rate_per_gram: '',
    correction_reason: '',
    rate_date: new Date().toISOString().slice(0, 10),
  });
  const [correcting, setCorrecting] = useState(false);

  const loadData = async (dateOverride) => {
    setLoading(true);
    setError(null);
    const targetDate = dateOverride || form.rate_date || new Date().toISOString().slice(0, 10);
    try {
      const [allRes, todayRes, statusRes] = await Promise.all([
        api.get('/gold-rates'),
        api.get('/gold-rates/today', { params: { date: targetDate } }),
        api.get('/gold-rates/status', { params: { date: targetDate } }),
      ]);
      setRates(Array.isArray(allRes.data) ? allRes.data : []);
      setTodayRates(Array.isArray(todayRes.data) ? todayRes.data : []);
      setStatus(statusRes.data || { is_locked: false, any_locked: false, locked_combinations: {}, rates: [] });
    } catch (err) {
      setError(err);
      toast.error(errorMessage(err, 'Failed to load metal rates.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleMetalChange = (newMetal) => {
    let defaultPurity = '22K';
    if (newMetal === 'SILVER') defaultPurity = '92.5';
    else if (newMetal === 'PLATINUM') defaultPurity = '950';
    else if (newMetal === 'BANDHEL') defaultPurity = 'STANDARD';

    setForm((prev) => ({
      ...prev,
      metal_type: newMetal,
      purity: defaultPurity,
      rate_per_gram: '',
    }));
  };

  const handleAddRate = async (e) => {
    e.preventDefault();
    if (!form.rate_per_gram || Number(form.rate_per_gram) <= 0) {
      toast.warning('Enter a valid rate per gram.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/gold-rates', form);
      toast.success(`Rate for ${form.purity} ${form.metal_type} saved.`);
      setForm((prev) => ({ ...prev, rate_per_gram: '' }));
      loadData(form.rate_date);
    } catch (err) {
      toast.error(errorMessage(err, 'Failed to add rate.'));
    } finally {
      setSubmitting(false);
    }
  };

  const openLockModal = (target = null) => {
    setLockTarget(target);
    setSelectedLockTargetId(target ? String(target.id) : 'ALL');
    setShowLockModal(true);
  };

  const handleLockRates = async () => {
    setLocking(true);
    try {
      let payload = { rate_date: form.rate_date };

      if (lockTarget) {
        payload.rate_date = lockTarget.rate_date || form.rate_date;
        payload.id = lockTarget.id;
        payload.metal_type = lockTarget.metal_type;
        payload.purity = lockTarget.purity;
      } else if (selectedLockTargetId !== 'ALL') {
        const found = todayRates.find((r) => String(r.id) === String(selectedLockTargetId));
        if (found) {
          payload.rate_date = found.rate_date || form.rate_date;
          payload.id = found.id;
          payload.metal_type = found.metal_type;
          payload.purity = found.purity;
        }
      }

      const res = await api.post('/gold-rates/lock', payload);
      toast.success(res.data?.message || 'Metal rate(s) locked successfully.');
      setShowLockModal(false);
      setLockTarget(null);
      loadData(form.rate_date);
    } catch (err) {
      toast.error(errorMessage(err, 'Failed to lock rates.'));
    } finally {
      setLocking(false);
    }
  };

  const openCorrectionModal = (prefill = {}) => {
    setCorrectionForm({
      metal_type: prefill.metal_type || form.metal_type || 'GOLD',
      purity: prefill.purity || form.purity || '22K',
      new_rate_per_gram: '',
      correction_reason: '',
      rate_date: prefill.rate_date || form.rate_date || new Date().toISOString().slice(0, 10),
      previous_rate: prefill.previous_rate || '',
    });
    setShowCorrectionModal(true);
  };

  const handleCorrectRate = async (e) => {
    e.preventDefault();
    if (!correctionForm.correction_reason.trim()) {
      toast.warning('Please state an explicit reason for this rate correction.');
      return;
    }
    if (!correctionForm.new_rate_per_gram || Number(correctionForm.new_rate_per_gram) <= 0) {
      toast.warning('Enter a valid corrected rate per gram.');
      return;
    }
    setCorrecting(true);
    try {
      await api.post('/gold-rates/correct', correctionForm);
      toast.success(
        `Audited rate correction recorded for ${correctionForm.purity} ${correctionForm.metal_type}.`
      );
      setShowCorrectionModal(false);
      setCorrectionForm({
        metal_type: 'GOLD',
        purity: '22K',
        new_rate_per_gram: '',
        correction_reason: '',
        rate_date: form.rate_date,
      });
      loadData(form.rate_date);
    } catch (err) {
      toast.error(errorMessage(err, 'Rate correction failed.'));
    } finally {
      setCorrecting(false);
    }
  };

  // Determine if the currently selected (metal + purity) on form.rate_date is locked
  const normalizedSelectedPurity = String(form.purity || '').trim().toUpperCase();
  const selectedCombinationKey = `${form.metal_type}_${normalizedSelectedPurity}`;

  const matchingRateInDate = (status.rates || []).find(
    (r) =>
      r.rate_date === form.rate_date &&
      r.metal_type === form.metal_type &&
      String(r.purity || '').trim().toUpperCase() === normalizedSelectedPurity
  );

  const isCurrentRateLocked = status.locked_combinations && status.locked_combinations[selectedCombinationKey] !== undefined
    ? !!status.locked_combinations[selectedCombinationKey]
    : !!matchingRateInDate?.is_locked;

  const openRates = todayRates.filter((r) => !r.is_locked);
  const hasOpenRates = openRates.length > 0;

  return (
    <div>
      <PageHeader
        title="Daily Metal Rates"
        subtitle="Manage official gold, silver, and platinum trading rates. Billing requires an active rate for today."
        actions={
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openCorrectionModal()}
            >
              Audited Rate Correction
            </button>
            {hasOpenRates && (
              <button
                type="button"
                className="btn"
                onClick={() => openLockModal(null)}
              >
                Lock Today's Rates
              </button>
            )}
          </div>
        }
      />

      {/* Lock status banner */}
      <div style={{ marginBottom: 16 }}>
        {status.is_locked ? (
          <div className="alert alert-info">
            <div>
              <strong>All Rates Locked:</strong> Today's metal rates are locked against routine edits.
              Any necessary price adjustment requires an <em>Audited Rate Correction</em> with an explicit reason.
            </div>
          </div>
        ) : status.any_locked ? (
          <div className="alert alert-info">
            <div>
              <strong>Partial Rate Lock:</strong> One or more rates for today are locked.
              Open metal and purity rates can still be freely entered, updated, or locked individually.
            </div>
          </div>
        ) : (
          <div className="alert alert-warn">
            <div>
              <strong>Rates Open:</strong> Today's rates are currently open. Lock each rate once morning market prices are settled to prevent accidental changes during POS billing.
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 20 }}>
        {/* Rate Entry Card */}
        <Card
          title="Set Daily Rate"
          note={
            isCurrentRateLocked
              ? `${form.purity} ${form.metal_type} is locked. Use Audited Correction to adjust.`
              : `Enter opening rate for ${form.purity} ${form.metal_type}.`
          }
        >
          <form onSubmit={handleAddRate}>
            <div className="form-group">
              <label htmlFor="rate-date">Business Date</label>
              <input
                id="rate-date"
                type="date"
                value={form.rate_date}
                onChange={(e) => {
                  const newDate = e.target.value;
                  setForm((prev) => ({ ...prev, rate_date: newDate }));
                  loadData(newDate);
                }}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="rate-metal">Precious Metal</label>
              <select
                id="rate-metal"
                value={form.metal_type}
                onChange={(e) => handleMetalChange(e.target.value)}
              >
                <option value="GOLD">Gold</option>
                <option value="SILVER">Silver</option>
                <option value="PLATINUM">Platinum</option>
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="rate-purity">Purity (e.g. 24K, 22K, 18K, 92.5, 950)</label>
              <input
                id="rate-purity"
                type="text"
                placeholder="22K"
                value={form.purity}
                onChange={(e) => setForm({ ...form, purity: e.target.value })}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="rate-val">Rate per Gram (₹)</label>
              <input
                id="rate-val"
                type="number"
                step="0.01"
                min="1"
                placeholder={isCurrentRateLocked ? String(matchingRateInDate?.rate_per_gram || '') : '7500.00'}
                value={isCurrentRateLocked ? (matchingRateInDate?.rate_per_gram || '') : form.rate_per_gram}
                onChange={(e) => setForm({ ...form, rate_per_gram: e.target.value })}
                disabled={isCurrentRateLocked}
                required={!isCurrentRateLocked}
              />
              {isCurrentRateLocked && (
                <div style={{ marginTop: 6, fontSize: 13, color: 'var(--text-muted)' }}>
                  🔒 <strong>{form.purity} {form.metal_type}</strong> rate is locked for {formatDate(form.rate_date)}. Standard editing is blocked.
                </div>
              )}
            </div>

            {isCurrentRateLocked ? (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  onClick={() =>
                    openCorrectionModal({
                      metal_type: form.metal_type,
                      purity: form.purity,
                      rate_date: form.rate_date,
                      previous_rate: matchingRateInDate?.rate_per_gram,
                    })
                  }
                >
                  Submit Audited Correction
                </button>
                <div className="muted" style={{ fontSize: 12, textAlign: 'center', marginTop: 6 }}>
                  Supervisor correction required for locked rates
                </div>
              </div>
            ) : (
              <button
                type="submit"
                className="btn btn-block"
                disabled={submitting}
                style={{ marginTop: 12 }}
              >
                {submitting ? 'Saving Rate…' : `Save ${form.purity} ${form.metal_type} Rate`}
              </button>
            )}
          </form>
        </Card>

        {/* Live Today's Rates */}
        <Card
          title="Today's Active Rates"
          note={`${todayRates.length} active rate snapshot(s) applied to POS calculations`}
        >
          <DataState
            loading={loading}
            error={error}
            onRetry={() => loadData(form.rate_date)}
            empty={!loading && todayRates.length === 0}
            emptyProps={{
              title: 'No rates set for today',
              text: 'Add gold, silver, or platinum rates on the left to activate billing.',
            }}
          >
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>Metal</th>
                    <th>Purity</th>
                    <th className="num">Rate / Gram</th>
                    <th>Status</th>
                    <th>Effective Date</th>
                    <th>Updated By</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {todayRates.map((r) => (
                    <tr key={r.id}>
                      <td className="strong">{r.metal_type}</td>
                      <td>
                        <span className="badge">{r.purity}</span>
                      </td>
                      <td className="num strong" style={{ fontSize: 15 }}>
                        {money(r.rate_per_gram, { decimals: 2 })}
                      </td>
                      <td>
                        {r.is_locked ? (
                          <span className="badge badge-success">Locked</span>
                        ) : (
                          <span className="badge badge-warning">Open</span>
                        )}
                      </td>
                      <td>{formatDate(r.rate_date)}</td>
                      <td>{r.creator?.name || 'Admin'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {r.is_locked ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-secondary"
                              onClick={() =>
                                openCorrectionModal({
                                  metal_type: r.metal_type,
                                  purity: r.purity,
                                  rate_date: r.rate_date,
                                  previous_rate: r.rate_per_gram,
                                })
                              }
                            >
                              Correct
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => openLockModal(r)}
                            >
                              Lock
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </DataState>
        </Card>
      </div>

      {/* Historical Rates Audit Table */}
      <Card
        title="Historical Rates & Audit Trail"
        note="Immutable record of all set rates, daily locks, and audited supervisor corrections."
        style={{ marginTop: 24 }}
        bodyClass="tight"
      >
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Metal</th>
                <th>Purity</th>
                <th className="num">Rate / Gram</th>
                <th>Status</th>
                <th>Correction Reason / Notes</th>
                <th>Author</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {rates.slice(0, 100).map((r) => (
                <tr key={r.id}>
                  <td>{formatDate(r.rate_date)}</td>
                  <td className="strong">{r.metal_type}</td>
                  <td>{r.purity}</td>
                  <td className="num strong">{money(r.rate_per_gram, { decimals: 2 })}</td>
                  <td>
                    {r.is_locked ? (
                      <span className="badge badge-success">Locked</span>
                    ) : (
                      <span className="badge badge-subtle">Historical</span>
                    )}
                  </td>
                  <td>
                    {r.correction_reason ? (
                      <span style={{ color: 'var(--warning)', fontWeight: 500 }}>
                        Correction: {r.correction_reason}
                      </span>
                    ) : (
                      <span className="muted">Standard entry</span>
                    )}
                  </td>
                  <td>{r.creator?.name || 'Staff'}</td>
                  <td className="muted">{formatDateTime(r.createdAt || r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>

      {/* Lock Rates Modal */}
      <Modal
        open={showLockModal}
        title={
          lockTarget
            ? `Lock ${lockTarget.purity} ${lockTarget.metal_type} Rate?`
            : "Lock Daily Rates?"
        }
        onClose={() => {
          setShowLockModal(false);
          setLockTarget(null);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setShowLockModal(false);
                setLockTarget(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleLockRates}
              disabled={locking}
            >
              {locking ? 'Locking…' : 'Yes, Lock Rate'}
            </button>
          </>
        }
      >
        {lockTarget ? (
          <div>
            <p style={{ margin: '0 0 12px' }}>
              Locking <strong>{lockTarget.purity} {lockTarget.metal_type}</strong> at{' '}
              <strong>₹{lockTarget.rate_per_gram}/g</strong> freezes this specific rate across all counters for{' '}
              <strong>{formatDate(lockTarget.rate_date || form.rate_date)}</strong>.
            </p>
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>
              Other metals and purities remain editable until individually locked. If an emergency correction is needed after locking, an <em>Audited Rate Correction</em> can be submitted.
            </p>
          </div>
        ) : (
          <div>
            <p style={{ margin: '0 0 12px' }}>
              Select which rate(s) to lock for <strong>{formatDate(form.rate_date)}</strong>:
            </p>
            <div className="form-group" style={{ marginBottom: 12 }}>
              <label>Target Rate to Lock</label>
              <select
                value={selectedLockTargetId}
                onChange={(e) => setSelectedLockTargetId(e.target.value)}
              >
                <option value="ALL">All Open Rates ({openRates.length})</option>
                {openRates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.purity} {r.metal_type} (₹{r.rate_per_gram}/g)
                  </option>
                ))}
              </select>
            </div>
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>
              Once locked, sales staff cannot modify rates casually, preventing accidental price drift.
            </p>
          </div>
        )}
      </Modal>

      {/* Audited Rate Correction Modal */}
      <Modal
        open={showCorrectionModal}
        size="md"
        title="Audited Rate Correction"
        onClose={() => setShowCorrectionModal(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCorrectionModal(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              onClick={handleCorrectRate}
              disabled={correcting}
            >
              {correcting ? 'Submitting…' : 'Submit Audited Correction'}
            </button>
          </>
        }
      >
        <form onSubmit={handleCorrectRate}>
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
            This correction is tracked in the permanent audit ledger with your user identity and timestamp.
          </p>

          <div className="form-group">
            <label>Precious Metal</label>
            <select
              value={correctionForm.metal_type}
              onChange={(e) => {
                const newMetal = e.target.value;
                let defaultPurity = '22K';
                if (newMetal === 'SILVER') defaultPurity = '92.5';
                else if (newMetal === 'PLATINUM') defaultPurity = '950';
                setCorrectionForm({ ...correctionForm, metal_type: newMetal, purity: defaultPurity });
              }}
            >
              <option value="GOLD">Gold</option>
              <option value="SILVER">Silver</option>
              <option value="PLATINUM">Platinum</option>
            </select>
          </div>

          <div className="form-group">
            <label>Purity</label>
            <input
              type="text"
              value={correctionForm.purity}
              onChange={(e) => setCorrectionForm({ ...correctionForm, purity: e.target.value })}
              required
            />
          </div>

          <div className="form-group">
            <label>New Corrected Rate / Gram (₹)</label>
            <input
              type="number"
              step="0.01"
              min="1"
              placeholder="e.g. 7550.00"
              value={correctionForm.new_rate_per_gram}
              onChange={(e) =>
                setCorrectionForm({ ...correctionForm, new_rate_per_gram: e.target.value })
              }
              required
            />
          </div>

          <div className="form-group">
            <label>Reason for Correction (Mandatory Audit Requirement)</label>
            <textarea
              rows={3}
              placeholder="e.g. Mid-day bullion rate surge as per IBJA benchmark / Typo correction."
              value={correctionForm.correction_reason}
              onChange={(e) =>
                setCorrectionForm({ ...correctionForm, correction_reason: e.target.value })
              }
              required
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
