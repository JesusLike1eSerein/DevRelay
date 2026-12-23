import { loadConfig, getGitLabToken } from './config.mjs';
import { GitLabClient } from './gitlab.mjs';

try {
  const configIndex = process.argv.indexOf('--config');
  if (configIndex !== -1 && !process.argv[configIndex + 1]) throw new Error('--config requires a JSON file path');
  const config = await loadConfig(configIndex === -1 ? undefined : process.argv[configIndex + 1]);
  console.log(`Project: ${config.project.name}`);
  console.log(`Code: ${config.codeRepository}`);
  console.log(`Issues: ${config.issueProject}`);
  console.log(`Knowledge: ${config.knowledgeRepository} @ ${config.knowledgeRef ?? '(GitLab default branch)'}`);
  console.log(`GitLab token: ${getGitLabToken() ? 'configured' : 'missing (set GITLAB_TOKEN)'}`);
  if (process.argv[2] === 'doctor') {
    const api = new GitLabClient({ baseUrl: config.gitlabUrl, token: getGitLabToken() });
    for (const [label, projectPath] of [['code', config.codeRepository], ['issues', config.issueProject], ['knowledge', config.knowledgeRepository]]) {
      const project = await api.project(projectPath);
      console.log(`${label} repository: reachable (${project.path_with_namespace})`);
    }
    const knowledge = await api.project(config.knowledgeRepository);
    console.log(`Knowledge default branch: ${knowledge.default_branch ?? '(empty repository)'}`);
    if (!knowledge.default_branch) {
      console.log('Initialize a README in GitLab before proposing the first knowledge MR.');
    } else {
      const ref = config.knowledgeRef ?? knowledge.default_branch;
      const branch = await api.branch(config.knowledgeRepository, ref);
      console.log(`Knowledge head: ${branch.commit.id}; protected: ${Boolean(branch.protected)}`);
      console.log('Review boundary: configure GitLab protected branches, restrict bot merge permissions and assign human reviewers.');
    }
  }
} catch (error) {
  console.error(`Configuration check failed: ${error.message}`);
  process.exitCode = 1;
}
