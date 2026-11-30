import { test, expect } from './fixtures';
import type { TestStepInfo } from '@playwright/test';
import { selectComponent } from './component-selection';

/** Preserve skipped component evidence in machine-readable test annotations. */
export function skipPageCheck(step: TestStepInfo, name: string, reason: string): void {
  test.info().annotations.push({ type: 'component-skip', description: `${name}: ${reason}` });
  if (process.env.CHECK_STEP === name)
    throw new Error(`Selected check could not be evaluated: ${reason}`);
  step.skip(true, reason);
}

/** Keep independent checks visible and continue after an assertion or inspector error. */
export async function pageCheck<T>(name: string, body: (step: TestStepInfo) => Promise<T>) {
  if (!selectComponent(name)) return undefined;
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
