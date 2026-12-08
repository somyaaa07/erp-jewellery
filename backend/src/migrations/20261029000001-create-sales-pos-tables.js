// backend/src/migrations/20261029000001-create-sales-pos-tables.js
/**
 * Migration: Create Sales POS Tables and Columns
 *
 * 1. Creates `sale_payments` table for split payment recording (Cash, Card, UPI, Advance, Credit).
 * 2. Creates `old_gold_entries` table for customer scrap gold exchange evaluation and credits.
 * 3. Creates `sale_returns` and `sale_return_items` tables for immutable sales returns/exchanges.
 * 4. Creates `tenant_tax_settings` table for configurable GST and tax rules per tenant.
 * 5. Creates `invoice_sequences` table for transaction-safe gap-free sequential invoice numbering.
 * 6. Adds missing nullable/default columns to `sales`, `gold_rates`, and `customers`.
 */

export const up = async (queryInterface, Sequelize) => {
  const { DataTypes } = Sequelize;
  const sequelize = queryInterface.sequelize;

  // Helper to add column only if missing
  async function addColumnIfMissing(table, column, def) {
    try {
      const description = await queryInterface.describeTable(table);
      if (!description[column]) {
        await queryInterface.addColumn(table, column, def);
        console.log(`+ Added column ${table}.${column}`);
      }
    } catch (err) {
      console.warn(`Warning checking/adding ${table}.${column}:`, err.message);
    }
  }

  // 1. Create `sale_payments` table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`sale_payments\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`tenant_id\` INT NOT NULL,
      \`branch_id\` INT NOT NULL,
      \`sale_id\` INT NOT NULL,
      \`payment_method\` ENUM('CASH', 'CARD', 'UPI', 'ADVANCE', 'CREDIT', 'CHEQUE', 'BANK_TRANSFER', 'EXCHANGE') NOT NULL DEFAULT 'CASH',
      \`amount\` DECIMAL(14, 2) NOT NULL,
      \`payment_date\` DATE NOT NULL,
      \`reference_number\` VARCHAR(255) NULL,
      \`card_network\` VARCHAR(50) NULL,
      \`card_last4\` VARCHAR(4) NULL,
      \`upi_vpa\` VARCHAR(100) NULL,
      \`bank_name\` VARCHAR(100) NULL,
      \`notes\` VARCHAR(255) NULL,
      \`created_by\` INT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      INDEX \`idx_sp_tenant_sale\` (\`tenant_id\`, \`sale_id\`),
      INDEX \`idx_sp_tenant_branch_date\` (\`tenant_id\`, \`branch_id\`, \`payment_date\`),
      INDEX \`idx_sp_method\` (\`payment_method\`),
      CONSTRAINT \`fk_sp_sale\` FOREIGN KEY (\`sale_id\`) REFERENCES \`sales\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // 2. Create `old_gold_entries` table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`old_gold_entries\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`tenant_id\` INT NOT NULL,
      \`branch_id\` INT NOT NULL,
      \`sale_id\` INT NULL,
      \`customer_id\` INT NULL,
      \`receipt_number\` VARCHAR(100) NOT NULL,
      \`entry_date\` DATE NOT NULL,
      \`metal_type\` ENUM('GOLD', 'SILVER', 'PLATINUM') NOT NULL DEFAULT 'GOLD',
      \`description\` VARCHAR(255) NULL,
      \`gross_weight\` DECIMAL(10, 3) NOT NULL,
      \`purity\` VARCHAR(50) NOT NULL,
      \`stone_weight\` DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
      \`net_weight\` DECIMAL(10, 3) NOT NULL,
      \`melting_loss_percent\` DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
      \`melting_loss_weight\` DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
      \`pure_weight\` DECIMAL(10, 3) NOT NULL,
      \`rate_per_gram\` DECIMAL(10, 2) NOT NULL,
      \`calculated_value\` DECIMAL(12, 2) NOT NULL,
      \`deduction_amount\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`final_credit_amount\` DECIMAL(12, 2) NOT NULL,
      \`status\` ENUM('RECEIVED', 'CREDITED_TO_SALE', 'PROCESSED_TO_SCRAP', 'REJECTED') NOT NULL DEFAULT 'RECEIVED',
      \`customer_acknowledgement\` TINYINT(1) NOT NULL DEFAULT 1,
      \`notes\` VARCHAR(255) NULL,
      \`created_by\` INT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE INDEX \`idx_og_tenant_receipt\` (\`tenant_id\`, \`receipt_number\`),
      INDEX \`idx_og_tenant_sale\` (\`tenant_id\`, \`sale_id\`),
      INDEX \`idx_og_tenant_customer\` (\`tenant_id\`, \`customer_id\`),
      INDEX \`idx_og_tenant_branch_date\` (\`tenant_id\`, \`branch_id\`, \`entry_date\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // 3. Create `sale_returns` table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`sale_returns\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`tenant_id\` INT NOT NULL,
      \`branch_id\` INT NOT NULL,
      \`sale_id\` INT NOT NULL,
      \`customer_id\` INT NULL,
      \`return_number\` VARCHAR(100) NOT NULL,
      \`return_date\` DATE NOT NULL,
      \`return_type\` ENUM('RETURN_REFUND', 'EXCHANGE') NOT NULL DEFAULT 'RETURN_REFUND',
      \`replacement_sale_id\` INT NULL,
      \`subtotal_refund\` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
      \`tax_refund\` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
      \`total_refund_amount\` DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
      \`refund_method\` ENUM('CASH', 'UPI', 'BANK_TRANSFER', 'STORE_CREDIT', 'EXCHANGE_CREDIT') NOT NULL DEFAULT 'STORE_CREDIT',
      \`reason\` VARCHAR(255) NOT NULL,
      \`status\` ENUM('DRAFT', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'COMPLETED',
      \`notes\` VARCHAR(255) NULL,
      \`created_by\` INT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE INDEX \`idx_sr_tenant_return\` (\`tenant_id\`, \`return_number\`),
      INDEX \`idx_sr_tenant_sale\` (\`tenant_id\`, \`sale_id\`),
      INDEX \`idx_sr_tenant_customer\` (\`tenant_id\`, \`customer_id\`),
      INDEX \`idx_sr_tenant_branch_date\` (\`tenant_id\`, \`branch_id\`, \`return_date\`),
      CONSTRAINT \`fk_sr_sale\` FOREIGN KEY (\`sale_id\`) REFERENCES \`sales\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // 4. Create `sale_return_items` table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`sale_return_items\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`sale_return_id\` INT NOT NULL,
      \`sale_item_id\` INT NOT NULL,
      \`item_id\` INT NOT NULL,
      \`return_quantity\` INT NOT NULL DEFAULT 1,
      \`return_weight\` DECIMAL(10, 3) NOT NULL,
      \`refund_rate_per_gram\` DECIMAL(10, 2) NOT NULL,
      \`refund_gold_value\` DECIMAL(12, 2) NOT NULL,
      \`refund_making_charge\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`refund_stone_value\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`refund_tax_amount\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`refund_line_total\` DECIMAL(12, 2) NOT NULL,
      \`disposition\` ENUM('RESTOCK', 'DAMAGED', 'SCRAP') NOT NULL DEFAULT 'RESTOCK',
      \`return_reason\` VARCHAR(255) NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      INDEX \`idx_sri_return\` (\`sale_return_id\`),
      INDEX \`idx_sri_sale_item\` (\`sale_item_id\`),
      INDEX \`idx_sri_item\` (\`item_id\`),
      CONSTRAINT \`fk_sri_return\` FOREIGN KEY (\`sale_return_id\`) REFERENCES \`sale_returns\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // 5. Create `tenant_tax_settings` table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`tenant_tax_settings\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`tenant_id\` INT NOT NULL,
      \`gst_enabled\` TINYINT(1) NOT NULL DEFAULT 1,
      \`tax_type\` ENUM('CGST_SGST', 'IGST', 'AUTO_BY_STATE') NOT NULL DEFAULT 'AUTO_BY_STATE',
      \`default_gst_percent\` DECIMAL(5, 2) NOT NULL DEFAULT 3.00,
      \`cgst_percent\` DECIMAL(5, 2) NOT NULL DEFAULT 1.50,
      \`sgst_percent\` DECIMAL(5, 2) NOT NULL DEFAULT 1.50,
      \`igst_percent\` DECIMAL(5, 2) NOT NULL DEFAULT 3.00,
      \`making_charge_gst_percent\` DECIMAL(5, 2) NOT NULL DEFAULT 3.00,
      \`price_is_tax_inclusive\` TINYINT(1) NOT NULL DEFAULT 0,
      \`default_hsn_code\` VARCHAR(20) NOT NULL DEFAULT '7113',
      \`old_gold_hsn_code\` VARCHAR(20) NOT NULL DEFAULT '7113',
      \`round_off_mode\` ENUM('NEAREST_RUPEE', 'EXACT') NOT NULL DEFAULT 'NEAREST_RUPEE',
      \`pan_mandatory_threshold\` DECIMAL(12, 2) NOT NULL DEFAULT 200000.00,
      \`invoice_notes\` TEXT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE INDEX \`idx_tts_tenant\` (\`tenant_id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // 6. Create `invoice_sequences` table
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS \`invoice_sequences\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`tenant_id\` INT NOT NULL,
      \`branch_id\` INT NOT NULL,
      \`financial_year\` VARCHAR(10) NOT NULL,
      \`series\` ENUM('INV', 'BILL', 'RET', 'REC') NOT NULL DEFAULT 'INV',
      \`prefix\` VARCHAR(30) NOT NULL DEFAULT 'INV',
      \`current_number\` INT NOT NULL DEFAULT 0,
      \`padding\` INT NOT NULL DEFAULT 4,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE INDEX \`idx_seq_tenant_branch_fy_series\` (\`tenant_id\`, \`branch_id\`, \`financial_year\`, \`series\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // 7. Add columns to `sales`
  await addColumnIfMissing('sales', 'old_gold_amount', {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
  await addColumnIfMissing('sales', 'round_off_amount', {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
  await addColumnIfMissing('sales', 'net_payable_amount', {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
  await addColumnIfMissing('sales', 'paid_amount', {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
  await addColumnIfMissing('sales', 'balance_amount', {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
  await addColumnIfMissing('sales', 'invoice_number', {
    type: DataTypes.STRING(255),
    allowNull: true,
  });
  await addColumnIfMissing('sales', 'tax_snapshot', {
    type: DataTypes.JSON,
    allowNull: true,
  });
  await addColumnIfMissing('sales', 'notes', {
    type: DataTypes.TEXT,
    allowNull: true,
  });
  await addColumnIfMissing('sales', 'created_by', {
    type: DataTypes.INTEGER,
    allowNull: true,
  });

  // 8. Add columns to `gold_rates`
  await addColumnIfMissing('gold_rates', 'is_locked', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
  await addColumnIfMissing('gold_rates', 'locked_by', {
    type: DataTypes.INTEGER,
    allowNull: true,
  });
  await addColumnIfMissing('gold_rates', 'locked_at', {
    type: DataTypes.DATE,
    allowNull: true,
  });
  await addColumnIfMissing('gold_rates', 'correction_reason', {
    type: DataTypes.STRING(255),
    allowNull: true,
  });

  // 9. Add columns to `customers`
  await addColumnIfMissing('customers', 'pan_number', {
    type: DataTypes.STRING(20),
    allowNull: true,
  });
  await addColumnIfMissing('customers', 'id_proof_type', {
    type: DataTypes.STRING(30),
    allowNull: true,
  });
  await addColumnIfMissing('customers', 'id_proof_number', {
    type: DataTypes.STRING(50),
    allowNull: true,
  });
  await addColumnIfMissing('customers', 'credit_limit', {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
  await addColumnIfMissing('customers', 'current_balance', {
    type: DataTypes.DECIMAL(14, 2),
    allowNull: false,
    defaultValue: 0.00,
  });
};

export const down = async (queryInterface) => {
  await queryInterface.dropTable('sale_return_items');
  await queryInterface.dropTable('sale_returns');
  await queryInterface.dropTable('old_gold_entries');
  await queryInterface.dropTable('sale_payments');
  await queryInterface.dropTable('tenant_tax_settings');
  await queryInterface.dropTable('invoice_sequences');

  await queryInterface.removeColumn('sales', 'old_gold_amount').catch(() => {});
  await queryInterface.removeColumn('sales', 'round_off_amount').catch(() => {});
  await queryInterface.removeColumn('sales', 'net_payable_amount').catch(() => {});
  await queryInterface.removeColumn('sales', 'paid_amount').catch(() => {});
  await queryInterface.removeColumn('sales', 'balance_amount').catch(() => {});
  await queryInterface.removeColumn('sales', 'invoice_number').catch(() => {});
  await queryInterface.removeColumn('sales', 'tax_snapshot').catch(() => {});
  await queryInterface.removeColumn('sales', 'notes').catch(() => {});
  await queryInterface.removeColumn('sales', 'created_by').catch(() => {});

  await queryInterface.removeColumn('gold_rates', 'is_locked').catch(() => {});
  await queryInterface.removeColumn('gold_rates', 'locked_by').catch(() => {});
  await queryInterface.removeColumn('gold_rates', 'locked_at').catch(() => {});
  await queryInterface.removeColumn('gold_rates', 'correction_reason').catch(() => {});

  await queryInterface.removeColumn('customers', 'pan_number').catch(() => {});
  await queryInterface.removeColumn('customers', 'id_proof_type').catch(() => {});
  await queryInterface.removeColumn('customers', 'id_proof_number').catch(() => {});
  await queryInterface.removeColumn('customers', 'credit_limit').catch(() => {});
  await queryInterface.removeColumn('customers', 'current_balance').catch(() => {});
};
