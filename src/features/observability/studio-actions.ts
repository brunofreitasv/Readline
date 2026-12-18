'use server';

import { requireOwner } from '@/features/auth/owner';
import { readStudioDiagnostics, type DiagnosticsInput } from './studio-read';

export async function readStudioDiagnosticsAction(input: DiagnosticsInput) {
  await requireOwner();
  return readStudioDiagnostics(input);
}
