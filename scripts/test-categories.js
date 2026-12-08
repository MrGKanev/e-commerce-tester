'use strict';

// Select existing suites, rather than infer coverage from incomplete topic tags.
const TEST_CATEGORIES = [
  { id: 'seo', label: 'SEO', files: ['14-structured-data.spec.ts', '35-seo-inventory.spec.ts'] },
  { id: 'ux', label: 'UX · navigation, mobile & accessibility', files: ['02-navigation.spec.ts', '07-mobile.spec.ts', '11-accessibility.spec.ts', '24-keyboard.spec.ts', '36-buyer-journey.spec.ts', '39-a11y-extras.spec.ts', '40-a11y-dynamic.spec.ts'] },
  { id: 'modern-web', label: 'Modern Web', files: ['43-modern-web.spec.ts'] },
  { id: 'storefront', label: 'Storefront · pages, products & search', files: ['01-homepage.spec.ts', '03-collections.spec.ts', '04-product.spec.ts', '06-search.spec.ts', '08-pages.spec.ts', '16-dynamic-products.spec.ts', '23-404.spec.ts', '37-store-expectations.spec.ts'] },
  { id: 'commerce', label: 'Commerce · cart, checkout & options', files: ['05-cart.spec.ts', '13-api-mock.spec.ts', '17-checkout.spec.ts', '18-variants.spec.ts', '19-filters.spec.ts', '25-discount-codes.spec.ts', '27-cross-sell.spec.ts', '28-recently-viewed.spec.ts', '33-commerce-consistency.spec.ts', '34-woocommerce.spec.ts'] },
  { id: 'accessibility', label: 'Accessibility', files: ['11-accessibility.spec.ts', '24-keyboard.spec.ts', '39-a11y-extras.spec.ts', '40-a11y-dynamic.spec.ts'] },
  { id: 'performance', label: 'Performance · Lighthouse & resilience', files: ['12-performance.spec.ts'] },
  { id: 'media', label: 'Media & assets', files: ['09-media.spec.ts'] },
  { id: 'visual', label: 'Visual comparison', files: ['10-visual.spec.ts', '30-inventory-visual.spec.ts'] },
  { id: 'privacy', label: 'Privacy & consent', files: ['15-gdpr.spec.ts', '42-tracking-consent.spec.ts'] },
  { id: 'security', label: 'Security & third-party scripts', files: ['20-security.spec.ts', '38-third-party-scripts.spec.ts', '44-security-monitoring.spec.ts'] },
  { id: 'trust', label: 'Trust signals', files: ['21-trust.spec.ts'] },
  { id: 'newsletter', label: 'Newsletter', files: ['22-newsletter.spec.ts'] },
  { id: 'markets', label: 'Markets, currency & language', files: ['26-currency-i18n.spec.ts', '41-markets.spec.ts'] },
  { id: 'content', label: 'Content & spelling', files: ['29-content.spec.ts'] },
  { id: 'pages', label: 'Shared page quality', files: ['32-shared-pages.spec.ts'] },
  { id: 'analytics', label: 'Analytics & buyer journey', files: ['36-buyer-journey.spec.ts', '42-tracking-consent.spec.ts'] },
];

function normalizeCategories(value = []) {
  if (!Array.isArray(value) || Array.from(value).some(id => !TEST_CATEGORIES.some(category => category.id === id)) || new Set(value).size !== value.length)
    throw new Error('Choose unique test categories from the available list');
  return TEST_CATEGORIES.filter(category => value.includes(category.id)).map(category => category.id);
}

function categoryFiles(value) {
  const selected = normalizeCategories(value);
  return [...new Set(TEST_CATEGORIES.filter(category => selected.includes(category.id)).flatMap(category => category.files))];
}

function categoryMatch(value, supported) {
  const selected = normalizeCategories(value);
  if (!selected.length) return undefined;
  const files = categoryFiles(selected).filter(file => !supported || supported.test(file));
  // An empty platform/browser intersection must never broaden back to every suite.
  return files.length ? files.map(file => `**/${file}`) : /(?!)/;
}

module.exports = { TEST_CATEGORIES, normalizeCategories, categoryFiles, categoryMatch };
