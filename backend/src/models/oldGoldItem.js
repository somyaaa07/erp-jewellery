// models/oldGoldItem.js - one assessed item of an old-gold voucher; each becomes its own OLD_METAL lot.
export default (sequelize, DataTypes) => {
  const OldGoldItem = sequelize.define('OldGoldItem', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    purchase_id: { type: DataTypes.INTEGER, allowNull: false },
    description: { type: DataTypes.STRING, allowNull: false },
    metal_type: { type: DataTypes.ENUM('GOLD', 'SILVER', 'PLATINUM', 'OTHER'), allowNull: false },
    gross_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    deduction_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    assessed_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    tested_purity_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    fine_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    rate_basis: { type: DataTypes.ENUM('FINE_GRAM', 'ASSESSED_GRAM'), allowNull: false },
    rate_per_gram: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    valuation: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    metal_lot_id: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'old_gold_items',
    indexes: [{ name: 'ix_old_gold_items_purchase', fields: ['purchase_id'] }],
  });
  return OldGoldItem;
};
