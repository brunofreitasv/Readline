import { requireOwner } from '@/features/auth/owner';
import { RetiredResumeCandidates } from '@/features/resume/retired-candidates';
import { ResumeEditor } from '@/features/resume/editor';
import { getResumeStudio } from '@/features/resume/service';
import '@/app/resume.css';

export default async function StudioResume() {
  const owner = await requireOwner();
  const initial = await getResumeStudio();
  return <main className="studio-main studio-flow studio-edit-workspace" id="studio-content" tabIndex={-1}>
    <div className="studio-edit-heading"><h1>Currículo</h1>
    <p>Edite seu currículo em um idioma. O rascunho fica privado até você publicar.</p></div>
    <ResumeEditor initial={initial} />
    <RetiredResumeCandidates owner={owner} />
  </main>;
}
