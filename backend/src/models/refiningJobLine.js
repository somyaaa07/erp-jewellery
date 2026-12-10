// models/refiningJobLine.js - one source lot inside a refining job; tracks what is still at the refiner.
export default (sequelize, DataTypes) => {
  const RefiningJobLine = sequelize.define('RefiningJobLine', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    job_id: { type: DataTypes.INTEGER, allowNull: false },
    lot_id: { type: DataTypes.INTEGER, allowNull: false },
    purity_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    gross_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    fine_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    outstanding_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    outstanding_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
  }, { tableName: 'refining_job_lines', indexes: [{ name: 'ix_refining_lines_job', fields: ['job_id'] }] });
  return RefiningJobLine;
};
