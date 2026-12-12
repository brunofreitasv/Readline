import Link from 'next/link';
import { requireOwner } from '@/features/auth/owner';
import { ResumeEditor } from '@/features/resume/editor';
import { getResumeStudio } from '@/features/resume/service';
import '@/app/resume.css';

export default async function StudioResume() {
  await requireOwner();
  const initial = await getResumeStudio();
  return <main className="shell resume-studio">
    <Link href="/studio">Estúdio</Link>
    <h1>Currículo</h1>
    <ResumeEditor initial={initial} />
  </main>;
}
