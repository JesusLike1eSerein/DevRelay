import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const digest = token => createHash('sha256').update(token).digest('hex');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const ownerKey = owner => owner.normalize('NFKC').toLowerCase();

export class AccessTokens {
  constructor({ directory, now = () => Date.now() }) {
    this.filename = path.join(directory, 'access-tokens.json');
    this.now = now;
    this.pending = Promise.resolve();
  }

  async read() {
    try {
      const data = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      if (data.schemaVersion !== 1 || !Array.isArray(data.tokens) || data.tokens.some(t => !t.id || !t.owner || !/^[a-f0-9]{64}$/.test(t.digest) || !Number.isFinite(Date.parse(t.expiresAt)))) throw Error('Invalid access token store.');
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return { schemaVersion: 1, tokens: [] };
      throw error;
    }
  }

  status(token) { return token.revokedAt ? 'revoked' : Date.parse(token.expiresAt) <= this.now() ? 'expired' : 'active'; }
  public(token) {
    const { digest: _digest, ...metadata } = token;
    return { ...metadata, status: this.status(token) };
  }

  async list() {
    await this.pending;
    return (await this.read()).tokens.map(t => this.public(t)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async mutate(fn) {
    const operation = this.pending.catch(() => {}).then(async () => {
      const data = await this.read();
      const result = await fn(data.tokens);
      await fs.mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      const temp = this.filename + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        await fs.rename(temp, this.filename);
      } finally { await fs.rm(temp, { force: true }); }
      return result;
    });
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  expiration(value) {
    if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) || !Number.isFinite(Date.parse(value)) || Date.parse(value) <= this.now()) throw fail('请选择晚于当前时间的有效期。');
    return new Date(value).toISOString();
  }

  create({ owner, note = '', expiresAt }) {
    if (typeof owner !== 'string' || !owner.trim() || owner.trim().length > 100 || /[\x00-\x1f\x7f]/.test(owner)) throw fail('请填写使用人的姓名或账号（最多 100 字）。');
    if (typeof note !== 'string' || note.length > 200) throw fail('备注最多 200 字。');
    const expiration = this.expiration(expiresAt);
    return this.mutate(tokens => {
      owner = owner.trim();
      if (tokens.some(t => ownerKey(t.owner) === ownerKey(owner) && this.status(t) === 'active')) throw fail('该使用人已有有效 Token，请续期或先撤销原 Token。', 409);
      const secret = 'dfm_' + randomBytes(32).toString('base64url');
      const token = { id: randomUUID(), owner, note: note.trim(), prefix: secret.slice(0, 12), digest: digest(secret), createdAt: new Date(this.now()).toISOString(), expiresAt: expiration, revokedAt: null, lastUsedAt: null };
      tokens.push(token);
      return { token: this.public(token), secret };
    });
  }

  update(id, { expiresAt }) {
    const expiration = this.expiration(expiresAt);
    return this.mutate(tokens => {
      const token = tokens.find(t => t.id === id);
      if (!token) throw fail('Token 不存在。', 404);
      if (token.revokedAt) throw fail('已撤销的 Token 不能恢复，请重新发放。', 409);
      if (tokens.some(t => t.id !== id && ownerKey(t.owner) === ownerKey(token.owner) && this.status(t) === 'active')) throw fail('该使用人已有另一枚有效 Token。', 409);
      token.expiresAt = expiration;
      return this.public(token);
    });
  }

  revoke(id) {
    return this.mutate(tokens => {
      const token = tokens.find(t => t.id === id);
      if (!token) throw fail('Token 不存在。', 404);
      token.revokedAt ??= new Date(this.now()).toISOString();
      return this.public(token);
    });
  }

  async authenticate(secret) {
    if (typeof secret !== 'string' || !/^dfm_[A-Za-z0-9_-]{43}$/.test(secret)) return false;
    await this.pending;
    const hashed = digest(secret);
    const token = (await this.read()).tokens.find(t => t.digest === hashed && this.status(t) === 'active');
    if (!token) return false;
    if (!token.lastUsedAt || this.now() - Date.parse(token.lastUsedAt) >= 60_000) {
      return this.mutate(tokens => {
        const current = tokens.find(t => t.id === token.id);
        if (!current || this.status(current) !== 'active') return false;
        current.lastUsedAt = new Date(this.now()).toISOString();
        return true;
      });
    }
    return true;
  }
}
