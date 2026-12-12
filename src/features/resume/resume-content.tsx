import type { Locale } from '@/features/articles/types';
import type { LocalizedResume } from './schema';

function date(value: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale === 'pt' ? 'pt-BR' : 'en-US', {
    month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${value}-01T00:00:00Z`));
}

function DateRange({ start, end, locale, current }: { start?: string; end?: string; locale: Locale; current?: boolean }) {
  if (!start && !end) return null;
  return <p className="resume-dates">
    {start && <time dateTime={start}>{date(start, locale)}</time>}
    {start && (end || current) && ' – '}
    {end ? <time dateTime={end}>{date(end, locale)}</time> : current && (locale === 'pt' ? 'Atual' : 'Present')}
  </p>;
}

export function ResumeContent({ content, locale }: { content: LocalizedResume; locale: Locale }) {
  const pt = locale === 'pt';
  return <div className="resume-content">
    {content.summary && <p className="resume-summary">{content.summary}</p>}
    {!!content.experience.length && <section>
      <h2>{pt ? 'Experiência' : 'Experience'}</h2>
      <ul className="resume-entries">{content.experience.map((entry, index) => <li key={index}>
        <h3>{entry.role}</h3><p>{entry.organization}</p>
        <DateRange {...entry} locale={locale} current />
        {!!entry.highlights.length && <ul>{entry.highlights.map((line, lineIndex) => <li key={lineIndex}>{line}</li>)}</ul>}
      </li>)}</ul>
    </section>}
    {!!content.education.length && <section>
      <h2>{pt ? 'Formação' : 'Education'}</h2>
      <ul className="resume-entries">{content.education.map((entry, index) => <li key={index}>
        <h3>{entry.qualification}</h3><p>{entry.institution}</p>
        <DateRange {...entry} locale={locale} />
      </li>)}</ul>
    </section>}
    {!!content.skills.length && <section>
      <h2>{pt ? 'Competências' : 'Skills'}</h2>
      <ul className="resume-entries">{content.skills.map((entry, index) => <li key={index}>
        <h3>{entry.label}</h3>
        <ul className="resume-skills">{entry.skills.map((skill, skillIndex) => <li key={skillIndex}>{skill}</li>)}</ul>
      </li>)}</ul>
    </section>}
  </div>;
}
