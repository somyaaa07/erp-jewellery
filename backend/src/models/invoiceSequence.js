// models/invoiceSequence.js
// Transaction-safe sequential counter for invoices, credit notes, and receipts.
// Scoped uniquely by tenant, branch, financial year, and document series.

export default (sequelize, DataTypes) => {
  const InvoiceSequence = sequelize.define(
    'InvoiceSequence',
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      financial_year: { type: DataTypes.STRING(10), allowNull: false }, // e.g., "26-27"
      series: {
        type: DataTypes.ENUM('INV', 'BILL', 'RET', 'REC'),
        allowNull: false,
        defaultValue: 'INV',
      },
      prefix: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'INV' },
      current_number: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      padding: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 4 },
    },
    {
      tableName: 'invoice_sequences',
      indexes: [
        {
          unique: true,
          fields: ['tenant_id', 'branch_id', 'financial_year', 'series'],
        },
      ],
    }
  );

  InvoiceSequence.associate = (models) => {
    InvoiceSequence.belongsTo(models.Branch, { foreignKey: 'branch_id' });
  };

  return InvoiceSequence;
};
