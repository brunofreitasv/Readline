import { describe, expect, it } from 'vitest';
import { deriveEditorialJourney } from '@/features/ai/editorial-journey';

const revision = { id: 'revision', hash: 'hash' };
const ref = (jobId: string, status: 'running' | 'completed') => ({ jobId, status, generation: 1 });
const snapshot = {
  revision,
  activeJobId: 'round-2',
  phases: { editorial: ref('round-2', 'running'), factual: ref('round-1-facts', 'completed') },
  statuses: { editorial: 'pending', factual: 'completed' } as const,
  origins: { editorial: null, factual: { revisionId: revision.id, jobId: 'round-1-facts' } },
  factualAfterEditorial: true,
};
describe('editorial journey', () => {
  it('separates current attempt and previous same-revision result', () => {
    const journey = deriveEditorialJourney({ revision, snapshot });
    expect(journey.reviewActive).toBe(true);
    expect(journey.editorial.status).toBe('running');
    expect(journey.factual).toMatchObject({ status: 'next', result: 'previous', origin: snapshot.origins.factual });
  });
  it('shows factual next only when requested', () => {
    expect(deriveEditorialJourney({ revision, snapshot: { ...snapshot, factualAfterEditorial: false } }).factual.status).toBe('completed');
    expect(deriveEditorialJourney({ revision, snapshot: null, pending: { revision, phase: 'editorial', factualAfterEditorial: true } }).factual.status).toBe('next');
  });
  it('keeps editorial result when only facts repeat', () => {
    const origin = { revisionId: revision.id, jobId: 'editorial-1' };
    const journey = deriveEditorialJourney({ revision, snapshot: {
      ...snapshot, activeJobId: 'facts-2', factualAfterEditorial: false,
      phases: { editorial: ref('editorial-1', 'completed'), factual: ref('facts-2', 'running') },
      statuses: { editorial: 'completed', factual: 'pending' }, origins: { editorial: origin, factual: snapshot.origins.factual },
    } });
    expect(journey.editorial).toMatchObject({ result: 'previous', origin });
    expect(journey.factual).toMatchObject({ status: 'running', result: 'previous' });
  });
  it('retains the prior-round label after the other phase finishes', () => {
    const journey = deriveEditorialJourney({ revision, snapshot: { ...snapshot, activeJobId: null, latestJobId: 'round-2',
      factualAfterEditorial: false } });
    expect(journey.factual).toMatchObject({ status: 'completed', result: 'previous' });
  });
  it('ignores snapshot and local intent for another revision key', () => {
    const journey = deriveEditorialJourney({ revision: { ...revision, hash: 'other' }, snapshot,
      pending: { revision, phase: 'editorial', factualAfterEditorial: true } });
    expect(journey.reviewActive).toBe(false);
    expect(journey.factual).toMatchObject({ status: 'not_started', result: 'none' });
  });
  it('identifies a completed result without relying on findings and rejects unknown origin', () => {
    const completed = { ...snapshot, activeJobId: null, factualAfterEditorial: false };
    expect(deriveEditorialJourney({ revision, snapshot: completed }).factual.result).toBe('current');
    expect(deriveEditorialJourney({ revision, snapshot: { ...completed, origins: { editorial: null, factual: null } } }).factual.result).toBe('none');
  });
});

it('keeps completed editorial current during its automatically linked factual check', () => {
  const origin = { revisionId: revision.id, jobId: 'editorial-1' };
  const facts = { revisionId: revision.id, jobId: 'facts-2' };
  const reading = {
    ...snapshot, activeJobId: 'facts-2', latestJobId: 'facts-2', factualAfterEditorial: false,
    linkedEditorialJobId: 'editorial-1',
    phases: { editorial: ref('editorial-1', 'completed'), factual: ref('facts-2', 'running') },
    statuses: { editorial: 'completed', factual: 'pending' } as const, origins: { editorial: origin, factual: null },
  };
  expect(deriveEditorialJourney({ revision, snapshot: reading }).editorial.result).toBe('current');
  expect(deriveEditorialJourney({ revision, snapshot: { ...reading, activeJobId: null,
    phases: { ...reading.phases, factual: ref('facts-2', 'completed') },
    statuses: { editorial: 'completed', factual: 'completed' }, origins: { editorial: origin, factual: facts },
  } }).editorial.result).toBe('current');
});
