// models/refiningJob.js - metal sent to a refiner, with the lots it came from (lines) and what came back (receipts).
export default (sequelize, DataTypes) => {
  const RefiningJob = sequelize.define('RefiningJob', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    job_number: { type: DataTypes.STRING(40), allowNull: false },
    refiner_name: { type: DataTypes.STRING, allowNull: false },
    supplier_id: { type: DataTypes.INTEGER, allowNull: true },
    issue_date: { type: DataTypes.DATEONLY, allowNull: false },
    issued_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    issued_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    outstanding_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    charges_total: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    status: { type: DataTypes.ENUM('ISSUED', 'PARTIAL', 'SHORTAGE_APPROVED', 'CLOSED'), allowNull: false, defaultValue: 'ISSUED' },
    closure_note: { type: DataTypes.STRING, allowNull: true },
    notes: { type: DataTypes.STRING, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'refining_jobs',
    indexes: [{ name: 'uq_refining_job_number', unique: true, fields: ['tenant_id', 'job_number'] }],
  });
  return RefiningJob;
};
