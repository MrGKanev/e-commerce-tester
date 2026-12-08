import { test, expect } from '@playwright/test';
import { canContinueWidgetProbe } from '../tests/modern-web-probe-continuation';

for (const key of ['restoration', 'cleanup', 'scrollRestoration', 'focusRestoration'] as const) {
  for (const level of ['probe', 'observation'] as const) {
    test(`continuation validates ${key} at ${level} level`, () => {
      const cases: Array<{ value: unknown; allowed: boolean }> = [
        { value: undefined, allowed: true },
        { value: {}, allowed: true },
        { value: { closed: true }, allowed: true },
        ...['restored', 'unchanged', 'not-needed'].map(status => ({ value: { status }, allowed: true })),
        ...['unverified', 'not-restored', 'not-attempted', 'unknown', ''].map(status => ({ value: { status }, allowed: false })),
        ...[null, [], 'restored', false, 0].map(value => ({ value, allowed: false })),
        { value: { status: 'restored', restored: false }, allowed: false },
        { value: { status: 'restored', closed: false }, allowed: false },
      ];
      for (const { value, allowed } of cases) {
        const probe = level === 'probe'
          ? { [key]: value, observations: [{ status: 'observed' }] }
          : { observations: [{ status: 'observed', [key]: value }] };
        expect(canContinueWidgetProbe(probe), JSON.stringify({ key, level, value })).toBe(allowed);
      }
    });
  }

  for (const status of ['not-probed', 'not-applicable']) {
    test(`continuation permits untouched ${status} ${key} only before keys are sent`, () => {
      for (const keysSent of [undefined, 0, 1, -1]) {
        expect(canContinueWidgetProbe({ observations: [
          { status, keysSent, [key]: { status: 'not-attempted' } },
        ] })).toBe(keysSent === undefined || keysSent === 0);
      }
      expect(canContinueWidgetProbe({ observations: [
        { status, keysSent: 0, [key]: { status: 'not-attempted', restored: false } },
      ] })).toBe(false);
    });
  }
}

test('one unsafe observation stops the batch regardless of its position', () => {
  const safe = { status: 'observed', cleanup: { status: 'restored' } };
  const unsafe = { status: 'observed', focusRestoration: { status: 'unverified' } };
  expect(canContinueWidgetProbe({ observations: [safe, safe] })).toBe(true);
  for (const observations of [[unsafe, safe], [safe, unsafe]])
    expect(canContinueWidgetProbe({ observations })).toBe(false);
});

test('continuation classifier distinguishes lost ownership from untouched exclusions and restored advisories', () => {
  expect(canContinueWidgetProbe({ observations: [] })).toBe(true);
  expect(canContinueWidgetProbe({ continuationSafe: false, observations: [] })).toBe(false);
  expect(canContinueWidgetProbe({ networkDependent: true, observations: [] })).toBe(false);
  expect(canContinueWidgetProbe({ observations: [{ status: 'not-probed', keysSent: 0 }] })).toBe(
    true,
  );
  expect(canContinueWidgetProbe({ observations: [{ status: 'not-probed', keysSent: 1 }] })).toBe(
    false,
  );
  expect(canContinueWidgetProbe({ observations: [{ status: 'unverified' }] })).toBe(false);
  expect(
    canContinueWidgetProbe({
      observations: [{ status: 'observed', restored: false, restoration: { status: 'restored' } }],
    }),
  ).toBe(true);
  expect(
    canContinueWidgetProbe({
      observations: [{ status: 'observed', restoration: { status: 'not-restored' } }],
    }),
  ).toBe(false);
  expect(
    canContinueWidgetProbe({
      observations: [{ status: 'observed', cleanup: { status: 'unverified' } }],
    }),
  ).toBe(false);
  expect(
    canContinueWidgetProbe({
      observations: [{ status: 'observed', restoration: { closed: false } }],
    }),
  ).toBe(false);
  expect(
    canContinueWidgetProbe({
      observations: [
        { status: 'observed', optional: { status: 'unverified' }, restoration: { closed: true } },
      ],
    }),
  ).toBe(true);
  expect(
    canContinueWidgetProbe({
      observations: [{ status: 'observed', scrollRestoration: { status: 'restored' } }],
      focusRestoration: { status: 'not-restored' },
    }),
  ).toBe(false);
});

