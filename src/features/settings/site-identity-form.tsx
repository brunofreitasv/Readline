'use client';

import { useActionState, useState } from 'react';
import type { SiteIdentity } from './site-identity';

export type SiteIdentityFormState =
  | { status: 'idle'; values: SiteIdentity; message: string }
  | { status: 'saved'; values: SiteIdentity; message: string }
  | { status: 'invalid'; values: SiteIdentity; message: string }
  | { status: 'error'; values: SiteIdentity; message: string };

type SaveAction = (previous: SiteIdentityFormState, form: FormData) => Promise<SiteIdentityFormState>;

export function SiteIdentityForm({ identity, action }: { identity: SiteIdentity; action: SaveAction }) {
  const initial: SiteIdentityFormState = { status: 'idle', values: identity, message: '' };
  const [state, formAction, pending] = useActionState(action, initial);
  const savedKey = JSON.stringify(state.values);
  return <SiteIdentityFields key={savedKey} identity={state.values}
    state={state} formAction={formAction} pending={pending} />;
}

function SiteIdentityFields({ identity, state, formAction, pending }: {
  identity: SiteIdentity; state: SiteIdentityFormState; formAction: (form: FormData) => void; pending: boolean;
}) {
  const [values, setValues] = useState(identity);

  return <form className="studio-panel" action={formAction} aria-labelledby="settings-identity">
    <h2 id="settings-identity">Identidade do site</h2>
    <p>A identidade do site é publicada imediatamente após salvar.</p>
    <div className="studio-form-columns">
      <label className="studio-field">Título do site
        <input className="studio-control" name="site_title" value={values.site_title} maxLength={64} required
          onChange={(event) => setValues({ ...values, site_title: event.target.value })} />
      </label>
      <label className="studio-field">Nome na aba do navegador
        <input className="studio-control" name="browser_title" value={values.browser_title} maxLength={64} required
          onChange={(event) => setValues({ ...values, browser_title: event.target.value })} />
      </label>
      <label className="studio-field">Slogan em português
        <input className="studio-control" name="slogan_pt" lang="pt-BR" value={values.slogan_pt} maxLength={160} required
          onChange={(event) => setValues({ ...values, slogan_pt: event.target.value })} />
      </label>
      <label className="studio-field">Slogan em inglês
        <input className="studio-control" name="slogan_en" lang="en-US" value={values.slogan_en} maxLength={160} required
          onChange={(event) => setValues({ ...values, slogan_en: event.target.value })} />
      </label>
    </div>
    <div className="studio-actions">
      <button className="studio-button studio-button--primary" disabled={pending}>
        {pending ? 'Salvando…' : 'Salvar identidade do site'}
      </button>
    </div>
    <p aria-live="polite" role={state.status === 'invalid' || state.status === 'error' ? 'alert' : 'status'}>
      {state.message}
    </p>
  </form>;
}
