// models/karigar.js - karigar (artisan) master. Replaces the free-text karigar name for new documents.
export default (sequelize, DataTypes) => {
  const Karigar = sequelize.define('Karigar', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    code: { type: DataTypes.STRING(30), allowNull: false },
    name: { type: DataTypes.STRING, allowNull: false },
    phone: { type: DataTypes.STRING, allowNull: true },
    email: { type: DataTypes.STRING, allowNull: true },
    address: { type: DataTypes.STRING, allowNull: true },
    specialization: { type: DataTypes.STRING, allowNull: true },
    labour_rate: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    labour_rate_type: { type: DataTypes.ENUM('PER_GRAM', 'PER_PIECE', 'FIXED'), allowNull: false, defaultValue: 'PER_GRAM' },
    // Commercial wastage (ghat) the shop agreed to pay the karigar, as % of finished fine metal.
    // This is a CHARGE; it is not the same thing as physical loss.
    wastage_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    // Physical process loss the shop tolerates without special approval, as % of the issued fine metal.
    max_loss_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    payment_terms: { type: DataTypes.STRING, allowNull: true },
    // + we owe the karigar money / - the karigar owes us.
    opening_balance: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    // + the karigar owes us fine metal.
    opening_metal_balance_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
  }, {
    tableName: 'karigars',
    indexes: [{ name: 'uq_karigars_tenant_code', unique: true, fields: ['tenant_id', 'code'] }],
  });
  return Karigar;
};
