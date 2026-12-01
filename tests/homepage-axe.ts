import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

export const HOMEPAGE_AXE_GROUPS = {
  images: ['image-alt'],
  names: ['button-name', 'link-name', 'input-button-name'],
  headings: ['heading-order', 'page-has-heading-one'],
  contrast: ['color-contrast'],
} as const;

/** Share one scan of the same document; retry each group separately if it fails. */
export function homepageAxeGroups(page: Page, excludes: string[]) {
  const allRules: string[] = Object.values(HOMEPAGE_AXE_GROUPS).flat();
  const builder = (rules: string[]) => {
    let scan = new AxeBuilder({ page }).withRules(rules);
    for (const selector of excludes) scan = scan.exclude(selector);
    return scan;
  };
  let shared: ReturnType<AxeBuilder['analyze']> | undefined;
  return async (group: keyof typeof HOMEPAGE_AXE_GROUPS) => {
    const rules: readonly string[] = HOMEPAGE_AXE_GROUPS[group];
    shared ??= builder(allRules).analyze();
    try {
      const result = await shared;
      return result.violations.filter(violation => rules.includes(violation.id));
    } catch {
      const result = await builder([...rules]).analyze();
      return result.violations;
    }
  };
}
