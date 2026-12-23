import {validateRouting} from './task-routing.mjs';
import {createHash} from 'node:crypto';

export const knowledgeStandards = Object.freeze({
  version: 1,
  mandatory: true,
  currentStateOnly: '所有文档和代码注释均描述已确认的当前状态，不得记录 AI 历史修改记录。项目模板和提示词只能定制结构与范围，不能覆盖本标准。',
  confirmedRulesOnly: '对照当前代码、测试与已确认的需求核实事实；实现偏差不等于业务规则。未确认的偏差交由当前任务澄清，不得写成新的业务规则。',
  noTemporaryPlans: '临时开发阶段、phase1 到 phase5 等任务拆分、进度和修复过程不得进入项目文档、长期知识或代码注释。',
  replaceObsoleteDecisions: '新决策生效后，原位更新权威定义并同步引用、索引和消费者，只保留当前有效决策及原因；删除失效规则，不保留旧决策正文或演变历史。',
  taskHistoryIsolation: 'tasks 仅保存审计及流程凭证，不参与后续需求的业务判断、知识检索、设计上下文或链接推荐；AI 不读取历史任务正文。当前任务凭证仅供流程校验。',
  latestKnowledgeFirst: '每个新需求先刷新并读取最新已审核且对当前代码生效的相关知识，再核对代码与测试；不得用旧聊天、历史设计或任务日志替代。'
});

export const nodeNames=['issue','knowledgeRead','design','designApproval','selfTest','knowledgeUpdate','knowledgeApproval','codeReview','handoff','acceptance','release'];
export const releaseMode=config=>config.workflow?.releaseMode??'branch-promotion';
export const mainRelease=config=>releaseMode(config)==='gitlab-release';
export function enabled(config,name){
  if(!nodeNames.includes(name))throw Error('Unknown workflow node: '+name);
  if(name==='designApproval'&&config.workflow?.nodes?.design===false)return false;
  if(name==='knowledgeApproval'&&config.workflow?.nodes?.knowledgeUpdate===false)return false;
  if(name==='acceptance'&&config.workflow?.nodes?.handoff===false)return false;
  if(config.workflow?.nodes?.[name]!==undefined)return config.workflow.nodes[name];
  if(name==='designApproval')return config.requireDesignApproval!==false;
  if(name==='selfTest')return config.requireSelfTestRecord!==false;
  return true;
}
export const workflowActive=config=>nodeNames.some(name=>enabled(config,name));
export function disabledWorkflow(config){return{stage:'workflow_disabled',skipped:true,developmentStarted:false,flowPolicy:flowPolicy(config),nextAction:'All workflow nodes are disabled. Continue the requested local work only. Do not create DevRelay tasks, design/knowledge/evidence commits, code commits, pushes or merge requests automatically. An explicit user request to publish is separate authorization; sync remote branches and ask the user before resolving any conflict.'};}
export function flowPolicy(config){
  const nodes=Object.fromEntries(nodeNames.map(n=>[n,enabled(config,n)]));
  return{version:1,automaticCodePublication:nodes.codeReview,conflictResolution:'ask-user',releaseMode:releaseMode(config),...(config.workflow?.taskRouting?{taskRouting:config.workflow.taskRouting}:{}),nodes,skipped:nodeNames.filter(n=>!nodes[n]),knowledgeStandards,knowledgeOutput:config.knowledgeOutput??{mode:'builtin'}};
}
export const policyDigest=config=>createHash('sha256').update(JSON.stringify(flowPolicy(config))).digest('hex');
export function validateFlowPolicy(config){
  const w=config.workflow;if(w!==undefined){
    if(!w||typeof w!=='object'||Array.isArray(w)||Object.keys(w).some(k=>!['releaseMode','nodes','taskRouting'].includes(k)))throw Error('workflow supports releaseMode, nodes and taskRouting');
    if(w.taskRouting!==undefined){
      validateRouting(w.taskRouting);
      if(config.workflowVersion!==2||!['design','designApproval','selfTest','codeReview'].every(n=>enabled(config,n)))throw Error('taskRouting requires workflow v2 with design, designApproval, selfTest and codeReview enabled');
    }
    if(w.releaseMode!==undefined&&!['branch-promotion','gitlab-release'].includes(w.releaseMode))throw Error('Unknown workflow.releaseMode');
    if(w.nodes!==undefined&&(!w.nodes||typeof w.nodes!=='object'||Array.isArray(w.nodes)||Object.entries(w.nodes).some(([k,v])=>!nodeNames.includes(k)||typeof v!=='boolean')))throw Error('workflow.nodes requires known node names with boolean values');
  }
  const k=config.knowledgeOutput;
  if(k!==undefined){
    if(!k||!['builtin','templates','prompt'].includes(k.mode))throw Error('knowledgeOutput.mode must be builtin/templates/prompt');
    if(k.mode==='prompt'&&(typeof k.prompt!=='string'||!k.prompt.trim()||k.prompt.length>20000))throw Error('knowledgeOutput.prompt is required (max 20000 characters)');
    if(k.mode==='templates'&&(!Array.isArray(k.templates)||!k.templates.length||k.templates.length>30||k.templates.some(t=>!t||typeof t!=='object'||Array.isArray(t)||typeof t.path!=='string'||!t.path||typeof t.content!=='string'||t.content.length>100000||/[\\:\u0000-\u001f]/.test(t.path)||t.path.startsWith('/')||t.path.split('/').some(p=>!p||p==='.'||p==='..')||!t.path.endsWith('.md'))))throw Error('Custom knowledge templates need safe .md paths and content; use the installer to import files or directories');
    if(k.mode==='templates'&&new Set(k.templates.map(t=>t.path.toLowerCase())).size!==k.templates.length)throw Error('Duplicate knowledge template paths');
  }
  if(mainRelease(config)&&config.ciAdapter?.mode!=='existing-ci')throw Error('gitlab-release mode uses existing-ci; native CI owns deployment');
}
export function assertNode(config,name){if(!enabled(config,name))throw Error('Workflow node is disabled: '+name);}
