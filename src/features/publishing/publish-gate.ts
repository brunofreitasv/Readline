export type PublishGateState = {
  conflict: boolean;
  dirty: boolean;
  active: boolean;
  pending: boolean;
  live: boolean;
};

export type PublishGate = 'conflict' | 'save' | 'wait' | 'confirm' | 'live' | 'ready';

export function publishGate(state: PublishGateState): PublishGate {
  if (state.conflict) return 'conflict';
  if (state.dirty) return 'save';
  if (state.active) return 'wait';
  if (state.pending) return 'confirm';
  if (state.live) return 'live';
  return 'ready';
}
