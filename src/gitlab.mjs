function encodeProject(project) {
  return encodeURIComponent(project);
}

export class GitLabClient {
  constructor({ baseUrl, token, fetchImpl = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.projects = new Map();
  }

  async request(method, pathname, { query, body } = {}) {
    if (!this.token) throw new Error('GitLab token is missing; set GITLAB_TOKEN with api/read_api and repository read access');
    const url = new URL(`${this.baseUrl}/api/v4${pathname}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (Array.isArray(value)) { for (const item of value) url.searchParams.append(key, String(item)); }
      else if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const response = await this.fetchImpl(url, {
      method,
      headers: {
        'PRIVATE-TOKEN': this.token,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error'
    });
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      const message = typeof data === 'object' && data !== null ? JSON.stringify(data) : String(data ?? '');
      const error = new Error(`GitLab ${method} ${pathname} returned ${response.status}: ${message.slice(0, 500).replaceAll(this.token, '[REDACTED]')}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async project(projectPath, fresh = false) {
    if (fresh || !this.projects.has(projectPath)) {
      const project = await this.request('GET', `/projects/${encodeProject(projectPath)}`);
      this.projects.set(projectPath, project);
    }
    return this.projects.get(projectPath);
  }

  projectPath(project, tail = '') {
    return `/projects/${project.id}${tail}`;
  }

  async listIssues(projectPath, search, state = 'opened') {
    const project = await this.project(projectPath);
    const issues = await this.request('GET', this.projectPath(project, '/issues'), {
      query: { search, state, per_page: 30, order_by: 'updated_at', sort: 'desc' }
    });
    return { project, issues };
  }

  async getIssue(projectPath, iid) {
    const project = await this.project(projectPath);
    const issue = await this.request('GET', this.projectPath(project, `/issues/${iid}`));
    return { project, issue };
  }

  async createIssue(projectPath, { title, description, dueDate, labels, assigneeId }) {
    const project = await this.project(projectPath);
    await this.ensureLabels(projectPath, labels);
    const issue = await this.request('POST', this.projectPath(project, '/issues'), {
      body: {
        title,
        description,
        due_date: dueDate,
        labels: labels.join(','),
        ...(assigneeId ? { assignee_ids: [assigneeId] } : {})
      }
    });
    return { project, issue };
  }

  async listKnowledge(projectPath, ref, path = '') {
    const project = await this.project(projectPath);
    const entries = [];
    for (let page = 1; page <= 50; page += 1) {
      let batch;
      try {
        batch = await this.request('GET', this.projectPath(project, '/repository/tree'), {
          query: { ref, path, recursive: true, per_page: 100, page }
        });
      } catch (error) {
        if (error.status === 404) return { project, entries: [] };
        throw error;
      }
      entries.push(...batch);
      if (batch.length < 100) break;
    }
    return { project, entries };
  }

  async branch(projectPath, branchName) {
    const project = await this.project(projectPath);
    return this.request('GET', this.projectPath(project, `/repository/branches/${encodeURIComponent(branchName)}`));
  }

  async getRawFile(projectPath, filePath, ref) {
    const project = await this.project(projectPath);
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('%2F');
    const url = new URL(`${this.baseUrl}/api/v4${this.projectPath(project, `/repository/files/${encodedPath}/raw`)}`);
    url.searchParams.set('ref', ref);
    const response = await this.fetchImpl(url, {
      headers: { 'PRIVATE-TOKEN': this.token },
      signal: AbortSignal.timeout(20_000),
      redirect: 'error'
    });
    if (!response.ok) {
      const error = new Error(`GitLab GET repository file returned ${response.status}: ${filePath}`);
      error.status = response.status;
      throw error;
    }
    return response.text();
  }

  async findUser(projectPath, username) {
    const project = await this.project(projectPath);
    const users = await this.request('GET', this.projectPath(project, '/members/all'), {
      query: { query: username, per_page: 20 }
    });
    return users.find(user => user.username === username || user.name === username);
  }

  async openBranch(projectPath, branch, ref) {
    const project = await this.project(projectPath);
    return this.request('POST', this.projectPath(project, '/repository/branches'), {
      body: { branch, ref }
    });
  }

  async getFileMetadata(projectPath, filePath, ref) {
    const project = await this.project(projectPath);
    return this.request('GET', this.projectPath(project, '/repository/files/' + encodeURIComponent(filePath)), { query: { ref } });
  }

  async createMRPipeline(projectPath, iid) {
    const project = await this.project(projectPath);
    try { return await this.request('POST', this.projectPath(project, '/merge_requests/' + iid + '/pipelines')); }
    catch(error){
      if(error.status!==405)throw error;
      const mr=await this.mergeRequest(projectPath,iid);
      for(let attempt=0;attempt<4;attempt++){
        const pipelines=await this.request('GET',this.projectPath(project,'/merge_requests/'+iid+'/pipelines'),{query:{per_page:100}});
        const existing=pipelines.find(p=>p.sha===mr.sha&&['created','pending','running','success','preparing','waiting_for_resource'].includes(p.status));
        if(existing)return existing;
        if(attempt<3)await new Promise(resolve=>setTimeout(resolve,500));
      }
      throw error;
    }
  }

  async commitFiles(projectPath, { branch, startBranch, commitMessage, actions }) {
    const project = await this.project(projectPath);
    return this.request('POST', this.projectPath(project, '/repository/commits'), {
      body: { branch, start_branch: startBranch, commit_message: commitMessage, actions }
    });
  }

  async createMergeRequest(projectPath, { sourceBranch, targetBranch, title, description, labels, reviewerIds }) {
    const project = await this.project(projectPath);
    await this.ensureLabels(projectPath, labels);
    return this.request('POST', this.projectPath(project, '/merge_requests'), {
      body: {
        source_branch: sourceBranch,
        target_branch: targetBranch,
        title,
        description,
        labels: labels.join(','),
        ...(reviewerIds?.length ? { reviewer_ids: reviewerIds } : {})
      }
    });
  }

  async ensureLabels(projectPath, labels) {
    const project = await this.project(projectPath);
    for (const name of labels) {
      const existing = await this.request('GET', this.projectPath(project, '/labels'), { query: { search: name, per_page: 100 } });
      if (existing.some(label => label.name === name)) continue;
      try {
        await this.request('POST', this.projectPath(project, '/labels'), {
          body: { name, color: '#2f7d68', description: 'Managed by DevRelay workflow.' }
        });
      } catch (error) {
        if (error.status !== 400) throw error;
        const current = await this.request('GET', this.projectPath(project, '/labels'), { query: { search: name, per_page: 100 } });
        if (!current.some(label => label.name === name)) throw error;
      }
    }
  }

  async mergeRequestsByBranch(projectPath, sourceBranch) {
    const project = await this.project(projectPath);
    return this.request('GET', this.projectPath(project, '/merge_requests'), {
      query: { source_branch: sourceBranch, state: 'all', per_page: 100 }
    });
  }

  async listPipelines(projectPath, sha) {
    const project = await this.project(projectPath);
    return this.request('GET', this.projectPath(project, '/pipelines'), {
      query: { sha, order_by: 'id', sort: 'desc', per_page: 10 }
    });
  }

  async pipelineDetails(projectPath, pipelineId) {
    const project = await this.project(projectPath);
    const base = this.projectPath(project, `/pipelines/${pipelineId}`);
    const [pipeline, jobs, testReport] = await Promise.all([
      this.request('GET', base),
      this.request('GET', `${base}/jobs`, { query: { per_page: 100 } }),
      this.request('GET', `${base}/test_report`).catch(error => ({ unavailable: error.message }))
    ]);
    const artifactErrors = [];
    const artifactManifests = await Promise.all(jobs.filter(job => job.artifacts_file?.filename).slice(0, 20).map(async job => {
      try {
        const response = await this.fetchImpl(new URL(
          `${this.baseUrl}/api/v4${this.projectPath(project, `/jobs/${job.id}/artifacts/devrelay-artifacts.json`)}`
        ), { headers: { 'PRIVATE-TOKEN': this.token }, signal: AbortSignal.timeout(20_000), redirect: 'error' });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`Artifact request returned ${response.status}`);
        return { job, manifest: await response.json() };
      } catch (error) {
        artifactErrors.push({ jobId: job.id, jobName: job.name, error: error.message.replaceAll(this.token, '[REDACTED]') });
        return null;
      }
    }));
    return { pipeline, jobs, testReport, artifactManifests: artifactManifests.filter(Boolean), artifactErrors };
  }

  async mergedRequestsForSha(projectPath, sha) {
    const project = await this.project(projectPath);
    const requests = await this.request('GET', this.projectPath(project, `/repository/commits/${sha}/merge_requests`), {
      query: { state: 'merged', per_page: 100 }
    });
    const matches = requests.filter(mr => mr.state === 'merged' && (mr.merge_commit_sha === sha || mr.squash_commit_sha === sha || mr.sha === sha));
    return Promise.all(matches.map(async mr => {
      const details = await this.request('GET', this.projectPath(project, `/merge_requests/${mr.iid}/changes`));
      return { ...mr, changedFiles: details.changes?.map(change => change.new_path) ?? [] };
    }));
  }

  async mergeRequest(projectPath, mrIid) {
    const project = await this.project(projectPath);
    return this.request('GET', this.projectPath(project, `/merge_requests/${mrIid}`));
  }

  async updateMergeRequestTitle(projectPath, mrIid, title) {
    const project = await this.project(projectPath);
    return this.request('PUT', this.projectPath(project, `/merge_requests/${mrIid}`), { body: { title } });
  }

  async updateMergeRequestDescription(projectPath, mrIid, description) {
    const project = await this.project(projectPath);
    return this.request('PUT', this.projectPath(project, `/merge_requests/${mrIid}`), { body: { description } });
  }

  async listMergeRequestNotes(projectPath, iid) {
    const project = await this.project(projectPath);
    const result = [];
    for (let page = 1; page <= 50; page += 1) {
      const batch = await this.request('GET', this.projectPath(project, `/merge_requests/${iid}/notes`), { query: { per_page: 100, page } });
      result.push(...batch);
      if (batch.length < 100) return result;
    }
    throw new Error('MR notes exceed the pagination limit');
  }

  async createMergeRequestNote(projectPath, iid, body) {
    const project = await this.project(projectPath);
    return this.request('POST', this.projectPath(project, `/merge_requests/${iid}/notes`), { body: { body } });
  }

  async isCommitAncestor(projectPath, ancestor, descendant) {
    if (ancestor === descendant) return true;
    const project = await this.project(projectPath);
    const base = await this.request('GET', this.projectPath(project, '/repository/merge_base'), { query: { 'refs[]': [ancestor, descendant] } });
    return base?.id === ancestor;
  }

  async listProjectMergeRequests(projectPath) {
    const project = await this.project(projectPath);
    const entries = [];
    for (let page = 1; page <= 50; page += 1) {
      const batch = await this.request('GET', this.projectPath(project, '/merge_requests'), { query: { state: 'all', scope: 'all', per_page: 100, page } });
      entries.push(...batch);
      if (batch.length < 100) return entries;
    }
    throw new Error('MR discovery is incomplete; refusing to declare a complete issue delivery');
  }

  async reviewedAssociations(projectPath, mr, associationHash) {
    const project = await this.project(projectPath);
    const pipelines = await this.request('GET', this.projectPath(project, `/merge_requests/${mr.iid}/pipelines`), { query: { per_page: 100 } });
    for (const candidate of pipelines.filter(item => item.sha === mr.sha && item.status === 'success')) {
      const pipeline = await this.request('GET', this.projectPath(project, `/pipelines/${candidate.id}`));
      if (mr.merged_at && (!pipeline.finished_at || Date.parse(pipeline.finished_at) > Date.parse(mr.merged_at))) continue;
      const jobs = await this.request('GET', this.projectPath(project, `/pipelines/${pipeline.id}/jobs`), { query: { per_page: 100 } });
      for (const job of jobs.filter(item => item.status === 'success' && item.artifacts_file?.filename)) {
        const response = await this.fetchImpl(`${this.baseUrl}/api/v4${this.projectPath(project, `/jobs/${job.id}/artifacts/devrelay-review.json`)}`, { headers: { 'PRIVATE-TOKEN': this.token }, signal: AbortSignal.timeout(20_000), redirect: 'error' });
        if (response.status === 404) continue;
        if (!response.ok) throw new Error(`Cannot read reviewed association evidence: ${response.status}`);
        const record = await response.json();
        if (record.schemaVersion === 1 && record.codeRepository === projectPath && record.mergeRequestIid === mr.iid && record.codeCommitSha === mr.sha && record.associationHash === associationHash) return { pipelineId: pipeline.id, jobId: job.id, associationHash };
      }
    }
    throw new Error(`MR !${mr.iid} associations do not match any successful pre-merge CI review artifact`);
  }

  async taskMergeRequests(projectPath, marker) {
    const project = await this.project(projectPath);
    const matches = [];
    for (let page = 1; page <= 20; page += 1) {
      const batch = await this.request('GET', this.projectPath(project, '/merge_requests'), {
        query: { state: 'all', scope: 'all', search: marker, per_page: 100, page, order_by: 'updated_at', sort: 'desc' }
      });
      matches.push(...batch.filter(mr => mr.description?.split(/\r?\n/).some(line => line.trim() === marker)));
      if (batch.length < 100) return matches;
    }
    throw new Error('Too many task review records; refusing an incomplete approval search');
  }

  async createIssueNote(projectPath, iid, body) {
    const project = await this.project(projectPath);
    return this.request('POST', this.projectPath(project, `/issues/${iid}/notes`), { body: { body } });
  }

  async listIssueNotes(projectPath, iid) {
    const project = await this.project(projectPath);
    const notes = [];
    for (let page = 1; page <= 50; page += 1) {
      const batch = await this.request('GET', this.projectPath(project, `/issues/${iid}/notes`), { query: { per_page: 100, sort: 'desc', page } });
      notes.push(...batch);
      if (batch.length < 100) return notes;
    }
    throw new Error('Issue notes exceed the supported pagination limit; cannot safely deduplicate');
  }
}
