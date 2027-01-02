// A client's title, first and last name and company name, and which name shows. Pure helpers; the API
// derives and checks the stored name the same way.
export type Title = 'MR' | 'MS' | 'MRS' | 'MISS' | 'DR';
export type NameParts = {
  title?: Title | null;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  companyNamePrimary?: boolean;
};
export const titles: [Title, string][] = [
  ['MR', 'Mr.'],
  ['MS', 'Ms.'],
  ['MRS', 'Mrs.'],
  ['MISS', 'Miss.'],
  ['DR', 'Dr.'],
];

const clean = (value?: string | null) => (value ?? '').trim();

/** The name the parts make: the company when it is the primary name, else the first and last name, else the company. */
export function nameFromParts(parts: NameParts) {
  const company = clean(parts.companyName);
  if (parts.companyNamePrimary && company) return company;
  return [clean(parts.firstName), clean(parts.lastName)].filter(Boolean).join(' ') || company;
}

export const hasParts = (parts: NameParts) =>
  !!(clean(parts.firstName) || clean(parts.lastName) || clean(parts.companyName));

/**
 * How the client portal greets a client: a person by first name, a company by its full name. A client without a first
 * name is greeted by the whole name, because a single name can be a company's.
 */
export const greetingName = (client: { name: string } & Pick<NameParts, 'firstName' | 'companyNamePrimary'>) =>
  (!client.companyNamePrimary && clean(client.firstName)) || client.name;

/** The person behind the client, with their title ("Ms. Asha Rao"), when the parts name one. */
export function personLabel(parts: NameParts) {
  const person = [clean(parts.firstName), clean(parts.lastName)].filter(Boolean).join(' ');
  if (!person) return '';
  const title = titles.find(([key]) => key === parts.title)?.[1];
  return title ? `${title} ${person}` : person;
}

/** A second line under the name: the person for a client shown by company, or the company for a person. */
export function nameDetail(parts: NameParts) {
  const name = nameFromParts(parts),
    person = personLabel(parts),
    company = clean(parts.companyName);
  return [person !== name ? person : '', company !== name ? company : ''].filter(Boolean).join(' · ');
}

/**
 * What the client form sends: the parts once any is filled; otherwise a single name (a client created before name
 * parts keeps editing it), or an error for a new client without any name.
 */
export function namePayload(
  form: {
    title: string;
    firstName: string;
    lastName: string;
    companyName: string;
    companyNamePrimary: boolean;
    name?: string;
  },
  singleName: boolean,
) {
  const parts = {
    title: (form.title || null) as Title | null,
    firstName: clean(form.firstName) || null,
    lastName: clean(form.lastName) || null,
    companyName: clean(form.companyName) || null,
    companyNamePrimary: form.companyNamePrimary && !!clean(form.companyName),
  };
  if (hasParts(parts)) {
    if (parts.title && !parts.firstName && !parts.lastName) throw new Error('A title needs a first or last name.');
    return parts;
  }
  if (singleName && clean(form.name)) return { name: clean(form.name) };
  throw new Error('Add a first name, last name or company name.');
}
