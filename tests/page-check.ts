import { test, expect } from './fixtures';
import type { TestStepInfo } from '@playwright/test';

/** Preserve skipped component evidence in machine-readable test annotations. */
export function skipPageCheck(step: TestStepInfo, name: string, reason: string): void {
  test.info().annotations.push({ type: 'component-skip', description: `${name}: ${reason}` });
  step.skip(true, reason);
}

/** Keep independent checks visible and continue after an assertion or inspector error. */
export async function pageCheck<T>(name: string, body: (step: TestStepInfo) => Promise<T>) {
  try {
    return await test.step(name, body);
  } catch (error) {
    expect
      .soft(() => {
        throw error;
      }, name)
      .not.toThrow();
    return undefined;
  }
}
