// pages/inventory/MetalStock.jsx - raw metal (bullion, scrap, old gold, refined) by weight, purity and fine content, plus refining jobs.
// Stock is the sum of an append-only movement ledger; nothing on this page edits a stored total.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import useBranchScope, { BranchPicker } from '../../hooks/useBranchScope';
import newRequestId from '../../lib/newRequestId';
import {
  PageHeader, Card, DataState, Modal, TableWrap, StatusBadge, Alert, Tabs, money, grams, formatDate, errorMessage,
} from '../../components/ui';

const STATES = ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'QUARANTINED'];
const GROUPS = [['metal', 'Metal'], ['purity', 'Purity'], ['location', 'Location'], ['state', 'State'], ['holder', 'Held by'], ['lot', 'Lot']];
const nice = (v) => String(v).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export default function MetalStock() {
  const scope = useBranchScope();
  const [tab, setTab] = useState('lots');
  const [lots, setLots] = useState([]); const [locations, setLocations] = useState([]); const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [recon, setRecon] = useState(null);
  const [groupBy, setGroupBy] = useState('purity'); const [balances, setBalances] = useState([]);
  const [newLot, setNewLot] = useState(null); const [move, setMove] = useState(null); const [history, setHistory] = useState(null);
  const [newJob, setNewJob] = useState(null); const [jobView, setJobView] = useState(null); const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const locName = useMemo(() => Object.fromEntries(locations.map((l) => [l.id, l.name])), [locations]);

  const load = useCallback(async () => {
    if (!scope.ready) return;
    setLoading(true);
    try {
      const [l, loc, j, r] = await Promise.all([api.get('/metal-lots', { params: scope.params }), api.get('/locations', { params: scope.params }), api.get('/refining', { params: scope.params }), api.get('/metal-lots/reconciliation', { params: scope.params })]);
      setLots(l.data); setLocations(loc.data); setJobs(j.data); setRecon(r.data); setError('');
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [scope.ready, scope.branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!scope.ready || tab !== 'balances') return;
    api.get('/metal-lots/balances', { params: { ...scope.params, group_by: groupBy } }).then((r) => setBalances(r.data)).catch((e) => toast.error(errorMessage(e)));
  }, [scope.ready, scope.branchId, tab, groupBy, lots]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn, msg, after) => { setBusy(true); try { await fn(); toast.success(msg); after?.(); load(); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); } };
  const available = (lot) => lot.buckets.filter((b) => b.state === 'AVAILABLE' && b.holder_type === 'SHOP');
  const totalFine = lots.reduce((a, l) => a + Number(l.total_fine || 0), 0);

  const openJob = async (j) => { try { setJobView((await api.get(`/refining/${j.id}`)).data); } catch (err) { toast.error(errorMessage(err)); } };
  const showHistory = async (lot) => { try { setHistory((await api.get(`/metal-lots/${lot.id}/movements`)).data); } catch (err) { toast.error(errorMessage(err)); } };

  return (
    <div>
      <PageHeader title="Metal Stock" subtitle="Raw gold, silver, scrap, old gold and refined metal, tracked by weight, purity and fine content."
        actions={<><BranchPicker scope={scope} /><button type="button" className="btn" onClick={() => setNewLot({ metal_type: 'GOLD', material_class: 'BULLION', purity_code: '', purity_percent: '', gross_weight: '', cost_per_gram: '', location_id: '' })}>Add metal lot</button></>} />
      {recon && !recon.ok && <Alert tone="warning" title="Stock does not reconcile">{recon.mismatches.length} raw-material record(s) differ from the metal ledger{recon.negative_buckets.length ? ' and some balances are negative' : ''}. Nothing was changed automatically.</Alert>}
      <Tabs tabs={[{ key: 'lots', label: 'Lots', count: lots.length }, { key: 'balances', label: 'Balances' }, { key: 'refining', label: 'Refining', count: jobs.filter((j) => j.status !== 'CLOSED').length }]} active={tab} onChange={setTab} />

      {tab === 'lots' && (
        <Card title="Metal lots" note={`Total fine metal ${grams(totalFine)}`} bodyClass="tight">
          <DataState loading={loading} error={error} onRetry={load} empty={!loading && !error && lots.length === 0} emptyProps={{ title: 'No metal lots yet', text: 'Receive a bullion purchase or add a lot.' }}>
            <TableWrap><table>
              <thead><tr><th>Lot</th><th>Metal</th><th>Class</th><th>Purity</th><th className="num">Gross (g)</th><th className="num">Fine (g)</th><th>Where it is</th><th /></tr></thead>
              <tbody>{lots.map((l) => (
                <tr key={l.id}><td className="mono">{l.lot_no}</td><td>{l.metal_type}</td><td>{nice(l.material_class)}</td><td>{l.purity_code || '—'}{l.purity_percent ? ` (${Number(l.purity_percent)}%)` : ''}</td>
                  <td className="num">{grams(l.total_gross)}</td><td className="num">{l.purity_percent ? grams(l.total_fine) : '—'}</td>
                  <td>{l.buckets.map((b, i) => <div key={i} className="cell-sub">{grams(b.gross)} · {nice(b.state)}{b.holder_type !== 'SHOP' ? ` · ${nice(b.holder_type)}` : ''}{b.location_id ? ` · ${locName[b.location_id] || ''}` : ''}</div>)}</td>
                  <td><div className="row-actions">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => showHistory(l)}>History</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMove({ lot: l, kind: 'transfer', gross_weight: '', from_state: 'AVAILABLE', to_state: 'QUARANTINED', from_location_id: available(l)[0]?.location_id || '', to_location_id: available(l)[0]?.location_id || '', reason: '' })}>Move</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMove({ lot: l, kind: 'adjust', change: '', location_id: available(l)[0]?.location_id || '', reason: '' })}>Adjust</button>
                  </div></td></tr>
              ))}</tbody></table></TableWrap>
          </DataState>
        </Card>
      )}

      {tab === 'balances' && (
        <Card title="Stock balances" actions={<select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>{GROUPS.map(([k, n]) => <option key={k} value={k}>By {n.toLowerCase()}</option>)}</select>} bodyClass="tight">
          <TableWrap><table><thead><tr><th>{GROUPS.find(([k]) => k === groupBy)[1]}</th><th className="num">Gross (g)</th><th className="num">Fine (g)</th><th className="num">At cost</th></tr></thead>
            <tbody>{balances.length === 0 && <tr><td colSpan={4} className="muted">Nothing in stock.</td></tr>}
              {balances.map((b) => <tr key={b.key}><td>{groupBy === 'location' ? (locName[b.key] || (b.key === 'none' ? 'No place' : b.key)) : nice(b.key)}</td><td className="num">{grams(b.gross_weight)}</td><td className="num">{grams(b.fine_weight)}</td><td className="num">{money(b.cost_value)}</td></tr>)}</tbody></table></TableWrap>
          <p className="field-hint" style={{ padding: '0 16px 12px' }}>Fine weight is only counted for lots whose purity percentage is known.</p>
        </Card>
      )}

      {tab === 'refining' && (
        <Card title="Refining jobs" actions={<button type="button" className="btn" onClick={() => setNewJob({ refiner_name: '', lines: [{ lot_id: '', gross_weight: '' }], notes: '' })}>Send for refining</button>} bodyClass="tight">
          <DataState loading={loading} error={error} onRetry={load} empty={!loading && !error && jobs.length === 0} emptyProps={{ title: 'No refining jobs', text: 'Send old gold or scrap to a refiner to get pure metal back.' }}>
            <TableWrap><table><thead><tr><th>Job</th><th>Refiner</th><th>Sent</th><th className="num">Fine sent (g)</th><th className="num">Still at refiner (g fine)</th><th>Status</th><th /></tr></thead>
              <tbody>{jobs.map((j) => <tr key={j.id}><td className="mono">{j.job_number}</td><td>{j.refiner_name}</td><td>{formatDate(j.issue_date)}</td><td className="num">{grams(j.issued_fine)}</td><td className="num">{grams(j.outstanding_fine)}</td>
                <td><StatusBadge value={j.status} tone={j.status === 'CLOSED' ? 'green' : 'yellow'} /></td><td><button type="button" className="btn btn-secondary btn-sm" onClick={() => openJob(j)}>Open</button></td></tr>)}</tbody></table></TableWrap>
          </DataState>
        </Card>
      )}

      <Modal open={Boolean(newLot)} title="Add a metal lot" onClose={() => setNewLot(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setNewLot(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post('/metal-lots', { ...scope.params, ...newLot, gross_weight: Number(newLot.gross_weight), cost_per_gram: Number(newLot.cost_per_gram) || 0, purity_percent: newLot.purity_percent || undefined, location_id: newLot.location_id || undefined }), 'Lot added', () => setNewLot(null))}>Add lot</button></>}>
        {newLot && (<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <div className="form-group"><label>Metal</label><select value={newLot.metal_type} onChange={(e) => setNewLot({ ...newLot, metal_type: e.target.value })}><option>GOLD</option><option>SILVER</option><option>PLATINUM</option><option>OTHER</option></select></div>
          <div className="form-group"><label>Class</label><select value={newLot.material_class} onChange={(e) => setNewLot({ ...newLot, material_class: e.target.value })}><option value="BULLION">Bullion</option><option value="RAW">Raw</option><option value="SCRAP">Scrap</option><option value="OLD_METAL">Old metal</option><option value="REFINED">Refined</option></select></div>
          <div className="form-group"><label>Purity label</label><input value={newLot.purity_code} placeholder="24K" onChange={(e) => setNewLot({ ...newLot, purity_code: e.target.value })} /></div>
          <div className="form-group"><label>Purity % (if the label is not in Pricing)</label><input type="number" step="0.01" value={newLot.purity_percent} onChange={(e) => setNewLot({ ...newLot, purity_percent: e.target.value })} /></div>
          <div className="form-group"><label>Gross weight (g)</label><input type="number" step="0.001" value={newLot.gross_weight} onChange={(e) => setNewLot({ ...newLot, gross_weight: e.target.value })} /></div>
          <div className="form-group"><label>Cost per gram (₹)</label><input type="number" step="0.01" value={newLot.cost_per_gram} onChange={(e) => setNewLot({ ...newLot, cost_per_gram: e.target.value })} /></div>
          <div className="form-group"><label>Location</label><select value={newLot.location_id} onChange={(e) => setNewLot({ ...newLot, location_id: e.target.value })}><option value="">No specific place</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
        </div>)}
      </Modal>

      <Modal open={Boolean(move)} title={move ? `${move.kind === 'adjust' ? 'Adjust' : 'Move'} · ${move.lot.lot_no}` : ''} onClose={() => setMove(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setMove(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => {
          const m = move; const id = newRequestId();
          if (m.kind === 'adjust') act(() => api.post(`/metal-lots/${m.lot.id}/adjust`, { gross_weight_change: Number(m.change), location_id: m.location_id || undefined, reason: m.reason, request_id: id }), 'Adjustment posted', () => setMove(null));
          else act(() => api.post(`/metal-lots/${m.lot.id}/transfer`, { gross_weight: Number(m.gross_weight), from_state: m.from_state, to_state: m.to_state, from_location_id: m.from_location_id || undefined, to_location_id: m.to_location_id || undefined, reason: m.reason, request_id: id }), 'Moved', () => setMove(null));
        }}>Save</button></>}>
        {move && move.kind === 'adjust' && (<>
          <Alert tone="info">Use this for a stock-take difference. A reason is required and the change is recorded in the ledger (never overwritten).</Alert>
          <div className="form-group"><label>Change in weight (g) — negative to remove</label><input type="number" step="0.001" value={move.change} onChange={(e) => setMove({ ...move, change: e.target.value })} /></div>
          <div className="form-group"><label>Location</label><select value={move.location_id} onChange={(e) => setMove({ ...move, location_id: e.target.value })}><option value="">No specific place</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
          <div className="form-group"><label>Reason (required)</label><input value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} /></div>
        </>)}
        {move && move.kind === 'transfer' && (<>
          <Alert tone="info">Moving between places or states (for example into quarantine) never changes who owns the metal. Metal given to a karigar or refiner is issued from their own screens.</Alert>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12 }}>
            <div className="form-group"><label>Weight (g)</label><input type="number" step="0.001" value={move.gross_weight} onChange={(e) => setMove({ ...move, gross_weight: e.target.value })} /></div>
            <div className="form-group"><label>From state</label><select value={move.from_state} onChange={(e) => setMove({ ...move, from_state: e.target.value })}>{STATES.map((s) => <option key={s} value={s}>{nice(s)}</option>)}</select></div>
            <div className="form-group"><label>To state</label><select value={move.to_state} onChange={(e) => setMove({ ...move, to_state: e.target.value })}>{STATES.map((s) => <option key={s} value={s}>{nice(s)}</option>)}</select></div>
            <div className="form-group"><label>From place</label><select value={move.from_location_id} onChange={(e) => setMove({ ...move, from_location_id: e.target.value })}><option value="">No specific place</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
            <div className="form-group"><label>To place</label><select value={move.to_location_id} onChange={(e) => setMove({ ...move, to_location_id: e.target.value })}><option value="">No specific place</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
          </div>
          <div className="form-group"><label>Note</label><input value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} /></div>
        </>)}
      </Modal>

      <Modal open={Boolean(history)} size="lg" title={history ? `Movement history · ${history.lot.lot_no}` : ''} onClose={() => setHistory(null)} footer={<button type="button" className="btn btn-secondary" onClick={() => setHistory(null)}>Close</button>}>
        {history && <TableWrap><table><thead><tr><th>When</th><th>Type</th><th>From</th><th>To</th><th className="num">Gross</th><th className="num">Fine</th><th>Reason</th></tr></thead><tbody>
          {history.movements.map((m) => <tr key={m.id}><td>{formatDate(m.moved_at)}</td><td>{nice(m.movement_type)}</td><td>{m.from_state ? `${nice(m.from_state)}${m.from_holder_ref ? ` (${m.from_holder_ref})` : ''}` : '—'}</td><td>{m.to_state ? `${nice(m.to_state)}${m.to_holder_ref ? ` (${m.to_holder_ref})` : ''}` : '—'}</td><td className="num">{grams(m.gross_weight)}</td><td className="num">{m.fine_weight == null ? '—' : grams(m.fine_weight)}</td><td>{m.reason || ''}</td></tr>)}</tbody></table></TableWrap>}
      </Modal>

      <Modal open={Boolean(newJob)} size="lg" title="Send metal for refining" onClose={() => setNewJob(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setNewJob(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post('/refining', { ...scope.params, refiner_name: newJob.refiner_name, notes: newJob.notes, lines: newJob.lines.map((l) => ({ lot_id: Number(l.lot_id), gross_weight: Number(l.gross_weight), from_location_id: available(lots.find((x) => x.id === Number(l.lot_id)) || { buckets: [] })[0]?.location_id || undefined })) }), 'Sent for refining', () => setNewJob(null))}>Send</button></>}>
        {newJob && (<>
          <div className="form-group"><label>Refiner</label><input value={newJob.refiner_name} onChange={(e) => setNewJob({ ...newJob, refiner_name: e.target.value })} /></div>
          {newJob.lines.map((l, i) => (<div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <select value={l.lot_id} style={{ flex: 2 }} onChange={(e) => setNewJob({ ...newJob, lines: newJob.lines.map((x, k) => (k === i ? { ...x, lot_id: e.target.value } : x)) })}><option value="">Choose a lot</option>{lots.filter((x) => x.purity_percent).map((x) => <option key={x.id} value={x.id}>{x.lot_no} · {x.metal_type} {x.purity_code} · {grams(available(x).reduce((a, b) => a + Number(b.gross), 0))} available</option>)}</select>
            <input style={{ flex: 1 }} type="number" step="0.001" placeholder="Weight (g)" value={l.gross_weight} onChange={(e) => setNewJob({ ...newJob, lines: newJob.lines.map((x, k) => (k === i ? { ...x, gross_weight: e.target.value } : x)) })} /></div>))}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setNewJob({ ...newJob, lines: [...newJob.lines, { lot_id: '', gross_weight: '' }] })}>Add another lot</button>
          <p className="field-hint">A job can include several lots of the same metal. Each lot keeps its own purity.</p>
        </>)}
      </Modal>

      <Modal open={Boolean(jobView)} size="lg" title={jobView ? `Refining ${jobView.job.job_number} · ${jobView.job.refiner_name}` : ''} onClose={() => setJobView(null)}
        footer={jobView && (<><button type="button" className="btn btn-secondary" onClick={() => setJobView(null)}>Close</button>
          {jobView.job.status !== 'CLOSED' && <button type="button" className="btn btn-secondary" onClick={() => { const reason = window.prompt('Approve closing with metal still outstanding? Give a reason (a manager is required).'); if (reason) act(() => api.post(`/refining/${jobView.job.id}/close`, { approve_shortage: Number(jobView.job.outstanding_fine) > 0, reason }), 'Job updated', () => setJobView(null)); }}>Close job…</button>}
          {jobView.job.status !== 'CLOSED' && <button type="button" className="btn" onClick={() => setReceipt({ job: jobView.job, refined: { gross_weight: '', purity_percent: '99.9' }, scrap: { gross_weight: '', purity_percent: '' }, loss: '', lossReason: '', charges: '' })}>Receive from refiner</button>}</>)}>
        {jobView && (<>
          <div className="split"><span className="muted">Fine sent</span><strong>{grams(jobView.job.issued_fine)}</strong></div>
          <div className="split"><span className="muted">Still at the refiner</span><strong>{grams(jobView.job.outstanding_fine)} fine</strong></div>
          <h4>Sent</h4><ul className="plain">{jobView.lines.map((l) => <li key={l.id}>Lot #{l.lot_id}: {grams(l.gross_weight)} at {Number(l.purity_percent)}% = {grams(l.fine_weight)} fine</li>)}</ul>
          <h4>Received</h4>{jobView.receipts.length === 0 ? <p className="muted">Nothing received yet.</p> : <ul className="plain">{jobView.receipts.map((r) => <li key={r.id}>{r.receipt_number} · refined {grams(r.refined_gross)}, scrap {grams(r.scrap_gross)}, loss {grams(r.process_loss_fine)} fine, charges {money(r.charges, { decimals: 2 })}</li>)}</ul>}
        </>)}
      </Modal>

      <Modal open={Boolean(receipt)} title="Receive from refiner" onClose={() => setReceipt(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setReceipt(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => {
          const r = receipt; const body = { charges: Number(r.charges) || 0 };
          if (Number(r.refined.gross_weight) > 0) body.refined = { gross_weight: Number(r.refined.gross_weight), purity_percent: Number(r.refined.purity_percent) };
          if (Number(r.scrap.gross_weight) > 0) body.scrap = { gross_weight: Number(r.scrap.gross_weight), purity_percent: Number(r.scrap.purity_percent) };
          if (Number(r.loss) > 0) { body.process_loss_fine = Number(r.loss); body.loss_reason = r.lossReason; }
          act(() => api.post(`/refining/${r.job.id}/receipts`, body), 'Receipt recorded', () => { setReceipt(null); setJobView(null); });
        }}>Record receipt</button></>}>
        {receipt && (<>
          <p>Outstanding at the refiner: <strong>{grams(receipt.job.outstanding_fine)} fine</strong>. Everything received must add up to it (refined + scrap + approved loss).</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12 }}>
            <div className="form-group"><label>Refined weight (g)</label><input type="number" step="0.001" value={receipt.refined.gross_weight} onChange={(e) => setReceipt({ ...receipt, refined: { ...receipt.refined, gross_weight: e.target.value } })} /></div>
            <div className="form-group"><label>Refined purity %</label><input type="number" step="0.01" value={receipt.refined.purity_percent} onChange={(e) => setReceipt({ ...receipt, refined: { ...receipt.refined, purity_percent: e.target.value } })} /></div>
            <div className="form-group"><label>Scrap weight (g)</label><input type="number" step="0.001" value={receipt.scrap.gross_weight} onChange={(e) => setReceipt({ ...receipt, scrap: { ...receipt.scrap, gross_weight: e.target.value } })} /></div>
            <div className="form-group"><label>Scrap purity %</label><input type="number" step="0.01" value={receipt.scrap.purity_percent} onChange={(e) => setReceipt({ ...receipt, scrap: { ...receipt.scrap, purity_percent: e.target.value } })} /></div>
            <div className="form-group"><label>Process loss (g fine)</label><input type="number" step="0.001" value={receipt.loss} onChange={(e) => setReceipt({ ...receipt, loss: e.target.value })} /></div>
            <div className="form-group"><label>Refiner's charge (₹)</label><input type="number" step="0.01" value={receipt.charges} onChange={(e) => setReceipt({ ...receipt, charges: e.target.value })} /></div>
          </div>
          {Number(receipt.loss) > 0 && <div className="form-group"><label>Reason for the loss (manager approval required)</label><input value={receipt.lossReason} onChange={(e) => setReceipt({ ...receipt, lossReason: e.target.value })} /></div>}
        </>)}
      </Modal>
    </div>
  );
}
