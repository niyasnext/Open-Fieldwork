// How forms are built, filled and read on the web. Pure helpers.
import type { BookingSettings, PublicBooking } from './booking';
export type QuestionType =
  | 'SHORT'
  | 'LONG'
  | 'SELECT'
  | 'MULTISELECT'
  | 'CHECKBOXES'
  | 'RADIO'
  | 'NUMBER'
  | 'AREA'
  | 'YES_NO'
  | 'DATE'
  | 'LEAD_SOURCE'
  | 'IMAGE';
export type Question = {
  id: string;
  type: QuestionType;
  label: string;
  help?: string;
  required: boolean;
  options?: string[];
};
export type Section = { id: string; title: string; questions: Question[] };
export type RequestForm = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  sections: Section[];
  pages: boolean;
  active: boolean;
  isDefault: boolean;
  confirmationTitle: string | null;
  confirmationMessage: string | null;
  confirmationUrl: string | null;
  requestCount?: number;
  serviceAreaOnly: boolean;
  booking: BookingSettings | null;
};
export type PublicForm = {
  slug: string;
  title: string;
  description: string | null;
  pages: boolean;
  sections: Section[];
  company: {
    name: string;
    /** A logo to show and the main brand color for the button. */ logo?: boolean;
    brandColor?: string | null;
  };
  leadSources: { id: string; name: string }[];
  serviceAreaOnly: boolean;
  booking: PublicBooking | null;
  /** The company's legal documents in effect. */ legal?: import('./legal-documents').LegalLink[];
};
export type Contact = {
  firstName: string;
  lastName: string;
  companyName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  postalCode: string;
};
export type AreaValue = { length: string; width: string; unit: string };
/** An image the client uploaded (sealed by the API), with the token that lets this submission send it. */
export type ImageValue = { id: string; token: string; fileName: string };
export type Value = string | string[] | boolean | AreaValue | ImageValue[] | undefined;
export type Answer = {
  questionId: string;
  section: string;
  label: string;
  type: QuestionType;
  value:
    | string
    | number
    | boolean
    | string[]
    | { length: number; width: number; unit: string }
    | { images: { id: string; fileName: string }[] };
};

export const questionTypes: [QuestionType, string][] = [
  ['SHORT', 'Short answer'],
  ['LONG', 'Long answer'],
  ['SELECT', 'Dropdown (single choice)'],
  ['MULTISELECT', 'Dropdown (multiple choice)'],
  ['CHECKBOXES', 'Checkboxes (multiple choice)'],
  ['RADIO', 'Radio buttons (single choice)'],
  ['NUMBER', 'Number'],
  ['AREA', 'Area (length × width)'],
  ['YES_NO', 'Yes/no'],
  ['DATE', 'Date'],
  ['LEAD_SOURCE', 'How did you hear about us?'],
  ['IMAGE', 'Image upload'],
];
/** "image upload": up to 10 files, each under 10 MB (JPEG and PNG here; HEIC is not read yet). */
export const IMAGE_LIMITS = { files: 10, bytes: 10 * 1024 * 1024, types: ['image/jpeg', 'image/png'] } as const;
/** Why a chosen file cannot be added, before it is uploaded (the API checks the bytes again). */
export function imageProblem(file: { name: string; type: string; size: number }, count: number) {
  if (count >= IMAGE_LIMITS.files) return `Add up to ${IMAGE_LIMITS.files} images`;
  if (!(IMAGE_LIMITS.types as readonly string[]).includes(file.type)) return `${file.name}: use a JPEG or PNG image`;
  if (file.size > IMAGE_LIMITS.bytes) return `${file.name}: each image must be at most 10 MB`;
  if (file.size < 1) return `${file.name} is empty`;
  return null;
}
/** The files to upload and, when some cannot be added, why the last of those cannot. `count` is what the question has. */
export function acceptedImages<T extends { name: string; type: string; size: number }>(files: T[], count: number) {
  const accepted: T[] = [];
  let problem = '';
  for (const file of files) {
    const reason = imageProblem(file, count + accepted.length);
    if (reason) problem = reason;
    else accepted.push(file);
  }
  return { accepted, problem };
}
export const isChoice = (type: QuestionType) =>
  type === 'SELECT' || type === 'MULTISELECT' || type === 'CHECKBOXES' || type === 'RADIO';
export const emptyContact = (): Contact => ({
  firstName: '',
  lastName: '',
  companyName: '',
  email: '',
  phone: '',
  address: '',
  city: '',
  postalCode: '',
});

/** A short key unique within the form (lowercase letters and digits, as the API requires). */
export function newKey(taken: string[], random = Math.random) {
  for (;;) {
    const key = `q${Math.floor(random() * 36 ** 6)
      .toString(36)
      .padStart(6, '0')}`;
    if (!taken.includes(key)) return key;
  }
}
export const allKeys = (sections: Section[]) => [
  ...sections.map((row) => row.id),
  ...sections.flatMap((row) => row.questions.map((item) => item.id)),
];
export function newQuestion(type: QuestionType, taken: string[]): Question {
  const label = questionTypes.find(([value]) => value === type)?.[1] ?? 'Question';
  return {
    id: newKey(taken),
    type,
    label: type === 'LEAD_SOURCE' ? 'How did you hear about us?' : label,
    required: false,
    ...(isChoice(type) ? { options: ['Option 1', 'Option 2'] } : {}),
  };
}
/** Moves an item up (-1) or down (+1) within its list. */
export function moved<T>(items: T[], index: number, step: -1 | 1) {
  const target = index + step;
  if (target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Required questions left empty in these sections (the API checks everything again). */
export function missing(sections: Section[], values: Record<string, Value>) {
  return sections
    .flatMap((row) => row.questions)
    .filter((item) => item.required && !filled(values[item.id], item.type))
    .map((item) => item.id);
}
const filled = (value: Value, type: QuestionType) => {
  if (type === 'YES_NO') return typeof value === 'boolean';
  if (type === 'AREA')
    return !!value && typeof value === 'object' && !Array.isArray(value) && !!value.length && !!value.width;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === 'string' && value.trim() !== '';
};
/** The contact section's own checks, mirrored from the API. */
export function contactProblems(contact: Contact) {
  const problems: Partial<Record<'name' | 'address' | 'contact', string>> = {};
  if (!(contact.firstName.trim() && contact.lastName.trim()) && !contact.companyName.trim())
    problems.name = 'Enter a first and last name, or a company name';
  if (!contact.address.trim()) problems.address = 'Enter the service address';
  if (!contact.email.trim() && !contact.phone.trim()) problems.contact = 'Enter an email address or a phone number';
  return problems;
}
/** A step of the public form: the contact details, one section, or the time to book. */
export type FormPage = 'contact' | 'booking' | number;
/** The steps, contact details first. A form without pages asks its questions with them. */
export const formPages = (form: Pick<PublicForm, 'pages' | 'sections' | 'booking'>): FormPage[] => [
  'contact',
  ...(form.pages ? form.sections.map((_, index) => index) : []),
  ...(form.booking ? ['booking' as const] : []),
];
/** The errors of a refused submission, by question or contact field. */
export type Refusal = { contact?: Record<string, string>; answers?: Record<string, string>; booking?: string };
/** The first step that shows one of the errors, or -1 when none does (a question the form no longer has). */
export function refusedStep(form: Pick<PublicForm, 'pages' | 'sections' | 'booking'>, refusal: Refusal) {
  const asked = (sections: Section[]) =>
    sections.some((row) => row.questions.some((item) => refusal.answers?.[item.id] !== undefined));
  return formPages(form).findIndex((page) =>
    page === 'booking'
      ? !!refusal.booking
      : page === 'contact'
        ? !!Object.keys(refusal.contact ?? {}).length || (!form.pages && asked(form.sections))
        : asked([form.sections[page]]),
  );
}
/** The answers the API takes: empty ones left out, numbers and areas as numbers. */
export function submissionAnswers(sections: Section[], values: Record<string, Value>) {
  const answers: Record<string, unknown> = {};
  for (const item of sections.flatMap((row) => row.questions)) {
    const value = values[item.id];
    if (!filled(value, item.type)) continue;
    if (item.type === 'NUMBER') answers[item.id] = Number(value);
    else if (item.type === 'AREA') {
      const area = value as AreaValue;
      answers[item.id] = { length: Number(area.length), width: Number(area.width), unit: area.unit.trim() };
    } else if (item.type === 'IMAGE')
      answers[item.id] = (value as ImageValue[]).map((image) => ({ id: image.id, token: image.token }));
    else answers[item.id] = typeof value === 'string' ? value.trim() : value;
  }
  return answers;
}
/** An answer as text on the request page. */
export function answerText(answer: Pick<Answer, 'value'>) {
  const value = answer.value;
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value && typeof value === 'object' && 'images' in value)
    return `${value.images.length} ${value.images.length === 1 ? 'image' : 'images'}`;
  if (value && typeof value === 'object')
    return `${value.length} × ${value.width}${value.unit ? ` ${value.unit}` : ''}`;
  return String(value);
}
/** Answers grouped by their section, in order. */
export function bySection(answers: Answer[]) {
  const groups: { section: string; answers: Answer[] }[] = [];
  for (const answer of answers) {
    const group = groups.find((row) => row.section === answer.section);
    if (group) group.answers.push(answer);
    else groups.push({ section: answer.section, answers: [answer] });
  }
  return groups;
}
export const formLink = (slug: string, origin: string) => `${origin.replace(/\/$/, '')}/request/${slug}`;

/** Questions answered with several controls; the question names the group. The others have one field with a label. */
const groupRoles: Partial<Record<QuestionType, 'group' | 'radiogroup'>> = {
  CHECKBOXES: 'group',
  AREA: 'group',
  IMAGE: 'group',
  RADIO: 'radiogroup',
  YES_NO: 'radiogroup',
};
/** The ids that connect a question on the public form to its field, help text and error message. */
export function questionIds(question: Pick<Question, 'id' | 'type' | 'help'>, error?: string) {
  const base = `question-${question.id}`;
  const help = question.help ? `${base}-help` : undefined,
    problem = error ? `${base}-error` : undefined;
  return {
    role: groupRoles[question.type],
    field: base,
    label: `${base}-label`,
    help,
    error: problem,
    describedBy: [help, problem].filter(Boolean).join(' ') || undefined,
  };
}
