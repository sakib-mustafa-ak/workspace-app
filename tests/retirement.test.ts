import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

describe('payment retirement source contract', () => {
  it('has no runtime payment module, controllers or subscription/Stripe configuration', () => {
    const source = files('apps/api/src').filter((path) => path.endsWith('.ts') && !path.endsWith('.spec.ts'));
    const text = source.map((path) => readFileSync(path, 'utf8')).join('\n');
    expect(text).not.toMatch(/BillingModule|StripeService|UsageService|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET/);
    expect(text).not.toMatch(/path:\s*['"]billing['"]|@Get\(['"][^'"]*subscription/);
    // apply_patch may leave empty directories; they cannot register runtime routes.
    const billingFiles = existsSync('apps/api/src/modules/billing') ? files('apps/api/src/modules/billing') : [];
    expect(billingFiles).toHaveLength(0);
  });

  it('removes commercial dependencies while retaining historical database schemas', () => {
    for (const path of ['apps/api/package.json', 'apps/web/package.json']) {
      const dependencies = JSON.parse(readFileSync(path, 'utf8')).dependencies;
      expect(dependencies.stripe).toBeUndefined();
      expect(dependencies['@repo/plans']).toBeUndefined();
    }
    expect(existsSync('packages/database/src/schema/billing/workspace-subscription.schema.ts')).toBe(true);
    expect(existsSync('packages/database/src/schema/billing/stripe-webhook-event.schema.ts')).toBe(true);
  });

  it('mounts exactly one authentication provider above routes', () => {
    const source = [...files('apps/web/app'), ...files('apps/web/components')].filter((path) => path.endsWith('.tsx'));
    const mounts = source.filter((path) => /<AuthProvider[\s>]/.test(readFileSync(path, 'utf8')));
    expect(mounts.map((path) => path.replaceAll('\\', '/'))).toEqual(['apps/web/app/layout.tsx']);
    expect(readFileSync('apps/web/lib/api.ts', 'utf8')).not.toContain('window.location.href');
  });
});
