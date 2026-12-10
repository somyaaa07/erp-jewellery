// utils/decimal.js
// Exact integer arithmetic for metal weights, so fine-weight maths never accumulates the
// 0.1 + 0.2 style floating-point drift. Weights are held in milligrams (3 dp) and percentages in
// hundredths of a percent (2 dp) - the precision of the DECIMAL columns they are stored in.

const toInt = (value, scale) => Math.round(Number(value) * scale);

// fine = gross x purity% / 100, rounded half-up to 3 decimals (milligram).
export function fineWeight(grossGrams, purityPercent) {
  const g = Number(grossGrams);
  const p = Number(purityPercent);
  if (!Number.isFinite(g) || !Number.isFinite(p)) throw new Error('weight and purity must be numbers');
  const grossMg = toInt(g, 1000);
  const pctHundredths = toInt(p, 100);
  const fineMg = Math.floor((grossMg * pctHundredths + 5000) / 10000);
  return fineMg / 1000;
}

// Sum weights exactly (3 dp).
export function sumWeights(values) {
  return values.reduce((acc, v) => acc + toInt(v || 0, 1000), 0) / 1000;
}

// Round money half-up to 2 dp without binary-float surprises (1.005 -> 1.01).
export function roundMoney(value) {
  const n = Number(value);
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(n) * 100 + 1e-9) / 100;
}
