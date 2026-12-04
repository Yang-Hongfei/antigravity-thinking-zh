import { execFileSync } from 'node:child_process';
import { ProxyAgent } from 'undici';

let cachedSysProxy = { value: '', ts: 0 };
const SYS_PROXY_TTL_MS = 30_000;
const agentPool = new Map();

/**
 * Normalize a proxy string like "127.0.0.1:7897" or "http=127.0.0.1:7897;https=127.0.0.1:7897".
 */
function normalizeProxyUrl(raw = '') {
  const s = String(raw || '').trim();
  if (!s || s.toLowerCase() === 'direct' || s.toLowerCase() === 'none') return '';

  // Handle Windows per-scheme format: "http=127.0.0.1:7897;https=127.0.0.1:7897"
  if (s.includes('=') && !s.includes('://')) {
    const parts = s.split(';').map((p) => p.trim());
    const httpsEntry = parts.find((p) => /^https=/i.test(p));
    const httpEntry = parts.find((p) => /^http=/i.test(p));
    const chosen = (httpsEntry || httpEntry || '').replace(/^https?=/i, '').trim();
    if (!chosen) return '';
    return /^https?:\/\//i.test(chosen) ? chosen : `http://${chosen}`;
  }

  if (/^https?:\/\//i.test(s)) return s;
  if (/^socks/i.test(s)) return '';
  return `http://${s}`;
}

/**
 * Detect Windows Internet Settings proxy from Registry when env vars aren't inherited by GUI subprocesses.
 */
function detectWindowsSystemProxy() {
  if (process.platform !== 'win32') return '';
  const now = Date.now();
  if (now - cachedSysProxy.ts < SYS_PROXY_TTL_MS) {
    return cachedSysProxy.value;
  }

  let detected = '';
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', timeout: 2000, windowsHide: true }
    );
    const enabledMatch = out.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i);
    const enabled = enabledMatch ? parseInt(enabledMatch[1], 16) !== 0 : false;
    if (enabled) {
      const serverMatch = out.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
      if (serverMatch?.[1]) {
        detected = normalizeProxyUrl(serverMatch[1].trim());
      }
    }
  } catch {
    // ignore registry errors
  }

  cachedSysProxy = { value: detected, ts: now };
  return detected;
}

/**
 * Resolve effective HTTP(S) proxy URL.
 * Priority: explicit setting -> env vars -> Windows System Proxy.
 */
export function resolveProxyUrl(explicitProxy = '') {
  const trimmed = String(explicitProxy || '').trim();
  if (trimmed.toLowerCase() === 'direct' || trimmed.toLowerCase() === 'none') {
    return '';
  }
  if (trimmed) {
    return normalizeProxyUrl(trimmed);
  }

  const fromEnv =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    '';
  if (fromEnv) {
    const normalized = normalizeProxyUrl(fromEnv);
    if (normalized) return normalized;
  }

  return detectWindowsSystemProxy();
}

function getProxyAgent(proxyUrl) {
  let agent = agentPool.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent(proxyUrl);
    agentPool.set(proxyUrl, agent);
  }
  return agent;
}

/**
 * Fetch helper backed by Node's native fetch + undici ProxyAgent.
 * Automatically routes through configured/env/Windows system proxy,
 * with automatic fallback to direct connection if the proxy itself is unreachable.
 */
export async function smartFetch(
  url,
  { method = 'GET', headers = {}, body = null, timeoutMs = 10000, proxyUrl = '' } = {}
) {
  const resolvedProxy = resolveProxyUrl(proxyUrl);
  const baseInit = {
    method,
    headers,
    ...(body != null ? { body } : {}),
  };

  if (resolvedProxy) {
    try {
      const res = await fetch(url, {
        ...baseInit,
        dispatcher: getProxyAgent(resolvedProxy),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      return wrapFetchResponse(res, buf);
    } catch (err) {
      const msg = `${err?.message || ''} ${err?.cause?.code || ''} ${err?.cause?.message || ''}`;
      if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND/i.test(msg)) {
        const res = await fetch(url, {
          ...baseInit,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const buf = Buffer.from(await res.arrayBuffer());
        return wrapFetchResponse(res, buf);
      }
      throw err;
    }
  }

  const res = await fetch(url, {
    ...baseInit,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return wrapFetchResponse(res, buf);
}

function wrapFetchResponse(res, buffer) {
  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    buffer,
    async text() {
      return buffer.toString('utf8');
    },
    async json() {
      return JSON.parse(buffer.toString('utf8'));
    },
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
  };
}
