import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { map } from 'rxjs';
import { effectivePermissions } from './permissions';

/** A fixed deposit or installment keeps its amount in a value that is a percentage for the other kind. */
const fixedAmount = (record: Record<string, unknown>, key: string) =>
  (key === 'depositValue' && record.depositKind === 'FIXED') || (key === 'value' && record.kind === 'FIXED');

/**
 * Removes every money value (keys ending in "Cents" and fixed amounts) from a JSON-like response. Only plain objects
 * and arrays are copied; dates, decimals, buffers and streams are returned unchanged.
 */
export function redactMoney<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => redactMoney(item)) as T;
  if (value === null || typeof value !== 'object') return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.endsWith('Cents') && !fixedAmount(value as Record<string, unknown>, key))
      .map(([key, item]) => [key, redactMoney(item)]),
  ) as T;
}

/**
 * Show pricing: office users without the permission receive no prices, totals, balances, payments or
 * costs in any JSON response. Field users are redacted by their own route views; administrators see everything.
 */
@Injectable()
export class PricingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<{ actor?: { role: string; permissions?: unknown } }>();
    const actor = req.actor;
    if (!actor || actor.role !== 'OFFICE' || effectivePermissions(actor).showPricing) return next.handle();
    return next.handle().pipe(map((body) => redactMoney(body)));
  }
}
