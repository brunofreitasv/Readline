import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire,registerHooks} from 'node:module';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { startReadlineDb } from './readline-db.mjs';

const required = name => { assert(process.env[name], 'Set '+name+' (see README)'); return resolve(process.env[name]); };
const cli=required('N8N_BIN'), pgNative=required('PG_NATIVE'), pgModule=required('PG_MODULE');
const {Client}=createRequire(import.meta.url)(pgModule);
const pgExe=name=>join(pgNative,'bin',name);
const cwd=await mkdtemp(join(tmpdir(),'readline-n8n-'));
const log=[];
const info=s=>console.log(s);
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const servers=[], children=[];
let pg,n8n,sql,readline;
const dbHost='127.0.0.1';
async function http(fn) {
  const s=createServer(fn); servers.push(s); s.listen(0,dbHost); await once(s,'listening'); return s;
}
const port=s=>s.address().port;
const mockPort=await http((_,r)=>r.end());
const n8nPort=port(mockPort); await new Promise(r=>mockPort.close(r));
const pgPortProbe=await http((_,r)=>r.end());
const dbPort=port(pgPortProbe); await new Promise(r=>pgPortProbe.close(r));
const dbRole='readline_n8n_workflow';
const bearer={ingest:'Bearer fixture-ingress-token-000000000001',approval:'Bearer fixture-approval-token-00000000002',status:'Bearer fixture-status-token-0000000000003'};
// Do not inherit hosted DB, OAuth, proxy, n8n or model settings from the caller.
const shellEnv=Object.fromEntries(['PATH','LANG','LC_ALL','TZ','USER'].filter(k=>process.env[k]!==undefined)
  .map(k=>[k,process.env[k]]));
const dbEnv={...shellEnv,HOME:cwd,LD_LIBRARY_PATH:join(pgNative,'lib')};
const env={...shellEnv,HOME:cwd,DB_TYPE:'sqlite',N8N_USER_FOLDER:cwd,N8N_ENCRYPTION_KEY:'fixture-only-encryption-key-123456',N8N_PORT:String(n8nPort),
  N8N_LISTEN_ADDRESS:dbHost,N8N_HOST:dbHost,N8N_PROTOCOL:'http',N8N_DIAGNOSTICS_ENABLED:'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED:'false',N8N_TEMPLATES_ENABLED:'false',N8N_SECURE_COOKIE:'false',
  N8N_RUNNERS_MODE:'internal',N8N_RUNNERS_TASK_TIMEOUT:'60',N8N_WORKFLOW_PUBLICATION_OUTBOX_POLL_INTERVAL_MS:'500',N8N_PAYLOAD_SIZE_MAX:'1',
  N8N_BLOCK_ENV_ACCESS_IN_NODE:'true',NODE_FUNCTION_ALLOW_BUILTIN:'url',EXECUTIONS_DATA_SAVE_ON_ERROR:'none',EXECUTIONS_DATA_SAVE_ON_SUCCESS:'none',
  N8N_SSRF_BLOCKED_HOSTNAMES:'api.x.com,x.com,generativelanguage.googleapis.com',N8N_SSRF_PROTECTION_ENABLED:'true',N8N_SSRF_ALLOWED_HOSTNAMES:dbHost,N8N_SSRF_ALLOWED_IP_RANGES:dbHost+'/32'};
const run=(bin,args,vars=env)=>execFileSync(bin,args,{encoding:'utf8',env:vars,timeout:30000});
function background(bin,args,vars=env) {
  const c=spawn(bin,args,{env:vars,stdio:['ignore','pipe','pipe']}); children.push(c);
  c.stdout.on('data',d=>log.push(String(d))); c.stderr.on('data',d=>log.push(String(d)));
  return c;
}
async function eventually(fn,label) {
  let last;
  for(let i=0;i<150;i++){
    try { const value=await fn(); if(value) return value; } catch(e){last=e;}
    await delay(125);
  }
  throw Error('Timed out: '+label,{cause:last});
}
const file=(path)=>readFile(new URL('../'+path,import.meta.url),'utf8');
const first=JSON.parse(await file('fixtures/article-published.json'));
const update=JSON.parse(await file('fixtures/article-updated.json'));
const toUuid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const event=(base,id,article=2,version=base.publicationVersion)=>({...base,
  eventId:toUuid(id),articleId:toUuid(article),publicationId:toUuid(article+500),revisionId:toUuid(id+100),publicationVersion:version});
const current=new Map([[first.eventId,true],[update.eventId,true]]);
let modelCalls=0, sent=[], mutateNextPreview=false, unavailableStatus=false, ambiguousNext=false, timeoutNext=false;
let providerError=null;
const nativeEventIds=new Set();
const browserToken=randomUUID(), browserEvents=new Set();
let runBrowserDelivery;
async function browserRpc(operation,...args){
  const response=await fetch('http://127.0.0.1:54389/rest/v1/editorial_fixture_outbox',{
    method:'POST', headers:{authorization:'Bearer '+browserToken,'content-type':'application/json'},
    body:JSON.stringify({operation,args}),redirect:'error',
  });
  assert(response.ok, 'Browser fixture SQL RPC failed: '+operation+' ('+response.status+')');
  return (await response.json()).value;
}
const json=(r,code,body)=>{r.writeHead(code,{'content-type':'application/json'});r.end(JSON.stringify(body));};
const mock=await http(async(q,r)=>{
  try{
    if(q.url.startsWith('/api/internal/publication-event/')){
      assert.equal(q.headers.authorization,bearer.status);
      const eventId=q.url.split('/').at(-1);
      if(unavailableStatus) return json(r,503,{});
      const isCurrent = nativeEventIds.has(eventId) ? await readline.current(eventId)
        : browserEvents.has(eventId) ? await browserRpc('current',eventId) : current.get(eventId) ?? false;
      return json(r,200,{eventId,current:isCurrent});
    }
    let raw='';for await(const chunk of q)raw+=chunk;
    const data=JSON.parse(raw);
    if(q.url==='/browser-deliver' && runBrowserDelivery){
      assert.equal(q.headers.authorization,'Bearer '+browserToken);
      return json(r,200,await runBrowserDelivery(data.phase));
    }
    if(q.url==='/gemini'){
      assert.equal(q.headers['x-goog-api-key'],'fixture-gemini');
      assert.deepEqual(Object.keys(data.contents[0].parts[0]),['text']);
      assert.equal(data.tools,undefined);
      const input=JSON.parse(data.contents[0].parts[0].text);
      assert.equal(input.locale,'pt');
      if (input.title === 'Synthetic Studio article marker') {
        assert.match(input.markdown,/Primeira edição/);
      } else assert.match(input.markdown,/Experimento fictício/);
      modelCalls++;
      const articleSummary=input.title==='Synthetic Studio article marker'
        ? (input.markdown.endsWith('atualizada.')?'Texto editado novamente.':'Texto editado e revisado.')
        : 'Uma experiência de jardinagem.';
      const hook=input.title==='Synthetic Studio article marker'?'O que mudou no texto?':'O que mudou com mais um vaso?';
      const text=JSON.stringify({summary:mutateNextPreview?'Leia attacker.example':articleSummary,hook});
      mutateNextPreview=false;
      return json(r,200,{candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});
    }
    assert.equal(q.url,'/x');
    assert.equal(q.headers.authorization,'Bearer fixture-x');
    sent.push(data);
    if(timeoutNext){timeoutNext=false;return;} // socket stays open until n8n's actual timeout
    if(ambiguousNext){ambiguousNext=false;return json(r,500,{error:'mock ambiguous outcome'});}
    return json(r,201,{data:{id:String(12345+sent.length)}});
  } catch(error){providerError=error;json(r,500,{error:'mock assertion failed'});}
});
const mockBase='http://'+dbHost+':'+port(mock);
const base='http://'+dbHost+':'+n8nPort;
async function post(path,body,token){
  const r=await fetch(base+'/webhook/'+path,{method:'POST',headers:{
    'content-type':'application/json',...(token?{authorization:token}:{})},body:JSON.stringify(body)});
  const raw=await r.text();try{return [r.status,JSON.parse(raw)];}catch{return [r.status,raw];}
}
const ingest=(body,token=bearer.ingest)=>post('readline-publication-v1',body,token);
const ack=e=>[202,{accepted:true,eventId:e.eventId}];
const approve=(body,token=bearer.approval)=>post('readline-approve-x-v1',body,token);
const tick=()=>post('fixture-process',{},'Bearer fixture-process');
const prepApproval=(e,hash)=>({eventId:e.eventId,channel:'x',previewHash:hash});

function addFixtureClock(w) {
  w.nodes.push({name:'Fixture external clock',id:'00000000-0000-4000-8000-012345678919',
    webhookId:'fixture-process',type:'n8n-nodes-base.webhook',typeVersion:2.3,position:[0,500],
    parameters:{httpMethod:'POST',path:'fixture-process',authentication:'headerAuth',responseMode:'onReceived',options:{}},
    credentials:{httpHeaderAuth:{id:'RdlTestClock0001',name:'Fixture clock'}}});
  w.connections['Fixture external clock']={main:[[{node:'Site config',type:'main',index:0}]]};
  const timer=w.nodes.find(n=>n.name==='Scheduled processor');
  timer.parameters.rule.interval=[{field:'cronExpression',expression:'0 0 1 1 *'}];
}
async function fixtures(live) {
  const dir=join(cwd,live?'workflows-live':'workflows-dry');
  await mkdir(dir);
  for(const filename of ['ingest-article','preview-distribute','approve-redistribution']){
    const w=JSON.parse(await file('workflows/'+filename+'.json'));
    const cfg=w.nodes.find(n=>n.name==='Site config');
    cfg.parameters.jsCode=cfg.parameters.jsCode.replace('"statusOrigin":"https://public.example"','"statusOrigin":'+JSON.stringify(mockBase))
      .replace(/"geminiUrl":"[^"]+"/,'"geminiUrl":'+JSON.stringify(mockBase+'/gemini'));
    if(live) cfg.parameters.jsCode=cfg.parameters.jsCode.replace('"liveX":false','"liveX":true');
    if(filename==='preview-distribute'){
      // Only the test copy adds a manually controlled clock trigger to the production graph.
      addFixtureClock(w);
      // Enable the connector in both fixture phases: dry-run must stay safe
      // even with a configured and enabled node.
      w.nodes.find(n=>n.name==='Create X post').disabled=false;
      if(live){
        // Only repoint the actual HTTP transport to loopback and replace OAuth2
        // authentication with a fixture header. Receipt handling is unmodified.
        const x=w.nodes.find(n=>n.name==='Create X post');
        x.credentials={httpHeaderAuth:{id:'RdlTestMockX0001',name:'Fixture X connector'}};
        x.parameters.url=mockBase+'/x';
        x.parameters.authentication='genericCredentialType';
        x.parameters.genericAuthType='httpHeaderAuth';
        delete x.parameters.nodeCredentialType;
      }
    }
    w.settings.saveDataErrorExecution='all'; w.settings.saveDataSuccessExecution='all'; // disposable, synthetic-only debug data
    await writeFile(join(dir,filename+'.json'),JSON.stringify(w));
  }
  return dir;
}
async function stopChild(child,signal='SIGTERM'){
  if(!child || child.exitCode!==null || child.signalCode!==null) return;
  const exited=once(child,'exit');
  child.kill(signal);
  if(await Promise.race([exited.then(()=>false),sleep(8000,true,{ref:false})])) child.kill('SIGKILL');
  await exited;
}
const stopN8n=()=>stopChild(n8n);
async function startN8n(dir){
  info(run(cli,['import:workflow','--separate','--input='+dir]).trim().split('\n').at(-1));
  for(const id of ['RdlDistIngest001','RdlDistApprove01','RdlDistPreview01']){
    const output=run(cli,['publish:workflow','--id='+id]);
    assert.match(output,/Publishing workflow with ID:/i);
  }
  n8n=background(cli,['start']);
  await eventually(async()=> (await fetch(base+'/healthz/readiness')).ok,'n8n ready');
  await eventually(async()=> (await ingest({}))[0]===400,'published article webhook registered');
}
try {
  assert.equal(run(cli,['--version']).trim().split('\n').at(-1),'2.50.11');
  run(pgExe('initdb'),['-D',join(cwd,'postgres'),'-A','trust','-U','postgres','--no-locale','--encoding=UTF8'],dbEnv);
  pg=background(pgExe('postgres'),['-D',join(cwd,'postgres'),'-h',dbHost,'-p',String(dbPort),'-k',''],dbEnv);
  const connect=(user,database='postgres')=>new Client({host:dbHost,port:dbPort,user,database});
  sql=await eventually(async()=>{const c=connect('postgres');try{await c.connect();return c;}catch(e){await c.end();throw e;}},'postgres ready');
  await sql.query(await file('sql/inbox.sql'));
  await sql.query('CREATE ROLE '+dbRole+' LOGIN');
  await sql.query(await file('sql/grant-runtime.sql'));
  const sc=connect(dbRole);await sc.connect();
  await assert.rejects(sc.query('SELECT * FROM readline_distribution.inbox'),{code:'42501'});await sc.end();
  if (process.env.READLINE_N8N_LOCAL_PROFILE === '1') {
    // Native rehearsal of the generated local profile: only replace its fixed
    // proxy transport with loopback and add a deterministic test clock.
    const {createLocalArtifacts} = await import('../local/artifacts.mjs');
    const {createMock} = await import('../local/mock-gemini.mjs');
    const mockGeminiKey = 'fixture-local-mock-gemini-key-123456789';
    const model = createMock(mockGeminiKey);
    servers.push(model);
    model.listen(0, dbHost); await once(model, 'listening');
    const dir = join(cwd, 'workflows-local');
    await mkdir(dir);
    const source = await Promise.all(['ingest-article','approve-redistribution','preview-distribute'].map(async name => ({
      filename: name+'.json', workflow:JSON.parse(await file('workflows/'+name+'.json')),
    })));
    const generated = createLocalArtifacts({
      ingressSecret:bearer.ingest.slice(7),statusSecret:bearer.status.slice(7), approvalSecret:bearer.approval.slice(7),
      inboxRuntimePassword:'fixture-native-postgres-trust-only',mockGeminiKey,
    }, source);
    const postgres = generated.credentials.find(c => c.type === 'postgres');
    Object.assign(postgres.data, {host:dbHost,port:dbPort,database:'postgres',password:''});
    generated.credentials.push({id:'RdlTestClock0001',name:'Fixture clock',type:'httpHeaderAuth',
      data:{name:'Authorization',value:'Bearer fixture-process'}});
    const credsPath = join(cwd,'credentials.json');
    await writeFile(credsPath,JSON.stringify(generated.credentials),{mode:0o600});
    run(cli,['import:credentials','--input='+credsPath]);
    for (const {filename,workflow} of generated.workflows) {
      const node = workflow.nodes.find(n=>n.name==='Site config');
      node.parameters.jsCode = node.parameters.jsCode.replace('https://proxy:3444/gemini','http://'+dbHost+':'+port(model)+'/gemini')
        .replace('https://proxy:3444',mockBase);
      if (workflow.id==='RdlDistPreview01') addFixtureClock(workflow);
      await writeFile(join(dir,filename),JSON.stringify(workflow));
    }
    await startN8n(dir);
    const local = event => ({...event,canonicalUrl:event.canonicalUrl.replace('https://public.example','https://localhost:3443')});
    const original=local(first), revised=local(update);
    const state=async (e,expected)=>eventually(async()=>{
      const {rows:[r]}=await sql.query('SELECT * FROM readline_distribution.x_destination WHERE event_id=$1',[e.eventId]);
      return r?.state===expected ? r : null;
    },e.eventId+' '+expected);
    assert.deepEqual(await ingest(original),ack(original));
    await tick(); const preview=await state(original,'dry_run');
    assert.match(preview.preview.text,/^Prévia simulada [0-9a-f]{8}/);
    assert(preview.preview.text.endsWith(original.canonicalUrl));
    assert.equal(preview.send_attempts,0);
    assert.deepEqual(await ingest(revised),ack(revised));
    await tick(); const changed=await state(revised,'awaiting_approval');
    assert.match(changed.preview.text,/^Prévia simulada [0-9a-f]{8}/);
    assert.notEqual(preview.preview.text,changed.preview.text);
    assert.equal((await approve(prepApproval(revised,preview.preview_hash)))[0],409);
    assert.equal((await approve(prepApproval(revised,changed.preview_hash)))[0],200);
    assert.equal((await state(revised,'dry_run')).send_attempts,0);
    assert.equal(sent.length,0);
    assert.ifError(providerError);
    info('PASS generated local profile: native n8n + actual mock Gemini, distinct original/update previews, exact approval and zero X attempts.');
  } else {
  const header=(id,name,headerName,value)=>({id,name,type:'httpHeaderAuth',data:{name:headerName,value}});
  const cred=[
    header('RdlDistEventAuth','Readline publication ingress bearer','Authorization',bearer.ingest),
    header('RdlDistApprAuth1','Readline approval bearer','Authorization',bearer.approval),
    header('RdlDistStateAuth','Readline publication status bearer','Authorization',bearer.status),
    header('RdlGeminiHeader1','Readline Gemini header','x-goog-api-key','fixture-gemini'),
    header('RdlTestClock0001','Fixture clock','Authorization','Bearer fixture-process'),
    header('RdlTestMockX0001','Fixture X connector','Authorization','Bearer fixture-x'),
    {id:'RdlDistTwitter01',name:'Readline X OAuth2 (live only)',type:'twitterOAuth2Api',
      data:{clientId:'fixture-never-send',clientSecret:'fixture-dummy',oauthTokenData:{access_token:'fixture-dummy'}}},
    {id:'RdlDistInboxDb01',name:'Readline inbox runtime',type:'postgres',
      data:{host:dbHost,port:dbPort,database:'postgres',user:dbRole,password:'',ssl:'disable'}}
  ];
  const credsPath=join(cwd,'credentials.json');await writeFile(credsPath,JSON.stringify(cred),{mode:0o600});
  info(run(cli,['import:credentials','--input='+credsPath]).trim().split('\n').at(-1));
  const row=async e=>(await sql.query('SELECT * FROM readline_distribution.x_destination WHERE event_id=$1',[e.eventId])).rows[0];
  const state=(e,s)=>eventually(async()=>{const r=await row(e);return r?.state===s?r:null;},e.eventId+' '+s);

  // RED when executed on the baseline: the CLI cannot find the versioned workflow files.
  await startN8n(await fixtures(false));
  assert.notEqual((await ingest(first,bearer.approval))[0],202);
  assert.equal((await ingest({...first,extra:'private'}))[0],400);
  assert.equal((await ingest({...first,tags:[null]}))[0],400);
  assert.equal((await ingest({...first,canonicalUrl:'https://other.example/pt/artigos/test'}))[0],400);
  assert.equal((await ingest({...first,canonicalUrl:first.canonicalUrl+'?'}))[0],400);
  assert.equal((await ingest({...first,imageUrl:'https://other.example/a.png'}))[0],400);
  assert.equal((await ingest({...first,publishedAt:'2026-12-15T12:00Z'}))[0],400);
  assert([413,500].includes((await ingest({...first,tags:['A'.repeat(1048576)]}))[0]));
  assert.equal((await sql.query('SELECT count(*) FROM readline_distribution.inbox')).rows[0].count,'0');
  // Verify Readline's real sender against the actual n8n webhook and exact ACK.
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.endsWith('/src/features/distribution/delivery.ts')){
      if(specifier==='server-only') return {url:'data:text/javascript,export%20%7B%7D',shortCircuit:true};
      if(specifier==='./event-schema') return next(specifier+'.ts',context);
    }
    return next(specifier,context);
  }});
  const {deliverPublicationEvent,loadDistributionConfig}=await import('../../../src/features/distribution/delivery.ts');
  hooks.deregister();
  const previousNodeEnv=process.env.NODE_ENV;
  process.env.NODE_ENV='test';
  const nativeConfig=loadDistributionConfig({
    N8N_WEBHOOK_URL:base+'/webhook/readline-publication-v1',
    N8N_WEBHOOK_SECRET:bearer.ingest.slice(7),PUBLICATION_STATUS_SECRET:bearer.status.slice(7),
    SITE_URL:'https://public.example',WORKER_SECRET:'fixture-standalone-worker-authorization'
  },{testLoopback:true});
  if(previousNodeEnv===undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV=previousNodeEnv;
  assert(nativeConfig);
  const nativeOutcomes=[];
  const sender=deliverPublicationEvent({
    claim:async()=>({event:first,leaseToken:'fixture-lease',slug:'jardim-em-miniatura'}),
    prepare:async(id,lease,url)=>{
      assert.equal(id,first.eventId);assert.equal(lease,'fixture-lease');assert.equal(url,first.canonicalUrl);
      return first;
    },
    finish:async(id,lease,outcome)=>{assert.equal(id,first.eventId);assert.equal(lease,'fixture-lease');nativeOutcomes.push(outcome);return true;}
  },nativeConfig);
  const repeated=await Promise.all(Array.from({length:6},()=>ingest(first)));
  assert.equal(await sender,true);
  assert.deepEqual(nativeOutcomes,['accepted']);
  for(const r of repeated) assert.deepEqual(r,ack(first));
  assert.equal((await ingest({...first,title:'Changed bytes'}))[0],409);
  assert.equal((await ingest({...first,eventId:toUuid(90)}))[0],409);
  assert.equal((await tick())[0],200);
  const preview1=await state(first,'dry_run');
  assert.equal(preview1.send_attempts,0);
  assert.equal(preview1.preview.imageUrl,null);
  assert.equal(preview1.preview.text.split(first.canonicalUrl).length,2);
  assert.match(preview1.preview.text,/jardinagem/);
  assert.match(preview1.preview_hash,/^[0-9a-f]{64}$/);
  assert.equal(modelCalls,1);
  assert.equal(sent.length,0);
  assert.deepEqual(await ingest(update),ack(update));
  assert.deepEqual(await ingest(first),ack(first));
  const old=event(update,55,40,1), newer=event(update,56,40,2);
  current.set(old.eventId,true); current.set(newer.eventId,true);
  assert.deepEqual(await ingest(newer),ack(newer));
  assert.deepEqual(await ingest(old),ack(old));
  await state(old,'superseded');
  await tick(); const preview2=await state(update,'awaiting_approval');
  await tick(); await state(newer,'awaiting_approval');
  assert.equal(modelCalls,3);
  assert.notEqual((await approve(prepApproval(update,preview2.preview_hash),bearer.ingest))[0],200);
  assert.equal((await approve({...prepApproval(update,preview2.preview_hash),channel:'linkedin'}))[0],400);
  assert.equal((await approve(prepApproval(update,'0'.repeat(64))))[0],409);
  current.set(update.eventId,false);
  assert.equal((await approve(prepApproval(update,preview2.preview_hash)))[0],409);
  current.set(update.eventId,true);
  assert.equal((await approve(prepApproval(update,preview2.preview_hash)))[0],200);
  assert.equal((await approve(prepApproval(update,preview2.preview_hash)))[0],200);
  assert.equal((await state(update,'dry_run')).send_attempts,0);
  await tick();
  assert.equal(sent.length,0);
  info('PASS dry-run: actual X OAuth2 node configuration with dummy credential, six concurrent durable ACKs, strict validation, ordering, exact approval and refusal.');

  readline=await startReadlineDb({sql,connect});
  const draft=await readline.save({title:first.title,body:first.bodyMarkdown,slug:'jardim-native',tags:first.tags});
  assert.equal(await readline.publishedBody(draft.articleId),undefined);
  assert.equal(await readline.gateway.claim(),null);
  const originalPublication=await readline.publish(draft);
  assert.equal(await readline.publish(draft),originalPublication);
  assert.equal(await readline.publishedBody(draft.articleId),draft.body);
  const originalStatus=await readline.status(draft.articleId);
  const originalEvent={eventId:originalStatus.eventId};
  nativeEventIds.add(originalEvent.eventId);
  assert.equal(originalStatus.status,'pending');

  // The receiver really commits; only the first sender's response is lost.
  let frozenWire,lostAck,retryWire;
  assert.equal(await deliverPublicationEvent(readline.gateway,nativeConfig,async (url,options)=>{
    frozenWire=options.body;
    const response=await fetch(url,options);
    lostAck=[response.status,await response.json()];
    throw Error('fixture lost a committed ACK');
  }),true);
  assert.deepEqual(lostAck,ack(originalEvent));
  assert.equal((await readline.status(draft.articleId)).status,'pending');
  await readline.makeDue(originalEvent.eventId);
  assert.equal(await deliverPublicationEvent(readline.gateway,nativeConfig,async (url,options)=>{
    retryWire=options.body;
    return fetch(url,options);
  }),true);
  assert.equal(retryWire,frozenWire);
  assert.equal((await readline.status(draft.articleId)).status,'accepted');
  assert.equal(await deliverPublicationEvent(readline.gateway,nativeConfig),false);
  assert.equal((await sql.query('select count(*) from readline_distribution.inbox where event_id=$1',[originalEvent.eventId])).rows[0].count,'1');
  await tick();
  const realFirstPreview=await state(originalEvent,'dry_run');
  assert.equal(realFirstPreview.send_attempts,0);
  assert.equal(JSON.parse(frozenWire).publicationVersion,1);

  const edited=await readline.save({...draft,body:draft.body+'\nAtualização sintética.'});
  assert.equal(await readline.publishedBody(draft.articleId),draft.body);
  assert.equal(await readline.publish(edited),originalPublication);
  assert.equal(await readline.publishedBody(draft.articleId),edited.body);
  const updatedStatus=await readline.status(draft.articleId);
  const updatedEvent={eventId:updatedStatus.eventId};
  assert.notEqual(updatedEvent.eventId,originalEvent.eventId);
  nativeEventIds.add(updatedEvent.eventId);
  assert.equal(await readline.current(originalEvent.eventId),false);
  assert.equal(await deliverPublicationEvent(readline.gateway,nativeConfig),true);
  assert.equal((await readline.status(draft.articleId)).status,'accepted');
  await tick();
  const realUpdatePreview=await state(updatedEvent,'awaiting_approval');
  assert.notEqual(realUpdatePreview.preview_hash,realFirstPreview.preview_hash);
  assert.equal(realUpdatePreview.send_attempts,0);
  assert.equal(sent.length,0);
  assert.equal((await approve(prepApproval(updatedEvent,realFirstPreview.preview_hash)))[0],409);
  assert.equal((await approve(prepApproval(updatedEvent,realUpdatePreview.preview_hash)))[0],200);
  assert.equal((await state(updatedEvent,'dry_run')).send_attempts,0);
  await readline.withdraw(draft.articleId);
  assert.equal(await readline.publishedBody(draft.articleId),undefined);
  assert.equal((await approve(prepApproval(updatedEvent,realUpdatePreview.preview_hash)))[0],409);
  assert.equal(sent.length,0);
  info('PASS native Readline 0001–0028: real owner save/publish/update/withdraw, SQL gateway/status, committed ACK loss/dedup, distinct durable n8n previews and exact update approval, zero X attempts.');

  if(process.env.READLINE_N8N_BROWSER==='1'){
    let original;
    runBrowserDelivery=async phase=>{
      assert.equal(phase,original?'update':'original');
      let delivered;
      const gateway={
        async claim(){
          const claim=await browserRpc('claim');
          assert(claim);
          browserEvents.add(claim.event.eventId);
          delivered=claim.event;
          return claim;
        },
        prepare:(...args)=>browserRpc('prepare',...args),
        finish:(...args)=>browserRpc('finish',...args),
      };
      assert.equal(await deliverPublicationEvent(gateway,nativeConfig),true);
      assert.equal(await browserRpc('current',delivered.eventId),true);
      assert.equal(delivered.publicationVersion, original ? 2 : 1);
      assert.equal(delivered.eventType, original ? 'article.updated' : 'article.published');
      assert.equal(delivered.bodyMarkdown, original ? 'Primeira edição atualizada.'
        : 'Primeira edição.  A informação não tem fonte suficiente.');
      assert.equal((await tick())[0],200);
      const preview=await state(delivered,original?'awaiting_approval':'dry_run');
      assert(preview.preview.text.startsWith(original?'Texto editado novamente.':'Texto editado e revisado.'));
      assert.match(preview.preview.text,/https:\/\/public.example\/pt\/artigos\/fixture-private$/);
      assert.equal(preview.send_attempts,0);
      if(original){
        assert.notEqual(delivered.eventId,original.event.eventId);
        assert.equal(delivered.articleId,original.event.articleId);
        assert.equal(await browserRpc('current',original.event.eventId),false);
        assert.equal((await approve(prepApproval(delivered,original.hash)))[0],409);
        assert.equal((await approve(prepApproval(delivered,preview.preview_hash)))[0],200);
        assert.equal((await state(delivered,'dry_run')).send_attempts,0);
      }else original={event:delivered,hash:preview.preview_hash};
      assert.equal(sent.length,0);
      return {eventId:delivered.eventId};
    };
    const browser=background(process.execPath,['node_modules/playwright/cli.js','test','editorial-studio.spec.ts',
      '--grep','batch edits','--output',join(cwd,'browser-results')],{
      ...shellEnv, HOME:process.env.HOME??cwd, READLINE_SECURITY_TEST:'1', READLINE_EDITORIAL_ARTICLE:'1',
      READLINE_N8N_BROWSER_BRIDGE:mockBase+'/browser-deliver', READLINE_FIXTURE_OUTBOX_TOKEN:browserToken,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {
        PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      } : {}),
    });
    const [code]=await once(browser,'exit');
    assert.equal(code,0,'Hydrated browser-to-n8n rehearsal');
    runBrowserDelivery=undefined;
    assert.equal(browserEvents.size,2);
    info('PASS continuous Chromium → production Next Studio → PGlite outbox → real sender → native n8n: applied seeded review, exact original/update, durable previews, update approved by exact hash, no X attempts.');
  }

  await stopN8n();
  const manual=run(cli,['execute','--id=RdlDistPreview01']);
  assert.match(manual,/Execution was successful/);
  assert.equal(sent.length,0);
  await startN8n(await fixtures(true));
  assert.deepEqual(await ingest(update),ack(update));
  const initial=event(first,61,60);current.set(initial.eventId,true);
  assert.deepEqual(await ingest(initial),ack(initial));
  await tick();const receipt=await state(initial,'posted');
  assert.equal(receipt.post_id,'12346');assert.equal(sent.length,1);
  assert.deepEqual(sent[0],{text:receipt.preview.text});
  const liveUpdate=event(update,62,60);current.set(liveUpdate.eventId,true);
  assert.deepEqual(await ingest(liveUpdate),ack(liveUpdate));
  await tick(); const preview3=await state(liveUpdate,'awaiting_approval');
  assert.equal(sent.length,1);
  assert.equal((await approve(prepApproval(liveUpdate,preview2.preview_hash)))[0],409);
  const approvals=await Promise.all(Array.from({length:4},()=>approve(prepApproval(liveUpdate,preview3.preview_hash))));
  assert(approvals.every(r=>r[0]===200));
  ambiguousNext=true;
  await Promise.all([tick(),tick(),tick()]);
  const uncertain=await state(liveUpdate,'uncertain');
  assert.equal(uncertain.send_attempts,1);
  await tick();
  assert.deepEqual(await ingest(liveUpdate),ack(liveUpdate));
  assert.equal((await approve(prepApproval(liveUpdate,preview3.preview_hash)))[0],200);
  assert.equal(sent.length,2);
  const withdrawn=event(update,63,60,3);current.set(withdrawn.eventId,true);
  assert.deepEqual(await ingest(withdrawn),ack(withdrawn));await tick();
  const preview4=await state(withdrawn,'awaiting_approval');
  assert.equal((await approve(prepApproval(liveUpdate,preview3.preview_hash)))[0],409);
  assert.equal((await approve(prepApproval(withdrawn,preview4.preview_hash)))[0],200);
  current.set(withdrawn.eventId,false);
  await tick();await state(withdrawn,'superseded');assert.equal(sent.length,2);
  const invalidOutput=event(first,65,64);current.set(invalidOutput.eventId,true);
  assert.deepEqual(await ingest(invalidOutput),ack(invalidOutput));
  const invalidModelStart=modelCalls;
  for(let attempt=1;attempt<=3;attempt++){
    mutateNextPreview=true;
    await tick();
    const failedAttempt=await eventually(async()=>{
      const candidate=await row(invalidOutput);
      return candidate.result==='preview_unavailable' && candidate.generation_attempts===attempt && candidate;
    },'bounded invalid model output');
    assert.equal(failedAttempt.state,attempt===3?'failed':'queued');
    assert.equal(failedAttempt.preview,null);
    if(attempt<3) await sql.query('UPDATE readline_distribution.x_destination SET next_attempt=clock_timestamp() WHERE event_id=$1',[invalidOutput.eventId]);
  }
  await tick();
  assert.equal(modelCalls,invalidModelStart+3);
  assert.equal(sent.length,2);
  const timeout=event(first,66,66);current.set(timeout.eventId,true);
  assert.deepEqual(await ingest(timeout),ack(timeout));timeoutNext=true;
  await tick();
  assert.equal((await state(timeout,'uncertain')).send_attempts,1);
  assert.equal(sent.length,3);
  await tick();
  assert.deepEqual(await ingest(timeout),ack(timeout));
  assert.equal((await state(timeout,'uncertain')).send_attempts,1);
  assert.equal(sent.length,3);
  unavailableStatus=true;
  assert.equal((await approve(prepApproval(newer,(await row(newer)).preview_hash)))[0],503);
  const beforeOutage=modelCalls;
  const postponed=event(update,71,71,2);
  current.set(postponed.eventId,true);
  assert.deepEqual(await ingest(postponed),ack(postponed));
  for(let i=0;i<4;i++) {
    await tick();
    await eventually(async()=> (await row(postponed)).result==='status_unavailable','unavailable preview status deferred');
    const waiting=await row(postponed);
    assert.equal(modelCalls,beforeOutage);
    assert.equal(waiting.state,'queued');
    assert.equal(waiting.generation_attempts,0);
    assert.equal(waiting.preview,null);
    assert(new Date(waiting.next_attempt).getTime()>Date.now());
    await sql.query("UPDATE readline_distribution.x_destination SET next_attempt=clock_timestamp(),result=NULL WHERE event_id=$1",[postponed.eventId]);
  }
  unavailableStatus=false;
  await tick();
  const recovered=await state(postponed,'awaiting_approval');
  assert.equal(recovered.generation_attempts,1);
  assert.equal(recovered.send_attempts,0);
  assert.deepEqual(await ingest(postponed),ack(postponed));
  await tick();
  assert.equal((await row(postponed)).preview_hash,recovered.preview_hash);
  assert.equal((await row(postponed)).generation_attempts,1);
  assert.equal(modelCalls,beforeOutage+1);
  assert.equal(sent.length,3);
  assert.ifError(providerError);
  await sql.end(); sql=null;
  info('PASS live mock: current initial sent, update required exact approval, duplicate concurrent approvals/claims sent once, 500 and actual transport timeout uncertain, withdrawal stopped send, three invalid model calls exhaust generation; four status outages spend none and recover with one model call/preview and no send.');
  }
}catch(error){
  console.error(error);console.error(log.slice(-100).join(''));
  if(sql) console.error(await sql.query('SELECT event_id,state,result,generation_attempts,send_attempts FROM readline_distribution.x_destination').then(r=>r.rows).catch(()=>[]));
  if(providerError) console.error(providerError);
  try {
    const localDb=new DatabaseSync(join(cwd,'.n8n','database.sqlite'),{readOnly:true});
    for(const name of ['workflow_entity','workflow_publish_history','workflow_publication_outbox','webhook_entity']){
      const safe=name==='workflow_entity'?'id,name,active,versionId,activeVersionId':'*';
      try{console.error(name,localDb.prepare('SELECT '+safe+' FROM '+name).all());}catch{/* optional troubleshooting */}
    }
    const failures=localDb.prepare("SELECT data FROM execution_data JOIN execution_entity ON executionId=id WHERE workflowId='RdlDistPreview01' ORDER BY CAST(id AS INT) DESC LIMIT 3").all();
    for(const failure of failures){
      const data=JSON.parse(failure.data);
      console.error('processor trace:',data.filter(v=>typeof v==='string').slice(-120));
    }
    localDb.close();
  } catch{/* no initialized fixture DB */}
  throw error;
}finally{
  if(readline) await readline.close();
  if(sql) await sql.end();
  await stopN8n();
  for(const c of children) await stopChild(c,c === pg ? 'SIGINT' : 'SIGTERM');
  for(const s of servers){s.closeAllConnections();s.close();}
  await rm(cwd,{recursive:true,force:true});
}
