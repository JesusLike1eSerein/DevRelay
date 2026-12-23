import {existingCI,nativeCheckpoint} from './ci-adapter.mjs';
export async function validatePipelineArtifacts(config, gitlab, { sha, targetBranch, pipelineId }) {
  const pipelines = await gitlab.listPipelines(config.codeRepository, sha);
  const pipeline = pipelines.find(item => item.sha === sha && item.ref === targetBranch && item.source !== 'merge_request_event' && (!pipelineId || item.id === pipelineId));
  if (!pipeline) throw new Error('No post-merge target-branch pipeline exists for this SHA.');
  const details = await gitlab.pipelineDetails(config.codeRepository, pipeline.id);
  if (details.pipeline.sha !== sha || details.pipeline.ref !== targetBranch || details.pipeline.status !== 'success' || details.pipeline.source === 'merge_request_event') throw new Error(`A successful matching pipeline is required; current status: ${details.pipeline.status}`);
  if(existingCI(config)){
    const result=await nativeCheckpoint(config,gitlab,{commitSha:sha,pipelineId:pipeline.id},'handoff');
    return{...details,artifactManifests:[{manifest:{schemaVersion:1,commitSha:sha,images:result.images}}],includesImageDigest:result.images.length>0,nativeCI:result};
  }
  const report = details.testReport;
  if (config.requireTestReport && !(report?.total_count > 0 || report?.total?.count > 0)) throw new Error('No executed JUnit tests were reported by this pipeline');
  if ((report?.total?.failed ?? report?.failed_count ?? report?.total_failed ?? 0) > 0 || (report?.total?.error ?? report?.error_count ?? report?.total_error ?? 0) > 0) throw new Error('The pipeline test report contains failed or errored tests.');
  if (details.artifactErrors?.length) throw new Error(`Build artifact evidence is unreadable: ${JSON.stringify(details.artifactErrors)}`);
  const manifests = (details.artifactManifests ?? []).filter(({ manifest }) => manifest?.schemaVersion === 1 && manifest.commitSha === sha);
  const images = manifests.flatMap(({ manifest }) => Array.isArray(manifest.images) ? manifest.images : []);
  const includesImageDigest = images.length > 0 && images.every(image => typeof image.reference === 'string' && image.reference.length > 0 && /^sha256:[a-f0-9]{64}$/i.test(image.digest ?? ''));
  if (config.requireArtifactManifest && !includesImageDigest) throw new Error('No artifact manifest with matching commitSha and immutable image digest is available');
  return { ...details, artifactManifests: manifests, includesImageDigest };
}
