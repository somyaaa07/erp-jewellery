// models/customer.js
export default (sequelize, DataTypes) => {
  const Customer = sequelize.define('Customer', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    name: { type: DataTypes.STRING, allowNull: false },
    phone: { type: DataTypes.STRING, allowNull: false },
    email: { type: DataTypes.STRING, allowNull: true },
    address: { type: DataTypes.STRING, allowNull: true },
    gstin: { type: DataTypes.STRING, allowNull: true },
    opening_balance: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    current_balance: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    credit_limit: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    pan_number: { type: DataTypes.STRING(20), allowNull: true },
    id_proof_type: { type: DataTypes.STRING(30), allowNull: true }, // AADHAAR, VOTER_ID, PASSPORT, DRIVING_LICENSE
    id_proof_number: { type: DataTypes.STRING(50), allowNull: true },
    is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
  }, {
    tableName: 'customers',
    indexes: [{ unique: true, fields: ['tenant_id', 'phone'] }],
  });

  Customer.associate = (models) => {
    Customer.hasMany(models.Sale, { foreignKey: 'customer_id' });
    Customer.hasMany(models.StockReservation, { foreignKey: 'reserved_for_customer_id' });
    Customer.hasMany(models.RepairOrder, { foreignKey: 'customer_id' });
    Customer.hasMany(models.OldGoldEntry, { foreignKey: 'customer_id' });
    Customer.hasMany(models.SaleReturn, { foreignKey: 'customer_id' });
  };

  return Customer;
};
