// Deterministic source for the committed n8n 2.50.11 import JSON.
// Run: node automation/n8n/generate-workflows.mjs
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const source = name => readFileSync(new URL('nodes/'+name+'.js.txt',import.meta.url),'utf8');
const exp = js => '={{ '+js+' }}';
const db = { postgres:{id:'RdlDistInboxDb01',name:'Readline inbox runtime'} };
const incoming = {httpHeaderAuth:{id:'RdlDistEventAuth',name:'Readline publication ingress bearer'}};
const approval = {httpHeaderAuth:{id:'RdlDistApprAuth1',name:'Readline approval bearer'}};
const preflight = {httpHeaderAuth:{id:'RdlDistStateAuth',name:'Readline publication status bearer'}};
const gemini = {httpHeaderAuth:{id:'RdlGeminiHeader1',name:'Readline Gemini header'}};
const x = {twitterOAuth2Api:{id:'RdlDistTwitter01',name:'Readline X OAuth2 (live only)'}};

function workflow(id,name) {
  const nodes=[], connections={};
  const add=(name,type,typeVersion,parameters={},extras={})=>{
    const hex=createHash('md5').update(id+':'+name).digest('hex');
    const uuid=hex.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
    nodes.push({parameters,type:'n8n-nodes-base.'+type,typeVersion,id:uuid,name,
      position:[240*(nodes.length%8),220*Math.floor(nodes.length/8)],...extras});
    return name;
  };
  const line=(a,b,branch=0)=>{
    const main=(connections[a]??={main:[]}).main;
    while(main.length<=branch) main.push([]);
    main[branch].push({node:b,type:'main',index:0});
  };
  const chain=(...names)=>{names.slice(1).forEach((n,i)=>line(names[i],n));};
  const code = (name,jsCode)=>add(name,'code',2,{jsCode});
  const file = (name,filename)=>code(name,source(filename));
  const route = (name,val)=>add(name,'if',2.2,{conditions:{options:{caseSensitive:true,typeValidation:'strict',version:2},
    conditions:[{id:'a3ada8d3-bd47-4418-9ae1-77f407ed8970',leftValue:exp(val),rightValue:'',
      operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'},options:{}});
  const hook = (name,path,credentials,rawBody=false)=>add(name,'webhook',2.3,
    {httpMethod:'POST',path,authentication:'headerAuth',responseMode:'responseNode',options:{rawBody}},
    {webhookId:path,credentials});
  const query = (name,sql,args)=>add(name,'postgres',2.9,{
    operation:'executeQuery',query:sql,options:args?{queryReplacement:exp(args)}:{}
  },{credentials:db});
  const respond = (name,code,body)=>add(name,'respondToWebhook',1.5,
    {respondWith:'json',responseBody:exp(body),options:{responseCode:exp(code)}});
  const request = (name,url,credentials,body)=>add(name,'httpRequest',4.5,{
    method:body?'POST':'GET',url:exp(url),authentication:'genericCredentialType',genericAuthType:'httpHeaderAuth',
    ...(body?{sendBody:true,specifyBody:'json',jsonBody:exp('JSON.stringify('+body+')')}:{}),
    options:{timeout:body?30000:5000,redirect:{redirect:{followRedirects:false}},
      response:{response:{fullResponse:true,neverError:true,responseFormat:'json'}}}
  },{credentials,onError:'continueRegularOutput',retryOnFail:false});
  const write = filename=>writeFileSync(new URL('workflows/'+filename+'.json',import.meta.url),JSON.stringify({
    id,name,active:false,nodes,connections,
    settings:{executionOrder:'v1',executionTimeout:110,saveDataSuccessExecution:'none',
      saveDataErrorExecution:'none',saveManualExecutions:false,saveExecutionProgress:false}
  },null,2)+'\n');
  return {add,line,chain,code,file,route,hook,query,respond,request,write};
}

const config = {
  publicOrigin:'https://public.example',
  statusOrigin:'https://public.example',
  geminiUrl:'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
  liveX:false
};
const configCode=(keys,passthrough=false)=>{
  const values=JSON.stringify(Object.fromEntries(keys.map(k=>[k,config[k]])));
  return passthrough
    ? 'const config='+values+'; return $input.all().map(i=>({...i,json:{...i.json,...config}}));'
    : 'return [{json:'+values+'}];';
};
const statusUrl = eid => "$('Site config').first().json.statusOrigin + '/api/internal/publication-event/' + "+eid;
const strictStatusCode = `
const r = $input.first().json;
const b = r.body;
const exact = r.statusCode === 200 && b && typeof b==='object' && !Array.isArray(b) &&
  Object.keys(b).length===2 && Object.hasOwn(b,'eventId') && Object.hasOwn(b,'current') &&
  b.eventId===eventId && typeof b.current==='boolean';
const verdict = !exact ? 'unavailable' : b.current ? 'current' : 'withdrawn';`;

{
  const w = workflow('RdlDistIngest001','Readline / ingest article');
  const trigger=w.hook('Article webhook','readline-publication-v1',incoming,true);
  // Code must receive the original binary item; config expression does not replace it.
  const cfg=w.code('Site config',configCode(['publicOrigin'],true));
  const valid=w.file('Validate immutable event','validate-event');
  const gate=w.route('Valid event?','$json.code === 202');
  const persist=w.query('Persist before ack','SELECT readline_distribution.ingest($1::jsonb) AS code','[JSON.stringify($json.event)]');
  const ack=w.respond('Committed result','$json.code',"$json.code === 202 ? {accepted:true,eventId:$('Validate immutable event').first().json.eventId} : {accepted:false}");
  const invalid=w.respond('Reject invalid event','$json.code','{accepted:false}');
  w.chain(trigger,cfg,valid,gate,persist,ack);
  w.line(gate,invalid,1);
  w.write('ingest-article');
}
{
  const w = workflow('RdlDistApprove01','Readline / approve redistribution');
  const trigger=w.hook('Approval webhook','readline-approve-x-v1',approval);
  const cfg=w.code('Site config',configCode(['statusOrigin','liveX'],true));
  const valid=w.file('Validate approval','validate-approval');
  const gate=w.route('Valid approval?','$json.code === 200');
  const status=w.request('Check current for approval',statusUrl('$json.eventId'),preflight);
  const verdict=w.code('Approval status verdict',`const {eventId,previewHash}=$('Validate approval').first().json;
`+strictStatusCode+`
return [{json:{eventId,previewHash,code:verdict==='current'?200:verdict==='withdrawn'?409:503}}];`);
  const fresh=w.route('Can approve?','$json.code === 200');
  const commit=w.query('Exact approval','SELECT readline_distribution.approve($1::uuid,$2::text,$3::boolean) AS code',
    "[$json.eventId,$json.previewHash,$('Site config').first().json.liveX === true]");
  const ack=w.respond('Approval result','$json.code',"$json.code === 200 ? {approved:true,eventId:$('Validate approval').first().json.eventId,channel:'x'} : {approved:false}");
  const invalid=w.respond('Reject approval','$json.code','{approved:false}');
  w.chain(trigger,cfg,valid,gate,status,verdict,fresh,commit,ack);
  w.line(gate,invalid,1);
  w.line(fresh,invalid,1);
  w.write('approve-redistribution');
}
{
  const w = workflow('RdlDistPreview01','Readline / preview and distribute');
  const timer=w.add('Scheduled processor','scheduleTrigger',1.3,{rule:{interval:[{field:'minutes',minutesInterval:1}]}});
  const manual=w.add('Manual processor','manualTrigger',1);
  const cfg=w.code('Site config',configCode(['statusOrigin','geminiUrl','liveX']));
  const claim=w.query('Claim preview','SELECT readline_distribution.claim_preview() AS work');
  const found=w.route('Preview work found?','$json.work !== null');
  const status=w.request('Check current for preview',statusUrl('$json.work.event.eventId'),preflight);
  const verdict=w.code('Preview status verdict',`const {work}=$('Claim preview').first().json;
const {eventId}=work.event;
`+strictStatusCode+`
return [{json:{work,eventId,lease:work.lease,decision:verdict==='withdrawn'?'superseded':'unavailable',current:verdict==='current'}}];`);
  const fresh=w.route('Current preview?','$json.current === true');
  const armPreview=w.query('Arm model attempt','SELECT readline_distribution.arm_preview($1::uuid,$2::uuid) AS armed',
    '[$json.eventId,$json.lease]');
  const previewArmed=w.route('Model attempt armed?','$json.armed === true');
  const prompt=w.file('Gemini request','gemini-request');
  const model=w.request('Generate summary and hook',"$('Site config').first().json.geminiUrl",gemini,'$json.request');
  const render=w.file('Validate and render preview','validate-preview');
  const finish=w.query('Persist preview','SELECT readline_distribution.finish_preview($1::uuid,$2::uuid,$3::text,$4::jsonb,$5::boolean) AS stored',
    "[$json.eventId,$json.lease,$json.decision,$json.preview ? JSON.stringify($json.preview) : null,$('Site config').first().json.liveX === true]");
  const sendClaim=w.query('Claim destination','SELECT readline_distribution.claim_send($1::boolean) AS work',
    "[$('Site config').first().json.liveX === true]");
  const sendFound=w.route('Live work found?','$json.work !== null');
  const sendStatus=w.request('Check current immediately before send',statusUrl('$json.work.event_id'),preflight);
  const sendVerdict=w.code('Send status verdict',`const {work}=$('Claim destination').first().json;
const eventId=work.event_id;
`+strictStatusCode+`
return [{json:{eventId,lease:work.lease,verdict}}];`);
  const arm=w.query('Arm single send','SELECT readline_distribution.arm_send($1::uuid,$2::uuid,$3::text) AS work',
    '[$json.eventId,$json.lease,$json.verdict]');
  const armed=w.route('Irreversible send armed?','$json.work !== null');
  // The built-in X node drops HTTP status on errors. Official X POST via
  // the same X OAuth2 credential lets us classify explicit rejection vs ambiguity.
  const post=w.add('Create X post','httpRequest',4.5,{
    method:'POST',url:'https://api.x.com/2/tweets',authentication:'predefinedCredentialType',
    nodeCredentialType:'twitterOAuth2Api',sendBody:true,specifyBody:'json',
    jsonBody:exp('JSON.stringify({text:$json.work.text})'),
    options:{timeout:10000,redirect:{redirect:{followRedirects:false}},
      response:{response:{fullResponse:true,neverError:true,responseFormat:'json'}}}
  },{credentials:x,disabled:true,onError:'continueRegularOutput',retryOnFail:false});
  const receipt=w.file('Classify X receipt','x-receipt');
  const end=w.query('Persist destination result','SELECT readline_distribution.finish_send($1::uuid,$2::uuid,$3::text,$4::text) AS stored',
    '[$json.eventId,$json.lease,$json.outcome,$json.receipt]');
  w.chain(timer,cfg,claim,found,status,verdict,fresh,armPreview,previewArmed,prompt,model,render,finish,sendClaim,sendFound,sendStatus,sendVerdict,arm,armed,post,receipt,end);
  w.line(manual,cfg);
  w.line(found,sendClaim,1);
  w.line(fresh,finish,1);
  w.line(previewArmed,sendClaim,1);
  w.write('preview-distribute');
}
