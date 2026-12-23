import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const hash = value => createHash('sha256').update(value).digest('hex');
export function deviceIdentity(publicKey) {
  if (typeof publicKey !== 'string' || publicKey.length > 200) throw fail('设备公钥无效。');
  let key;
  try { key = createPublicKey(publicKey); } catch { throw fail('设备公钥无效。'); }
  if (key.asymmetricKeyType !== 'ed25519') throw fail('设备必须使用 Ed25519 密钥。');
  const pem = key.export({ type: 'spki', format: 'pem' }).toString();
  return { id: 'DR-' + hash(key.export({ type: 'spki', format: 'der' })), publicKey: pem, key };
}
export function deviceProof({ method, target, nonce, body, project = '', gitlabToken = '' }) {
  return ['devrelay-device-v1', method, target, nonce, hash(JSON.stringify(body)), hash(project), hash(gitlabToken)].join('\n');
}

export class Devices {
  constructor({ directory, now = () => Date.now() }) {
    this.filename = path.join(directory, 'devices.json');
    this.now = now;
    this.pending = Promise.resolve();
    this.challenges = new Map();
    this.rates = new Map();
  }
  async read() {
    try {
      const data = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      if (data.schemaVersion !== 1 || !Array.isArray(data.devices) || data.devices.some(d => !['pending', 'approved', 'rejected', 'disabled'].includes(d.state) || deviceIdentity(d.publicKey).id !== d.id || (d.state === 'approved' && !Number.isFinite(Date.parse(d.expiresAt))))) throw Error('Invalid device store');
      return data;
    } catch (error) { if (error.code === 'ENOENT') return { schemaVersion: 1, devices: [] }; throw error; }
  }
  status(device) { return device.state === 'approved' && Date.parse(device.expiresAt) <= this.now() ? 'expired' : device.state; }
  public(device) { const { publicKey: _key, ...metadata } = device; return { ...metadata, status: this.status(device) }; }
  async list() { await this.pending; return (await this.read()).devices.map(d => this.public(d)).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)); }
  async mutate(fn) {
    const operation = this.pending.catch(() => {}).then(async () => {
      const data = await this.read(), result = await fn(data.devices);
      await fs.mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      const temp = this.filename + '.' + randomUUID() + '.tmp';
      try { await fs.writeFile(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); await fs.rename(temp, this.filename); }
      finally { await fs.rm(temp, { force: true }); }
      return result;
    });
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }
  challenge(publicKey, address) {
    const identity = deviceIdentity(publicKey);
    for (const [key, record] of this.challenges) if (record.expiresAt <= this.now()) this.challenges.delete(key);
    for (const [key, record] of this.rates) if (record.until <= this.now()) this.rates.delete(key);
    const rateKey = address + '|' + identity.id;
    const rate = this.rates.get(rateKey);
    if (this.challenges.size >= 20000 || this.rates.size >= 5000 && !rate || rate?.count >= 240) throw fail('设备请求频率过高，请稍后重试。', 429);
    this.rates.set(rateKey, { count: (rate?.count ?? 0) + 1, until: rate?.until ?? this.now() + 60_000 });
    const nonce = randomBytes(32).toString('base64url'), expiresAt = this.now() + 60_000;
    this.challenges.set(nonce, { id: identity.id, expiresAt });
    return { deviceId: identity.id, nonce, expiresAt: new Date(expiresAt).toISOString() };
  }
  verifyRequest(req, publicKey) {
    const identity = deviceIdentity(publicKey);
    const nonce = req.get('x-devrelay-device-nonce'), signature = req.get('x-devrelay-device-signature');
    const challenge = this.challenges.get(nonce);
    if (!challenge || challenge.expiresAt <= this.now() || challenge.id !== identity.id || req.get('x-devrelay-device-id') !== identity.id || !/^[A-Za-z0-9_-]{86}$/.test(signature ?? '')) throw fail('设备认证无效，请重新连接 MCP。', 401);
    this.challenges.delete(nonce);
    const proof = deviceProof({ method: req.method, target: req.originalUrl, nonce, body: req.body, project: req.get('x-devrelay-project'), gitlabToken: req.get('x-devrelay-gitlab-token') });
    if (!verify(null, Buffer.from(proof), identity.key, Buffer.from(signature, 'base64url'))) throw fail('设备签名无效。', 401);
    return identity;
  }
  async request(req) {
    const input = req.body;
    const identity = this.verifyRequest(req, input?.publicKey);
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || /[\x00-\x1f\x7f]/.test(input.name) || typeof input.platform !== 'string' || input.platform.length > 100) throw fail('设备名称或系统信息无效。');
    await this.pending;
    const existing = (await this.read()).devices.find(d => d.id === identity.id);
    if (existing && this.now() - Date.parse(existing.lastRequestAt) < 60_000) return this.public(existing);
    return this.mutate(devices => {
      let device = devices.find(d => d.id === identity.id);
      const time = new Date(this.now()).toISOString();
      if (!device) {
        if (devices.length >= 10000) throw fail('设备申请记录已达上限，请联系管理员。', 503);
        device = { id: identity.id, publicKey: identity.publicKey, name: input.name.trim(), platform: input.platform, owner: '', note: '', state: 'pending', requestedAt: time, lastRequestAt: time, lastUsedAt: null, expiresAt: null, approvedAt: null, rejectedAt: null, disabledAt: null };
        devices.push(device);
      } else { device.lastRequestAt = time; device.name = input.name.trim(); device.platform = input.platform; }
      return this.public(device);
    });
  }
  async authenticate(req) {
    const id = req.get('x-devrelay-device-id');
    if (!/^DR-[a-f0-9]{64}$/.test(id ?? '')) throw fail('缺少有效设备身份。', 401);
    await this.pending;
    const device = (await this.read()).devices.find(d => d.id === id);
    if (!device) throw fail('设备尚未提交申请，请升级并重新连接 MCP。', 403);
    this.verifyRequest(req, device.publicKey);
    if (this.status(device) !== 'approved') throw fail('设备未获授权、已到期或已禁用，请联系管理员。', 403);
    if (device.lastUsedAt && this.now() - Date.parse(device.lastUsedAt) < 60_000) return true;
    // Recheck authorization in the write queue so disabling cannot be undone by usage updates.
    return this.mutate(devices => {
      const current = devices.find(d => d.id === id);
      if (!current || this.status(current) !== 'approved') throw fail('设备未获授权、已到期或已禁用，请联系管理员。', 403);
      if (!current.lastUsedAt || this.now() - Date.parse(current.lastUsedAt) >= 60_000) current.lastUsedAt = new Date(this.now()).toISOString();
      return true;
    });
  }
  update(id, { action, expiresAt, owner = '', note = '' } = {}) {
    if (!['approve', 'reject', 'disable', 'expiry'].includes(action)) throw fail('设备管理操作无效。');
    if (typeof owner !== 'string' || owner.length > 100 || typeof note !== 'string' || note.length > 200) throw fail('使用人或备注过长。');
    if (['approve', 'expiry'].includes(action) && (typeof expiresAt !== 'string' || expiresAt.length > 40 || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(expiresAt) || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= this.now())) throw fail('请选择晚于当前时间的有效期。');
    return this.mutate(devices => {
      const device = devices.find(d => d.id === id);
      if (!device) throw fail('设备申请不存在。', 404);
      const time = new Date(this.now()).toISOString();
      if (action === 'approve') { device.state = 'approved'; device.approvedAt = time; device.owner = owner.trim(); device.note = note.trim(); device.expiresAt = new Date(expiresAt).toISOString(); }
      if (action === 'expiry') { if (device.state !== 'approved') throw fail('请先批准该设备，再修改有效期。', 409); device.expiresAt = new Date(expiresAt).toISOString(); device.owner = owner.trim(); device.note = note.trim(); }
      if (action === 'reject') { if (device.state !== 'pending') throw fail('只有待审批的申请可以拒绝。', 409); device.state = 'rejected'; device.rejectedAt = time; }
      if (action === 'disable') { device.state = 'disabled'; device.disabledAt = time; }
      return this.public(device);
    });
  }
}
