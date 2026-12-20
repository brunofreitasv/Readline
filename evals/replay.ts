import type { GeminiTransport } from '@/features/ai/gemini';
import type { Scenario } from './schema';

export class ReplayMismatch extends Error { constructor() { super('REPLAY_FIXTURE_RESPONSE_MISMATCH'); } }
export function replayTransport(c:Scenario) {
  let editorial = false, extraction = false, summary = false, nextAssessment = 0;
  const generate:GeminiTransport = async request => {
    const content = typeof request.contents === 'string' ? JSON.parse(request.contents) : {};
    let raw:string|undefined;
    if (c.stage==='summary' && !summary) { summary = true; raw = c.replay.summary; }
    else if ((c.stage==='review' || c.stage==='suggestions') && !editorial) { editorial = true; raw = c.replay.editorial; }
    else if (c.stage==='facts' && Array.isArray(content.sources)) raw = c.replay.assessments?.[nextAssessment++];
    else if (c.stage==='facts' && !extraction) { extraction = true; raw = c.replay.claims; }
    if (raw===undefined) throw new ReplayMismatch();
    return {text:raw,modelVersion:'replay',usageMetadata:{promptTokenCount:1,candidatesTokenCount:raw ? 1 : 0,thoughtsTokenCount:0}};
  };
  const verify = () => {
    if (nextAssessment !== (c.replay.assessments?.length ?? 0)) throw new ReplayMismatch();
  };
  return {generate,verify};
}
