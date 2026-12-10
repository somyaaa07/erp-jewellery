// models/metalMovement.js
// APPEND-ONLY ledger of metal movements. This is the single source of truth for raw-metal stock.
//
// Each row moves `gross_weight` (and the matching fine weight) of one lot from a "from" bucket to a
// "to" bucket. A bucket is (state, location, holder). from_* all NULL = metal enters the books
// (receipt / opening / positive adjustment). to_* all NULL = metal leaves them (consumption /
// loss / negative adjustment). The balance of a bucket is  sum(in) - sum(out).
//
// Rows are never edited or deleted; a mistake is corrected with a REVERSAL / ADJUSTMENT row.
export const STOCK_STATES = ['AVAILABLE', 'RESERVED', 'WITH_KARIGAR', 'UNDER_REFINING', 'IN_TRANSIT', 'QUARANTINED', 'CONSUMED'];
export const HOLDER_TYPES = ['SHOP', 'KARIGAR', 'REFINER', 'SUPPLIER', 'CUSTOMER'];

export default (sequelize, DataTypes) => {
  const MetalMovement = sequelize.define('MetalMovement', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    lot_id: { type: DataTypes.INTEGER, allowNull: false },
    movement_type: {
      type: DataTypes.ENUM('OPENING', 'RECEIPT', 'ISSUE', 'RETURN', 'TRANSFER', 'STATE_CHANGE', 'ADJUSTMENT', 'CONSUMPTION', 'REVERSAL'),
      allowNull: false,
    },
    gross_weight: { type: DataTypes.DECIMAL(14, 3), allowNull: false },
    fine_weight: { type: DataTypes.DECIMAL(14, 3), allowNull: true },
    cost_value: { type: DataTypes.DECIMAL(16, 2), allowNull: false, defaultValue: 0 },

    from_state: { type: DataTypes.ENUM(...STOCK_STATES), allowNull: true },
    from_location_id: { type: DataTypes.INTEGER, allowNull: true },
    from_holder_type: { type: DataTypes.ENUM(...HOLDER_TYPES), allowNull: true },
    from_holder_ref: { type: DataTypes.STRING(120), allowNull: true },
    to_state: { type: DataTypes.ENUM(...STOCK_STATES), allowNull: true },
    to_location_id: { type: DataTypes.INTEGER, allowNull: true },
    to_holder_type: { type: DataTypes.ENUM(...HOLDER_TYPES), allowNull: true },
    to_holder_ref: { type: DataTypes.STRING(120), allowNull: true },

    doc_type: { type: DataTypes.STRING(40), allowNull: true },
    doc_id: { type: DataTypes.INTEGER, allowNull: true },
    // Posting the same business event twice returns the first movement instead of duplicating it.
    idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
    reverses_id: { type: DataTypes.INTEGER, allowNull: true },
    reason: { type: DataTypes.STRING, allowNull: true },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
    moved_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  }, {
    tableName: 'metal_movements',
    updatedAt: false,
    indexes: [
      { name: 'uq_metal_movements_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] },
      { name: 'ix_metal_movements_lot', fields: ['lot_id'] },
      { name: 'ix_metal_movements_doc', fields: ['tenant_id', 'doc_type', 'doc_id'] },
    ],
    hooks: {
      beforeUpdate: () => { throw new Error('Metal movements are append-only and cannot be edited. Post a reversal instead.'); },
      beforeDestroy: () => { throw new Error('Metal movements are append-only and cannot be deleted. Post a reversal instead.'); },
      beforeBulkUpdate: () => { throw new Error('Metal movements are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Metal movements are append-only.'); },
    },
  });
  return MetalMovement;
};
