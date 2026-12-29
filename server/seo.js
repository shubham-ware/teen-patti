// Search-engine plumbing: where the site lives, what crawlers may read, and which URLs stay out of the index.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const CLEAN_HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/** The site's absolute base URL: PUBLIC_URL, else the request's host if it looks like a host, else ''. */
export function siteBase(publicUrl, req) {
  if (publicUrl) return publicUrl;
  const host = req.headers?.host;
  return typeof host === 'string' && CLEAN_HOST.test(host) ? `https://${host}` : '';
}

export function robotsTxt(base) {
  const lines = ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /api/', 'Disallow: /socket.io/'];
  if (base) lines.push('', `Sitemap: ${base}/sitemap.xml`);
  return `${lines.join('\n')}\n`;
}

const PUBLIC_PAGES = ['/', '/terms', '/privacy'];

export function sitemapXml(base) {
  const urls = PUBLIC_PAGES.map((p) => `  <url><loc>${base}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** App-only URLs that serve the same page as `/`: crawlable, but kept out of the index. */
export const isNoindex = (path) => path === '/admin' || path === '/shop' || /^\/(t|poker)\/\d+$/.test(path);

export const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt', '.xml']);

/**
 * Send a text-or-binary body with gzip (when compressible and accepted), a strong ETag over the bytes sent,
 * and a 304 when the client already holds them. HEAD gets the headers only.
 */
export function sendBody(req, res, status, headers, data, compressible) {
  let body = data;
  const out = { ...headers };
  if (compressible) {
    out.vary = 'accept-encoding';
    if (/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
      body = gzipSync(data);
      out['content-encoding'] = 'gzip';
    }
  }
  out.etag = `"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
  if (req.headers['if-none-match'] === out.etag) {
    res.writeHead(304, { etag: out.etag, ...(out.vary && { vary: out.vary }), 'cache-control': out['cache-control'] ?? 'no-cache' });
    return res.end();
  }
  out['content-length'] = body.length;
  res.writeHead(status, out);
  res.end(req.method === 'HEAD' ? undefined : body);
}
