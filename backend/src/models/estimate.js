// models/estimate.js - provisional price quotation. Creating, editing or printing one NEVER touches stock or books.
export default (sequelize, DataTypes) => {
  const Estimate = sequelize.define('Estimate', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    estimate_number: { type: DataTypes.STRING(40), allowNull: false },
    estimate_date: { type: DataTypes.DATEONLY, allowNull: false },
    valid_until: { type: DataTypes.DATEONLY, allowNull: true },
    customer_id: { type: DataTypes.INTEGER, allowNull: true },
    customer_name: { type: DataTypes.STRING, allowNull: true },
    status: { type: DataTypes.ENUM('DRAFT', 'SENT', 'CONVERTED', 'CANCELLED'), allowNull: false, defaultValue: 'DRAFT' },
    subtotal_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    discount_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    gst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    total_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    notes: { type: DataTypes.TEXT, allowNull: true },
    converted_sale_id: { type: DataTypes.INTEGER, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'estimates',
    indexes: [{ name: 'uq_estimates_number', unique: true, fields: ['tenant_id', 'estimate_number'] }],
  });
  return Estimate;
};
