# Change log: Phase 0 (fixes) and Phase 7 (storage)

Run `cd backend && npm run db:migrate` once on your existing database BEFORE starting the new code
(adds columns/table; never drops or rewrites data except the documented tray back-fill).
Run the tests with `cd backend && npm test` (needs `npm install`; adds dev dependency `sqlite3`).

## Phase 0: bugs fixed
- Cancelled manufacturing orders can no longer be received (that created stock from nothing).
- `app.js` no longer calls `listen()` (server.js already does) - removed a double bind on startup.
- A client-supplied `branch_id` is now validated centrally in `middlewares/tenantScope.js`:
  branch-locked users can only use their own branch, admins only branches of their own shop.
  Location/item lookups by id are also branch-scoped for locked users.
- Purchases: purchase + supplier-ledger update now happen in ONE transaction; a supplier with no ledger
  row no longer crashes; input validated; fine weight and ledger totals use exact integer maths.
- Document numbers (PO-, INV-, BILL-, MO-) come from a locked per-shop sequence (`document_sequences`)
  instead of the last 8 digits of the clock, which could collide.
- Sales: payment_status validated; negative / larger-than-bill discounts rejected.
- Raw material: location must belong to the branch; negative quantity rejected.
- Audit hooks now cover Sale, Invoice, Supplier, RawMaterial, ManufacturingOrder, Location, DisplayTray
  (the old list named models that do not exist).
- `CORS_ORIGINS` env var optionally restricts CORS (unset = open, as before).

## Phase 7: boxes, trays, locations
- Locations get `notes`, `storage_mode` (UNIVERSAL | CATEGORY_SPECIFIC) and `category_id`.
  Trays get `storage_mode`. No fake "All Categories" category.
- One validation service (`utils/storageRules.js` pure + `utils/storageValidation.js`) enforced on the
  server for: create/edit/move container, place design, move stock lot, item create/update (covers
  purchase receipt, manufacturing receipt, opening stock), tray create/edit/move, add piece,
  move piece between trays, and changing a design's category. Parent restrictions always apply.
  Rejections are 409 with a readable message and change nothing.
- Tray list: filter by location (nested included), by location name, tray name; sort; optional
  server-side pagination (`page`/`limit`; without them the response is the same plain array as before).
- `GET /locations/children?parent_id=` lazy one-level endpoint with box/tray/design counts.
- Storage Map UI: notes, rule shown on each container, add/edit dialog with mode + category + notes.
  Display Trays UI: mode selector, location filters, pagination, clear filters.

## Known limits / not done
See the report in chat. Phases 2-6 and 8 (ledger, karigar master, old gold, estimates, payments,
accounting) are NOT implemented.

---
# Phase 2 (metal ledger) - added after the first delivery
Run `npm run db:migrate` again (applies 002).

- New `metal_lots` + append-only `metal_movements` ledger (edit/delete refused in the model). Balance =
  sum of movements per (lot, state, location, holder); no editable total is the source of truth.
- Every movement is idempotent (`idempotency_key`), cannot overdraw a bucket (lot row locked), carries gross,
  fine (from the lot's PurityMaster %, never guessed from a label) and cost.
- States AVAILABLE / RESERVED / WITH_KARIGAR / UNDER_REFINING / IN_TRANSIT / QUARANTINED / CONSUMED; moving
  state by hand never changes the holder (ownership).
- API `/api/metal-lots`: create lot, list, `balances?group_by=metal|purity|location|state|holder|lot`,
  `/:id/movements`, `/:id/transfer`, `/:id/adjust` (reason required), `/movements/:id/reverse`, `/reconciliation`.
- Raw material add/adjust and manufacturing issue / cancel / receive now post ledger movements in the same
  transaction. Existing raw stock and orders still out with a karigar are back-filled by migration 002.

Still open in Phase 2: finished-jewellery `StockMovement` (integer qty, no fine weight / cost / idempotency
key) is unchanged; item-wise valuation report; concurrency not verified on MySQL.

---
# Phase 3 (suppliers and purchasing, backend) - added in the third delivery
Run `npm run db:migrate` again (applies 003).

- Supplier: unique code (auto SUP-000001 or typed), business name, multiple types (`GET /suppliers/types` lists
  defaults; any code is accepted), payment terms, notes, opening money balance AND opening fine-metal balance,
  GSTIN/PAN format checks. Opening balances are not editable after creation (correct via an adjustment).
- Append-only `supplier_ledger_entries`; balance = opening + sum of entries. The old cached `supplier_ledgers` row is
  refreshed from the entries so existing screens keep working.
- Purchases: supplier invoice no./date (duplicate invoice from the same supplier refused), `purchase_kind`,
  `paid_amount`/`payment_status`, link to a metal lot. Approving twice cannot double-post (idempotent).
- `POST /purchases/:id/payments` (cannot exceed the amount still due), `POST /suppliers/:id/payments` (advance),
  `POST /suppliers/:id/adjustments` (debit/credit note, reason required), `GET /suppliers/:id/ledger` (running balance).
- `POST /purchases/:id/receive-metal`: raw bullion goes into a metal lot with purity, fine weight and cost; once only;
  blocks the old design-based receipt for the same purchase so stock cannot be counted twice.
- `POST /purchases/:id/returns` (partial or full, by weight): reverses lot stock and the supplier account in one
  transaction; cannot exceed what was received or what is still in stock; idempotent.

Not done in Phase 3: item-wise return of ready-made jewellery; piece-level ready-made inward screen (tags/HUID per
piece) beyond the existing receive-into-inventory; purchase order / goods-receipt document states; any frontend
screens for supplier ledger, payments or returns.

---
# Phase 4 (karigar and manufacturing, backend) - fourth delivery
Run `npm run db:migrate` again (applies 004).

- Karigar master (`/api/karigars`): unique code, specialization, labour rate + type (per gram / per piece / fixed), agreed
  commercial wastage %, tolerated physical-loss %, payment terms, opening money and fine-metal balances.
- Issue challan (`POST /karigars/issues`): moves lot metal AVAILABLE -> WITH_KARIGAR (holder = that karigar, ownership
  unchanged), records fine weight and a SNAPSHOT of the agreed labour/wastage terms.
- Receipt (`POST /karigars/issues/:id/receipts`), partial receipts supported. Reconciliation is in FINE metal:
  outstanding = issued fine - finished fine - recoverable scrap fine - approved loss. Alloy added is recorded but never
  counted as fine, so 24K -> 22K conversion cannot hide a shortage. Physical loss, recoverable scrap (comes back as its own
  SCRAP lot), commercial wastage (owed TO the karigar) and labour are four separate postings.
  Loss above the karigar's tolerance needs `approve_over_tolerance` AND an ADMIN/MANAGER role and a reason.
  Finished pieces become tagged items (PIECE or BULK) in the same transaction. A REWORK/REJECTED inspection is recorded
  but moves no metal and creates no stock.
- Closing a challan with metal outstanding needs an approved shortage with a reason (liability stays on the karigar).
- Karigar ledger (append-only; money + fine metal), payments / advances / recoveries (payment cannot exceed what is
  owed), ledger-only adjustments (reason required), karigar-wise metal report cross-checked against open challans.
- Piece-wise issue (`/karigars/piece-issues`): an existing tagged item goes out for repair/polish/resize/etc. (status
  IN_REPAIR, same Item row), comes back with condition/weight and labour charged.

Not done in Phase 4: unified "manufacturing order" document (target purity/weight, customer order link, metal supplied by
karigar) - the older ManufacturingOrder module still exists unchanged beside the new challan flow; scrap lots are created at
zero cost; converting a metal shortage into cash is a manual ledger adjustment, not an automatic valuation; no frontend
screens for any of this.

---
# Phase 5 (old gold and refining, backend) - fifth delivery
Run `npm run db:migrate` again (applies 005).

- `POST /api/old-gold` (kind BUYBACK | EXCHANGE): per item gross, stone/other deduction, assessed weight, TESTED purity (required,
  never defaulted), fine weight, rate basis (fine gram or assessed gram), valuation; shop-level agreed deductions; final amount;
  payment (buy-back) or exchange credit (exchange). Each item becomes its own OLD_METAL lot (never a saleable Item).
  Idempotent on `request_id`. Cancel reverses the stock receipt and is refused if credit was used or the metal has moved on.
- Exchange credit is a SETTLEMENT adjustment: `POST /old-gold/:id/consume` (bounded by the credit left, idempotent, append-only
  record). It never changes a sale's taxable value; GST treatment belongs to billing (Phase 6) and needs your accountant's rule.
- ID proof: fields are stored; set `OLD_GOLD_ID_REQUIRED_ABOVE=<amount>` to enforce it above a threshold. Not enforced by default
  because the legal threshold is not something this code should guess.
- Refining (`/api/refining`): send one or more lots (same metal) to a refiner (UNDER_REFINING, holder REFINER); partial receipts
  produce a REFINED lot and/or a SCRAP lot; fine reconciliation = issued - refined - scrap - approved loss; loss needs a reason and
  a manager/admin; refiner charges post to the supplier ledger if a supplier is linked; output lots inherit source cost + charges;
  closing with metal outstanding needs a reasoned manager approval. Traceability both ways: `/old-gold/:id/trace`, `/refining/:id/trace`.

Not done in Phase 5: customer ledger / customer-side statement (Phase 8); payout of unused exchange credit; part-payment follow-up on a
buy-back; any frontend screens.

---
# Phase 6 (sales, GST invoice, estimates, payments, returns, backend) - sixth delivery
Run `npm run db:migrate` again (applies 006).

- Refactor: the old `createSale` body is now `postSale()` (+ `priceLine()` for pricing). The POS and estimate conversion call the
  same function, so there is exactly ONE place that deducts stock. Behaviour of an ordinary sale is unchanged (verified by test).
- GST: NO rates are built in. `tax_rules` (`/api/tax-rules`) are effective-dated, per metal / HSN, entered by the shop. With no
  matching rule the pricing profile's gst_percent applies exactly as before. Overlapping active rules are refused.
  CGST+SGST vs IGST is split from branch.state_code vs place of supply (customer state, else an explicit override, else the shop's
  own state for a walk-in - CONFIRM THIS DEFAULT WITH YOUR ACCOUNTANT). The split never changes the total.
- Documents: TAX_INVOICE (BILL- series) and BILL_OF_SUPPLY (BOS- series, no GST, manager/admin only - legal question, see report),
  estimates (EST-), credit notes (CN-). HSN can be set per design (`hsn_code`, default 7113 as before); HUID is on the invoice payload.
- Settlement is recorded, not asserted by the client: `sale_payments` (append-only RECEIPT / REFUND / REVERSAL), split payments,
  `customer_advance_entries` (append-only), exchange credit (settlement only - never reduces taxable value or GST).
  `paid_amount`, `payment_status`, due and overpaid are derived from those records.
  Legacy POS calls still work: payment_status PAID (default) = one CASH receipt for the total; UNPAID = none;
  PARTIAL now REQUIRES paid_amount (it used to be accepted with no amount).
- Estimates: create / edit / send / cancel / requote / convert. No stock, payment or book entry until conversion. Conversion locks the
  estimate, re-validates stock, re-prices (rates + GST), refuses if the total moved unless `confirm_price_change`, refuses if expired
  unless `allow_expired`, links the sale, and can only happen once. Full append-only history.
- Returns and cancellation: item-wise / quantity-wise returns with a credit note (GST pro rata, CGST/SGST/IGST split), exact stock
  restoration (the last unit takes back exactly what is left), advance restored first, refund or move-to-advance. Cancelling a bill
  (manager/admin, reason, refund decision required) returns every remaining line, restores advance and exchange credit, and keeps the
  invoice and all payments.
- Security fix found while testing: a bill used to be able to sell an item held by ANOTHER branch of the same shop; it now sells only
  its own branch's stock.

Not done / known limits in Phase 6: POS sale creation has no `request_id` idempotency (a double-submitted POS call would sell twice);
a piece sold from a tray returns to stock but is not put back in its tray slot; exchange credit is not auto-restored on a PARTIAL
return (only on cancellation); estimates do not reserve stock; no frontend screens (estimate, payments, returns) and the existing print
layout/PDF is untouched (the invoice payload only gained fields); MySQL concurrency not exercised.

---
# Phase 8 (accounting) + frontend + backend leftovers - seventh delivery
Run `npm run db:migrate` again (applies 007).

## Backend
- Double-entry books: `accounts` (chart created on first use; posting rules point at `system_key`, so accounts can be renamed),
  append-only `journal_entries` / `journal_lines`, per-shop `accounting_settings`. Every entry is balanced to the paisa, idempotent,
  and refused inside a locked period (`lock_date`). Corrections are reversing entries; nothing is edited or deleted.
- AUTO-POSTING (model hooks, same transaction as the business document): sale (one entry: receipts, advance, exchange credit,
  receivable, sales, output CGST/SGST/IGST), later payments / reversals / refunds, customer advance entries, credit notes, supplier
  ledger entries (purchase, payment, advance, return, debit/credit note, refiner charges), karigar entries (labour, payment, advance,
  recovery, adjustment) and old-gold vouchers (reversed when the voucher is cancelled). A locked period or an unbalanced posting rolls
  the sale/payment back too (tested).
- DECISIONS TO CONFIRM WITH YOUR ACCOUNTANT: periodic inventory method (purchases expensed, no automatic cost of goods sold, because
  finished pieces carry no cost - enter a period-end stock journal using the stock valuation report); Input GST on purchases is claimed
  only if `claim_input_gst` is switched on, otherwise it is part of the purchase cost; walk-in place of supply defaults to the shop's state.
- Reports: trial balance (as at a date), journals, account ledger, cash book / bank book, customer / supplier / karigar ledger,
  outstanding receivables and payables, GST summary, profit and loss, balance sheet, books-vs-sub-ledger reconciliation (flags, never
  hides; records created before the books existed are reported as "unposted"), audit log, finished-stock report, raw-metal valuation at cost.
- POS idempotency: `request_id` on a bill returns the first bill instead of selling twice (also under a unique index for simultaneous submits).
- `collect_balance_mode`: after exchange credit / advance, the server collects exactly the remaining balance.
- Bug fixes found while building this: a bill-level discount was ignored on returns (a full return could refund more than the bill total);
  stock report gross weight read the wrong field.

## Frontend (all new screens use the existing design system)
- Billing: payment choice (full / part / credit + mode), exchange credit and customer advance, one `request_id` per bill.
- Invoices: "Payments & returns" (payments, reversal, returns / credit notes, refund or move to advance, cancel bill).
- Estimates, Old Gold, Metal Stock + Refining, Karigars & Challans (master, issue, receive with fine-metal reconciliation, piece jobs,
  settlement), Supplier account & payments (inside Suppliers), Accounts (trial balance, journals incl. manual entry and reversal, ledgers,
  books, outstanding, GST / P&L / balance sheet, reconciliation, stock reports, audit trail, settings / period lock).
- Verified by: production build, lint (0 errors) and a server-render smoke test of every new / changed page. NOT verified by a browser run.

## Finished-jewellery stock ledger (added in the same delivery)
- New `GET /api/accounting/stock/integrity`: for every item, the stored stock (wholesale + tray) must equal the sum of its StockMovement
  rows at the branch that holds it. It reports differences, never auto-corrects, and is shown in Accounts > Stock reports.
- Writing it exposed ledger gaps, now fixed: stock transfers (initiate / receive / reject / cancel) wrote NO movements; lot merges wrote none;
  moving bulk stock to a tray wrote only the "out" side. Transfer rejection used to lose tray pieces that travelled with the split - fixed.
  Receiving a transfer without a destination returned 500; it is now a 400.
- Daily stock report: lot merges and rejected-transfer returns are reported as "other", not as additions; transfers out now reduce closing.

## Still not done
The finished-jewellery movement rows still carry no fine weight, cost or idempotency key (the integrity check proves the balances, not the
valuation; finished pieces have no recorded cost); item-wise purchase return
of ready-made jewellery and a piece-level ready-made inward screen; unified manufacturing-order document; tray-slot restoration when a
tray piece is returned; estimate stock reservation; PDF (the existing print layout is untouched, the invoice payload only gained
fields); MySQL concurrency never exercised (tests use SQLite).
