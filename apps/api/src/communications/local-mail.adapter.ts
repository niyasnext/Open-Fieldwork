import { Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { attachmentTypes, nameMatchesType, type AttachmentType } from '../storage/file-types';
import { brandedParts, emailLogoOk, type EmailBranding } from './email-html';
import { domainOf, isProviderMode, mailConfig, recipientsAllowed } from './mail-config';

export { localMailConfig, type LocalMailConfig } from './mail-config';

export interface LocalMailAttachment {
  filename: string;
  content: Buffer;
  contentType: 'application/pdf';
}
/** A stored note file chosen for a client email, held to the upload rules. */
export interface LocalMailStoredAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  stored: true;
}
/** A ZIP of a note's files, made here for the person who asked for it. */
export interface LocalMailArchiveAttachment {
  filename: string;
  content: Buffer;
  contentType: 'application/zip';
  archive: true;
}
/** `replyTo`, where the client's replies go. `bcc` ("Send me a copy"), a blind copy to the person who sent it. */
/** `branding`, the company logo for an HTML part; without it the email is text only. */
/** `system`: account-security email (a password reset), sent from MAIL_SYSTEM_FROM when set. */
export interface LocalMailMessage {
  eventId: string;
  system?: boolean;
  to: string[];
  subject: string;
  text: string;
  replyTo?: string | null;
  bcc?: string[];
  attachments?: (LocalMailAttachment | LocalMailStoredAttachment | LocalMailArchiveAttachment)[];
  branding?: EmailBranding;
}
/** Where an accepted email went. `refused`: addresses the mail server refused while it took the email for the others. */
export interface MailDelivery {
  destination: 'LOCAL_MAILPIT' | 'SMTP_RELAY' | 'SES_API';
  messageId?: string;
  refused?: string[];
}
// A stored file keeps its name, without folders or control characters, and ends in an extension of its allowed type.
const storedFileOk = (attachment: LocalMailStoredAttachment) =>
  Buffer.isBuffer(attachment.content) &&
  Object.prototype.hasOwnProperty.call(attachmentTypes, attachment.contentType) &&
  /^[^\\/\u0000-\u001f\u007f]{1,200}$/.test(attachment.filename) &&
  !attachment.filename.startsWith('.') &&
  nameMatchesType(attachment.filename, attachment.contentType as AttachmentType);
// A made ZIP: a plain name ending in .zip, and a stored archive's first local header (or an empty archive's end record).
const archiveOk = (attachment: LocalMailArchiveAttachment) =>
  Buffer.isBuffer(attachment.content) &&
  attachment.contentType === 'application/zip' &&
  attachment.content.length >= 22 &&
  /^[^\\/\u0000-\u001f\u007f]{1,200}\.zip$/i.test(attachment.filename) &&
  !attachment.filename.startsWith('.') &&
  [0x04034b50, 0x06054b50].includes(attachment.content.readUInt32LE(0));
export function localPdfAttachments(
  attachments: (LocalMailAttachment | LocalMailStoredAttachment | LocalMailArchiveAttachment)[] = [],
) {
  let bytes = 0;
  return attachments.map((attachment) => {
    if ('archive' in attachment) {
      if (attachment.archive !== true || !archiveOk(attachment))
        throw Object.assign(new Error('Only ZIP archives made here are supported'), {
          code: 'INVALID_LOCAL_ATTACHMENT',
        });
      bytes += attachment.content.length;
      if (bytes > 10 * 1024 * 1024)
        throw Object.assign(new Error('Local email attachments exceed 10 MiB'), { code: 'LOCAL_ATTACHMENT_TOO_LARGE' });
      return { filename: attachment.filename, content: attachment.content, contentType: 'application/zip' as const };
    }
    if ('stored' in attachment) {
      if (attachment.stored !== true || !storedFileOk(attachment))
        throw Object.assign(new Error('Only stored note files of allowed types are supported'), {
          code: 'INVALID_LOCAL_ATTACHMENT',
        });
      bytes += attachment.content.length;
      if (bytes > 10 * 1024 * 1024)
        throw Object.assign(new Error('Local email attachments exceed 10 MiB'), { code: 'LOCAL_ATTACHMENT_TOO_LARGE' });
      return { filename: attachment.filename, content: attachment.content, contentType: attachment.contentType };
    }
    if (
      !Buffer.isBuffer(attachment.content) ||
      attachment.contentType !== 'application/pdf' ||
      !/^[a-z0-9][a-z0-9._-]{0,119}\.pdf$/i.test(attachment.filename) ||
      attachment.content.subarray(0, 5).toString() !== '%PDF-'
    )
      throw Object.assign(new Error('Only generated PDF buffers are supported'), { code: 'INVALID_LOCAL_ATTACHMENT' });
    bytes += attachment.content.length;
    if (bytes > 10 * 1024 * 1024)
      throw Object.assign(new Error('Local email attachments exceed 10 MiB'), { code: 'LOCAL_ATTACHMENT_TOO_LARGE' });
    return { filename: attachment.filename, content: attachment.content, contentType: 'application/pdf' as const };
  });
}

const senderOf = (sender: { name: string | null; address: string }) => ({
  name: sender.name ?? '',
  address: sender.address,
});

/** A recipient outside MAIL_ALLOWED_RECIPIENT_DOMAINS. The email needs attention, not another attempt. */
export class MailRecipientNotAllowedError extends Error {
  readonly code = 'RECIPIENT_NOT_ALLOWED';
  constructor() {
    super('RECIPIENT_NOT_ALLOWED');
  }
}

/** Every recipient bounced permanently or complained before. Lifting one lets it be retried. */
export class MailRecipientSuppressedError extends Error {
  readonly code = 'RECIPIENT_SUPPRESSED';
  constructor() {
    super('RECIPIENT_SUPPRESSED');
  }
}

/**
 * 2026-10-21 (MAIL_MODE=ses): a permanent refusal by the email provider (for example a message SES rejects, an
 * unverified sender, a paused account or a missing permission). The email needs attention; sending it again would
 * fail the same way.
 */
export class MailProviderConfigurationError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

// Amazon SES API errors (SDK v3 error names) that will not succeed on a retry.
const SES_PERMANENT = new Set([
  'MessageRejected',
  'MailFromDomainNotVerifiedException',
  'AccountSuspendedException',
  'SendingPausedException',
  'NotFoundException',
  'BadRequestException',
  'AccessDeniedException',
  'InvalidClientTokenId',
  'UnrecognizedClientException',
  'InvalidSignatureException',
  'ValidationException',
]);
/** An SES failure as a short code: permanent ones need attention, anything else is retried with the outbox's limits. */
export function sesFailure(error: unknown): Error {
  const name = String((error as { name?: unknown })?.name ?? 'Error').replace(/Exception$/, '');
  const code = `SES_${name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '')}`.slice(0, 40);
  if (SES_PERMANENT.has(String((error as { name?: unknown })?.name))) return new MailProviderConfigurationError(code);
  return Object.assign(new Error(code), { code });
}

/**
 * The SES client: one request per outbox attempt (SendEmail has no idempotency key, so the SDK must not resend on its
 * own; the outbox's attempts and back-off retry instead), with a real deadline well inside the outbox lease (60 s).
 * Without throwOnRequestTimeout the SDK would only log a request that exceeds requestTimeout.
 */
export const SES_CLIENT_SETTINGS = {
  maxAttempts: 1,
  requestHandler: {
    connectionTimeout: 10_000,
    requestTimeout: 25_000,
    throwOnRequestTimeout: true,
    socketTimeout: 25_000,
  },
} as const;

/** nodemailer's SES transport (SESv2 SendEmail with the raw message), for the client given (tests pass a fake one). */
export const sesTransport = (sesClient: { send(command: unknown): Promise<unknown>; config?: unknown }) =>
  nodemailer.createTransport({
    SES: { sesClient, SendEmailCommand },
    disableFileAccess: true,
    disableUrlAccess: true,
  } as never);

/**
 * Sends an outbox email. In the local sandbox (MAIL_MODE=local) Mailpit captures it with a `[Local sandbox]` subject
 * and a footer. Through an email provider (docs/features/mail-delivery.md) it goes out as written, from MAIL_FROM, to
 * allowed recipients only: the SMTP relay (MAIL_MODE=smtp) or the Amazon SES API with the instance role
 * (MAIL_MODE=ses). The same message, attachment and logo rules apply to all.
 */
@Injectable()
export class LocalMailAdapter {
  readonly config = mailConfig();
  private readonly transport = !this.config.enabled
    ? undefined
    : this.config.mode === 'SES_API'
      ? sesTransport(
          new SESv2Client({
            region: this.config.region,
            ...SES_CLIENT_SETTINGS,
          }),
        )
      : this.config.mode === 'SMTP_RELAY'
        ? nodemailer.createTransport({
            host: this.config.host,
            port: this.config.port,
            // tls: encrypted from the start (usually port 465); starttls: upgraded before anything is sent (usually 587); none: this machine only.
            secure: this.config.secure === 'tls',
            requireTLS: this.config.secure === 'starttls',
            ignoreTLS: this.config.secure === 'none',
            ...(this.config.auth ? { auth: this.config.auth } : {}),
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 30_000,
            disableFileAccess: true,
            disableUrlAccess: true,
          })
        : nodemailer.createTransport({
            host: this.config.host,
            port: this.config.port,
            secure: false,
            ignoreTLS: true,
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 10_000,
            disableFileAccess: true,
            disableUrlAccess: true,
          });

  async deliver(input: LocalMailMessage): Promise<MailDelivery> {
    const attachments = localPdfAttachments(input.attachments);
    if (!this.transport) throw new Error('LOCAL_SANDBOX_DISABLED');
    const bcc = (input.bcc ?? []).filter((address) => /^[^\s@<>,;]+@[^\s@<>,;]+$/.test(address));
    if (input.branding && !emailLogoOk(input.branding.logo))
      throw Object.assign(new Error('Only checked PNG or JPEG logos are supported'), {
        code: 'INVALID_LOCAL_ATTACHMENT',
      });
    const relay = isProviderMode(this.config.mode) ? this.config : null;
    // Outside production only the allowed domains are written to, blind copies included.
    if (relay && !recipientsAllowed([...input.to, ...bcc], relay.allowedDomains))
      throw new MailRecipientNotAllowedError();
    const text = relay
      ? input.text
      : `${input.text}\n\nLocal test message captured by Mailpit. This is not evidence of delivery to a customer.`;
    // The same words as HTML, under the company logo (an inline image, not a file to open).
    const branded = input.branding ? brandedParts(text, input.branding) : null;
    if (!input.to.length) throw Object.assign(new Error('NO_RECIPIENT'), { code: 'NO_RECIPIENT' });
    const message = {
      from: relay
        ? senderOf(input.system && relay.systemFrom ? relay.systemFrom : relay.from!)
        : 'Open Fieldwork local sandbox <no-reply@open-fieldwork.invalid>',
      to: input.to,
      subject: relay ? input.subject : `[Local sandbox] ${input.subject}`,
      text,
      ...(branded ? { html: branded.html } : {}),
      messageId: `<outbox-${input.eventId}@${relay ? domainOf((input.system && relay.systemFrom ? relay.systemFrom : relay.from!).address) : 'open-fieldwork.invalid'}>`,
      ...(input.replyTo && /^[^\s@<>,;]+@[^\s@<>,;]+$/.test(input.replyTo) ? { replyTo: input.replyTo } : {}),
      ...(bcc.length ? { bcc } : {}),
      attachments: branded ? [...attachments, branded.inline] : attachments,
    };
    if (this.config.mode === 'SES_API') {
      // SES accepts the whole message or refuses it; there is no per-recipient answer. A refusal is classified, never
      // retried blindly; an accepted message is never sent again by this call.
      let result: { messageId?: string };
      try {
        result = await this.transport.sendMail(message);
      } catch (error) {
        throw sesFailure(error);
      }
      return { destination: 'SES_API' as const, messageId: result.messageId };
    }
    const result = await this.transport.sendMail(message);
    // The server may refuse some addresses and still send to the others. Those have the email now, so another attempt
    // would only send it to them again: the refused ones are reported instead. (With all refused, sendMail throws.)
    const rejected = new Set(
      result.rejected.map((entry: string | { address: string }) =>
        (typeof entry === 'string' ? entry : entry.address).toLowerCase(),
      ),
    );
    const refused = [...input.to, ...bcc].filter((address) => rejected.has(address.toLowerCase()));
    // Only the sender's own copy was accepted: nobody the email is for has it.
    if (input.to.every((address) => refused.includes(address)))
      throw new MailProviderConfigurationError(relay ? 'RELAY_RECIPIENT_NOT_ACCEPTED' : 'LOCAL_RECIPIENT_NOT_ACCEPTED');
    return {
      destination: relay ? ('SMTP_RELAY' as const) : ('LOCAL_MAILPIT' as const),
      messageId: result.messageId,
      ...(refused.length ? { refused } : {}),
    };
  }
}
