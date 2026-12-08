// models/salePayment.js
// Records individual payment split transactions for a sale.
// Supports CASH, CARD, UPI, ADVANCE, CREDIT, CHEQUE, BANK_TRANSFER, EXCHANGE.

export default (sequelize, DataTypes) => {
  const SalePayment = sequelize.define(
    'SalePayment',
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      sale_id: { type: DataTypes.INTEGER, allowNull: false },
      payment_method: {
        type: DataTypes.ENUM(
          'CASH',
          'CARD',
          'UPI',
          'ADVANCE',
          'CREDIT',
          'CHEQUE',
          'BANK_TRANSFER',
          'EXCHANGE'
        ),
        allowNull: false,
        defaultValue: 'CASH',
      },
      amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
      payment_date: {
        type: DataTypes.DATEONLY,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      reference_number: { type: DataTypes.STRING, allowNull: true },
      card_network: { type: DataTypes.STRING, allowNull: true }, // VISA, MASTERCARD, RUPAY, AMEX
      card_last4: { type: DataTypes.STRING(4), allowNull: true },
      upi_vpa: { type: DataTypes.STRING, allowNull: true },
      bank_name: { type: DataTypes.STRING, allowNull: true },
      notes: { type: DataTypes.STRING, allowNull: true },
      created_by: { type: DataTypes.INTEGER, allowNull: true },
    },
    {
      tableName: 'sale_payments',
      indexes: [
        { fields: ['tenant_id', 'sale_id'] },
        { fields: ['tenant_id', 'branch_id', 'payment_date'] },
        { fields: ['payment_method'] },
      ],
    }
  );

  SalePayment.associate = (models) => {
    SalePayment.belongsTo(models.Sale, { foreignKey: 'sale_id' });
    SalePayment.belongsTo(models.User, { foreignKey: 'created_by', as: 'cashier' });
  };

  return SalePayment;
};
