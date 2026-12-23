import {createHash} from 'node:crypto';
export const caseDigest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');

export function issueTestCases(issue,criteria) {
  const lines=(issue.description??'').replaceAll('\r\n','\n').split('\n');
  const start=lines.findIndex(l=>/^#{1,6}\s+(测试用例|测试场景|test cases|test scenarios)\s*[:：]?\s*$/i.test(l));
  if(start<0)return[];
  const level=lines[start].match(/^#+/)[0].length;let end=start+1;
  while(end<lines.length&&!new RegExp('^#{1,'+level+'}\\s').test(lines[end]))end++;
  const body=lines.slice(start+1,end).join('\n').trim();if(!body)return[];
  const parts=[];let current=[];let fenced=false;let seenMarker=false;
  const numbered=/^\d+[.、)]\s+/.test(body.split('\n')[0]);
  for(const line of body.split('\n')){
    if(/^\s*```|^\s*~~~/.test(line))fenced=!fenced;
    if(!fenced&&(/^(?:#{1,6}\s+)?(?:TC-[A-Za-z0-9_-]+\b|用例\s*(?:\d+|[：:]))/i.test(line)||new RegExp('^#{'+(level+1)+'}\\s').test(line)||(numbered&&/^\d+[.、)]\s+/.test(line)))){if(seenMarker&&current.join('\n').trim())parts.push(current.join('\n').trim());current=[];seenMarker=true;}
    current.push(line);
  }
  if(current.join('\n').trim())parts.push(current.join('\n').trim());
  const cases=parts.map(source=>({id:source.match(/\bTC-[A-Za-z0-9_-]+\b/i)?.[0]??'TC-'+caseDigest(source).slice(0,10),title:source.split('\n')[0].replace(/^#+\s*/,''),source,digest:caseDigest(source),criteria:[...new Set(source.match(/\bAC-[1-9]\d*\b/g)??[])]}));
  if(new Set(cases.map(c=>c.id)).size!==cases.length)throw new Error('Duplicate issue test case IDs');
  return cases.filter(c=>!criteria?.length||!c.criteria.length||c.criteria.some(id=>criteria.includes(id)));
}

export function makeTestPlan(config,issue,criteria,mappings) {
  const cases=issueTestCases(issue,criteria);
  if(!cases.length){if(config.requireIssueCases)throw new Error('Issue needs natural-language test cases with actions and expected outcomes');return null;}
  if(!Array.isArray(mappings)||mappings.length!==cases.length)throw new Error('Design must map every in-scope issue test case to implementation and verification');
  const mapped=cases.map(c=>{
    const matches=mappings.filter(m=>m.caseId===c.id);if(matches.length!==1)throw new Error('Missing or duplicate test case mapping: '+c.id);
    const m=matches[0],v=m.verification;
    if(typeof m.implementation!=='string'||m.implementation.trim().length<5||!v||!['http','command','mock'].includes(v.driver)||typeof v.expectedDescription!=='string'||v.expectedDescription.trim().length<5||!v.expected||typeof v.expected!=='object'||Array.isArray(v.expected)||!Object.keys(v.expected).length)throw new Error('Case needs implementation, natural-language expectation and executable expected result: '+c.id);
    if(v.driver==='http'&&(!v.request?.path?.startsWith('/')||v.request.path.startsWith('//')||!/^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(v.request.method??'GET')||!Number.isInteger(v.expected.status)))throw new Error('HTTP case needs a relative request path and expected status: '+c.id);
    if(v.driver!=='http'&&(!Object.hasOwn(v.expected,'output')||v.expected.exitCode!==0))throw new Error('Command case must assert structured output as well as exitCode=0: '+c.id);
    return{...c,implementation:m.implementation,verification:structuredClone(v)};
  });
  return{schemaVersion:1,issueProject:config.issueProject,...(issue.task?{taskId:issue.task.id}:{issueIid:issue.iid}),cases:mapped,caseSetDigest:caseDigest(cases)};
}

export function matchesExpected(actual,expected){
  if(expected===null||typeof expected!=='object')return Object.is(actual,expected);
  if(Array.isArray(expected))return Array.isArray(actual)&&actual.length===expected.length&&expected.every((v,i)=>matchesExpected(actual[i],v));
  return actual!==null&&typeof actual==='object'&&Object.entries(expected).every(([k,v])=>Object.hasOwn(actual,k)&&matchesExpected(actual[k],v));
}

export function validateSelfTestReport(plan,report,identity,{allowIncomplete=false}={}) {
  if(!report||report.schemaVersion!==1||report.producer!=='devrelay-case-runner-v1'||report.planDigest!==caseDigest(plan)||!Array.isArray(report.results)||report.results.length!==plan.cases.length)throw new Error('Self-test report does not match the approved test plan');
  for(const[key,value]of Object.entries(identity))if(report[key]!==value)throw new Error('Self-test identity mismatch: '+key);
  for(const c of plan.cases){
    const rows=report.results.filter(r=>r.caseId===c.id);if(rows.length!==1)throw new Error('Missing/duplicate case result: '+c.id);
    const r=rows[0];
    if(!['passed','failed','blocked','not_run'].includes(r.status)||r.driver!==c.verification.driver)throw new Error('Invalid case status or test level: '+c.id);
    if(r.status==='passed'&&(!matchesExpected(r.actual,c.verification.expected)||!r.evidence||r.evidenceDigest!==caseDigest(r.evidence)||r.evidence.driver!==r.driver||caseDigest(r.evidence.actual)!==caseDigest(r.actual)||!r.startedAt||!r.finishedAt))throw new Error('Passing case lacks matching actual output and execution evidence: '+c.id);
    if(r.status==='passed'&&r.driver==='http'){
      const expected=c.verification.request,request=r.evidence.request;
      if(request?.url!==new URL(expected.path,report.environment).href||request.method!==(expected.method??'GET')||caseDigest(request.body??null)!==caseDigest(expected.body??null))throw new Error('HTTP execution does not match the approved case action: '+c.id);
    }
    if(!allowIncomplete&&r.status!=='passed')throw new Error('Required case is '+r.status+': '+c.id);
  }
  return report;
}

export function renderSelfTest(plan,report){
  const counts=s=>report.results.filter(r=>r.status===s).length;
  const out=['# 开发自测报告','',report.taskId?'任务：'+report.taskId:`议题：${report.issueProject}#${report.issueIid}`,`代码版本：${report.codeCommitSha}`,`设计：${report.designReference}`,`执行来源：GitLab 流水线 ${report.pipelineId} / 作业 ${report.jobId}`,report.jobUrl?'[查看原始执行作业与制品]('+report.jobUrl+')':'',`执行环境：${report.environment}`,`结果：通过 ${counts('passed')}，失败 ${counts('failed')}，受阻 ${counts('blocked')}，未执行 ${counts('not_run')}`,'','记录来自用例执行器；命令脚本仍须接受代码审核，人工验收另行进行。',''];
  for(const c of plan.cases){const r=report.results.find(r=>r.caseId===c.id);out.push('## '+c.id+' · '+c.title,'','原始用例：',c.source,'','设计对应：'+c.implementation,'测试方式：'+c.verification.driver+(c.verification.driver==='mock'?'（模拟依赖，不代表真实环境验证）':''),'操作记录：','```json',JSON.stringify(r?.evidence?.request??(r?.evidence?{command:r.evidence.command,args:r.evidence.args}:null),null,2),'```','预期结果：'+c.verification.expectedDescription,'```json',JSON.stringify(c.verification.expected,null,2),'```','实际结果：','```json',JSON.stringify(r?.actual??null,null,2),'```','结论：'+(r?.status??'not_run'),'说明：'+(r?.reason??'已执行并比较预期结果'),'执行时间：'+(r?.startedAt??'未执行')+' → '+(r?.finishedAt??'未完成'),'证据：'+(r?.evidenceDigest??'无'),'');}
  return out.join('\n')+'\n';
}
