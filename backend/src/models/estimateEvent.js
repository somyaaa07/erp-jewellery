// models/estimateEvent.js - append-only history of an estimate (created, edited, sent, converted, cancelled...).
export default (sequelize, DataTypes) => {
  const EstimateEvent = sequelize.define('EstimateEvent', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    estimate_id: { type: DataTypes.INTEGER, allowNull: false },
    event: { type: DataTypes.STRING(30), allowNull: false },
    note: { type: DataTypes.STRING, allowNull: true },
    data: { type: DataTypes.JSON, allowNull: true },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'estimate_events', updatedAt: false, indexes: [{ name: 'ix_estimate_events_est', fields: ['estimate_id'] }],
    hooks: {
      beforeUpdate: () => { throw new Error('Estimate history is append-only.'); },
      beforeDestroy: () => { throw new Error('Estimate history is append-only.'); },
      beforeBulkUpdate: () => { throw new Error('Estimate history is append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Estimate history is append-only.'); },
    },
  });
  return EstimateEvent;
};
