import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { normalizeConfig } from './config.mjs';
import { secretMatches } from './request-context.mjs';
import { handleGitLabWebhook } from './webhook.mjs';

export class WebhookIntegrations {
  constructor({ directory, encryptionKey, publicUrl, allowedOrigins, gitlabFactory }) {
    this.directory = directory;
    this.key = Buffer.from(encryptionKey ?? '', 'hex');
    if (this.key.length !== 32) throw new Error('Set a 32-byte hex DEVRELAY_INTEGRATION_KEY.');
    this.publicUrl = new URL(publicUrl).origin;
    this.allowedOrigins = allowedOrigins;
    this.gitlabFactory = gitlabFactory;
    this.pending = new Map();
  }

  id(config) { return createHash('sha256').update(`${config.gitlabUrl}|${config.codeRepository}`).digest('hex'); }

  async read(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid webhook integration.');
    const data = JSON.parse(await fs.readFile(path.join(this.directory, `${id}.json`), 'utf8'));
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(data.iv, 'hex'));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(Buffer.from(data.tag, 'hex'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.encrypted, 'base64')), decipher.final()]).toString('utf8'));
  }

  async write(id, grant) {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(id));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(grant)), cipher.final()]);
    const tmp = path.join(this.directory, `${id}.${randomBytes(6).toString('hex')}.tmp`);
    await fs.writeFile(tmp, JSON.stringify({ iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), encrypted: encrypted.toString('base64') }), { mode: 0o600 });
    await fs.rename(tmp, path.join(this.directory, `${id}.json`));
  }

  async repositoryConfig(grant, gitlab, ref) {
    const raw = await gitlab.getRawFile(grant.codeRepository, '.devrelay/project.json', ref);
    const config = normalizeConfig(JSON.parse(raw));
    if (config.gitlabUrl !== grant.gitlabUrl || config.codeRepository !== grant.codeRepository || !this.allowedOrigins.includes(new URL(config.gitlabUrl).origin)) {
      throw new Error('Committed webhook configuration does not match its repository identity.');
    }
    return config;
  }

  async configure(config, gitlab, { preview = true } = {}) {
    const id = this.id(config);
    const previous = this.pending.get(id) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const project = await gitlab.project(config.codeRepository);
      const locator = { gitlabUrl: config.gitlabUrl, codeRepository: config.codeRepository };
      // Unattended callbacks read the committed mapping, never a server-side copy.
      await this.repositoryConfig(locator, gitlab, project.default_branch);
      const url = `${this.publicUrl}/gitlab/webhook/${id}`;
      const hooks = await gitlab.request('GET', gitlab.projectPath(project, '/hooks'));
      const existing = hooks.find(hook => hook.url === url || hook.url === `${this.publicUrl}/gitlab/webhook`);
      const result = { preview, webhookUrl: url, existingHookId: existing?.id ?? null, configurationSource: '.devrelay/project.json at the pipeline commit', storesProjectConfiguration: false };
      if (preview) return result;
      let old;
      try { old = await this.read(id); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const secret = old?.secret ?? randomBytes(32).toString('hex');
      const hook = await gitlab.request(existing ? 'PUT' : 'POST', gitlab.projectPath(project, existing ? `/hooks/${existing.id}` : '/hooks'), {
        body: { url, token: secret, pipeline_events: true }
      });
      await this.write(id, { ...locator, token: gitlab.token, secret, hookId: hook.id });
      return { ...result, hookId: hook.id, registered: true };
    });
    this.pending.set(id, current);
    try { return await current; }
    finally { if (this.pending.get(id) === current) this.pending.delete(id); }
  }

  async handle(id, { receivedSecret, eventName, payload }) {
    let grant;
    try { grant = await this.read(id); }
    catch { const error = new Error('Unknown webhook integration.'); error.status = 401; throw error; }
    if (!secretMatches(grant.secret, receivedSecret)) {
      const error = new Error('Invalid GitLab webhook token.'); error.status = 401; throw error;
    }
    if (payload.project?.path_with_namespace !== grant.codeRepository) {
      const error = new Error('Webhook repository does not match its integration.'); error.status = 403; throw error;
    }
    const gitlab = this.gitlabFactory({ baseUrl: grant.gitlabUrl, token: grant.token });
    const project = await gitlab.project(grant.codeRepository);
    const sha = payload.object_attributes?.sha;
    const ref = /^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(sha ?? '') ? sha : project.default_branch;
    const config = await this.repositoryConfig(grant, gitlab, ref);
    return handleGitLabWebhook(config, gitlab, { secret: grant.secret, receivedSecret, eventName, payload });
  }
}
