import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, renameSync, openSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { request } from 'node:https';
import { createSecureContext } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { assertLocalSupabase, composeArgs, localAppEnvironment, newSecrets, stackEnvironment, validateSecrets } from './config.mjs';
import { createLocalArtifacts } from './artifacts.mjs';

const dir = fileURLToPath(new URL('.', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const local = join(dir,'.local-dev');
const secretFile = join(local,'secrets.json');
const credentialsPath = join(local,'credentials.json');
const pkiDir = join(local,'pki');
const caFile = join(pkiDir,'root.crt');
const artifactsDir = join(local,'workflows');

const writePrivate = (path, data) => {
  const tmp = path + '.tmp';
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
};
const readSecrets = () => validateSecrets(JSON.parse(readFileSync(secretFile,'utf8')));
function prepare() {
  mkdirSync(local, { recursive: true, mode: 0o700 });
  if (!existsSync(secretFile)) {
    if (existsSync(join(local,'stack.env')) || existsSync(credentialsPath) || existsSync(caFile)) {
      throw Error('Local secret file is missing. Recover it before restarting this existing stack.');
    }
    writeFileSync(secretFile, JSON.stringify(newSecrets()));
  }
  const secrets = readSecrets();
  mkdirSync(artifactsDir,{recursive:true,mode:0o700});
  mkdirSync(pkiDir,{recursive:true,mode:0o700});
  const inputs = ['ingest-article.json','approve-redistribution.json','preview-distribute.json'].map(filename => ({
    filename, workflow: JSON.parse(readFileSync(join(dir,'..','workflows',filename),'utf8')),
  }));
  const {workflows,credentials} = createLocalArtifacts(secrets,inputs);
  for (const {filename,workflow} of workflows) writePrivate(join(artifactsDir,filename), JSON.stringify(workflow,null,2));
  writePrivate(credentialsPath, JSON.stringify(credentials));
  writePrivate(join(local,'stack.env'), Object.entries(stackEnvironment(secrets)).map(([k,v]) => k+'='+v).join('\n')+'\n');
  return secrets;
}

function run(bin,args,{env=process.env, print=false, timeout=180_000}={}) {
  try {
    return execFileSync(bin,args,{cwd:repo,env,encoding:'utf8',stdio:['ignore',print?'inherit':'pipe','pipe'],timeout,
      windowsHide:true,maxBuffer:8*1024*1024});
  } catch {
    // CLI error output can contain credentials; deliberately don't echo it.
    throw Error(bin+' command failed ('+args.slice(0,2).join(' ')+'). Check Docker Desktop/local service logs; no data was reset.');
  }
}
const dockerEnv = () => {
  // Do not let a remotely pointed Docker host override the local Desktop context.
  const env = {...process.env};
  delete env.DOCKER_HOST;
  return env;
};
function checkDockerLocal() {
  const env = dockerEnv();
  const context = run('docker',['context','show'],{env}).trim();
  const endpoint = JSON.parse(run('docker',['context','inspect',context,'--format','{{json .Endpoints.docker.Host}}'],{env}).trim());
  if (typeof endpoint !== 'string' || !/^(npipe|unix):\/\//.test(endpoint)) throw Error('Use a local Docker Desktop/Unix socket context, not a remote Docker host.');
}
function compose(secrets,args,options={}) {
  return run('docker',composeArgs(dir,args),{env:{...dockerEnv(),...stackEnvironment(secrets)},...options});
}

function secureRequest(url,{method='GET',headers={},body}={}) {
  const ca=readFileSync(caFile);
  return new Promise((resolve,reject) => {
    const req=request(url,{method,headers:{...headers,...(body ? {'content-type':'application/json','content-length':Buffer.byteLength(body)} : {})},
      ca,timeout:10_000},res=>{
      let content='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{
        content+=chunk;
        if(content.length>100_000) req.destroy(Error('Unexpected response size'));
      });
      res.on('end',()=>resolve({status:res.statusCode,body:content}));
      res.on('error',reject);
    });
    req.on('timeout',()=>req.destroy(Error('Local request timed out')));
    req.on('error',reject);
    req.end(body);
  });
}
async function waitFor(fn,label,tries=60) {
  for(let i=0;i<tries;i++) {
    try { if(await fn()) return; } catch { /* dependency is still starting */ }
    await delay(1000);
  }
  throw Error('Timed out waiting for '+label+'. Check the local Compose services.');
}
async function setupUnlocked() {
  checkDockerLocal();
  if (!existsSync(secretFile) && run('docker',['volume','ls','--filter','label=com.docker.compose.project=readline-local-n8n','--format','{{.Name}}'],{env:dockerEnv()}).trim()) {
    throw Error('Existing local Compose volumes found without their secret file. Recover the original secrets before starting.');
  }
  const secrets=prepare();
  // Start the network, local certificate authority and DB before n8n imports.
  compose(secrets,['up','-d','--wait','proxy','inbox','mock'],{timeout:600_000});
  await waitFor(()=>{
    const tmp=caFile+'.copy';
    try {
      compose(secrets,['cp','proxy:/data/caddy/pki/authorities/local/root.crt',tmp],{timeout:10_000});
      createSecureContext({ca:readFileSync(tmp)});
      renameSync(tmp,caFile);
      return true;
    } finally { rmSync(tmp,{force:true}); }
  },'the local HTTPS certificate');
  // Offline import avoids contention with the running SQLite application DB.
  compose(secrets,['stop','n8n']);
  const cli = args => compose(secrets,['run','--rm','--no-deps','-u','node','n8n',...args],{timeout:120_000});
  cli(['import:credentials','--input=/local/credentials.json']);
  cli(['import:workflow','--separate','--input=/local/workflows']);
  for(const id of ['RdlDistIngest001','RdlDistApprove01','RdlDistPreview01']) cli(['publish:workflow','--id='+id]);
  compose(secrets,['up','-d','n8n'],{timeout:600_000});
  await waitFor(async()=> (await secureRequest('https://localhost:8443/healthz/readiness')).status===200,'n8n readiness');
  await waitFor(async()=> (await secureRequest('https://localhost:8443/webhook/readline-publication-v1',{
    method:'POST',headers:{authorization:'Bearer '+secrets.ingressSecret},body:'{}',
  })).status===400,'registered authenticated local webhook');
  console.log('Local n8n ready: https://localhost:8443 (dry-run; mock Gemini; no X credentials).');
  console.log('Trust only this local public CA certificate in your browser: '+caFile);
  console.log('Then start Readline: npm run local:n8n:dev');
}

async function setup() {
  mkdirSync(local,{recursive:true,mode:0o700});
  const lock=join(local,'setup.lock');
  let fd;
  try { fd=openSync(lock,'wx',0o600); }
  catch { throw Error('Local setup is already running. Only remove its lock after confirming no setup process is active.'); }
  try { await setupUnlocked(); }
  finally { closeSync(fd); rmSync(lock,{force:true}); }
}

function localStatus() {
  let status;
  try { status=JSON.parse(run('supabase',['status','-o','json'],{env:dockerEnv()})); }
  catch { throw Error('Start the disposable local Supabase stack with supabase start first.'); }
  assertLocalSupabase(status);
  return status;
}
async function dev() {
  checkDockerLocal();
  const secrets=readSecrets();
  const status=localStatus();
  const env={...process.env,...localAppEnvironment(status,secrets,caFile),NODE_ENV:'development'};
  // A user might have an alternate CA or insecure TLS override in the shell.
  // Trust only the local CA in addition to Node's standard trust store.
  env.NODE_TLS_REJECT_UNAUTHORIZED='1';
  const child=spawn(process.execPath,[join(repo,'node_modules','next','dist','bin','next'),'dev','--hostname','0.0.0.0','--port','3000'],{
    cwd:repo,env,stdio:'inherit',windowsHide:true,
  });
  console.log('Open https://localhost:3443, not the internal HTTP port.');
  console.log('Use only local test data. Studio AI review is disabled; distribution uses the mock Gemini.');
  process.once('SIGINT',()=>child.kill('SIGINT'));
  process.once('SIGTERM',()=>child.kill('SIGTERM'));
  await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',code=>{
    process.exitCode=code??0;res();
  });});
}
async function worker() {
  const s=readSecrets();
  localStatus();
  const result=await secureRequest('https://localhost:3443/api/internal/worker',{method:'POST',headers:{authorization:'Bearer '+s.workerSecret}});
  console.log('Worker HTTP '+result.status, result.body);
  if(result.status!==200) process.exitCode=1;
}
function previews() {
  checkDockerLocal();
  const output=compose(readSecrets(),['exec','-T','inbox','psql','-U','readline_inbox_owner','-d','readline_inbox','-c',
    "SELECT event_id,state,preview->>'text' AS exact_text,preview_hash FROM readline_distribution.x_destination WHERE preview IS NOT NULL ORDER BY event_id;"]);
  console.log(output);
}
async function approve([eventId,previewHash]) {
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(eventId??'')||!/^[0-9a-f]{64}$/.test(previewHash??'')) {
    throw Error('Usage: npm run local:n8n:approve -- <eventId> <previewHash> (copy exact values from previews).');
  }
  const s=readSecrets();
  const r=await secureRequest('https://localhost:8443/webhook/readline-approve-x-v1',{
    method:'POST',headers:{authorization:'Bearer '+s.approvalSecret},body:JSON.stringify({eventId,channel:'x',previewHash}),
  });
  console.log('Approval HTTP '+r.status, r.body);
  if(r.status!==200) process.exitCode=1;
}
try {
  const command=process.argv[2];
  if(command==='setup') await setup();
  else if(command==='dev') await dev();
  else if(command==='worker') await worker();
  else if(command==='previews') previews();
  else if(command==='approve') await approve(process.argv.slice(3));
  else if(command==='stop') {checkDockerLocal(); compose(readSecrets(),['stop']);console.log('Local n8n stopped. Volumes retained.');}
  else throw Error('Choose setup, dev, worker, previews, approve or stop.');
} catch(error) { console.error(error.message);process.exitCode=1; }
