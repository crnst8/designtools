// Outbound HTTP with a browser-ish UA, size caps, timeouts and SSRF guards.
// Everything the scraper and extractor fetch goes through here.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const PAGE_HEADERS = {
  "user-agent": UA,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
};

export const ASSET_HEADERS = {
  "user-agent": UA,
  accept: "*/*",
};

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB per asset

/** Blocks loopback / link-local / RFC1918 so a pasted URL can't probe the LAN. */
function isPrivateAddress(ip: string): boolean {
  if (ip === "::1" || ip === "0.0.0.0") return true;
  if (ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

/**
 * Private addresses are reachable by default: this is a local design tool and
 * "what colours does my staging site use?" is a first-class use case. Set
 * BLOCK_PRIVATE_HOSTS=1 if you ever expose the backend beyond localhost, which
 * turns the LAN/loopback guard on.
 */
export const BLOCK_PRIVATE = process.env.BLOCK_PRIVATE_HOSTS === "1";

/** Normalises user input into a safe absolute http(s) URL, or throws. */
export async function assertSafeUrl(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error("That doesn't look like a URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("Only http and https URLs are supported");
  }
  if (!BLOCK_PRIVATE) return u;

  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new Error("Local addresses are not allowed");
  }
  const addrs = isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true }).catch(() => {
        throw new Error(`Could not resolve ${u.hostname}`);
      });
  if (addrs.some((a) => isPrivateAddress(a.address))) {
    throw new Error("Private/internal addresses are not allowed");
  }
  return u;
}

export interface Fetched {
  url: string; // final URL after redirects
  status: number;
  contentType: string;
  body: Buffer;
}

export async function fetchBytes(
  url: string,
  init: { headers?: Record<string, string>; timeout?: number; maxBytes?: number } = {}
): Promise<Fetched> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), init.timeout ?? 20_000);
  try {
    const res = await fetch(url, {
      headers: init.headers ?? ASSET_HEADERS,
      redirect: "follow",
      signal: ctl.signal,
    });
    const cap = init.maxBytes ?? MAX_BYTES;
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > cap) throw new Error(`Too large (${declared} bytes)`);

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > cap) throw new Error(`Too large (${buf.byteLength} bytes)`);

    return {
      url: res.url || url,
      status: res.status,
      contentType: (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(),
      body: buf,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(url: string, timeout = 20_000): Promise<Fetched & { text: string }> {
  const r = await fetchBytes(url, { headers: PAGE_HEADERS, timeout, maxBytes: 8 * 1024 * 1024 });
  return { ...r, text: r.body.toString("utf8") };
}

/** Bounded-concurrency map — keeps us from hammering a site with 200 sockets. */
export async function pooled<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
