const ids = {
  'ingest-article.json': 'RdlDistIngest001',
  'approve-redistribution.json': 'RdlDistApprove01',
  'preview-distribute.json': 'RdlDistPreview01',
};
const nodeType = name => 'n8n-nodes-base.' + name;
const types = new Set(['webhook','code','if','httpRequest','postgres','respondToWebhook','scheduleTrigger','manualTrigger'].map(nodeType));
const site = "$('Site config').first().json.";
const status = input => "={{ " + site + "statusOrigin + '/api/internal/publication-event/' + " + input + " }}";
const httpNodes = {
  'RdlDistIngest001': {},
  'RdlDistApprove01': { 'Check current for approval': status('$json.eventId') },
  'RdlDistPreview01': {
    'Check current for preview': status('$json.work.event.eventId'),
    'Generate summary and hook': '={{ ' + site + 'geminiUrl }}',
    'Check current immediately before send': status('$json.work.event_id'),
    'Create X post': 'https://api.x.com/2/tweets',
  },
};

export function createLocalArtifacts(secrets, sourceWorkflows) {
  const {ingressSecret,statusSecret,approvalSecret,inboxRuntimePassword,mockGeminiKey} = secrets ?? {};
  const values = [ingressSecret,statusSecret,approvalSecret,inboxRuntimePassword,mockGeminiKey];
  if (values.some(value => typeof value !== 'string' || !/^[!-~]{32,512}$/.test(value))
      || new Set(values).size !== values.length) throw new Error('Invalid or reused local n8n credential');
  const header = (id,name,key,value) => ({id,name,type:'httpHeaderAuth',data:{name:key,value}});
  const credentials = [
    header('RdlDistEventAuth','Readline publication ingress bearer','Authorization','Bearer ' + ingressSecret),
    header('RdlDistStateAuth','Readline publication status bearer','Authorization','Bearer ' + statusSecret),
    header('RdlDistApprAuth1','Readline approval bearer','Authorization','Bearer ' + approvalSecret),
    header('RdlGeminiHeader1','Readline Gemini header','x-goog-api-key',mockGeminiKey),
    {id:'RdlDistInboxDb01',name:'Readline inbox runtime',type:'postgres',data:{
      host:'inbox',port:5432,database:'readline_inbox',user:'readline_n8n_workflow',password:inboxRuntimePassword,ssl:'disable',
    }},
  ];
  if (!Array.isArray(sourceWorkflows) || sourceWorkflows.length !== Object.keys(ids).length
      || new Set(sourceWorkflows.map(entry => entry?.filename)).size !== Object.keys(ids).length) {
    throw new Error('Expected the three committed Readline workflow exports');
  }
  const workflows = sourceWorkflows.map(({filename,workflow:source}) => {
    const fail = () => { throw new Error('Unsupported local workflow export: ' + filename); };
    if (!Object.hasOwn(ids, filename) || source?.id !== ids[filename] || source.active !== false
        || !Array.isArray(source.nodes) || !source.connections || !source.settings) fail();
    const workflow = structuredClone(source);
    const nodes = new Map(workflow.nodes.map(node => [node?.name,node]));
    const config = nodes.get('Site config');
    if (nodes.size !== workflow.nodes.length || config?.type !== nodeType('code')
        || typeof config.parameters?.jsCode !== 'string' || !config.parameters.jsCode.includes('https://public.example')) fail();
    const http = httpNodes[workflow.id];
    for (const [name,url] of Object.entries(http)) {
      const node = nodes.get(name);
      if (node?.type !== nodeType('httpRequest') || node.parameters?.url !== url) fail();
    }
    for (const node of workflow.nodes) {
      if (!node || !types.has(node.type) || (node.type === nodeType('httpRequest') && !Object.hasOwn(http,node.name))) fail();
      if (node.name === 'Create X post' && workflow.id === ids['preview-distribute.json']) {
        // Keep the incoming graph edge, but fail closed if ever invoked.
        node.type = nodeType('code');
        node.typeVersion = 2;
        node.parameters = {jsCode:"throw Error('X delivery is disabled in the local rehearsal');"};
        delete node.credentials;
        delete node.disabled;
        delete node.onError;
        delete workflow.connections[node.name];
      }
      for (const [type,{id,name}] of Object.entries(node.credentials ?? {})) {
        if (!credentials.some(credential => credential.id === id && credential.type === type && credential.name === name)) fail();
      }
    }
    const local = {statusOrigin:'https://proxy:3444',liveX:false};
    const passthrough = value => 'const config=' + JSON.stringify(value) + '; return $input.all().map(i=>({...i,json:{...i.json,...config}}));';
    config.parameters.jsCode = workflow.id === ids['ingest-article.json']
      ? passthrough({publicOrigin:'https://localhost:3443'})
      : workflow.id === ids['approve-redistribution.json'] ? passthrough(local)
      : 'return [{json:' + JSON.stringify({...local,geminiUrl:'https://proxy:3444/gemini'}) + '}];';
    return {filename,workflow};
  });
  return {workflows, credentials};
}
