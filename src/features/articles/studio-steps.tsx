'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export type EditorStep = 'write' | 'review' | 'publish';

const steps: EditorStep[] = ['write', 'review', 'publish'];

function readStep(): EditorStep {
  const value = new URLSearchParams(window.location.search).get('step');
  return steps.includes(value as EditorStep) ? value as EditorStep : 'write';
}

export function useStudioStep() {
  const [step, setStep] = useState<EditorStep>('write');
  const stepRef = useRef<EditorStep>('write');
  const scrollPositions = useRef<Record<EditorStep, number>>({ write: 0, review: 0, publish: 0 });
  useEffect(() => {
    const priorRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    const sync = () => {
      scrollPositions.current[stepRef.current] = window.scrollY;
      const next = readStep();
      stepRef.current = next;
      setStep(next);
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.history.scrollRestoration = priorRestoration;
    };
  }, []);
  function navigate(next: EditorStep) {
    if (next === stepRef.current) return;
    scrollPositions.current[stepRef.current] = window.scrollY;
    const url = new URL(window.location.href);
    url.searchParams.set('step', next);
    window.history.pushState(null, '', url);
    stepRef.current = next;
    setStep(next);
  }
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => window.scrollTo({ top: scrollPositions.current[step], behavior: 'instant' }));
    return () => window.cancelAnimationFrame(frame);
  }, [step]);
  return { step, navigate };
}

export function StudioStepNavigation({ step, onChange, labels }: {
  step: EditorStep; onChange: (step: EditorStep) => void; labels: Record<EditorStep, string>;
}) {
  return <nav className="studio-step-nav" aria-label={labels.write + ', ' + labels.review + ', ' + labels.publish}>
    {steps.map((item) => <a className="studio-button" key={item} href={`?step=${item}`}
      aria-current={step === item ? 'step' : undefined}
      onClick={(event) => { event.preventDefault(); onChange(item); }}>{labels[item]}</a>)}
  </nav>;
}

export function StudioSteps({ step, onChange, labels, children }: {
  step: EditorStep; onChange: (step: EditorStep) => void;
  labels: Record<EditorStep, string>; children: ReactNode;
}) {
  return <><StudioStepNavigation step={step} onChange={onChange} labels={labels} />{children}</>;
}
