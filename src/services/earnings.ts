import { config } from '../config';

export function calcEarningCents(durationSec: number): number {
  return Math.round(durationSec * config.RATE_CENTS_PER_HOUR / 3600);
}

if (config.RATE_CENTS_PER_HOUR === 500 && (calcEarningCents(900) !== 125 || calcEarningCents(3600) !== 500)) throw new Error('Earning calculation assertion failed');
