// utils/documentNumber.js
// Gap-free-per-attempt, collision-free document numbers: PO-000001, INV-000001, ...
// MUST be called with the caller's open transaction so that a rolled-back document does not
// burn a number and two concurrent requests serialise on the sequence row.
import db from '../models/index.js';

export async function nextDocumentNumber({ tenant_id, doc_type, prefix, transaction }) {
  const { DocumentSequence } = db;
  const lock = transaction ? transaction.LOCK.UPDATE : undefined;
  const find = () => DocumentSequence.findOne({ where: { tenant_id, doc_type }, transaction, lock });

  let seq = await find();
  if (!seq) {
    try {
      seq = await DocumentSequence.create({ tenant_id, doc_type, last_number: 0 }, { transaction });
    } catch (err) {
      // Another request created the row first (unique index) - read theirs and lock it.
      seq = await find();
      if (!seq) throw err;
    }
  }
  seq.last_number = Number(seq.last_number) + 1;
  await seq.save({ transaction });
  return `${prefix}-${String(seq.last_number).padStart(6, '0')}`;
}
