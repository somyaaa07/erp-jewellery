// models/accountingSetting.js - one row per shop. Posting behaviour that is the shop's / accountant's decision, not the code's.
export default (sequelize, DataTypes) => {
  const AccountingSetting = sequelize.define('AccountingSetting', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    // Is GST on purchases claimable as Input GST? false = the tax is treated as part of the purchase cost.
    claim_input_gst: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Financial-period control: nothing may be posted dated on/before this day.
    lock_date: { type: DataTypes.DATEONLY, allowNull: true },
  }, { tableName: 'accounting_settings', indexes: [{ name: 'uq_accounting_settings_tenant', unique: true, fields: ['tenant_id'] }] });
  return AccountingSetting;
};
