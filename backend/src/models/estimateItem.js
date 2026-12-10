// models/estimateItem.js - one quoted line (what was selected + the price quoted at the time).
export default (sequelize, DataTypes) => {
  const EstimateItem = sequelize.define('EstimateItem', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    estimate_id: { type: DataTypes.INTEGER, allowNull: false },
    item_id: { type: DataTypes.INTEGER, allowNull: false },
    source: { type: DataTypes.ENUM('TRAY', 'WHOLESALE'), allowNull: false, defaultValue: 'TRAY' },
    quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    weight_removed: { type: DataTypes.DECIMAL(10, 3), allowNull: true },
    description: { type: DataTypes.STRING, allowNull: true },
    quoted_gold_rate: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
    quoted_net_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: true },
    quoted_gold_value: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    quoted_making: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    quoted_wastage: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    quoted_stone: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    quoted_gst: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    quoted_total: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
  }, { tableName: 'estimate_items', indexes: [{ name: 'ix_estimate_items_est', fields: ['estimate_id'] }] });
  return EstimateItem;
};
