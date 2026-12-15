import { requireOwner } from '@/features/auth/owner';
import { ResumeEditor } from '@/features/resume/editor';
import { getResumeStudio } from '@/features/resume/service';
import '@/app/resume.css';

export default async function StudioResume() {
  await requireOwner();
  const initial = await getResumeStudio();
  return <main className="studio-main studio-flow studio-edit-workspace" id="studio-content" tabIndex={-1}>
    <div className="studio-edit-heading"><h1>Currículo</h1>
    <p>Escreva em um idioma. Prepare e revise a tradução antes de publicar os dois juntos.</p></div>
    <ResumeEditor initial={initial} />
  </main>;
}
