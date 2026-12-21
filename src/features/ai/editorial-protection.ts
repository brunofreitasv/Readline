import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const markdown = unified().use(remarkParse).use(remarkGfm);
type Node = {
  type:string; position?:{start:{offset?:number};end:{offset?:number}};
  children?:Node[]; url?:string; identifier?:string;
};

export function protectedEditorialFragments(body: string): string {
  const fragments:unknown[] = [];
  // Same Markdown dialect as the article renderer, including nested fences,
  // indented code, autolinks, and relative/reference link destinations.
  const visit = (node:Node) => {
    if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') {
      fragments.push([node.type,body.slice(node.position?.start.offset,node.position?.end.offset)]);
    } else if (node.type === 'definition' || node.type === 'link' || node.type === 'image'
      || node.type === 'linkReference' || node.type === 'imageReference') {
      fragments.push([node.type,node.url,node.identifier]);
    }
    node.children?.forEach(visit);
  };
  visit(markdown.parse(body));
  const urls = body.match(/(?:https?:\/\/|www\.)[^\s<>{}\[\]`]+/giu) ?? [];
  const numbers = body.match(/[+-]?\p{Nd}+(?:[.,:/-]\p{Nd}+)*%?/gu) ?? [];
  return JSON.stringify([fragments, urls, numbers]);
}
