// What the page of a single record says when the server does not give the record. Pure and unit-tested.
export type PageProblem = { title: string; text: string; href: string; link: string };

/** For a page that a person's role does not include. */
export const noAccess: PageProblem = {
  title: 'You do not have access to this page',
  text: 'Your role does not include this page. An administrator of your company can change that.',
  href: '/',
  link: 'Go to Home',
};

/**
 * A refused or missing record, with the way back to its list. Undefined for anything that may work on another try, such
 * as a lost connection.
 */
export function recordProblem(
  status: number | null,
  message: string,
  list: { href: string; name: string },
  assignedOnly = false,
): PageProblem | undefined {
  if (status === 403) return noAccess;
  if (status !== 404) return undefined;
  return {
    title: message,
    // Somebody who sees only their own work gets the same answer for other work, which must not reveal that it exists.
    text: assignedOnly
      ? 'It may have been deleted, or it is not assigned to you.'
      : 'It may have been deleted, or the link may be wrong.',
    href: list.href,
    link: `Go to ${list.name}`,
  };
}
