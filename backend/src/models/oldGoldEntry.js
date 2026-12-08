// models/oldGoldEntry.js
// Records old gold receipts / exchange evaluations brought in by customers.
// Old gold is kept in a separate traceable inventory/valuation state and credited towards a sale.

export default (sequelize, DataTypes) => {
  const OldGoldEntry = sequelize.define(
    'OldGoldEntry',
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      sale_id: { type: DataTypes.INTEGER, allowNull: true }, // Linked sale if used as exchange
      customer_id: { type: DataTypes.INTEGER, allowNull: true },
      receipt_number: { type: DataTypes.STRING, allowNull: false },
      entry_date: {
        type: DataTypes.DATEONLY,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      metal_type: {
        type: DataTypes.ENUM('GOLD', 'SILVER', 'PLATINUM'),
        allowNull: false,
        defaultValue: 'GOLD',
      },
      description: { type: DataTypes.STRING, allowNull: true }, // e.g. "Old gold chain with pendant"
      gross_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false },
      purity: { type: DataTypes.STRING, allowNull: false }, // e.g. "22K", "18K", "91.6"
      stone_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false, defaultValue: 0 },
      net_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false },
      melting_loss_percent: {
        type: DataTypes.DECIMAL(5, 2),
        allowNull: false,
        defaultValue: 0,
      },
      melting_loss_weight: {
        type: DataTypes.DECIMAL(10, 3),
        allowNull: false,
        defaultValue: 0,
      },
      pure_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false }, // calculated fine weight
      rate_per_gram: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      calculated_value: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      deduction_amount: { type: DataTypes.DECIMAL(12, 2), defaultValue: 0 },
      final_credit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      status: {
        type: DataTypes.ENUM('RECEIVED', 'CREDITED_TO_SALE', 'PROCESSED_TO_SCRAP', 'REJECTED'),
        allowNull: false,
        defaultValue: 'RECEIVED',
      },
      customer_acknowledgement: { type: DataTypes.BOOLEAN, defaultValue: true },
      notes: { type: DataTypes.STRING, allowNull: true },
      created_by: { type: DataTypes.INTEGER, allowNull: true },
    },
    {
      tableName: 'old_gold_entries',
      indexes: [
        { unique: true, fields: ['tenant_id', 'receipt_number'] },
        { fields: ['tenant_id', 'sale_id'] },
        { fields: ['tenant_id', 'customer_id'] },
        { fields: ['tenant_id', 'branch_id', 'entry_date'] },
      ],
    }
  );

  OldGoldEntry.associate = (models) => {
    OldGoldEntry.belongsTo(models.Sale, { foreignKey: 'sale_id' });
    OldGoldEntry.belongsTo(models.Customer, { foreignKey: 'customer_id' });
    OldGoldEntry.belongsTo(models.User, { foreignKey: 'created_by', as: 'evaluator' });
  };

  return OldGoldEntry;
};
