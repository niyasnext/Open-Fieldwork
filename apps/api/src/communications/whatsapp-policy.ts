/**
 * Manual, staff-initiated WhatsApp click-to-chat. Open Fieldwork prepares the client's number in international form
 * and a message for the record; the staff member reviews it and presses Send in WhatsApp. Nothing here sends
 * anything, and Open Fieldwork never records a message as sent or delivered.
 */

/**
 * ITU-T E.164 country calling codes. A local number (no "+" or "00") is read with the company's country; a company in a
 * country not listed here needs numbers with their "+" code.
 */
export const callingCodes: Record<string, string> = {
  AE: '971',
  SA: '966',
  QA: '974',
  KW: '965',
  BH: '973',
  OM: '968',
  IN: '91',
  PK: '92',
  BD: '880',
  LK: '94',
  NP: '977',
  MV: '960',
  EG: '20',
  JO: '962',
  LB: '961',
  IQ: '964',
  TR: '90',
  IL: '972',
  MA: '212',
  NG: '234',
  KE: '254',
  ZA: '27',
  US: '1',
  CA: '1',
  GB: '44',
  IE: '353',
  AU: '61',
  NZ: '64',
  SG: '65',
  MY: '60',
  PH: '63',
  ID: '62',
  TH: '66',
  HK: '852',
  DE: '49',
  FR: '33',
  NL: '31',
  BE: '32',
  ES: '34',
  PT: '351',
  CH: '41',
  AT: '43',
  SE: '46',
  NO: '47',
  DK: '45',
  FI: '358',
  PL: '48',
};

/** Countries of two-digit codes whose own numbers have eight digits (Denmark, Norway, Singapore). */
const eightDigitCodes = new Set(['45', '47', '65']);

export type PhoneResult = { ok: true; e164: string } | { ok: false; problem: string };
const MISSING = 'This client has no phone number. Add a mobile number on the client to message them on WhatsApp.';
const example = '+44 7700 900123';

/** The client's number in E.164 form ("+" and 8 to 15 digits), or why it cannot be used. */
export function toE164(raw: string | null | undefined, country: string | null | undefined): PhoneResult {
  const text = (raw ?? '').trim();
  if (!text) return { ok: false, problem: MISSING };
  if (!/^[+0-9()\s.\-/]+$/.test(text))
    return {
      ok: false,
      problem: `"${text}" is not a phone number WhatsApp can use. Use digits only, with the country code, for example ${example}.`,
    };
  // The "(0)" in +44 (0)20 … is dialed only inside the country.
  const digits = (/^(\+|00)/.test(text) ? text.replace(/\(0\)/, '') : text).replace(/[^0-9]/g, '');
  let international: string;
  if (text.startsWith('+')) international = digits;
  else if (digits.startsWith('00')) international = digits.slice(2);
  else {
    const code = country ? callingCodes[country.toUpperCase()] : undefined;
    if (!code)
      return {
        ok: false,
        problem: `"${text}" has no country code, and Open Fieldwork cannot tell it from the company's country. Store it with its "+" code, for example ${example}.`,
      };
    // A trunk "0" (India 0…, UAE 05…) is dropped; a North American number may already start with its "1".
    let national = digits.replace(/^0/, '');
    if (code === '1' && national.length === 11 && national.startsWith('1')) national = national.slice(1);
    // Longer than any number of that country and starting with its code: the code is there, only the "+" is missing.
    if (!digits.startsWith('0') && national.startsWith(code) && national.length > (eightDigitCodes.has(code) ? 8 : 10))
      return {
        ok: false,
        problem: `"${text}" seems to start with the country code already. Store it with its "+", for example +${national}.`,
      };
    international = code + national;
  }
  if (!/^[1-9]\d{7,14}$/.test(international))
    return {
      ok: false,
      problem: `"${text}" is not a complete international number (8 to 15 digits with the country code). Check it, for example ${example}.`,
    };
  return { ok: true, e164: `+${international}` };
}

export const whatsappKinds = ['CLIENT', 'QUOTE', 'JOB', 'VISIT', 'ASSESSMENT', 'INVOICE'] as const;
export type WhatsappKind = (typeof whatsappKinds)[number];
export type MessageContext = {
  kind: WhatsappKind;
  company: string;
  clientName: string;
  firstName?: string | null;
  number?: number | null;
  title?: string | null;
  when?: string | null;
  address?: string | null;
  hubUrl?: string | null;
};

/** A short message for the record, in plain words, that the staff member can change in WhatsApp before sending. */
export function whatsappText(context: MessageContext) {
  const hello = `Hello ${(context.firstName || context.clientName).trim()},`;
  const item = (noun: string) =>
    `${noun}${context.number ? ` #${context.number}` : ''}${context.title ? ` (${context.title})` : ''}`;
  const at = context.address ? ` at ${context.address}` : '';
  const hub = context.hubUrl ? ` You can view it in our client hub: ${context.hubUrl}` : '';
  const lines: Record<WhatsappKind, string> = {
    CLIENT: `${hello} this is ${context.company}.`,
    QUOTE: `${hello} this is ${context.company} about your ${item('quote')}.${hub}`,
    JOB: `${hello} this is ${context.company} about your ${item('job')}.`,
    VISIT: `${hello} this is ${context.company}. Your visit${context.title ? ` for ${context.title}` : ''} is booked for ${context.when ?? 'a time we will confirm'}${at}.`,
    ASSESSMENT: `${hello} this is ${context.company}. Your assessment${context.title ? ` for ${context.title}` : ''} is booked for ${context.when ?? 'a time we will confirm'}${at}.`,
    INVOICE: `${hello} this is ${context.company} about your ${item('invoice')}.${hub}`,
  };
  return lines[context.kind].slice(0, 1000);
}

/** The click-to-chat address WhatsApp documents: wa.me with the number's digits and the message, URL-encoded. */
export const clickToChatUrl = (e164: string, text: string) =>
  `https://wa.me/${e164.slice(1)}?text=${encodeURIComponent(text)}`;

/** What the audit keeps of the number: its last four digits, never the whole number. */
export const phoneHint = (e164: string) => `…${e164.slice(-4)}`;
