// Bounded geometry, not OCR, font quality or proof of assistive-technology output.
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/visual-design/typography.md
import type { Page } from '@playwright/test';

/** Inspect rendered text fragments without changing the page or exporting text. */
export async function inspectTextClipping(page: Page) {
  return page.evaluate(() => {
    const selector = 'main :is(h1,h2,h3,a[href],button)';
    const candidates = [...document.querySelectorAll<HTMLElement>(selector)];
    const observations: Array<{
      selector: string;
      index: number;
      clippedFragments: number;
      horizontal: boolean;
      vertical: boolean;
    }> = [];
    const verifiedIndices: number[] = [];
    let skipped = 0,
      totalNodes = 0,
      nodeBudgetExhausted = false,
      sampled = 0;
    for (const [index, target] of candidates.slice(0, 50).entries()) {
      sampled++;
      const box = target.getBoundingClientRect();
      if (
        box.width <= 0 ||
        box.height <= 0 ||
        target.closest('[hidden],[inert],[aria-hidden="true"]')
      )
        continue;
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (nodes.length >= 128 || (node.textContent?.length || 0) > 8192) break;
        nodes.push(node as Text);
      }
      if (node) {
        skipped++;
        continue;
      }
      totalNodes += nodes.length;
      if (totalNodes > 500) {
        nodeBudgetExhausted = true;
        sampled--;
        break;
      }
      let unknown = false,
        horizontal = false,
        vertical = false,
        fragments = 0,
        clippedFragments = 0,
        eligibleTextNodes = 0;
      for (const text of nodes) {
        const value = text.data;
        const first = value.search(/\S/u);
        if (first < 0) continue;
        const last = value.length - (value.match(/\s*$/u)?.[0].length || 0);
        const parent = text.parentElement;
        if (!parent || parent.closest('script,style,svg,[hidden],[inert],[aria-hidden="true"]'))
          continue;
        // Avoid counting a nested actionable control twice.
        const nested = parent.closest('a[href],button');
        if (nested && nested !== target && target.contains(nested)) continue;
        eligibleTextNodes++;
        const clips: Array<{
          left: number;
          right: number;
          top: number;
          bottom: number;
          x: boolean;
          y: boolean;
        }> = [];
        let ancestor: Element | null = parent;
        let depth = 0;
        for (; ancestor && depth < 32; ancestor = ancestor.parentElement, depth++) {
          const style = getComputedStyle(ancestor);
          if (
            style.display === 'none' ||
            style.visibility !== 'visible' ||
            style.opacity === '0' ||
            ['hidden', 'auto'].includes(style.contentVisibility) ||
            ancestor.matches('[hidden],[inert],[aria-hidden="true"]')
          ) {
            unknown = true;
            break;
          }
          if (
            style.transform !== 'none' ||
            (style.translate && style.translate !== 'none') ||
            (style.rotate && style.rotate !== 'none') ||
            (style.scale && style.scale !== 'none') ||
            (style.zoom && !['1', 'normal'].includes(style.zoom)) ||
            style.perspective !== 'none' ||
            style.clipPath !== 'none' ||
            style.maskImage !== 'none' ||
            ['fixed', 'absolute'].includes(style.position)
          ) {
            unknown = true;
            break;
          }
          if (
            ['auto', 'scroll'].includes(style.overflowX) ||
            ['auto', 'scroll'].includes(style.overflowY)
          ) {
            unknown = true;
            break;
          }
          const x = ['hidden', 'clip'].includes(style.overflowX),
            y = ['hidden', 'clip'].includes(style.overflowY);
          if (x || y) {
            if (
              ![
                'block',
                'flow-root',
                'flex',
                'grid',
                'inline-block',
                'inline-flex',
                'inline-grid',
              ].includes(style.display) ||
              ((style.overflowX === 'clip' || style.overflowY === 'clip') &&
                style.overflowClipMargin &&
                style.overflowClipMargin !== '0px')
            ) {
              unknown = true;
              break;
            }
            const rect = ancestor.getBoundingClientRect();
            clips.push({
              left: rect.left + ancestor.clientLeft,
              right: rect.left + ancestor.clientLeft + ancestor.clientWidth,
              top: rect.top + ancestor.clientTop,
              bottom: rect.top + ancestor.clientTop + ancestor.clientHeight,
              x,
              y,
            });
          }
        }
        if (ancestor || unknown) {
          unknown = true;
          break;
        }
        if (!clips.length) continue;
        const range = document.createRange();
        range.setStart(text, first);
        range.setEnd(text, last);
        for (const rect of range.getClientRects()) {
          if (++fragments > 256) {
            unknown = true;
            break;
          }
          if (rect.width <= 0 || rect.height <= 0) continue;
          let left = rect.left,
            right = rect.right,
            top = rect.top,
            bottom = rect.bottom;
          for (const clip of clips) {
            if (clip.x) {
              left = Math.max(left, clip.left);
              right = Math.min(right, clip.right);
            }
            if (clip.y) {
              top = Math.max(top, clip.top);
              bottom = Math.min(bottom, clip.bottom);
            }
          }
          const lostX = rect.width - Math.max(0, right - left) > 2;
          const lostY = rect.height - Math.max(0, bottom - top) > 2;
          if (lostX || lostY) {
            clippedFragments++;
            horizontal ||= lostX;
            vertical ||= lostY;
          }
        }
        range.detach();
        if (unknown) break;
      }
      if (unknown) {
        skipped++;
        continue;
      }
      if (eligibleTextNodes) verifiedIndices.push(index);
      if (clippedFragments)
        observations.push({
          selector: `${selector} >> nth=${index}`,
          index,
          clippedFragments,
          horizontal,
          vertical,
        });
    }
    return {
      observations,
      candidateCount: candidates.length,
      sampled,
      sampleTruncated: candidates.length > 50 || nodeBudgetExhausted,
      unverifiedCandidates: skipped,
      candidateLimit: 50,
      totalTextNodeLimit: 500,
      nodeBudgetExhausted,
      verifiedIndices,
      textNodeLimit: 128,
      fragmentLimit: 256,
      ancestorLimit: 32,
      glyphVisibilityVerified: false,
      osTextScaleVerified: false,
      textExported: false,
    };
  });
}
