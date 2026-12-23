import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);const at=args.indexOf('--output');const output=path.resolve(at>=0?args[at+1]:path.join(root,'downloads'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const pkg=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
await fs.mkdir(path.join(root,'distribution'),{recursive:true});
await fs.writeFile(path.join(root,'distribution/runtime-lock.json'),await fs.readFile(path.join(root,'package-lock.json')));
const files=new Map();
async function collect(relative){const full=path.join(root,relative);const stat=await fs.lstat(full);if(stat.isSymbolicLink())throw Error('Symlinks are not allowed in clean packages');if(stat.isDirectory()){for(const name of (await fs.readdir(full)).sort())await collect(relative.replace(/\/$/,'')+'/'+name);}else files.set(relative.replaceAll('\\','/'),await fs.readFile(full));}
for(const entry of pkg.files){if(entry==='distribution/manifest.json')continue;await collect(entry.replace(/\/$/,''));}
files.set('package.json',await fs.readFile(path.join(root,'package.json')));
files.set('README.md',await fs.readFile(path.join(root,'distribution/README.md')));
for(const[file,content]of files){if(/(^|\/)(\.env(?:\..*)?|project\.json|flow\.json|node_modules|\.git|verification|data)(\/|$)/i.test(file)||file.includes('demo-app'))throw Error('Project/private file cannot enter clean package: '+file);if(/(?:glpat-|glft-|sk-proj-)[A-Za-z0-9_.-]{10,}/.test(content.toString('utf8')))throw Error('Possible credential detected in clean package: '+file);}
// npm installs from Git retain the repository README; it is documentation, not runtime input.
const digests=Object.fromEntries([...files].filter(([file])=>file!=='README.md').sort(([a],[b])=>a.localeCompare(b)).map(([file,content])=>[file,hash(content)]));
const sourceCommit=spawnSync('git',['rev-parse','HEAD'],{cwd:root,windowsHide:true,encoding:'utf8'}).stdout.trim();
const sourceDirty=!!spawnSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,windowsHide:true,encoding:'utf8'}).stdout.trim();
const manifest={schemaVersion:1,version:pkg.version,sourceRepository:'https://github.com/JesusLike1eSerein/DevRelay.git',sourceCommit,sourceDirty,contentDigest:hash(JSON.stringify(digests)),files:digests};
const manifestText=JSON.stringify(manifest,null,2)+'\n';await fs.writeFile(path.join(root,'distribution/manifest.json'),manifestText);files.set('distribution/manifest.json',Buffer.from(manifestText));
const staging=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-clean-pack-'));
try{for(const[file,content]of files){const dest=path.join(staging,file);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,content);}await fs.mkdir(output,{recursive:true});const npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');const result=spawnSync(process.execPath,[npm,'pack','--ignore-scripts','--json','--pack-destination',output],{cwd:staging,windowsHide:true,encoding:'utf8'});if(result.status!==0)throw Error(result.stderr);const info=JSON.parse(result.stdout)[0];const packed=new Set(info.files.map(x=>x.path));for(const name of files.keys())if(!packed.has(name))throw Error('npm omitted required package file: '+name);for(const name of packed)if(!files.has(name))throw Error('Unexpected package file: '+name);const archive=path.join(output,info.filename);const sha256=hash(await fs.readFile(archive));await fs.writeFile(archive+'.sha256',sha256+'  '+info.filename+'\n');console.log(JSON.stringify({archive,sha256,version:pkg.version,contentDigest:manifest.contentDigest,files:packed.size,sourceCommit,sourceDirty},null,2));}finally{if(path.dirname(path.resolve(staging))!==path.resolve(os.tmpdir())||!path.basename(staging).startsWith('devrelay-clean-pack-'))throw Error('Unsafe staging cleanup');await fs.rm(staging,{recursive:true,force:true});}
