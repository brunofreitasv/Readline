import { requireOwner } from '@/features/auth/owner';
import { ResumeEditor } from '@/features/resume/editor';
import { getResumeStudio } from '@/features/resume/service';
import '@/app/resume.css';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { resumeCopy } from '@/features/resume/studio-copy';

export default async function StudioResume() {
  await requireOwner();
  const [initial, interfaceLocale] = await Promise.all([getResumeStudio(), getInterfaceLocale()]);
  const t = resumeCopy(interfaceLocale);
  return <main className="studio-main studio-flow studio-edit-workspace" id="studio-content" tabIndex={-1}>
    <div className="studio-edit-heading"><h1>{t("Currículo")}</h1>
    <p>{t("Seu rascunho fica privado. Salvar não altera a versão publicada.")}</p></div>
    <ResumeEditor initial={initial} interfaceLocale={interfaceLocale} />
  </main>;
}
