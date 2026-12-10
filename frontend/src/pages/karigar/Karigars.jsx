// pages/karigar/Karigars.jsx - karigar master, metal issue challans, receipts with fine-metal reconciliation, piece-wise jobs, settlement.
// Balances here are read from the ledgers; this page only records documents. Alloy added by a karigar is noted but never counted as
// gold, so converting 24K to 22K cannot hide a shortage.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import api from '../../api/axios';
import useBranchScope, { BranchPicker } from '../../hooks/useBranchScope';
import newRequestId from '../../lib/newRequestId';
import {
  PageHeader, Card, DataState, Modal, TableWrap, StatusBadge, Alert, Tabs, money, grams, formatDate, errorMessage,
} from '../../components/ui';

const nice = (v) => String(v).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const blankKarigar = () => ({ name: '', phone: '', specialization: '', labour_rate: '', labour_rate_type: 'PER_GRAM', wastage_percent: '', max_loss_percent: '', payment_terms: '', opening_balance: '', opening_metal_balance_fine: '' });
const blankPiece = () => ({ product_master_id: '', gross_weight: '', stone_weight: '', pieces: '1', purity: '22K', huid_code: '', location_id: '' });

export default function Karigars() {
  const scope = useBranchScope();
  const [tab, setTab] = useState('karigars');
  const [karigars, setKarigars] = useState([]); const [issues, setIssues] = useState([]); const [pieceIssues, setPieceIssues] = useState([]); const [report, setReport] = useState([]);
  const [lots, setLots] = useState([]); const [locations, setLocations] = useState([]); const [products, setProducts] = useState([]); const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null); const [ledger, setLedger] = useState(null); const [pay, setPay] = useState(null); const [adj, setAdj] = useState(null);
  const [issueForm, setIssueForm] = useState(null); const [issueView, setIssueView] = useState(null); const [rc, setRc] = useState(null);
  const [pieceForm, setPieceForm] = useState(null);

  const load = useCallback(async () => {
    if (!scope.ready) return;
    setLoading(true);
    try {
      const p = { params: scope.params };
      const [k, i, pi, rep, l, loc, pr, it] = await Promise.all([api.get('/karigars', p), api.get('/karigars/issues', p), api.get('/karigars/piece-issues', p), api.get('/karigars/metal-report', p),
        api.get('/metal-lots', p), api.get('/locations', p), api.get('/products'), api.get('/items', p)]);
      setKarigars(k.data); setIssues(i.data); setPieceIssues(pi.data); setReport(rep.data.rows); setLots(l.data); setLocations(loc.data); setProducts(pr.data); setItems(it.data); setError('');
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [scope.ready, scope.branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const kName = useMemo(() => Object.fromEntries(karigars.map((k) => [k.id, k.name])), [karigars]);
  const held = useMemo(() => Object.fromEntries(report.map((r) => [r.karigar_id, r])), [report]);
  const act = async (fn, msg, after) => { setBusy(true); try { const r = await fn(); toast.success(msg); after?.(r); load(); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); } };
  const available = (lot) => lot.buckets.filter((b) => b.state === 'AVAILABLE' && b.holder_type === 'SHOP');
  const openLedger = async (k) => { try { setLedger((await api.get(`/karigars/${k.id}/ledger`)).data); } catch (err) { toast.error(errorMessage(err)); } };
  const openIssue = async (i) => { try { setIssueView((await api.get(`/karigars/issues/${i.id}`)).data); } catch (err) { toast.error(errorMessage(err)); } };

  const submitReceipt = () => {
    const r = rc; const body = { quality_result: r.quality, notes: r.notes || undefined, alloy_added_gross: Number(r.alloy) || 0, charge_wastage: r.chargeWastage, request_id: newRequestId() };
    body.pieces = r.pieces.filter((p) => p.product_master_id && Number(p.gross_weight) > 0).map((p) => ({ product_master_id: Number(p.product_master_id), gross_weight: Number(p.gross_weight), stone_weight: Number(p.stone_weight) || 0, pieces: Number(p.pieces) || 1, purity: p.purity, huid_code: p.huid_code || undefined, location_id: Number(p.location_id || r.location_id) || undefined }));
    if (Number(r.scrapWeight) > 0) body.scrap = { gross_weight: Number(r.scrapWeight), purity_percent: Number(r.scrapPurity), location_id: r.location_id || undefined };
    if (Number(r.loss) > 0) { body.approved_loss_fine = Number(r.loss); body.loss_reason = r.lossReason; body.approve_over_tolerance = r.overTolerance; }
    act(() => api.post(`/karigars/issues/${r.issue.id}/receipts`, body), r.quality === 'PASSED' ? 'Receipt recorded' : 'Inspection recorded (no metal moved)', () => { setRc(null); setIssueView(null); });
  };

  return (
    <div>
      <PageHeader title="Karigars" subtitle="Issue gold to karigars, receive finished jewellery, and settle metal and labour."
        actions={<><BranchPicker scope={scope} /><button type="button" className="btn" onClick={() => setForm(blankKarigar())}>New karigar</button></>} />
      <Tabs tabs={[{ key: 'karigars', label: 'Karigars', count: karigars.length }, { key: 'issues', label: 'Metal challans', count: issues.filter((i) => i.status !== 'CLOSED').length }, { key: 'pieces', label: 'Pieces out', count: pieceIssues.filter((p) => p.status === 'OPEN').length }]} active={tab} onChange={setTab} />

      {tab === 'karigars' && (
        <Card title="Karigars" bodyClass="tight">
          <DataState loading={loading} error={error} onRetry={load} empty={!loading && !error && karigars.length === 0} emptyProps={{ title: 'No karigars yet', text: 'Add a karigar to start issuing metal.' }}>
            <TableWrap><table><thead><tr><th>Code</th><th>Name</th><th>Specialty</th><th>Labour</th><th className="num">Holding (g fine)</th><th>Open challans</th><th /></tr></thead>
              <tbody>{karigars.map((k) => (<tr key={k.id}><td className="mono">{k.code}</td><td>{k.name}{!k.is_active && <StatusBadge value="INACTIVE" />}</td><td>{k.specialization || '—'}</td>
                <td>{money(k.labour_rate)} {nice(k.labour_rate_type)}</td><td className="num">{held[k.id] ? grams(held[k.id].held_fine) : '0.000'}</td><td>{held[k.id]?.open_challans || 0}</td>
                <td><div className="row-actions"><button type="button" className="btn btn-secondary btn-sm" onClick={() => openLedger(k)}>Ledger</button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setIssueForm({ karigar_id: k.id, metal_lot_id: '', gross_weight: '', expected_designs: '', expected_pieces: '', expected_return_date: '' })}>Issue metal</button></div></td></tr>))}</tbody></table></TableWrap>
          </DataState>
        </Card>
      )}

      {tab === 'issues' && (
        <Card title="Metal challans" actions={<button type="button" className="btn" onClick={() => setIssueForm({ karigar_id: '', metal_lot_id: '', gross_weight: '', expected_designs: '', expected_pieces: '', expected_return_date: '' })}>New challan</button>} bodyClass="tight">
          <TableWrap><table><thead><tr><th>Challan</th><th>Date</th><th>Karigar</th><th className="num">Issued (g fine)</th><th className="num">Outstanding (g fine)</th><th>Due back</th><th>Status</th><th /></tr></thead>
            <tbody>{issues.length === 0 && <tr><td colSpan={8} className="muted">No challans yet.</td></tr>}
              {issues.map((i) => (<tr key={i.id}><td className="mono">{i.challan_number}</td><td>{formatDate(i.issue_date)}</td><td>{kName[i.karigar_id]}</td><td className="num">{grams(i.fine_weight)}</td><td className="num strong">{grams(i.outstanding_fine)}</td>
                <td>{i.expected_return_date ? formatDate(i.expected_return_date) : '—'}</td><td><StatusBadge value={i.status} tone={i.status === 'CLOSED' ? 'green' : i.status === 'SHORTAGE_APPROVED' ? 'red' : 'yellow'} /></td>
                <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => openIssue(i)}>Open</button></td></tr>))}</tbody></table></TableWrap>
        </Card>
      )}

      {tab === 'pieces' && (
        <Card title="Pieces sent for repair / polish / resize" actions={<button type="button" className="btn" onClick={() => setPieceForm({ karigar_id: '', item_id: '', purpose: 'REPAIR', condition_out: '', weight_out: '', expected_return_date: '' })}>Send a piece</button>} bodyClass="tight">
          <TableWrap><table><thead><tr><th>Challan</th><th>Karigar</th><th>Purpose</th><th>Item</th><th>Sent</th><th>Status</th><th /></tr></thead>
            <tbody>{pieceIssues.length === 0 && <tr><td colSpan={7} className="muted">No pieces out.</td></tr>}
              {pieceIssues.map((p) => (<tr key={p.id}><td className="mono">{p.challan_number}</td><td>{kName[p.karigar_id]}</td><td>{nice(p.purpose)}</td><td>#{p.item_id}</td><td>{formatDate(p.issue_date)}</td><td><StatusBadge value={p.status} tone={p.status === 'OPEN' ? 'yellow' : 'green'} /></td>
                <td>{p.status === 'OPEN' && <button type="button" className="btn btn-sm" onClick={() => { const labour = window.prompt('Labour charge for this job (₹)?', '0'); if (labour === null) return; act(() => api.post(`/karigars/piece-issues/${p.id}/return`, { labour_amount: Number(labour) || 0, condition_in: 'Returned' }), 'Piece returned'); }}>Mark returned</button>}</td></tr>))}</tbody></table></TableWrap>
        </Card>
      )}

      <Modal open={Boolean(form)} title="New karigar" onClose={() => setForm(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post('/karigars', { ...scope.params, ...form }), 'Karigar added', () => setForm(null))}>Save</button></>}>
        {form && (<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          {[['name', 'Name'], ['phone', 'Phone'], ['specialization', 'Specialization'], ['payment_terms', 'Payment terms']].map(([k, l]) => <div key={k} className="form-group"><label>{l}</label><input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></div>)}
          <div className="form-group"><label>Labour rate (₹)</label><input type="number" value={form.labour_rate} onChange={(e) => setForm({ ...form, labour_rate: e.target.value })} /></div>
          <div className="form-group"><label>Labour charged</label><select value={form.labour_rate_type} onChange={(e) => setForm({ ...form, labour_rate_type: e.target.value })}><option value="PER_GRAM">Per gram</option><option value="PER_PIECE">Per piece</option><option value="FIXED">Fixed per receipt</option></select></div>
          <div className="form-group"><label>Agreed wastage (%)</label><input type="number" step="0.01" value={form.wastage_percent} onChange={(e) => setForm({ ...form, wastage_percent: e.target.value })} /></div>
          <div className="form-group"><label>Tolerated loss (%)</label><input type="number" step="0.01" value={form.max_loss_percent} onChange={(e) => setForm({ ...form, max_loss_percent: e.target.value })} /></div>
          <div className="form-group"><label>Opening money balance (₹, + we owe him)</label><input type="number" value={form.opening_balance} onChange={(e) => setForm({ ...form, opening_balance: e.target.value })} /></div>
          <div className="form-group"><label>Opening metal (g fine, + he owes us)</label><input type="number" step="0.001" value={form.opening_metal_balance_fine} onChange={(e) => setForm({ ...form, opening_metal_balance_fine: e.target.value })} /></div>
          <p className="field-hint" style={{ gridColumn: '1 / -1' }}>Agreed wastage is a charge paid to the karigar. Tolerated loss is physical loss allowed without special approval. They are different things.</p>
        </div>)}
      </Modal>

      <Modal open={Boolean(ledger)} size="lg" title={ledger ? `${ledger.karigar.name} · ledger` : ''} onClose={() => setLedger(null)}
        footer={ledger && (<><button type="button" className="btn btn-secondary" onClick={() => setLedger(null)}>Close</button>
          <button type="button" className="btn btn-secondary" onClick={() => setAdj({ kind: 'MONEY', direction: 'CREDIT', amount: '', fine_weight: '', reason: '' })}>Adjustment</button>
          <button type="button" className="btn" onClick={() => setPay({ type: 'PAYMENT', amount: '', payment_mode: 'CASH', reason: '' })}>Pay / advance</button></>)}>
        {ledger && (<>
          <div style={{ display: 'flex', gap: 24, marginBottom: 12 }}>
            <div><div className="muted">We owe the karigar</div><strong>{money(ledger.balance.money, { decimals: 2 })}</strong></div>
            <div><div className="muted">Karigar owes us (fine gold)</div><strong>{grams(ledger.balance.fine_metal)}</strong></div></div>
          <TableWrap><table><thead><tr><th>Date</th><th>Entry</th><th className="num">Money</th><th className="num">Fine (g)</th><th className="num">Balance ₹</th><th className="num">Balance fine</th><th>Note</th></tr></thead><tbody>
            {ledger.entries.length === 0 && <tr><td colSpan={7} className="muted">No entries.</td></tr>}
            {ledger.entries.map((e) => (<tr key={e.id}><td>{formatDate(e.entry_date)}</td><td>{nice(e.entry_type)}</td><td className="num">{Number(e.money_amount) ? money(e.money_amount, { decimals: 2 }) : ''}</td><td className="num">{Number(e.fine_metal) ? grams(e.fine_metal) : ''}</td><td className="num">{money(e.running_money, { decimals: 2 })}</td><td className="num">{grams(e.running_fine_metal)}</td><td>{e.reason}</td></tr>))}</tbody></table></TableWrap>
        </>)}
      </Modal>

      <Modal open={Boolean(pay)} title="Pay the karigar" onClose={() => setPay(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setPay(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post(`/karigars/${ledger.karigar.id}/payments`, { ...pay, amount: Number(pay.amount), request_id: newRequestId() }), 'Recorded', async () => { setPay(null); openLedger(ledger.karigar); })}>Save</button></>}>
        {pay && (<><div className="form-group"><label>Type</label><select value={pay.type} onChange={(e) => setPay({ ...pay, type: e.target.value })}><option value="PAYMENT">Payment of dues</option><option value="ADVANCE">Advance (before work)</option><option value="RECOVERY">Recovery from his dues</option></select></div>
          <div className="form-group"><label>Amount (₹)</label><input type="number" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
          <div className="form-group"><label>Paid by</label><select value={pay.payment_mode} onChange={(e) => setPay({ ...pay, payment_mode: e.target.value })}><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CHEQUE">Cheque</option></select></div></>)}
      </Modal>

      <Modal open={Boolean(adj)} title="Ledger adjustment" onClose={() => setAdj(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setAdj(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post(`/karigars/${ledger.karigar.id}/adjustments`, { kind: adj.kind, direction: adj.direction, amount: Number(adj.amount) || undefined, fine_weight: Number(adj.fine_weight) || undefined, reason: adj.reason, request_id: newRequestId() }), 'Adjustment posted', () => { setAdj(null); openLedger(ledger.karigar); })}>Post</button></>}>
        {adj && (<><Alert tone="info">A ledger-only correction. It does not move any stock. A reason is required.</Alert>
          <div className="form-group"><label>What</label><select value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value })}><option value="MONEY">Money</option><option value="METAL">Fine metal</option></select></div>
          <div className="form-group"><label>Direction</label><select value={adj.direction} onChange={(e) => setAdj({ ...adj, direction: e.target.value })}>{adj.kind === 'MONEY' ? <><option value="CREDIT">We owe him more</option><option value="DEBIT">We owe him less</option></> : <><option value="DEBIT">He owes us more metal</option><option value="CREDIT">He owes us less metal</option></>}</select></div>
          {adj.kind === 'MONEY' ? <div className="form-group"><label>Amount (₹)</label><input type="number" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} /></div> : <div className="form-group"><label>Fine weight (g)</label><input type="number" step="0.001" value={adj.fine_weight} onChange={(e) => setAdj({ ...adj, fine_weight: e.target.value })} /></div>}
          <div className="form-group"><label>Reason (required)</label><input value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} /></div></>)}
      </Modal>

      <Modal open={Boolean(issueForm)} title="Issue metal to a karigar" onClose={() => setIssueForm(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setIssueForm(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post('/karigars/issues', { ...scope.params, ...issueForm, gross_weight: Number(issueForm.gross_weight), from_location_id: available(lots.find((l) => l.id === Number(issueForm.metal_lot_id)) || { buckets: [] })[0]?.location_id || undefined, expected_pieces: Number(issueForm.expected_pieces) || undefined, expected_return_date: issueForm.expected_return_date || undefined }), 'Challan created', () => setIssueForm(null))}>Create challan</button></>}>
        {issueForm && (<>
          <div className="form-group"><label>Karigar</label><select value={issueForm.karigar_id} onChange={(e) => setIssueForm({ ...issueForm, karigar_id: e.target.value })}><option value="">Choose</option>{karigars.filter((k) => k.is_active).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select></div>
          <div className="form-group"><label>Metal lot</label><select value={issueForm.metal_lot_id} onChange={(e) => setIssueForm({ ...issueForm, metal_lot_id: e.target.value })}><option value="">Choose</option>{lots.filter((l) => l.purity_percent).map((l) => <option key={l.id} value={l.id}>{l.lot_no} · {l.metal_type} {l.purity_code} · {grams(available(l).reduce((a, b) => a + Number(b.gross), 0))} available</option>)}</select></div>
          <div className="form-group"><label>Weight to issue (g)</label><input type="number" step="0.001" value={issueForm.gross_weight} onChange={(e) => setIssueForm({ ...issueForm, gross_weight: e.target.value })} /></div>
          <div className="form-group"><label>Expected designs</label><input value={issueForm.expected_designs} placeholder="Rings, chains" onChange={(e) => setIssueForm({ ...issueForm, expected_designs: e.target.value })} /></div>
          <div style={{ display: 'flex', gap: 12 }}><div className="form-group" style={{ flex: 1 }}><label>Expected pieces</label><input type="number" value={issueForm.expected_pieces} onChange={(e) => setIssueForm({ ...issueForm, expected_pieces: e.target.value })} /></div>
            <div className="form-group" style={{ flex: 1 }}><label>Due back</label><input type="date" value={issueForm.expected_return_date} onChange={(e) => setIssueForm({ ...issueForm, expected_return_date: e.target.value })} /></div></div>
          <p className="field-hint">The metal stays the shop's. It moves from your stock to the karigar's holding and the karigar's fine-metal account is charged.</p>
        </>)}
      </Modal>

      <Modal open={Boolean(issueView)} size="lg" title={issueView ? `Challan ${issueView.issue.challan_number} · ${kName[issueView.issue.karigar_id]}` : ''} onClose={() => setIssueView(null)}
        footer={issueView && (<><button type="button" className="btn btn-secondary" onClick={() => setIssueView(null)}>Close</button>
          {issueView.issue.status !== 'CLOSED' && <button type="button" className="btn btn-secondary" onClick={() => { const reason = window.prompt('Approve closing with metal still outstanding? Reason (a manager is required):'); if (reason) act(() => api.post(`/karigars/issues/${issueView.issue.id}/close`, { approve_shortage: Number(issueView.issue.outstanding_fine) > 0, reason }), 'Updated', () => setIssueView(null)); }}>Close challan…</button>}
          {issueView.issue.status !== 'CLOSED' && <button type="button" className="btn" onClick={() => setRc({ issue: issueView.issue, pieces: [blankPiece()], scrapWeight: '', scrapPurity: '', loss: '', lossReason: '', overTolerance: false, alloy: '', chargeWastage: false, quality: 'PASSED', notes: '', location_id: locations[0]?.id || '' })}>Receive jewellery</button>}</>)}>
        {issueView && (<>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
            <div><div className="muted">Issued</div><strong>{grams(issueView.issue.gross_weight)} · {grams(issueView.issue.fine_weight)} fine</strong></div>
            <div><div className="muted">Still with karigar</div><strong>{grams(issueView.issue.outstanding_fine)} fine</strong></div>
            <div><div className="muted">Agreed</div><strong>{money(issueView.issue.agreed_labour_rate)} {nice(issueView.issue.agreed_labour_type)} · wastage {Number(issueView.issue.agreed_wastage_percent)}%</strong></div></div>
          {issueView.issue.status === 'SHORTAGE_APPROVED' && <Alert tone="warning" title="Closed with a shortage">{issueView.issue.closure_note}. The outstanding metal stays on the karigar's account.</Alert>}
          <h4>Receipts</h4>{issueView.receipts.length === 0 ? <p className="muted">Nothing received yet.</p> : <TableWrap><table><thead><tr><th>Receipt</th><th>Date</th><th>Result</th><th className="num">Finished fine</th><th className="num">Scrap fine</th><th className="num">Loss</th><th className="num">Labour</th><th className="num">Left (fine)</th></tr></thead><tbody>
            {issueView.receipts.map((r) => (<tr key={r.id}><td className="mono">{r.receipt_number}</td><td>{formatDate(r.received_date)}</td><td><StatusBadge value={r.quality_result} /></td><td className="num">{grams(r.finished_fine)}</td><td className="num">{grams(r.scrap_fine)}</td><td className="num">{grams(r.approved_loss_fine)}</td><td className="num">{money(r.labour_amount, { decimals: 2 })}</td><td className="num">{grams(r.outstanding_fine_after)}</td></tr>))}</tbody></table></TableWrap>}
        </>)}
      </Modal>

      <Modal open={Boolean(rc)} size="lg" title="Receive from karigar" onClose={() => setRc(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setRc(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={submitReceipt}>Record receipt</button></>}>
        {rc && (<>
          <p>Outstanding with the karigar: <strong>{grams(rc.issue.outstanding_fine)} fine</strong>. Finished jewellery + scrap + approved loss must not exceed it. Alloy is noted but never counted as gold.</p>
          <div className="form-group"><label>Inspection result</label><select value={rc.quality} onChange={(e) => setRc({ ...rc, quality: e.target.value })}><option value="PASSED">Passed — add to stock</option><option value="REWORK">Needs rework — record only</option><option value="REJECTED">Rejected — record only</option></select></div>
          <div className="form-group"><label>Place finished pieces in</label><select value={rc.location_id} onChange={(e) => setRc({ ...rc, location_id: e.target.value })}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
          <h4>Finished pieces</h4>
          {rc.pieces.map((p, i) => (<div key={i} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 0.7fr 0.8fr 1fr', gap: 8, marginBottom: 6 }}>
            <select value={p.product_master_id} onChange={(e) => setRc({ ...rc, pieces: rc.pieces.map((x, k) => (k === i ? { ...x, product_master_id: e.target.value } : x)) })}><option value="">Design</option>{products.map((d) => <option key={d.id} value={d.id}>{d.product_name} ({d.design_code})</option>)}</select>
            {[['gross_weight', 'Gross g'], ['stone_weight', 'Stone g'], ['pieces', 'Pcs'], ['purity', 'Purity'], ['huid_code', 'HUID']].map(([k, ph]) => <input key={k} placeholder={ph} value={p[k]} onChange={(e) => setRc({ ...rc, pieces: rc.pieces.map((x, n) => (n === i ? { ...x, [k]: e.target.value } : x)) })} />)}</div>))}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRc({ ...rc, pieces: [...rc.pieces, blankPiece()] })}>Add piece</button>
          <h4>Scrap, loss and alloy</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12 }}>
            <div className="form-group"><label>Scrap returned (g)</label><input type="number" step="0.001" value={rc.scrapWeight} onChange={(e) => setRc({ ...rc, scrapWeight: e.target.value })} /></div>
            <div className="form-group"><label>Scrap purity %</label><input type="number" step="0.01" value={rc.scrapPurity} onChange={(e) => setRc({ ...rc, scrapPurity: e.target.value })} /></div>
            <div className="form-group"><label>Approved loss (g fine)</label><input type="number" step="0.001" value={rc.loss} onChange={(e) => setRc({ ...rc, loss: e.target.value })} /></div>
            <div className="form-group"><label>Alloy added (g, info only)</label><input type="number" step="0.001" value={rc.alloy} onChange={(e) => setRc({ ...rc, alloy: e.target.value })} /></div></div>
          {Number(rc.loss) > 0 && (<><div className="form-group"><label>Reason for the loss (required)</label><input value={rc.lossReason} onChange={(e) => setRc({ ...rc, lossReason: e.target.value })} /></div>
            <label className="check"><input type="checkbox" checked={rc.overTolerance} onChange={(e) => setRc({ ...rc, overTolerance: e.target.checked })} /> Approve even if above this karigar's tolerated loss (manager only)</label></>)}
          <label className="check" style={{ display: 'block', marginTop: 8 }}><input type="checkbox" checked={rc.chargeWastage} onChange={(e) => setRc({ ...rc, chargeWastage: e.target.checked })} /> Charge the agreed wastage ({Number(rc.issue.agreed_wastage_percent)}%) to the karigar's account</label>
        </>)}
      </Modal>

      <Modal open={Boolean(pieceForm)} title="Send a piece to a karigar" onClose={() => setPieceForm(null)}
        footer={<><button type="button" className="btn btn-secondary" onClick={() => setPieceForm(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={() => act(() => api.post('/karigars/piece-issues', { ...scope.params, ...pieceForm, weight_out: Number(pieceForm.weight_out) || undefined, expected_return_date: pieceForm.expected_return_date || undefined }), 'Piece sent', () => setPieceForm(null))}>Send</button></>}>
        {pieceForm && (<>
          <div className="form-group"><label>Karigar</label><select value={pieceForm.karigar_id} onChange={(e) => setPieceForm({ ...pieceForm, karigar_id: e.target.value })}><option value="">Choose</option>{karigars.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select></div>
          <div className="form-group"><label>Piece</label><select value={pieceForm.item_id} onChange={(e) => setPieceForm({ ...pieceForm, item_id: e.target.value })}><option value="">Choose a tagged piece</option>{items.filter((i) => i.mode === 'PIECE' && i.status === 'IN_STOCK').map((i) => <option key={i.id} value={i.id}>{i.ProductMaster?.product_name} · {i.sku || `#${i.id}`}</option>)}</select></div>
          <div className="form-group"><label>Work to be done</label><select value={pieceForm.purpose} onChange={(e) => setPieceForm({ ...pieceForm, purpose: e.target.value })}>{['REPAIR', 'POLISHING', 'RESIZING', 'STONE_SETTING', 'FINISHING', 'REWORK'].map((p) => <option key={p} value={p}>{nice(p)}</option>)}</select></div>
          <div className="form-group"><label>Condition now</label><input value={pieceForm.condition_out} onChange={(e) => setPieceForm({ ...pieceForm, condition_out: e.target.value })} /></div>
        </>)}
      </Modal>
    </div>
  );
}
