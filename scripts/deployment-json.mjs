import fs from 'node:fs';

function parseObject(text) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
  return value;
}

export function deploymentOptions(config, mode) {
  if (!['test', 'production'].includes(mode)) throw new Error('Invalid deployment mode');
  const deployment = config.deployment?.[mode];
  if (!deployment || deployment.driver !== 'runner-docker' || !Number.isInteger(deployment.port) || deployment.port < 1024 || deployment.port > 65535) {
    throw new Error('Configure runner-docker deployment and a valid port');
  }
  const containerPort = deployment.containerPort ?? 3000;
  const healthPath = deployment.healthPath ?? '/health';
  if (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535 || typeof healthPath !== 'string' || !/^\/[A-Za-z0-9_./-]*$/.test(healthPath)) {
    throw new Error('Invalid health endpoint');
  }
  return { port: deployment.port, containerPort, healthPath };
}

export function testedSource(source) {
  if (typeof source.candidateSha !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(source.candidateSha)) throw new Error('Invalid tested source SHA');
  const digest = source.images?.[0]?.digest;
  if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(digest)) throw new Error('Invalid tested image digest');
  return { candidateSha: source.candidateSha, digest };
}

export function deploymentReport(config, env) {
  const mode = env.DEVRELAY_DEPLOY_MODE;
  const options = deploymentOptions(config, mode);
  if (Number(env.DEVRELAY_DEPLOY_PORT) !== options.port) throw new Error('Deployment port does not match configuration');
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(env.CI_COMMIT_SHA ?? '') || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(env.DEVRELAY_TESTED_SHA ?? '')) throw new Error('Invalid deployment commit SHA');
  if (!/^sha256:[a-f0-9]{64}$/i.test(env.DEVRELAY_DEPLOY_IMAGE_ID ?? '')) throw new Error('Invalid deployed image digest');
  const host = config.deployment[mode].host;
  return {
    environment: mode,
    commitSha: env.CI_COMMIT_SHA,
    testedCommitSha: env.DEVRELAY_TESTED_SHA,
    containerName: env.DEVRELAY_DEPLOY_CONTAINER,
    imageId: env.DEVRELAY_DEPLOY_IMAGE_ID,
    runnerId: env.CI_RUNNER_ID,
    runnerHost: env.DEVRELAY_RUNNER_HOST,
    port: options.port,
    url: host ? 'http://' + host + ':' + options.port : undefined,
    health: 'passed'
  };
}

export function runDeploymentJson(command, text, env) {
  const input = parseObject(text);
  if (command === 'config') {
    const options = deploymentOptions(input, env.DEVRELAY_DEPLOY_MODE);
    return [options.port, options.containerPort, options.healthPath].join('\n');
  }
  if (command === 'source') {
    const source = testedSource(input);
    return [source.candidateSha, source.digest].join('\n');
  }
  if (command === 'report') return JSON.stringify(deploymentReport(input, env), null, 2);
  throw new Error('Invalid deployment JSON operation');
}

if (process.env.DEVRELAY_JSON_COMMAND) {
  try {
    process.stdout.write(runDeploymentJson(process.env.DEVRELAY_JSON_COMMAND, fs.readFileSync(0, 'utf8'), process.env) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
