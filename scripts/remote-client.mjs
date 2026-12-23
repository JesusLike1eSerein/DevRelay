// Dependency-free stdio bridge. Project configuration and credentials stay local.
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import os from 'node:os';
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const configPath = path.resolve(option('--config') ?? process.env.DEVRELAY_CONFIG ?? '.devrelay/project.json');
const endpointValue = option('--url') ?? process.env.DEVRELAY_MCP_URL;
if (!endpointValue) throw new Error('Specify the verified shared MCP URL with --url or DEVRELAY_MCP_URL.');
const endpoint = new URL(endpointValue);
if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
  throw new Error('Invalid remote MCP URL.');
}
let protocolVersion;

async function localContext() {
  // Re-read both files on every request, so changing projects never uses a cache.
  let actualConfigPath = configPath;
  if (path.basename(configPath) === 'project.json') {
    const flowPath = path.join(path.dirname(configPath), 'flow.json');
    try { await fs.access(flowPath); actualConfigPath = flowPath; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const config = JSON.parse(await fs.readFile(actualConfigPath, 'utf8'));
  if (config.workflowVersion === 2 && (!config.integrationBranch || !config.releaseBranch || (config.workflow?.releaseMode==='gitlab-release'?config.integrationBranch!==config.releaseBranch:config.integrationBranch===config.releaseBranch))) throw new Error('Workflow branch mapping does not match the release mode.');
  let fileEnv = {};
  try {
    fileEnv = Object.fromEntries((await fs.readFile(path.join(path.dirname(configPath), '.env'), 'utf8'))
      .split(/\r?\n/).flatMap(line => {
        const match = line.match(/^\s*(GITLAB_TOKEN|GITLAB_API_TOKEN|DEVRELAY_MCP_HTTP_TOKEN|DEVRELAY_MCP_AUTH_MODE)\s*=\s*(.*?)\s*$/);
        return match ? [[match[1], match[2].replace(/^(["'])(.*)\1$/, '$2')]] : [];
      }));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const gitlabToken = fileEnv.GITLAB_TOKEN || fileEnv.GITLAB_API_TOKEN || process.env.GITLAB_TOKEN || process.env.GITLAB_API_TOKEN;
  const mcpToken = fileEnv.DEVRELAY_MCP_HTTP_TOKEN || process.env.DEVRELAY_MCP_HTTP_TOKEN;
  const authMode = fileEnv.DEVRELAY_MCP_AUTH_MODE || process.env.DEVRELAY_MCP_AUTH_MODE || 'device';
  if (!['device', 'token'].includes(authMode)) throw new Error('DEVRELAY_MCP_AUTH_MODE must be device or token.');
  if (!gitlabToken) throw new Error('Configure your personal GitLab token in the local private .env or environment.');
  if (authMode === 'token' && !mcpToken) throw new Error('Token compatibility mode requires DEVRELAY_MCP_HTTP_TOKEN.');
  const project = Buffer.from(JSON.stringify(config)).toString('base64url');
  if (project.length > 12_000) throw new Error('Local project configuration exceeds the HTTP context limit.');
  return { project, gitlabToken, mcpToken, authMode };
}

const deviceHash = value => createHash('sha256').update(value).digest('hex');
const identityFile = path.resolve(process.env.DEVRELAY_DEVICE_FILE || path.join(os.homedir(), '.devrelay', 'device.json'));
let identityPromise;
async function loadDeviceIdentity() {
  const read = async () => {
    const data = JSON.parse(await fs.readFile(identityFile, 'utf8'));
    const key = createPublicKey(data.privateKey);
    if (data.schemaVersion !== 1 || key.asymmetricKeyType !== 'ed25519') throw Error('Invalid local device identity');
    const publicKey = key.export({ type: 'spki', format: 'pem' }).toString();
    return { privateKey: data.privateKey, publicKey, id: 'DR-' + deviceHash(key.export({ type: 'spki', format: 'der' })) };
  };
  try { return await read(); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('本机设备密钥无法读取，请检查私密设备文件；不要直接覆盖已有密钥。'); }
  await fs.mkdir(path.dirname(identityFile), { recursive: true, mode: 0o700 });
  const pair = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const temp = identityFile + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify({ schemaVersion: 1, privateKey: pair.privateKey }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    try { await fs.link(temp, identityFile); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { await fs.rm(temp, { force: true }); }
  return read();
}
function deviceUrl(action) {
  const url = new URL(endpoint);
  url.pathname = endpoint.pathname.replace(/\/mcp\/?$/, '/device/' + action);
  if (url.pathname === endpoint.pathname) throw Error('设备认证的 MCP 地址必须以 /mcp 结尾。');
  return url;
}
async function jsonDeviceRequest(url, body, headers = {}) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('设备认证服务返回 HTTP ' + response.status + '，请检查服务版本与设备授权状态。');
  return data;
}
async function signedDeviceHeaders(url, body, identity, project = '', gitlabToken = '') {
  const challenge = await jsonDeviceRequest(deviceUrl('challenge'), { publicKey: identity.publicKey });
  if (challenge.deviceId !== identity.id || !/^[A-Za-z0-9_-]{43}$/.test(challenge.nonce ?? '')) throw Error('设备认证挑战无效。');
  const proof = ['devrelay-device-v1', 'POST', url.pathname + url.search, challenge.nonce, deviceHash(JSON.stringify(body)), deviceHash(project), deviceHash(gitlabToken)].join('\n');
  return { 'x-devrelay-device-id': identity.id, 'x-devrelay-device-nonce': challenge.nonce, 'x-devrelay-device-signature': sign(null, Buffer.from(proof), identity.privateKey).toString('base64url') };
}
let approvedDevice, registeredAt = 0;
async function deviceAccessHeaders(body, project, gitlabToken) {
  identityPromise ??= loadDeviceIdentity();
  const identity = await identityPromise;
  if (!approvedDevice || Date.now() - registeredAt > 60_000 || Date.parse(approvedDevice.expiresAt) <= Date.now()) {
    const registration = { publicKey: identity.publicKey, name: os.hostname(), platform: os.platform() + ' / ' + os.arch() };
    const url = deviceUrl('request');
    const result = await jsonDeviceRequest(url, registration, await signedDeviceHeaders(url, registration, identity));
    const device = result.device;
    if (device?.id !== identity.id || device.status !== 'approved') {
      const state = { pending: '待审批', rejected: '已拒绝', disabled: '已禁用', expired: '已到期' }[device?.status] || '未授权';
      throw new Error('设备' + state + '，机器码：' + identity.id + '。请管理员在 ' + new URL('/admin', endpoint).href + ' 审批后重新连接 MCP。');
    }
    approvedDevice = device; registeredAt = Date.now();
  }
  return signedDeviceHeaders(endpoint, body, identity, project, gitlabToken);
}

function emit(message) {
  if (message.result?.protocolVersion) protocolVersion = message.result.protocolVersion;
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function forward(message) {
  const { project, gitlabToken, mcpToken, authMode } = await localContext();
  const authentication = authMode === 'device' ? await deviceAccessHeaders(message, project, gitlabToken) : { Authorization: `Bearer ${mcpToken}` };
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...authentication,
      'x-devrelay-project': project, 'x-devrelay-gitlab-token': gitlabToken,
      ...(protocolVersion ? { 'mcp-protocol-version': protocolVersion } : {})
    },
    body: JSON.stringify(message), redirect: 'error', signal: AbortSignal.timeout(120_000)
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Remote MCP returned HTTP ${response.status}; check local credentials, project configuration and service availability.`);
  }
  if (response.status === 202 || response.status === 204) return;
  const text = await response.text();
  if (!text.trim()) return;
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (data) emit(JSON.parse(data));
    }
  } else emit(JSON.parse(text));
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const active = new Set();
input.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); }
  catch { emit({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON-RPC input.' } }); return; }
  const task = forward(message).catch(error => {
    // Deliberately avoid logging response bodies, request headers or credentials.
    if (message.id !== undefined) emit({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } });
    else console.error('Remote MCP notification failed.');
  }).finally(() => active.delete(task));
  active.add(task);
});
await new Promise(resolve => input.on('close', resolve));
await Promise.allSettled(active);
