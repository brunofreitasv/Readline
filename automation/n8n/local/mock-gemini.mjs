import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

export function createMock(key) {
  if (!key) throw new Error('Missing local mock Gemini key');
  return createServer(async (req,res) => {
    const reply = (status,value) => {
      res.writeHead(status,{'content-type':'application/json'});
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'POST' || req.url !== '/gemini') return reply(404,{error:'not found'});
    if (req.headers['x-goog-api-key'] !== key) return reply(401,{error:'unauthorized'});
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_048_576) return reply(413,{error:'body too large'});
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      const article = JSON.parse(body.contents[0].parts[0].text);
      if (!['pt','en'].includes(article.locale) || typeof article.markdown !== 'string' || typeof article.title !== 'string') {
        return reply(400,{error:'invalid local fixture input'});
      }
      const id = createHash('sha256').update(article.title).update('\0').update(article.markdown).digest('hex').slice(0,8);
      const [summary,hook] = article.locale === 'pt'
        ? ['Prévia simulada '+id+'.','Veja o artigo completo.']
        : ['Simulated preview '+id+'.','Read the full article.'];
      return reply(200,{candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({summary,hook})}]}}]});
    } catch {
      return reply(400,{error:'invalid local fixture input'});
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  createMock(process.env.MOCK_GEMINI_KEY).listen(8080,'0.0.0.0');
}
