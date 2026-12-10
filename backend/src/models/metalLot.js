// models/metalLot.js
// One lot of raw metal: bought bullion, raw gold/silver, scrap, old gold or refined metal.
// A lot has ONE purity for its whole life. The quantity sitting in a lot is NOT stored here: it is
// the sum of its ledger movements (see metalMovement.js / utils/metalLedger.js).
export default (sequelize, DataTypes) => {
  const MetalLot = sequelize.define('MetalLot', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    lot_no: { type: DataTypes.STRING(40), allowNull: false },
    metal_type: { type: DataTypes.ENUM('GOLD', 'SILVER', 'PLATINUM', 'OTHER'), allowNull: false },
    material_class: { type: DataTypes.ENUM('BULLION', 'RAW', 'SCRAP', 'OLD_METAL', 'REFINED'), allowNull: false, defaultValue: 'RAW' },
    purity_code: { type: DataTypes.STRING(20), allowNull: true },
    // Fineness used for fine-weight maths. Taken from the shop's PurityMaster or typed explicitly;
    // never guessed from the purity label. NULL means "fine weight not tracked for this lot".
    purity_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    cost_per_gram: { type: DataTypes.DECIMAL(14, 4), allowNull: false, defaultValue: 0 },
    source_type: { type: DataTypes.STRING(40), allowNull: true }, // 'OPENING', 'PURCHASE', 'OLD_GOLD', 'REFINING', 'MANUAL'
    source_id: { type: DataTypes.INTEGER, allowNull: true },
    remarks: { type: DataTypes.STRING, allowNull: true },
  }, {
    tableName: 'metal_lots',
    indexes: [{ name: 'uq_metal_lots_tenant_lot_no', unique: true, fields: ['tenant_id', 'lot_no'] },
      { name: 'ix_metal_lots_tenant_branch', fields: ['tenant_id', 'branch_id'] }],
  });
  MetalLot.associate = (models) => {
    MetalLot.hasMany(models.MetalMovement, { foreignKey: 'lot_id' });
  };
  return MetalLot;
};
