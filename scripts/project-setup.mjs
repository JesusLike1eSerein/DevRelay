import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {normalizeConfig} from '../src/config.mjs';
import {resolveKnowledgeTemplates} from './knowledge-templates.mjs';
import {deploymentOptions} from './deployment-json.mjs';
import {enabled,mainRelease,nodeNames,flowPolicy} from '../src/flow-policy.mjs';
import {existingCI} from '../src/ci-adapter.mjs';
import {parseExistingCI,extendExistingCI} from './existing-ci-install.mjs';

const sourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const optional=async file=>fs.readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
const placeholder=v=>typeof v==='string'&&/CHANGE_ME|gitlab\.example\.com/.test(v);
const safe=text=>String(text).replace(/(?:glpat-|glft-|sk-proj-)[A-Za-z0-9_.-]+/g,'[redacted]').replace(/:\/\/[^/\s]*@/g,'://[redacted]@');
const readScopes=v=>v.split(/[,，]/).map(s=>s.trim()).filter(Boolean);
const runGit=(root,args)=>spawnSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8'});

export async function inspectProject(projectRoot){
  const root=path.resolve(projectRoot),git=runGit(root,['rev-parse','--show-toplevel']);
  const docker=await optional(path.join(root,'Dockerfile'));
  const ciText=await optional(path.join(root,'.gitlab-ci.yml'));
  let ci=null,ciError;
  if(ciText!==null){try{ci=parseExistingCI(ciText).toJS({maxAliasCount:10000});}catch{ciError='无法安全解析现有 CI，请检查重复作业键或不支持的语法。重复 YAML 合并键允许保留。';}}
  const packageText=await optional(path.join(root,'package.json'));
  let packageJson;try{packageJson=packageText?JSON.parse(packageText):null;}catch{}
  const dotnet=await fs.stat(path.join(root,'dotnet')).then(s=>s.isDirectory(),()=>false);
  const clues=[];
  if(packageJson?.packageManager?.startsWith('pnpm')||await optional(path.join(root,'pnpm-workspace.yaml'))!==null)clues.push('pnpm workspace');
  if(dotnet)clues.push('.NET 子项目');
  if(ciText&&/service-registry|next-version|release-image/.test(ciText))clues.push('已有按服务/自定义版本发布规则');
  const existingJobs=ci&&typeof ci==='object'?Object.keys(ci).filter(k=>!k.startsWith('.')&&!['include','stages','variables','workflow','default','image','services','before_script','after_script','cache','spec'].includes(k)):[];
  const remote=runGit(root,['remote','get-url','origin']);
  let repository,gitlabUrl;
  if(remote.status===0){try{const url=new URL(remote.stdout.trim());if(['http:','https:'].includes(url.protocol)){repository=decodeURIComponent(url.pathname).replace(/^\/+|\.git$/g,'');gitlabUrl=url.origin;}else if(url.protocol==='ssh:'){repository=url.pathname.replace(/^\/+|\.git$/g,'');gitlabUrl='https://'+url.hostname;}}catch{const match=remote.stdout.trim().match(/^(?:[^@]+@)?([^:/]+):(.+?)(?:\.git)?$/);if(match){gitlabUrl='https://'+match[1];repository=match[2].replace(/\.git$/,'');}}}
  return{root,gitRoot:git.status===0?git.stdout.trim():null,hasDockerfile:docker!==null,hasCI:ciText!==null,ciError,existingJobs,hasTestJob:Boolean(ci?.test),testJob:ci?.test,clues,repository,gitlabUrl,nodeProject:packageJson?.engines?.node||packageJson?.scripts?.test||packageJson?.scripts?.['test:ci']};
}

export async function initialSettings(projectRoot){
  const value=JSON.parse(await fs.readFile(path.join(sourceRoot,'distribution/devrelay.config.example.json'),'utf8'));
  value.settings.workflow??={releaseMode:'branch-promotion',nodes:Object.fromEntries(nodeNames.map(n=>[n,true]))};value.settings.knowledgeOutput??={mode:'builtin'};
  if(projectRoot){
    const project=await inspectProject(projectRoot);
    value.projectRoot=project.root;value.settings.project.name=path.basename(project.root);
    if(project.repository){value.settings.codeRepository=project.repository;value.settings.issueProject=project.repository;value.settings.knowledgePath='projects/'+path.basename(project.repository);value.settings.gitlabUrl=project.gitlabUrl;}
    // Do not pretend the example's Node test command applies to every stack.
    if(!project.nodeProject&&!project.hasTestJob)value.settings.testCommand='CHANGE_ME_TEST_COMMAND';
  }
  return value;
}

export async function checkSetup(value){
  const errors=[],warnings=[];
  const add=(field,message)=>errors.push({field,message});
  if(!value||typeof value!=='object'||Array.isArray(value))return{ready:false,errors:[{field:'config',message:'配置必须是 JSON 对象。'}],warnings:[]};
  function scan(item,prefix){for(const[k,v]of Object.entries(item??{})){const name=prefix?prefix+'.'+k:k;if(/token|password|secret|authorization/i.test(k)){add(name,'私密值不要放在配置内，请使用目标项目 .devrelay/.env。');continue;}if(placeholder(v))add(name,'尚未填写，请按配置指南提供真实值。');else if(v&&typeof v==='object')scan(v,name);}}
  scan(value,'');
  if(typeof value.projectRoot!=='string'||!path.isAbsolute(value.projectRoot))add('projectRoot','必须是 Git 项目根目录的绝对路径。');
  if(typeof value.configureGitLab!=='boolean')add('configureGitLab','填写 true 或 false，建议首次保持 false。');
  const s=value.settings;
  if(!s||typeof s!=='object'||Array.isArray(s))return{ready:false,errors:[...errors,{field:'settings',message:'缺少项目 settings 对象。'}],warnings};
  for(const field of ['gitlabUrl','codeRepository','issueProject','knowledgeRepository','knowledgePath'])if(typeof s[field]!=='string'||!s[field].trim())add('settings.'+field,'此项必填，详见配置指南。');
  if(s.schemaVersion!==1)add('settings.schemaVersion','保持 1，表示项目配置格式版本。');
  if(typeof s.project?.name!=='string'||!s.project.name.trim())add('settings.project.name','填写项目显示名。');
  for(const field of ['integrationBranch','releaseBranch'])if(typeof s[field]!=='string'||!s[field].trim())add('settings.'+field,'填写真实分支名；默认 develop / main，且两者必须不同。');
  for(const field of ['projectManagers','testReviewers'])if(!Array.isArray(s[field])||!s[field].length||s[field].some(v=>typeof v!=='string'||!v.trim()))add('settings.'+field,'至少填写一位真实 GitLab username，不带 @。');
  if(s.autoMergeTesting!==false)add('settings.autoMergeTesting','保持 false，由人工审核合并功能 MR。');
  if(s.workflowVersion!==2)add('settings.workflowVersion','脚手架完整流程要求 2。');
  if(!errors.some(e=>e.field==='projectRoot')){
    try{
      const project=await inspectProject(value.projectRoot);
      // Git expands Windows short names such as ADMINI~1 in the reported root.
      if(!project.gitRoot||await fs.realpath(project.gitRoot)!==await fs.realpath(project.root))add('projectRoot','必须指向已有 Git 仓库的根目录。');
      if(!existingCI(s)&&!project.hasDockerfile)add('adapter','内置 runner-docker 需要根目录 Dockerfile 和单容器应用；多服务项目请选择 existing-ci 模式。');
      if(project.ciError)add('adapter',project.ciError);
      if(!existingCI(s)&&project.hasCI&&!project.ciError&&!project.hasTestJob)add('adapter','已有 CI 没有名为 test 的作业。先映射既有测试及 JUnit 汇总，不能把示例 Node 命令当作整个项目测试。');
      if(project.clues.length)warnings.push('检测到 '+project.clues.join('、')+'；需保留现有契约、CI 和版本体系，评估适配后再安装。');
      if(project.hasCI)warnings.push('已有 CI 将在安装时合并；先运行 --preview，核查 stages、workflow、作业及版本策略。');
      for(const name of existingCI(s)?['devrelay-gate']:['devrelay-gate','build-image','record-artifacts'])if(project.existingJobs.includes(name)&&!s.adoptExistingJobs?.includes(name))add('settings.adoptExistingJobs','已有同名作业 '+name+'；先比较后再明确接管，不能自动覆盖。');
      if(existingCI(s)){
        try{extendExistingCI(await optional(path.join(project.root,'.gitlab-ci.yml')),s);}catch(e){add('settings.ciAdapter',safe(e.message));}
        warnings.push('existing-ci 只在关键步骤读取原生 CI 作业结果和产物，不接管部署，不要求服务器、目录或 SSH 配置。原作业成功不等于逐例真实自测或人工验收通过。');
      }
      else if(!project.hasTestJob){for(const field of ['testCommand','testImage','junitPath'])if(typeof s[field]!=='string'||!s[field].trim())add('settings.'+field,'生成 test 作业所需，填写实际值。');}
      else warnings.push('根 CI 已有 test 作业：testCommand/testImage/junitPath 不会覆盖其实际脚本、镜像和 JUnit 设置。');
    }catch{add('projectRoot','项目目录不存在或无法读取。');}
  }
  if(!existingCI(s))for(const mode of ['test','production']){
    try{deploymentOptions(s,mode);}catch{add('settings.deployment.'+mode,'填写 runner-docker、宿主 port(1024～65535)、容器 containerPort(1～65535)及真实 healthPath；其他部署方式需适配。');}
    const host=s.deployment?.[mode]?.host;
    if(typeof host!=='string'||!host.trim()||/[\s/@?#]/.test(host)||host.includes('://')||host.includes(':'))add('settings.deployment.'+mode+'.host','填写可访问的主机名或 IPv4（不含协议/端口/路径）。host 只生成访问链接，不选择部署服务器。');
  }
  const t=s.deployment?.test,p=s.deployment?.production;
  if(!existingCI(s)&&t?.host&&p?.host&&t.host===p.host&&t.port===p.port)add('settings.deployment','同宿主测试与正式环境不能使用相同宿主端口。');
  try{normalizeConfig(await resolveKnowledgeTemplates(s,{projectRoot:value.projectRoot}));}catch(e){add('settings',safe(e.message));}
  warnings.push('这里只检查本地配置与适配前提，不验证 GitLab 权限、Runner、Docker、端口占用、网络和真实健康接口。');
  return{ready:errors.length===0,errors,warnings};
}

export function formatSetupReport(report){return['配置检查：'+(report.ready?'可继续安装预览':'尚有待处理项'),...report.errors.map(e=>'- '+e.field+'：'+e.message),...report.warnings.map(w=>'- 提示：'+w)].join('\n');}

export async function configGuide(value,configFile){
  const report=await checkSetup(value);
  const fields=['knowledgeRepository','projectManagers','testReviewers','testCommand','testImage','junitPath','integrationBranch','releaseBranch','ciAdapter','workflow','knowledgeOutput'];
  const missing=report.errors.map(e=>'- '+e.field+'：'+e.message).join('\n')||'当前未发现必填缺项；继续检查实际技术栈及云端条件。';
  return['# 本配置填写与安装引导','', '配置文件：'+path.resolve(configFile),'项目目录：'+safe(value.projectRoot??'未填写'),'','## 先处理这些项','',missing,'','## 当前选择（不含私密值）','',...fields.map(k=>'- settings.'+k+'：'+safe(JSON.stringify(value.settings?.[k])??'未填写')),'','## 适配提示','',...report.warnings.map(w=>'- '+w),'','## 下一步','', '1. 交互补齐：devrelay configure --config "'+path.resolve(configFile)+'"','2. 检查：devrelay validate --config "'+path.resolve(configFile)+'"','3. 预览：devrelay install --config "'+path.resolve(configFile)+'" --preview','4. 预览通过后执行同一 install（移除 --preview），重连 MCP，再运行 doctor。','','---','',...(existingCI(value.settings??{})?[await fs.readFile(path.join(sourceRoot,'distribution/existing-ci-guide.md'),'utf8'),'']:[]),await fs.readFile(path.join(sourceRoot,'distribution/modular-workflow-guide.md'),'utf8'),await fs.readFile(path.join(sourceRoot,'distribution/configuration-guide.md'),'utf8')].join('\n');
}

export async function saveSetup(value,file,{existing=false}={}){
  file=path.resolve(file);await fs.mkdir(path.dirname(file),{recursive:true});
  const text=JSON.stringify(value,null,2)+'\n';
  if(existing){const before=await fs.readFile(file,'utf8');await fs.writeFile(file+'.bak-'+Date.now(),before,{flag:'wx'});await fs.writeFile(file,text);}else await fs.writeFile(file,text,{flag:'wx'});
  await fs.writeFile(file+'.guide.md',await configGuide(value,file));
  return file;
}

export async function configureWizard(value,{ask,log=console.log}={}){
  const next=structuredClone(value);next.settings??={};const s=next.settings;s.project??={};s.deployment??={};
  log('DevRelay 中文安装配置引导\n只保存配置和说明，不安装、不修改 GitLab。输入 ? 查看本题说明，直接回车保留默认值；没有的信息可暂留空，最后统一列出缺项。');
  async function field(label,current,help,{type='text',fallback=''}={}){
    const display=typeof current==='string'&&placeholder(current)?'':current;
    for(;;){let raw=await ask(label+(display!==undefined&&display!==null&&display!==''?' ['+(Array.isArray(display)?display.join(','):display)+']':'')+'：');
      raw=raw.trim();if(raw==='?'){log(help);continue;}if(!raw)return display??fallback;
      if(type==='list')return readScopes(raw);if(type==='boolean'){if(/^(y|yes|是|true|1)$/i.test(raw))return true;if(/^(n|no|否|false|0)$/i.test(raw))return false;log('请输入 y/n 或 true/false。');continue;}
      if(type==='port'){const n=Number(raw);if(Number.isInteger(n)&&n>=1&&n<=65535)return n;log('请输入 1～65535 的整数；宿主端口还须 >=1024。');continue;}
      if(type==='bump'&&!['patch','minor','major'].includes(raw)){log('填写 patch、minor 或 major。');continue;}
      if(/(?:glpat-|glft-|sk-proj-)[A-Za-z0-9_.-]+/.test(raw)||/:\/\/[^/]*@/.test(raw)){log('不要在公开配置中填写凭据，请使用项目 .devrelay/.env。');continue;}
      return raw;
    }
  }
  next.projectRoot=path.resolve(await field('项目绝对根目录',next.projectRoot,'现有 Git 仓库的根目录，服务运行时和临时缓存将放在这个项目盘。'));
  const inspection=await inspectProject(next.projectRoot);for(const clue of inspection.clues)log('项目提示：'+clue+'，保留原有 CI/契约/版本规则。');
  if(!inspection.hasDockerfile)log('没有根目录 Dockerfile：已有 CI 可选 existing-ci，只接入流程节点。');
  s.project.name=await field('项目显示名称',s.project.name,'显示用，不改变代码仓地址。');
  for(const[k,label,help]of [
    ['gitlabUrl','GitLab 实例地址','例如 https://gitlab.example.com:端口，不含 /api/v4、项目路径或凭据。'],
    ['codeRepository','代码仓完整路径','例如 team/subgroup/app，不是本机目录。'],
    ['issueProject','议题仓完整路径','通常等于代码仓；集中管理需求时填实际仓库。'],
    ['knowledgeRepository','中央知识仓完整路径','例如 team/knowledge，必须是已存在且初始化的仓库，不是项目组。不要未经核对就填契约仓。'],
    ['knowledgePath','项目知识写入目录','例如 projects/app，相对于知识仓，不是本机目录。']])s[k]=await field(label,s[k],help);
  s.knowledgeReadPaths=await field('额外只读知识目录（逗号分隔，- 表示无）',s.knowledgeReadPaths??['shared'],'例如 shared,projects/related，只允许读取，不扩大写入范围。',{type:'list'});if(s.knowledgeReadPaths.includes('-'))s.knowledgeReadPaths=[];
  for(const[k,label]of [['projectManagers','项目经理 GitLab 用户名'],['testReviewers','测试负责人 GitLab 用户名']])s[k]=await field(label+'（逗号分隔）',s[k]?.some(placeholder)?[]:s[k],'填写 username，不是中文显示名、邮箱或 @username；对应仓库需有实际权限。',{type:'list',fallback:[]});
  s.workflow??={releaseMode:'branch-promotion',nodes:Object.fromEntries(nodeNames.map(n=>[n,true]))};
  s.workflow.releaseMode=await field('发布模式（branch-promotion / gitlab-release）',s.workflow.releaseMode??'branch-promotion','branch-promotion：develop → main 发布 MR；gitlab-release：功能 MR 到 main，main 交测出 beta，经理在 GitLab Releases 创建正式版本。');
  const off=await field('关闭的流程节点（逗号分隔，- 表示全部开启）',flowPolicy(s).skipped,'可选节点：'+nodeNames.join(',')+'。关闭只表示跳过，不生成通过结论。',{type:'list'});
  s.workflow.nodes=Object.fromEntries(nodeNames.map(n=>[n,!off.includes(n)]));
  if(!s.workflow.nodes.design)s.workflow.nodes.designApproval=false;if(!s.workflow.nodes.knowledgeUpdate)s.workflow.nodes.knowledgeApproval=false;if(!s.workflow.nodes.handoff)s.workflow.nodes.acceptance=false;
  if(off.some(n=>n!=='-'&&!nodeNames.includes(n)))throw Error('Unknown disabled workflow node');
  const lowRiskPaths=await field('允许轻量修复的文件或目录（逗号分隔，- 关闭分级）',s.workflow.taskRouting?.lowRiskPaths??[],
    '默认关闭。仅列出允许免完整设计和设计审批的低风险路径，目录以 / 结尾。保留自测、代码审核和其他项目要求。',{type:'list'});
  if(lowRiskPaths.length&&!lowRiskPaths.includes('-')){
    const highRiskPaths=await field('高风险路径（逗号分隔，- 清空）',s.workflow.taskRouting?.highRiskPaths??[],
      '高风险路径优先于轻量范围，目录以 / 结尾。',{type:'list'});
    s.workflow.taskRouting={lowRiskPaths,highRiskPaths:highRiskPaths.includes('-')?[]:highRiskPaths};
  }else delete s.workflow.taskRouting;
  s.integrationBranch=await field('测试集成分支',mainRelease(s)?'main':s.integrationBranch??'develop',mainRelease(s)?'功能 MR 审核合入的 main 分支；本分支交测，经理通过 GitLab Release 发版。':'功能 MR 经审核后合入 develop 交测。');
  if(mainRelease(s))s.releaseBranch=s.integrationBranch;else s.releaseBranch=await field('正式发布分支',s.releaseBranch??'main','branch-promotion 使用经理审核的 main，须与集成分支不同。');
  s.knowledgeOutput??={mode:'builtin'};s.knowledgeOutput.mode=await field('知识产出方式（builtin / templates / prompt）',s.knowledgeOutput.mode,'builtin：内置规范；templates：项目自定义模板；prompt：只按提示词组织知识，仍遵守配置的审核与版本规则。');
  if(s.knowledgeOutput.mode==='prompt')s.knowledgeOutput={mode:'prompt',prompt:await field('知识沉淀提示词',s.knowledgeOutput.prompt,'写明希望沉淀什么、放在哪里、引用哪些依据；不要写入凭据。')};
  if(s.knowledgeOutput.mode==='templates'){const files=await field('自定义模板文件或目录（逗号分隔，已有模板回车保留）','','直接填写 .md 文件或目录，相对路径以项目根目录为准，也支持绝对路径；目录会递归读取 .md 文件，不需要编写 JSON 正文。',{type:'list',fallback:[]});if(files.length)s.knowledgeOutput={mode:'templates',templates:files};}
  const adapter=await field('CI 接入模式（runner-docker / existing-ci）',mainRelease(s)?'existing-ci':s.ciAdapter?.mode??(inspection.hasCI&&!inspection.hasDockerfile?'existing-ci':'runner-docker'),'已有多服务 CI 选 existing-ci，保留原作业，测试与发布验证共用环境。单容器新项目选 runner-docker。');
  if(!['runner-docker','existing-ci'].includes(adapter))throw Error('CI 接入模式须为 runner-docker 或 existing-ci');
  if(adapter==='existing-ci'){
    s.ciAdapter??={mode:'existing-ci',runtimeImage:'node:22.19.0-alpine',environment:{mode:'shared',name:'shared-dev'},checkpoints:{handoff:{afterJobs:[]},publish:{afterJobs:[]}}};
    s.ciAdapter.checkpoints??={};s.ciAdapter.checkpoints.handoff??={afterJobs:[]};s.ciAdapter.checkpoints.publish??={afterJobs:[]};
    s.ciAdapter.environment.name=await field('共用环境显示名称',s.ciAdapter.environment?.name??'shared-dev','仅作交测说明，不配置部署主机。');
    s.ciAdapter.checkpoints.handoff.afterJobs=await field('交测前必须成功的现有 CI 作业（逗号分隔）',s.ciAdapter.checkpoints.handoff.afterJobs,'填写现有 CI 的关键测试、构建或部署作业名；由项目决定。外部 include 中的作业也可填写。',{type:'list'});
    s.ciAdapter.checkpoints.publish.afterJobs=await field('发布记录前必须成功的现有 CI 作业（逗号分隔，可留空）',s.ciAdapter.checkpoints.publish.afterJobs,'通常填写项目原生发布/部署作业；留空则按 .post 在原有阶段结束后运行。',{type:'list'});
    s.ciAdapter.runtimeImage=await field('DevRelay 运行镜像',s.ciAdapter.runtimeImage,'只需 Node >=22.12，用于读取 GitLab 结果；不会执行项目部署。');
    for(const k of ['testCommand','testImage','junitPath'])delete s[k];
    delete s.deployment;s.releaseVersion={initial:s.releaseVersion?.initial??'0.1.0',bump:s.releaseVersion?.bump??'patch',prefix:mainRelease(s)?(s.releaseVersion?.prefix==='devrelay-batch-v'?'v':s.releaseVersion?.prefix??'v'):'devrelay-batch-v'};
    log('DevRelay 只插入审核、自测证据、交测、验收和发布记录节点；项目 CI 的原生脚本、服务版本和部署规则保留。');
  }else{
  delete s.ciAdapter;
  if(inspection.hasTestJob)log('检测到已有 test 作业，保留其真实脚本/镜像/JUnit；以下值只用于没有 test 作业时的生成。');
  s.testCommand=await field('实际测试命令',s.testCommand,'须生成真实 JUnit XML；.NET/Vue/Java 不要照抄 Node 示例。已有 test 作业时不覆盖它。');
  s.testImage=await field('普通测试镜像',s.testImage,'包含实际测试运行时的 CI 镜像，例如 .NET SDK 或 Node。已有 test 作业时不覆盖它。');
  s.junitPath=await field('JUnit 报告相对路径',s.junitPath,'例如 junit.xml 或 reports/**/*.xml；TRX 不能直接当成 JUnit。');
  s.selfTestImage=await field('逐例自测镜像',s.selfTestImage??'node:22.19.0-alpine','须包含 Node >=22.12 和项目运行时/浏览器，按实际应用准备。');
  for(const mode of ['test','production']){
    const d=s.deployment[mode]??={};const label=mode==='test'?'测试环境':'正式环境';
    log(label+'：当前内置方式是在 Runner 的 Docker daemon 上部署单容器，不是 SSH 到 host。');
    d.driver=await field(label+'部署驱动',d.driver??'runner-docker','目前仅支持 runner-docker，Compose/K8s/已有多服务 CI 需要单独适配。');
    d.host=await field(label+'访问主机名/IP',d.host,'只生成访问链接，不决定部署位置；不含 http://、端口和路径。');
    d.port=await field(label+'宿主映射端口',d.port,'Docker 宿主端口 1024～65535，真实确认未被占用。',{type:'port'});
    d.containerPort=await field(label+'容器监听端口',d.containerPort,'应用在容器内实际监听的端口，不能直接抄示例 3000。',{type:'port'});
    d.healthPath=await field(label+'健康检查路径',d.healthPath??'/health','必须是该应用真实可访问并返回成功状态的容器内 HTTP 路径。');
  }
  }
  s.releaseVersion??={};s.releaseVersion.initial=await field('无正式标签时的首个版本',s.releaseVersion.initial??'0.1.0','只用于没有已发布标签的项目，不带 v；已有服务级版本策略需适配。');
  s.releaseVersion.bump=await field('新发布批次递增级别',s.releaseVersion.bump??'patch','patch/minor/major；同批次重试复用版本。',{type:'bump'});
  if(!existingCI(s))s.releaseVersion.prefix=await field('版本标签前缀',s.releaseVersion.prefix??'v','通常 v。不能仅改 prefix 就替代已有按服务发布体系。');
  const remote=await field('共享 MCP 地址（留空使用项目内运行时，- 表示清除）',s.serverUrl,'只在已有可用共享 MCP 时填写，例如 https://mcp.example.com/mcp。不是 GitLab 地址或应用地址；一般留空。');
  if(remote&&remote!=='-')s.serverUrl=remote;else delete s.serverUrl;
  next.configureGitLab=await field('是否初始化 GitLab 云端规则（y/n）',next.configureGitLab??false,'false 只安装本地文件；true 还需 Maintainer 权限和本项目私密凭据。此引导不会立即执行。',{type:'boolean'});
  log('摘要：'+s.codeRepository+'；知识 '+s.knowledgeRepository+'/'+s.knowledgePath+'；分支 '+s.integrationBranch+' → '+s.releaseBranch+'；云端初始化 '+next.configureGitLab+'。');
  log(formatSetupReport(await checkSetup(next)));return next;
}

export async function interactiveSetup(value){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('交互引导需要终端。脚本/AI 环境使用 init --non-interactive，再用 guide 与 validate 查看逐项说明；不要通过管道填写私密值。');
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{return await configureWizard(value,{ask:q=>rl.question(q)});}finally{rl.close();}
}
