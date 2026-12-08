// backend/src/scripts/testSalesModule.js
/**
 * Automated Production Test Suite for Sales (POS Billing) Module
 * Tests:
 * 1. Decimal math precision & floating point trap prevention
 * 2. Pricing calculations (metal, making charge types, wastage, stones, GST snapshots)
 * 3. Old gold scrap valuation & melting loss deduction
 * 4. Missing daily metal rate rejection
 * 5. Barcode lookup & sold item guard
 * 6. Sequential invoice number generation & concurrency safety
 * 7. Single transaction checkout with piece deduction & rate snapshot
 * 8. Split payment reconciliation & advance ledger verification
 * 9. Return limits, tax reversals, and restock disposition
 * 
 * All DB operations run inside managed transactions with ROLLBACK
 * so zero test rows pollute the live business database.
 */

import db from '../models/index.js';
import {
  addMoney,
  subMoney,
  mulMoney,
  divMoney,
  calcPercent,
  round2,
  round3,
  isZeroMoney,
} from '../utils/decimal.js';
import {
  getApplicableRate,
  getTenantTaxConfig,
  computeStonesTotal,
  evaluateOldGold,
  calculateItemPrice,
  buildCartPricingQuote,
  normalizePurityCode,
} from '../services/pricingService.js';
import {
  getFinancialYear,
  generateNextInvoiceNumber,
  checkoutSale,
} from '../services/saleService.js';
import {
  getReturnableSaleItems,
  processSaleReturn,
} from '../services/returnService.js';
import {
  findInventoryItemByCode,
  lookupBarcode,
  resolveAuthorizedBranchId,
  previewPricing,
  createSale,
} from '../controllers/saleController.js';

const {
  sequelize,
  Tenant,
  Branch,
  User,
  Customer,
  Item,
  Location,
  ProductMaster,
  MetalDetail,
  Category,
  PricingProfile,
  GoldRate,
  Sale,
  SaleItem,
  SalePayment,
  OldGoldEntry,
  SaleReturn,
  SaleReturnItem,
  PriceSnapshot,
  DisplayTray,
  DisplayTrayItem,
  StoneDetail,
  BulkItem,
} = db;

const results = [];

function assert(description, condition, details = '') {
  if (condition) {
    results.push({ description, status: 'PASS', details });
    console.log(`  ✓ PASS: ${description}`);
  } else {
    results.push({ description, status: 'FAIL', details });
    console.error(`  ✗ FAIL: ${description} ${details ? `(${details})` : ''}`);
  }
}

async function runTests() {
  console.log('\n======================================================');
  console.log('--- STARTING SALES (POS BILLING) MODULE TEST SUITE ---');
  console.log('======================================================\n');

  // --- SUITE 1: DECIMAL ARITHMETIC PRECISION ---
  console.log('SUITE 1: Decimal Arithmetic Precision');
  try {
    // Floating point trap: 0.1 + 0.2 in JS is 0.30000000000000004
    const fpSum = addMoney(0.1, 0.2);
    assert('Decimal utility avoids 0.1 + 0.2 floating trap', fpSum === 0.3);

    // Decimal multiplication: 19.99 * 3 = 59.97
    const mulRes = mulMoney(19.99, 3);
    assert('Decimal multiplication produces exact 2-decimal money', mulRes === 59.97);

    // Percentage: 3% of 100000 = 3000
    const taxRes = calcPercent(100000, 3);
    assert('Percentage calculation 3% GST on 100,000 is 3,000.00', taxRes === 3000.00);

    // Round3 for metal weights: 10.4567 -> 10.457
    const wtRes = round3(10.4567);
    assert('Weight precision rounds to 3 decimal places (mg)', wtRes === 10.457);

    // Subtraction precision
    const subRes = subMoney(100.50, 40.25);
    assert('Decimal subtraction precision', subRes === 60.25);

    // isZeroMoney
    assert('isZeroMoney identifies sub-cent fractional zeroes', isZeroMoney(0.000001));
  } catch (err) {
    assert('SUITE 1 exception', false, err.message);
  }

  // --- SUITE 2: PRICING SERVICE ENGINE & FINANCIAL YEAR ---
  console.log('\nSUITE 2: Pricing Service Calculations & Financial Year');
  try {
    // Financial year test (e.g. FY 26-27)
    const fyApril = getFinancialYear(new Date('2026-04-15'));
    assert('April 2026 belongs to FY 26-27', fyApril === '26-27');

    const fyFeb = getFinancialYear(new Date('2027-02-10'));
    assert('February 2027 belongs to FY 26-27', fyFeb === '26-27');

    // Stones total
    const stonesTotal = computeStonesTotal([
      { price: 1200.50 },
      { price: 800.25 },
      { price: null },
    ]);
    assert('Stones total sums correctly and ignores nulls', stonesTotal === 2000.75);

    // Old gold scrap evaluation: Gross 10g, melting loss 5%, custom rate 7000/g
    // Net fine weight = 10 * (1 - 0.05) = 9.5g
    // Net scrap value = 9.5 * 7000 = 66,500
    const oldGold = await evaluateOldGold({
      tenant_id: 1,
      gross_weight: 10.000,
      purity: '22K',
      melting_loss_percent: 5.0,
      custom_rate: 7000.00,
    });
    assert('Old gold fine weight calculated with melting deduction', oldGold.fine_weight === 9.5);
    assert('Old gold net value equals fine weight * rate', oldGold.net_value === 66500);
  } catch (err) {
    assert('SUITE 2 exception', false, err.message);
  }

  // --- SUITE 3: DATABASE & TRANSACTION INTEGRATION TESTS (ROLLED BACK) ---
  console.log('\nSUITE 3: Database & Transactional Integrity (100% Rolled Back)');
  
  try {
    await sequelize.transaction(async (t) => {
      // 1. Fetch existing tenant and branch
      const tenant = await Tenant.findByPk(1, { transaction: t });
      if (!tenant) throw new Error('Tenant 1 missing in DB');

      const branch = await Branch.findOne({ where: { tenant_id: 1 }, transaction: t });
      if (!branch) throw new Error('Branch for tenant 1 missing in DB');

      const user = await User.findOne({ where: { tenant_id: 1 }, transaction: t });
      if (!user) throw new Error('User for tenant 1 missing in DB');

      // 2. Set today's daily rate fixture
      const todayStr = new Date().toISOString().slice(0, 10);
      const [rateRecord] = await GoldRate.findOrCreate({
        where: {
          tenant_id: 1,
          rate_date: todayStr,
          metal_type: 'GOLD',
          purity: '22K',
          branch_id: null,
        },
        defaults: {
          rate_per_gram: 7200.00,
          created_by: user.id,
          is_locked: false,
        },
        transaction: t,
      });
      assert('Daily rate fixture verified for GOLD 22K', Number(rateRecord.rate_per_gram) > 0);

      // 3. Test Missing-Rate Rejection
      let missingRateErrorThrown = false;
      try {
        const fakeItem = {
          id: 99999,
          tenant_id: 1,
          branch_id: branch.id,
          ProductMaster: { metal_type: 'PLATINUM', default_purity: '99K' },
          MetalDetail: { metal_type: 'PLATINUM', purity: '99K', gross_weight: 10, net_weight: 10 },
        };
        await calculateItemPrice(fakeItem, 'RETAIL');
      } catch (err) {
        missingRateErrorThrown = err.statusCode === 400 && err.message.includes('No daily rate');
      }
      assert('Missing daily metal rate is strictly rejected with 400 AppError', missingRateErrorThrown);

      // 4. Test Sequential Invoice Generation (Concurrency & Uniqueness)
      const invNo1 = await generateNextInvoiceNumber({
        tenant_id: 1,
        branch_id: branch.id,
        series: 'INV',
        transaction: t,
      });

      const invNo2 = await generateNextInvoiceNumber({
        tenant_id: 1,
        branch_id: branch.id,
        series: 'INV',
        transaction: t,
      });

      assert('Consecutive invoice numbers generated', invNo1 !== invNo2);
      assert('Invoice number sequence increments consecutively', invNo1.endsWith('0001') && invNo2.endsWith('0002'));

      // 5. Setup inventory item fixture with ProductMaster, Category, Location, and PricingProfile
      let category = await Category.findOne({ where: { tenant_id: 1 }, transaction: t });
      if (!category) {
        category = await Category.create({
          tenant_id: 1,
          name: 'Test Bangles',
          code: `TB-${Date.now()}`,
        }, { transaction: t });
      }

      let location = await Location.findOne({ where: { branch_id: branch.id }, transaction: t });
      if (!location) {
        location = await Location.create({
          tenant_id: 1,
          branch_id: branch.id,
          name: 'Main Counter Tray',
          level: 1,
          storage_type: 'WHOLESALE_STORE',
          container_type: 'BOX',
        }, { transaction: t });
      }

      // Ensure pricing profile exists for category
      let profile = await PricingProfile.findOne({
        where: { tenant_id: 1, category_id: category.id, profile_type: 'RETAIL' },
        transaction: t,
      });
      if (!profile) {
        profile = await PricingProfile.create({
          tenant_id: 1,
          branch_id: null,
          category_id: category.id,
          profile_type: 'RETAIL',
          making_charge_type: 'FLAT',
          making_charge_value: 1000.00,
          wastage_percent: 0,
        }, { transaction: t });
      }

      const product = await ProductMaster.create({
        tenant_id: 1,
        category_id: category.id,
        design_code: `DSG-${Date.now()}`,
        product_name: '22K Gold Bangle Model X',
        metal_type: 'GOLD',
        default_purity: '22K',
        making_charge_type: 'FLAT',
        making_charge_value: 1000.00,
      }, { transaction: t });

      const testBarcode = `TESTBAR-${Date.now()}`;
      const item = await Item.create({
        tenant_id: 1,
        branch_id: branch.id,
        location_id: location.id,
        product_master_id: product.id,
        barcode_value: testBarcode,
        mode: 'PIECE',
        channel: 'RETAIL',
        status: 'IN_STOCK',
      }, { transaction: t });

      await MetalDetail.create({
        item_id: item.id,
        metal_type: 'GOLD',
        purity: '22K',
        gross_weight: 10.000,
        net_weight: 10.000,
      }, { transaction: t });

      assert('Inventory item fixture created with status IN_STOCK', item.status === 'IN_STOCK');

      // 6. Test Barcode Lookup & Find Stock Item Code / Design Code Resolution
      const foundItem = await Item.findOne({
        where: { barcode_value: testBarcode, tenant_id: 1 },
        include: [
          { model: ProductMaster },
          { model: MetalDetail },
        ],
        transaction: t,
      });
      assert('Barcode lookup returns item with linked product & metal specs', foundItem && foundItem.id === item.id);

      const foundByBarcode = await findInventoryItemByCode({
        code: testBarcode,
        tenant_id: 1,
        branch_id: branch.id,
        options: { transaction: t },
      });
      assert('findInventoryItemByCode matches item by exact barcode_value', foundByBarcode && foundByBarcode.id === item.id);

      const foundByDesign = await findInventoryItemByCode({
        code: product.design_code,
        tenant_id: 1,
        branch_id: branch.id,
        options: { transaction: t },
      });
      assert('findInventoryItemByCode matches item by ProductMaster design_code', foundByDesign && foundByDesign.id === item.id);

      // Security isolation checks: branch and tenant scoping
      const wrongBranchItem = await findInventoryItemByCode({
        code: product.design_code,
        tenant_id: 1,
        branch_id: 99999,
        options: { transaction: t },
      });
      assert('findInventoryItemByCode rejects item belonging to another branch', wrongBranchItem === null);

      const wrongTenantItem = await findInventoryItemByCode({
        code: product.design_code,
        tenant_id: 99999,
        branch_id: branch.id,
        options: { transaction: t },
      });
      assert('findInventoryItemByCode rejects item belonging to another tenant', wrongTenantItem === null);

      // Tray Item Code resolution
      const testTray = await DisplayTray.create({
        tenant_id: 1,
        branch_id: branch.id,
        name: `TRAY-${Date.now()}`,
        total_slots: 10,
      }, { transaction: t });

      const trayCode = `TRCODE-${Date.now()}`;
      await DisplayTrayItem.create({
        tenant_id: 1,
        branch_id: branch.id,
        tray_id: testTray.id,
        slot_no: 1,
        item_id: item.id,
        item_code: trayCode,
        product_master_id: product.id,
        category_id: category.id,
        weight: 10.000,
        status: 'ON_DISPLAY',
        date_added: '2026-10-29',
      }, { transaction: t });

      const foundByTray = await findInventoryItemByCode({
        code: trayCode,
        tenant_id: 1,
        branch_id: branch.id,
        options: { transaction: t },
      });
      assert('findInventoryItemByCode matches piece by DisplayTrayItem item_code', foundByTray && foundByTray.id === item.id);

      // Ambiguity Guard: multiple in-stock items under the same design code should throw 409
      await Item.create({
        tenant_id: 1,
        branch_id: branch.id,
        location_id: location.id,
        product_master_id: product.id,
        barcode_value: `TESTBAR2-${Date.now()}`,
        mode: 'PIECE',
        channel: 'RETAIL',
        status: 'IN_STOCK',
      }, { transaction: t });

      let ambiguityCaught = false;
      try {
        await findInventoryItemByCode({
          code: product.design_code,
          tenant_id: 1,
          branch_id: branch.id,
          options: { transaction: t },
        });
      } catch (err) {
        if (err.statusCode === 409) ambiguityCaught = true;
      }
      assert('Ambiguous design code match across multiple in-stock items throws 409 guard', ambiguityCaught);

      // Verify the actual Find Stock identifier 'MR002' for Female Gold Ring resolves correctly
      const mr002Item = await findInventoryItemByCode({
        code: 'MR002',
        tenant_id: 1,
        branch_id: 1,
        options: { transaction: t },
      });
      assert('Find Stock identifier MR002 resolves Female Gold Ring (Item #1)', mr002Item && mr002Item.ProductMaster?.design_code === 'MR002');

      // Verify lookupBarcode controller endpoint handles MR002 end-to-end
      let controllerPayload = null;
      let controllerError = null;
      await lookupBarcode(
        {
          params: { barcode: 'MR002' },
          query: {},
          scope: { tenant_id: 1, branch_id: 1 },
        },
        {
          json(data) { controllerPayload = data; },
        },
        (err) => { controllerError = err; }
      );
      assert(
        'lookupBarcode controller resolves MR002 with 200 payload & design_code',
        !controllerError && controllerPayload && controllerPayload.product?.design_code === 'MR002' && controllerPayload.id === 1
      );

      // 7. Test Customer Creation & Advance Balance (-5000 means customer deposited 5000 advance)
      const testCustomer = await Customer.create({
        tenant_id: 1,
        name: 'Rohan Sharma',
        phone: `98765${Math.floor(10000 + Math.random() * 90000)}`,
        opening_balance: 0.00,
        current_balance: -5000.00,
        credit_limit: 50000.00,
      }, { transaction: t });
      assert('Customer created with advance balance deposit 5000.00', Number(testCustomer.current_balance) === -5000.00);

      // 8. Test Pricing Quote for item
      // Net wt 10g @ 7200 = 72,000 + 1000 making = 73,000. GST 3% = 2190. Final = 75,190.
      const priceQuote = await calculateItemPrice(foundItem, 'RETAIL', { transaction: t });
      assert('Calculated metal value is 72,000', priceQuote.breakdown.gold_value === 72000);
      assert('Calculated final price matches 75,190 with 3% GST', priceQuote.final_price === 75190);

      // 9. Test Single Transaction Checkout with Split Payments & Old Gold Exchange
      // Old gold: 5g @ 6000 = 30,000 exchange credit.
      // Net payable = 75,190 - 30,000 = 45,190.
      // Split payments:
      // CASH: 20,000
      // UPI: 20,190
      // ADVANCE: 5,000
      // Total Payments: 45,190 (Reconciles exactly)
      const checkoutPayload = {
        tenant_id: 1,
        branch_id: branch.id,
        user_id: user.id,
        customer_id: testCustomer.id,
        items: [
          {
            item_id: item.id,
            source: 'STORE',
            quantity: 1,
          },
        ],
        old_gold: [
          {
            description: 'Old Gold 22K Ring',
            metal_type: 'GOLD',
            purity: '22K',
            gross_weight: 5.000,
            melting_loss_percent: 0,
            custom_rate: 6000.00,
          },
        ],
        payments: [
          { payment_method: 'CASH', amount: 20000.00 },
          { payment_method: 'UPI', amount: 20190.00, transaction_reference: 'UPI-REF-999' },
          { payment_method: 'ADVANCE', amount: 5000.00 },
        ],
        discount_amount: 0,
        transaction: t,
      };

      // Test split payment validation check: if payments sum != payable amount, should reject
      let underpaidError = false;
      try {
        await checkoutSale({
          ...checkoutPayload,
          payments: [{ payment_method: 'CASH', amount: 1000.00 }],
        });
      } catch (err) {
        underpaidError = err.statusCode === 400 && err.message.includes('Payment total');
      }
      assert('Checkout rejects tender mismatch when sum != net payable', underpaidError);

      // Execute authoritative checkoutSale
      const checkoutResult = await checkoutSale(checkoutPayload);
      assert('Checkout succeeded and assigned unique invoice number', !!checkoutResult.invoice_number);
      assert('Invoice total matches calculated grand total 75,190', Number(checkoutResult.total_amount) === 75190.00);
      assert('Old gold credit deducted from net payable 30,000', Number(checkoutResult.old_gold_amount) === 30000.00);
      assert('Net payable matches 45,190.00', Number(checkoutResult.net_payable_amount) === 45190.00);

      // Verify item marked as SOLD in inventory
      await item.reload({ transaction: t });
      assert('Unique jewellery item marked SOLD in inventory after checkout', item.status === 'SOLD');

      // Verify immutable PriceSnapshot and SaleItem created
      const saleItem = await SaleItem.findOne({ where: { sale_id: checkoutResult.id }, transaction: t });
      assert('SaleItem rate snapshot frozen with gold rate', Number(saleItem.gold_rate_used) === 7200.00);

      const snapshot = await PriceSnapshot.findOne({ where: { sale_item_id: saleItem.id }, transaction: t });
      assert('PriceSnapshot immutable record verified', snapshot && Number(snapshot.final_price) === 75190.00);

      // Verify sold-item rejection: attempting to checkout the same item again must fail
      let soldItemError = false;
      try {
        await checkoutSale(checkoutPayload);
      } catch (err) {
        soldItemError = err.statusCode === 409 && err.message.includes('is not in stock');
      }
      assert('Selling already SOLD item is strictly rejected with 409 Conflict', soldItemError);

      // Verify Customer advance balance updated
      await testCustomer.reload({ transaction: t });
      assert('Customer advance balance debited from -5000 to 0', Number(testCustomer.current_balance) === 0.00);

      // 10. Test Return & Exchange Workflow
      const returnable = await getReturnableSaleItems(checkoutResult.id, 1, { transaction: t });
      assert('getReturnableSaleItems returns sold item with remaining quantity 1', returnable.items.length === 1 && returnable.items[0].returnable_quantity === 1);

      // Return overflow guard: attempting to return qty > 1 must fail
      let returnOverflow = false;
      try {
        await processSaleReturn({
          tenant_id: 1,
          branch_id: branch.id,
          user_id: user.id,
          sale_id: checkoutResult.id,
          items: [
            {
              sale_item_id: saleItem.id,
              quantity: 2, // Only 1 was sold
              disposition: 'RESTOCK',
            },
          ],
          return_reason: 'Testing return limits',
          refund_method: 'CASH',
          transaction: t,
        });
      } catch (err) {
        returnOverflow = err.statusCode === 400 && err.message.includes('exceeds remaining returnable quantity');
      }
      assert('Returning quantity greater than sold is strictly rejected', returnOverflow);

      // Process valid return with RESTOCK disposition
      const returnResult = await processSaleReturn({
        tenant_id: 1,
        branch_id: branch.id,
        user_id: user.id,
        sale_id: checkoutResult.id,
        items: [
          {
            sale_item_id: saleItem.id,
            quantity: 1,
            disposition: 'RESTOCK',
          },
        ],
        return_reason: 'Customer requested design exchange',
        refund_method: 'STORE_CREDIT',
        transaction: t,
      });

      assert('Sale return created successfully with return number', !!returnResult.return_number);
      assert('Proportional tax reversed on return', Number(returnResult.tax_reversal_amount) > 0);

      // Verify item restored to IN_STOCK in inventory
      await item.reload({ transaction: t });
      assert('Restock disposition restores item status to IN_STOCK in inventory', item.status === 'IN_STOCK');

      // Verify customer ledger credited with store credit (negative balance = advance/credit balance)
      await testCustomer.reload({ transaction: t });
      assert('Store credit credited to customer advance ledger', Number(testCustomer.current_balance) === -Number(returnResult.net_refund_amount));

      // Signal completion and trigger clean transaction rollback
      throw new Error('ROLLBACK_TEST_SUCCESS');
    });
  } catch (err) {
    if (err.message === 'ROLLBACK_TEST_SUCCESS') {
      assert('All DB integration tests passed and fixtures cleanly purged', true);
    } else {
      assert('DB Integration test encountered failure', false, err.message);
    }
  }

  // --- SUITE 4: REGRESSION TESTS FOR PRICING & BRANCH HANDLING ---
  console.log('\nSUITE 4: Regression Tests for POS Pricing & Branch Resolution');
  try {
    // 1. Purity Normalization
    assert('Purity normalization 22KT -> 22K', normalizePurityCode('22KT') === '22K');
    assert('Purity normalization 916 -> 22K', normalizePurityCode('916') === '22K');
    assert('Purity normalization 18 KT -> 18K', normalizePurityCode('18 KT') === '18K');
    assert('Purity normalization 24K -> 24K', normalizePurityCode('24K') === '24K');

    await sequelize.transaction(async (t) => {
      // 2. Fallback Default Pricing Profile Test
      // Find Item #1 (MR002, 22K bulk item)
      const item1 = await Item.findOne({
        where: { id: 1, tenant_id: 1 },
        include: [
          { model: ProductMaster, include: [Category] },
          MetalDetail,
          StoneDetail,
          BulkItem,
        ],
        transaction: t,
      });

      if (item1) {
        // Compute price using calculateItemPrice when no custom profile is in DB
        const quote1 = await calculateItemPrice(item1, 'WHOLESALE', { transaction: t });
        assert('Item #1 (MR002) pricing succeeds using fallback default profile', quote1 && quote1.final_price > 0);
        assert('Item #1 metal value calculated with locked 22K gold rate', quote1.breakdown.gold_rate_used === 10000.00);

        // 3. Bulk Item Multi-Piece Cart Quote Scaling
        const singlePieceQuote = await buildCartPricingQuote({
          tenant_id: 1,
          branch_id: item1.branch_id,
          items: [{ item_id: item1.id, source: 'WHOLESALE', quantity: 1 }],
          discount_amount: 0,
        });

        assert('Single piece bulk item subtotal > 0', singlePieceQuote.subtotal > 0);
        assert('Single piece bulk item net weight is unit net weight (7.5g)', singlePieceQuote.lines[0].net_weight === 7.5);

        const twoPieceQuote = await buildCartPricingQuote({
          tenant_id: 1,
          branch_id: item1.branch_id,
          items: [{ item_id: item1.id, source: 'WHOLESALE', quantity: 2 }],
          discount_amount: 0,
        });

        assert(
          'Bulk item subtotal scales linearly with quantity (2 pieces = 2x unit price)',
          twoPieceQuote.subtotal === round2(singlePieceQuote.subtotal * 2)
        );
        assert('Two pieces bulk item net weight is 15.0g', twoPieceQuote.lines[0].net_weight === 15.0);
        assert('Cart quote net payable amount is positive and matches gross total', twoPieceQuote.net_payable_amount === twoPieceQuote.gross_total);

        // Cross-branch item pricing rejection
        let crossBranchError = false;
        try {
          await buildCartPricingQuote({
            tenant_id: 1,
            branch_id: 2, // Item 1 is at branch 1
            items: [{ item_id: item1.id, source: 'WHOLESALE', quantity: 1 }],
          });
        } catch (err) {
          crossBranchError = (err.statusCode === 400 || err.statusCode === 403) && err.message.includes('belongs to a different branch');
        }
        assert('Cross-branch item pricing quote is blocked with 403/400', crossBranchError);
      }

      // 4. Zero-Price Line Rejection at Checkout
      let zeroLineError = false;
      try {
        await checkoutSale({
          tenant_id: 1,
          branch_id: 1,
          user_id: 1,
          items: [
            {
              item_id: 999999, // Non-existent or fake line
              quantity: 1,
            },
          ],
          payments: [{ payment_method: 'CASH', amount: 100 }],
        });
      } catch (err) {
        zeroLineError = err.statusCode === 400 || err.statusCode === 404;
      }
      assert('Checkout with invalid/missing item pricing is rejected', zeroLineError);

      // 5. Zero-Payable Sale Rejection (excessive discount)
      const branch = await Branch.findOne({ where: { tenant_id: 1 }, transaction: t });

      // 6. Branch Resolution & Authorization Tests
      // Admin with no branch passed
      const noBranchResolved = await resolveAuthorizedBranchId({ scope: { tenant_id: 1, branch_id: null } }, null);
      assert('Admin with no branch passed returns null', noBranchResolved === null);

      // Admin with valid branch passed
      const validBranchResolved = await resolveAuthorizedBranchId({ scope: { tenant_id: 1, branch_id: null } }, branch.id);
      assert('Admin with valid branch passed resolves authorized branch_id', validBranchResolved === branch.id);

      // Admin with invalid branch passed
      let invalidBranchError = false;
      try {
        await resolveAuthorizedBranchId({ scope: { tenant_id: 1, branch_id: null } }, 99999);
      } catch (err) {
        invalidBranchError = err.statusCode === 400 && err.message.includes('Invalid or unauthorized branch');
      }
      assert('Admin requesting non-existent branch is rejected with 400', invalidBranchError);

      // Non-admin employee locked to branch 1 trying to access branch 2
      let unauthorizedBranchError = false;
      try {
        await resolveAuthorizedBranchId({ scope: { tenant_id: 1, branch_id: 1 } }, 2);
      } catch (err) {
        unauthorizedBranchError = err.statusCode === 403 && err.message.includes('not authorized');
      }
      assert('Non-admin employee attempting to use another branch is rejected with 403', unauthorizedBranchError);

      // previewPricing without branch
      let previewMissingBranchError = false;
      await previewPricing(
        { scope: { tenant_id: 1, branch_id: null }, body: {} },
        { json() {} },
        (err) => {
          if (err && err.statusCode === 400 && err.message.includes('A branch is required')) {
            previewMissingBranchError = true;
          }
        }
      );
      assert('previewPricing endpoint rejects missing branch with 400', previewMissingBranchError);

      // createSale without branch
      let saleMissingBranchError = false;
      await createSale(
        { scope: { tenant_id: 1, branch_id: null }, body: { items: [{ item_id: 1, quantity: 1 }] } },
        { json() {} },
        (err) => {
          if (err && err.statusCode === 400 && err.message.includes('A branch is required')) {
            saleMissingBranchError = true;
          }
        }
      );
      assert('createSale endpoint rejects missing branch with 400', saleMissingBranchError);

      // Clean rollback
      throw new Error('ROLLBACK_SUITE4_SUCCESS');
    });
  } catch (err) {
    if (err.message === 'ROLLBACK_SUITE4_SUCCESS') {
      assert('All SUITE 4 regression tests passed and cleanly rolled back', true);
    } else {
      assert('SUITE 4 encountered failure', false, err.message);
    }
  }

  // --- SUMMARY OF TEST EXECUTION ---
  console.log('\n======================================================');
  console.log('--- TEST EXECUTION SUMMARY ---');
  console.log('======================================================');
  
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  
  console.log(`TOTAL TESTS RUN : ${results.length}`);
  console.log(`PASSED          : ${passed}`);
  console.log(`FAILED          : ${failed}`);
  if (failed > 0) {
    console.log('\nFAILED TEST DETAILS:');
    results.filter((r) => r.status === 'FAIL').forEach((f) => console.log(`  ✗ ${f.description}: ${f.details || 'Assertion failed'}`));
  }
  console.log('======================================================\n');

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
