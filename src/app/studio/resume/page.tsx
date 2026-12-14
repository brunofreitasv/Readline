import { requireOwner } from '@/features/auth/owner';
import { ResumeEditor } from '@/features/resume/editor';
import { getResumeStudio } from '@/features/resume/service';
import '@/app/resume.css';

export default async function StudioResume() {
  await requireOwner();
  const initial = await getResumeStudio();
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <h1>Currículo</h1>
    <p>Escreva em um idioma. Prepare e revise a tradução antes de publicar os dois juntos.</p>
    <ResumeEditor initial={initial} />
  </main>;
}
