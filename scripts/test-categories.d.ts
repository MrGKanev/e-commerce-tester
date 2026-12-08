export interface TestCategory {
  id: string;
  label: string;
  files: string[];
}
export const TEST_CATEGORIES: TestCategory[];
export function normalizeCategories(value?: unknown): string[];
export function categoryFiles(value?: unknown): string[];
export function categoryMatch(value?: unknown, supported?: RegExp): string[] | RegExp | undefined;
