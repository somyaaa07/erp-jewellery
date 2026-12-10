// models/account.js - chart of accounts, per shop. `system_key` is what the auto-posting rules point at, so an account can be
// renamed or renumbered without breaking posting. Custom accounts have no system_key.
export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];
export default (sequelize, DataTypes) => {
  const Account = sequelize.define('Account', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    code: { type: DataTypes.STRING(20), allowNull: false },
    name: { type: DataTypes.STRING, allowNull: false },
    type: { type: DataTypes.ENUM(...ACCOUNT_TYPES), allowNull: false },
    // true: the normal balance is a debit (assets, expenses, contra-income such as sales returns)
    debit_normal: { type: DataTypes.BOOLEAN, allowNull: false },
    system_key: { type: DataTypes.STRING(40), allowNull: true },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  }, {
    tableName: 'accounts',
    indexes: [
      { name: 'uq_accounts_tenant_code', unique: true, fields: ['tenant_id', 'code'] },
      { name: 'uq_accounts_tenant_key', unique: true, fields: ['tenant_id', 'system_key'] },
    ],
  });
  return Account;
};
