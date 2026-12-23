import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { readRequestContext, secretMatches } from './request-context.mjs';
import { GitLabClient } from './gitlab.mjs';
import { serviceVersion, serviceBuildInfo } from './version.mjs';
import { registerAdmin } from './admin.mjs';

export function createHttpApp({ host = '127.0.0.1', bearerToken, allowedOrigins, makeServer, integrations, accessTokens, devices, adminToken, tokenAuthEnabled = true, serviceInfo = serviceBuildInfo(), gitlabFactory = options => new GitLabClient(options) }) {
  if (!bearerToken && !accessTokens && !devices) throw new Error('Configure access tokens or DEVRELAY_MCP_HTTP_TOKEN for the shared HTTP service.');
  if (adminToken && adminToken === bearerToken) throw new Error('Use an independent DEVRELAY_ADMIN_TOKEN, separate from the legacy MCP token.');
  if (!allowedOrigins?.length) throw new Error('Set DEVRELAY_GITLAB_ALLOWED_ORIGINS for the shared HTTP service.');
  const app = createMcpExpressApp({ host });
  registerAdmin(app, { adminToken, accessTokens, devices, serviceInfo, tokenAuthEnabled, legacyTokenEnabled: Boolean(bearerToken) });
  app.post('/device/challenge', (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (!devices) return res.status(503).json({ error: 'Device authentication is not configured.' });
      res.json(devices.challenge(req.body?.publicKey, req.socket.remoteAddress ?? 'unknown'));
    } catch (error) { res.status(error.status ?? 503).json({ error: error.status ? error.message : 'Device authentication is unavailable.' }); }
  });
  app.post('/device/request', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (!devices) return res.status(503).json({ error: 'Device authentication is not configured.' });
      res.json({ device: await devices.request(req) });
    } catch (error) { res.status(error.status ?? 503).json({ error: error.status ? error.message : 'Device authentication is unavailable.' }); }
  });
  app.post('/gitlab/webhook/:integrationId', async (req, res) => {
    try {
      if (!integrations) return res.status(503).json({ error: 'Webhook integrations are not configured.' });
      const result = await integrations.handle(req.params.integrationId, { receivedSecret: req.get('x-gitlab-token'), eventName: req.get('x-gitlab-event'), payload: req.body });
      res.json(result);
    } catch (error) {
      console.error('GitLab webhook processing failed:', error.message);
      res.status(error.status ?? 422).json({ error: error.message });
    }
  });
  app.post('/gitlab/webhook', (_req, res) => res.status(410).json({ error: 'Register a project webhook with devrelay_configure_webhook.' }));
  app.post('/mcp', async (req, res) => {
    try {
      if (req.get('x-devrelay-device-id')) {
        if (!devices) return res.status(503).json({ error: 'Device authentication is not configured.' });
        await devices.authenticate(req);
      } else {
      if (!tokenAuthEnabled) return res.status(401).json({ error: 'Token compatibility authentication is disabled; use device authentication.' });
      const authorization = req.get('authorization') ?? '';
      const legacy = Boolean(bearerToken) && secretMatches('Bearer ' + bearerToken, authorization);
      const personal = !legacy && authorization.startsWith('Bearer ') && await accessTokens?.authenticate(authorization.slice(7));
      if (!legacy && !personal) return res.status(401).json({ error: 'Unauthorized' });
      }
    } catch (error) { return res.status(error.status ?? 503).json({ error: error.status ? error.message : 'Access validation is unavailable.' }); }
    let server;
    let transport;
    try {
      const { config, token } = readRequestContext(req, allowedOrigins);
      // Both context and credentials are request-scoped; never mutate process.env.
      const gitlab = gitlabFactory({ baseUrl: config.gitlabUrl, token });
      server = makeServer(config, gitlab, integrations ? { configureWebhook: input => integrations.configure(config, gitlab, input) } : {});
      transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      res.once('close', () => {
        Promise.allSettled([transport.close(), server.close()]).then(results => {
          if (results.some(result => result.status === 'rejected')) console.error('MCP request cleanup failed.');
        });
      });
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) res.status(error.status ?? 400).json({ error: error.message });
    }
  });
  app.get('/mcp', (_req, res) => res.status(405).send('Method not allowed'));
  app.delete('/mcp', (_req, res) => res.status(405).send('Method not allowed'));
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'devrelay', version: serviceVersion, buildId: serviceInfo.buildId, projectConfiguration: 'per-request' }));
  return app;
}
