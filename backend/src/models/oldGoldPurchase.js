// models/oldGoldPurchase.js - voucher for old jewellery bought from a customer, either as a plain buy-back
// or as an exchange against a new purchase. Valuation and the money payable are the SHOP'S figures; GST on
// any new sale is NOT reduced by this voucher (it is a settlement adjustment, see oldGoldCreditUse).
export default (sequelize, DataTypes) => {
  const OldGoldPurchase = sequelize.define('OldGoldPurchase', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    voucher_number: { type: DataTypes.STRING(40), allowNull: false },
    request_key: { type: DataTypes.STRING(120), allowNull: true },
    purchase_date: { type: DataTypes.DATEONLY, allowNull: false },
    kind: { type: DataTypes.ENUM('BUYBACK', 'EXCHANGE'), allowNull: false },
    customer_id: { type: DataTypes.INTEGER, allowNull: true },
    customer_name: { type: DataTypes.STRING, allowNull: false },
    customer_phone: { type: DataTypes.STRING, allowNull: true },
    total_gross_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    total_assessed_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    total_fine_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    gross_valuation: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    agreed_deductions: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    final_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    // BUYBACK: money paid out now. EXCHANGE: normally 0 - the value is kept as exchange credit.
    payment_mode: { type: DataTypes.ENUM('CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'), allowNull: true },
    paid_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    credit_used: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    testing_remarks: { type: DataTypes.STRING, allowNull: true },
    id_document_type: { type: DataTypes.STRING(40), allowNull: true },
    id_document_ref: { type: DataTypes.STRING(80), allowNull: true },
    status: { type: DataTypes.ENUM('POSTED', 'CANCELLED'), allowNull: false, defaultValue: 'POSTED' },
    cancel_reason: { type: DataTypes.STRING, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'old_gold_purchases',
    indexes: [
      { name: 'uq_old_gold_voucher', unique: true, fields: ['tenant_id', 'voucher_number'] },
      { name: 'uq_old_gold_request', unique: true, fields: ['tenant_id', 'request_key'] },
    ],
  });
  return OldGoldPurchase;
};
