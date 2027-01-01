import Link from 'next/link';
import { noAccess, recordProblem, type PageProblem } from '@/lib/record-problem';
import { Empty, ErrorMessage } from './ui';

function Problem({ problem, heading }: { problem: PageProblem; heading?: 'h1' }) {
  return (
    <section className="card">
      <Empty
        title={problem.title}
        text={problem.text}
        heading={heading}
        action={
          <Link href={problem.href} className="button primary">
            {problem.link}
          </Link>
        }
      />
    </section>
  );
}

/** A page that this person's role does not include; the header above it has the name of the page. */
export const NoAccess = () => <Problem problem={noAccess} />;

/** In place of a record that could not be loaded. The header of such a page has no heading, so this has it. */
export function RecordProblem({
  resource,
  list,
  assignedOnly,
}: {
  resource: { error: string; status: number | null; reload: () => void };
  list: { href: string; name: string };
  /** The person sees only the work assigned to them. */ assignedOnly?: boolean;
}) {
  const problem = recordProblem(resource.status, resource.error, list, assignedOnly);
  return problem ? (
    <Problem problem={problem} heading="h1" />
  ) : (
    <ErrorMessage message={resource.error} retry={resource.reload} />
  );
}
