// models/goldRate.js
// The daily gold/silver rate. Every change inserts a new row - old rows are never deleted or updated,
// so history is preserved and old invoices are never affected.
export default (sequelize, DataTypes) => {
  const GoldRate = sequelize.define('GoldRate', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: true }, // null = tenant-wide rate
    rate_date: { type: DataTypes.DATEONLY, allowNull: false },
    metal_type: { type: DataTypes.ENUM('GOLD', 'SILVER', 'PLATINUM', 'BANDHEL'), allowNull: false },
    purity: { type: DataTypes.STRING, allowNull: false }, // '22K','18K','24K','92.5'
    rate_per_gram: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
    is_locked: { type: DataTypes.BOOLEAN, defaultValue: false },
    locked_by: { type: DataTypes.INTEGER, allowNull: true },
    locked_at: { type: DataTypes.DATE, allowNull: true },
    correction_reason: { type: DataTypes.STRING, allowNull: true },
  }, {
    tableName: 'gold_rates',
    indexes: [{ fields: ['tenant_id', 'metal_type', 'purity', 'rate_date'] }],
  });

  GoldRate.associate = (models) => {
    GoldRate.belongsTo(models.User, { foreignKey: 'created_by', as: 'creator' });
    GoldRate.belongsTo(models.User, { foreignKey: 'locked_by', as: 'locker' });
    GoldRate.belongsTo(models.Branch, { foreignKey: 'branch_id' });
  };

  return GoldRate;
};
