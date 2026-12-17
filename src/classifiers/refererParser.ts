import { RefererEntry } from '../types';

export interface ParsedReferer {
  raw: string;
  host: string;
  revLabels: string[];
  isIpOrSpecial: boolean;
}

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function parseReferer(rawReferer: string): ParsedReferer {
  const token = !rawReferer || rawReferer.trim() === '' ? '-' : rawReferer.trim();
  if (token === '-') {
    return {
      raw: '-',
      host: '(Direct / None)',
      revLabels: ['(Direct / None)'],
      isIpOrSpecial: true,
    };
  }

  let candidate = token;
  // Handle URLs that might have spaces encoded as '+'
  if (candidate.includes('+')) {
    candidate = candidate.replace(/\+/g, '%20');
  }

  let hostname = '';
  try {
    const parsed = new URL(candidate);
    hostname = parsed.hostname.toLowerCase();
  } catch {
    // Fallback regex extraction if URL is slightly malformed
    const match = candidate.match(/^(?:https?:\/\/)?([^/?#:]+)/i);
    if (match && match[1]) {
      hostname = match[1].toLowerCase();
    } else {
      return {
        raw: token,
        host: token,
        revLabels: [token],
        isIpOrSpecial: true,
      };
    }
  }

  // Strip trailing dot in FQDN if present
  if (hostname.endsWith('.')) {
    hostname = hostname.slice(0, -1);
  }

  if (!hostname) {
    return {
      raw: token,
      host: '(Direct / None)',
      revLabels: ['(Direct / None)'],
      isIpOrSpecial: true,
    };
  }

  // Check if IPv4, IPv6, or localhost/single-label host
  if (
    IPV4_REGEX.test(hostname) ||
    hostname.startsWith('[') ||
    hostname.includes(':') ||
    !hostname.includes('.')
  ) {
    return {
      raw: token,
      host: hostname,
      revLabels: [hostname],
      isIpOrSpecial: true,
    };
  }

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length === 0) {
    return {
      raw: token,
      host: hostname,
      revLabels: [hostname],
      isIpOrSpecial: true,
    };
  }

  const revLabels = labels.slice().reverse();
  return {
    raw: token,
    host: hostname,
    revLabels,
    isIpOrSpecial: false,
  };
}

/**
 * Slices a RefererEntry to the requested subdomain depth:
 * - depth = -1: Full raw Referer URL
 * - depth = 0:  Full normalized hostname
 * - depth >= 1: Up to `depth` domain labels from the right (e.g. depth=2 -> "ca.gov", depth=3 -> "conservation.ca.gov")
 */
export function getRefererKeyAtDepth(entry: Pick<RefererEntry, 'raw' | 'host' | 'revLabels' | 'isIpOrSpecial'>, depth: number): string {
  if (depth === -1) {
    return entry.raw === '-' ? '(Direct / None)' : entry.raw;
  }
  if (depth === 0 || entry.isIpOrSpecial) {
    return entry.host;
  }
  const count = Math.min(Math.max(1, depth), entry.revLabels.length);
  const sliced: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    sliced.push(entry.revLabels[i]);
  }
  return sliced.join('.');
}
