// robots.txt decisions describe declared policy, not crawler access or search inclusion.
// Google: https://developers.google.com/crawling/docs/robots-txt/robots-txt-spec
// OpenAI: https://developers.openai.com/api/docs/bots
import robotsParser from 'robots-parser';
import type { InventoryPage } from './inventory';

const agents = [
  { token: 'Googlebot', purpose: 'search' },
  { token: 'OAI-SearchBot', purpose: 'search' },
  { token: 'GPTBot', purpose: 'training' },
  { token: 'ClaudeBot', purpose: 'training' },
  { token: 'Claude-SearchBot', purpose: 'search' },
  { token: 'Google-Extended', purpose: 'non-search-training-and-grounding-policy' },
] as const;

/** Evaluate only the fixed product tokens above; this does not impersonate a crawler. */
export function inspectCrawlerPolicy(robotsUrl: string, text: string, entries: InventoryPage[]) {
  // robots-parser treats unknown records as group boundaries. REP ignores them, so
  // retain only understood directives; preserve line numbers for diagnostics.
  let normalized = text
    .split(/\r\n|\n|\r/)
    .map(line => (/^\s*(?:user-agent|allow|disallow)\s*:/i.test(line) ? line : ''))
    .join('\n');
  const directives = normalized.split('\n').filter(line => line.trim());
  if (/^\s*user-agent\s*:/i.test(directives.at(-1) || '')) normalized += '\nDisallow:';
  const tokens = [...normalized.matchAll(/^\s*user-agent\s*:\s*([^#\s]+)\s*(?:#.*)?$/gim)]
    .map(match => match[1].toLowerCase().split('/')[0])
    .filter(Boolean);
  const otherTrainingSignal =
    /^\s*content-signal\s*:/im.test(text) || tokens.includes('__usage_ai-training');
  const parser = robotsParser(robotsUrl, normalized);
  const site = new URL(robotsUrl);
  const pages = entries.filter(entry => ['home', 'product', 'collection'].includes(entry.type));
  return {
    schemaVersion: 1,
    interpretation:
      'declared robots.txt policy only; not verified crawler access, indexing or AI visibility',
    otherTrainingSignalDetected: otherTrainingSignal,
    truncated: pages.length > 50,
    pages: pages.slice(0, 50).map((entry, index) => {
      let url: URL;
      try {
        url = new URL(entry.url);
      } catch {
        return { index, type: entry.type, path: null, queryPresent: false, decisions: [] };
      }
      const sameOrigin = url.origin === site.origin && !url.username && !url.password;
      return {
        index,
        type: entry.type,
        path: sameOrigin ? url.pathname : null,
        queryPresent: sameOrigin && Boolean(url.search),
        decisions: agents.map(agent => {
          // The dependency matches exact tokens only. Avoid guessing if a shorter
          // matching product token could affect provider-specific precedence.
          const name = agent.token.toLowerCase();
          const ambiguous = tokens.some(
            token => token !== '*' && token !== name && name.includes(token.replaceAll('*', '')),
          );
          const signalUnknown =
            otherTrainingSignal &&
            (agent.purpose === 'training' || agent.token === 'Google-Extended');
          const allowed =
            sameOrigin && tokens.length > 0 && !ambiguous && !signalUnknown
              ? parser.isAllowed(url.href, agent.token)
              : undefined;
          const reason = !sameOrigin
            ? 'different-origin-or-credentials'
            : !tokens.length
              ? 'no-valid-user-agent'
              : ambiguous
                ? 'ambiguous-agent-token'
                : signalUnknown
                  ? 'additional-training-signal'
                  : undefined;
          return {
            ...agent,
            status: allowed === true ? 'allowed' : allowed === false ? 'disallowed' : 'unverified',
            ...(reason ? { reason } : {}),
          };
        }),
      };
    }),
  };
}

/** Optional llms.txt inspection. Never follow or fetch links from the document. */
export function inspectLlmsText(status: number, contentType: string, body: string) {
  if (status === 404 || status === 410) return { status: 'absent', httpStatus: status };
  if (status !== 200) return { status: 'unverified', httpStatus: status };
  if (
    /text\/html|application\/xhtml\+xml/i.test(contentType) ||
    /^\s*(?:<!doctype\s+html|<html\b)/i.test(body)
  )
    return { status: 'html-response', httpStatus: status };
  if (
    contentType &&
    !/^(?:text\/(?:plain|markdown|x-markdown)|application\/octet-stream)(?:\s*;|\s*$)/i.test(
      contentType,
    )
  )
    return { status: 'non-text-response', httpStatus: status };
  if (Buffer.byteLength(body, 'utf8') > 512_000)
    return { status: 'unverified', httpStatus: status, reason: 'size-limit' };
  return {
    status: 'present',
    httpStatus: status,
    hasHeading: /^#\s+\S/m.test(body),
    hasMarkdownLink: /\[[^\]\n]+\]\([^\s)]+(?:\s+[^)]*)?\)/m.test(body),
    lengthBytes: Buffer.byteLength(body, 'utf8'),
  };
}
