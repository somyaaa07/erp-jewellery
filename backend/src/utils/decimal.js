// utils/decimal.js
// High-precision, deterministic decimal arithmetic utility for money and jewellery weights.
// Eliminates JavaScript IEEE-754 floating-point inaccuracies (e.g., 0.1 + 0.2 !== 0.3).

/**
 * Rounds a number to a fixed number of decimal places deterministically.
 * Uses Number.EPSILON to avoid binary floating-point rounding errors.
 */
export function round(value, decimals = 2) {
  if (value === null || value === undefined || isNaN(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

/** Round money to 2 decimals */
export function round2(value) {
  return round(value, 2);
}

/** Round metal weight to 3 decimals (grams) */
export function round3(value) {
  return round(value, 3);
}

/** Round stone weight to 4 decimals (carats) */
export function round4(value) {
  return round(value, 4);
}

/** Add two monetary amounts with 2-decimal precision */
export function addMoney(...amounts) {
  return amounts.reduce((sum, val) => round2(sum + round2(val)), 0);
}

/** Subtract monetary amounts with 2-decimal precision (a - b - ...) */
export function subMoney(a, ...amounts) {
  return amounts.reduce((diff, val) => round2(diff - round2(val)), round2(a));
}

/** Multiply amount by rate/quantity with 2-decimal precision */
export function mulMoney(amount, multiplier) {
  return round2(round2(amount) * Number(multiplier));
}

/** Divide amount with 2-decimal precision */
export function divMoney(amount, divisor) {
  if (!divisor || Number(divisor) === 0) return 0;
  return round2(round2(amount) / Number(divisor));
}

/** Add weights with 3-decimal precision */
export function addWeight(...weights) {
  return weights.reduce((sum, val) => round3(sum + round3(val)), 0);
}

/** Subtract weights with 3-decimal precision */
export function subWeight(a, ...weights) {
  return weights.reduce((diff, val) => round3(diff - round3(val)), round3(a));
}

/**
 * Calculate percentage with 2-decimal precision.
 * e.g., calcPercent(1000, 3) => 30.00
 */
export function calcPercent(baseAmount, percent) {
  return round2((round2(baseAmount) * Number(percent)) / 100);
}

/**
 * Formats a monetary number for display in Indian numbering style.
 */
export function formatCurrency(amount, { decimals = 2 } = {}) {
  if (amount === null || amount === undefined || isNaN(amount)) return '₹0.00';
  return `₹${round2(amount).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function isZeroMoney(value) {
  return Math.abs(round2(value)) === 0;
}

