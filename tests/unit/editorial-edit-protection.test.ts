import { expect, it } from 'vitest';
import { applyEditorialEdits, parseEditorialSuggestions } from '@/features/ai/review';

import { planEditorialDraft } from '@/features/ai/editorial-draft';

const edit = (quote:string,suggestion:string)=>({quote,suggestion,editorialCategory:'clarity',explanation:'Clearer.'});
const body = 'Keep this sentence.\n\nUse `npm test` and [the guide](https://example.com/guide).\n\n~~~js\nconst x = 3;\n~~~\n\nMore here: https://example.com/path.';

it('rejects protected changes but retains safe label and prose edits', () => {
  const safe = [edit('the guide','the setup guide'),edit('Keep this sentence.','Keep this.')];
  const suggestions = parseEditorialSuggestions(body, [
    edit('npm test','npm start'),edit('const x = 3;','const x = 4;'),
    edit('https://example.com/guide','https://example.com/wrong'),edit('example.com/path','example.com/nope'),
    edit('~~~js','~~~ts'), ...safe,
  ]);
  expect(suggestions.map(f=>f.quote)).toEqual(safe.map(f=>f.quote));
  expect(applyEditorialEdits(body,suggestions)).toBe(body.replace('the guide','the setup guide').replace('Keep this sentence.','Keep this.'));
  expect(planEditorialDraft(body,[{id:'unsafe',...edit('npm test','npm install')}])).toMatchObject({body,deferredIds:['unsafe']});
});

it('drops both conflicting suggestions without dropping an independent one', () => {
  const suggestions = parseEditorialSuggestions(body, [
    edit('Keep this sentence.','Keep that sentence.'),edit('this sentence.','the sentence.'),
    edit('More here:','See also:'),
  ]);
  expect(suggestions.map(f=>f.quote)).toEqual(['More here:']);
});

it('rejects new or disabled links, code, and changes to reference destinations and fenced whitespace', () => {
  const input='Guide: [docs][home].\n\n[home]: <https://example.com/old>\n\n```js\n  command\n```';
  for (const [before,after] of [
    ['Guide:', '`Guide`:'], ['[docs][home]', 'docs'], ['example.com/old','example.com/new'],
    ['  command',' command'], ['Guide:', '[Guide](https://example.com):'],
  ]) expect(planEditorialDraft(input,[{id:'unsafe',...edit(before,after)}])).toMatchObject({body:input,deferredIds:['unsafe']});
});

it('keeps independent grammar fixes when Gemini quotes the same surrounding sentence', () => {
  const input = 'Pedi para melhorar o salvamento automatico. O mais impressionante eh que funcionou. Teste novamenteh.';
  const suggestions = parseEditorialSuggestions(input, [
    { ...edit('impressionante eh que funcionou.', 'impressionante é que funcionou.'), editorialCategory: 'grammar' },
    { ...edit('Pedi para melhorar o salvamento automatico. O mais impressionante', 'Pedi para melhorar o salvamento automático. O mais impressionante'), editorialCategory: 'grammar' },
    { ...edit('funcionou. Teste novamenteh.', 'funcionou. Teste novamente.'), editorialCategory: 'grammar' },
  ]);
  expect(suggestions).toHaveLength(3);
  expect(planEditorialDraft(input, suggestions.map(({ id, quote, suggestion }) => ({ id, quote, suggestion: suggestion! }))).body)
    .toBe('Pedi para melhorar o salvamento automático. O mais impressionante é que funcionou. Teste novamente.');
});
