/**
 * Require full TLS certificate and hostname validation for PostgreSQL URLs.
 * PGHOST-based local connections are configured separately.
 */
export function normalizeDatabaseUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';

  const existing = url.match(/(?:^|[?&])sslmode=([^&]*)/i);
  if (existing) return url.replace(/([?&])sslmode=[^&]*/gi, '$1sslmode=verify-full');

  return `${url}${url.includes('?') ? '&' : '?'}sslmode=verify-full`;
}
