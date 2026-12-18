'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export type EditorStep = 'write' | 'review' | 'publish';

const steps: EditorStep[] = ['write', 'review', 'publish'];

function readStep(): EditorStep {
  const value = new URLSearchParams(window.location.search).get('step');
  return steps.includes(value as EditorStep) ? value as EditorStep : 'write';
}

export function useStudioStep() {
  const [step, setStep] = useState<EditorStep>('write');
  useEffect(() => {
    const sync = () => setStep(readStep());
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function navigate(next: EditorStep) {
    const url = new URL(window.location.href);
    url.searchParams.set('step', next);
    window.history.pushState(null, '', url);
    setStep(next);
  }
  return { step, navigate };
}

export function StudioSteps({ step, onChange, labels, children }: {
  step: EditorStep; onChange: (step: EditorStep) => void;
  labels: Record<EditorStep, string>; children: ReactNode;
}) {
  return <>
    <nav className="studio-step-nav" aria-label={labels.write + ', ' + labels.review + ', ' + labels.publish}>
      {steps.map((item) => <a className="studio-button" key={item} href={`?step=${item}`}
        aria-current={step === item ? 'step' : undefined}
        onClick={(event) => { event.preventDefault(); onChange(item); }}>{labels[item]}</a>)}
    </nav>
    {children}
  </>;
}
