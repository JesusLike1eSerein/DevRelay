import { timingSafeEqual } from 'node:crypto';
import { normalizeConfig } from './config.mjs';

export function secretMatches(expected, received) {
  if (!expected || !received) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readRequestContext(req, allowedOrigins) {
  const encoded = req.get('x-devrelay-project');
  const token = req.get('x-devrelay-gitlab-token');
  if (!encoded || !token) {
    const error = new Error('Send the local project configuration and your own GitLab token through the remote client.');
    error.status = 400;
    throw error;
  }
  if (encoded.length > 12_000 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid project context encoding.');
  let config;
  try { config = normalizeConfig(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))); }
  catch { throw new Error('Invalid local project configuration.'); }
  if (!allowedOrigins.includes(new URL(config.gitlabUrl).origin)) {
    const error = new Error('The GitLab origin is not allowed by this service.');
    error.status = 403;
    throw error;
  }
  return { config, token };
}
