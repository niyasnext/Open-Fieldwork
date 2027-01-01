// How the activity log reads on the screen. Pure helpers; the API writes the entries.
import { profitAlertActivity } from './profit-alerts';

type Entry = { action: string; entityType?: string; entityId?: string | null; metadata?: unknown };

/** Actions whose stored name does not read as a sentence. All others do: "client.created" is "Client created". */
const words: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.mfa_challenge_started': 'Two-step sign-in started',
  'auth.mfa_disabled': 'Two-step sign-in turned off',
  'auth.mfa_enabled': 'Two-step sign-in turned on',
  'auth.mfa_recovery_codes_replaced': 'Recovery codes replaced',
  'auth.mfa_removed_by_admin': 'Two-step sign-in removed by an administrator',
  'auth.mfa_setup_started': 'Two-step sign-in set-up started',
  'auth.password_reset_throttled': 'Too many password resets asked for',
  'appointment.reminder_sent': 'Appointment reminder sent',
  'appointment_reminders.settings_updated': 'Appointment reminder settings changed',
  'attachment.upload_requested': 'File upload started',
  'attachment.uploaded': 'File uploaded',
  'booking.member_hours_updated': 'Booking hours of a team member changed',
  'booking.service_area_updated': 'Service area changed',
  'catalog_import.completed': 'Products and services imported',
  'checklist.asset_sealed': 'Checklist photo or signature saved',
  'checklist.email_requested': 'Checklist emailed',
  'checklist.job_attached': 'Checklist attached to a job',
  'checklist.report_emailed': 'Checklist report emailed',
  'checklist.upload_requested': 'Checklist upload started',
  'client.email_requested': 'Client emailed',
  'client.portal_login_email_requested': 'Client hub sign-in link emailed',
  'client.reactivated': 'Client restored',
  'client_export.downloaded': 'Clients exported',
  'client_import.completed': 'Clients imported',
  'communication.canceled': 'Email to a client cancelled',
  'communication.retry_requested': 'Email to a client sent again',
  'company.email_reply_to_updated': 'Reply address of emails changed',
  'company.job_follow_ups_updated': 'Job follow-up settings changed',
  'email.suppressed': 'Email address blocked after a failure',
  'email.suppression_lifted': 'Email address unblocked',
  'expense.receipt_requested': 'Receipt upload started',
  'expense.receipt_sealed': 'Receipt added',
  'invoice.bad_debt': 'Invoice closed as bad debt',
  'invoice.bad_debt_reversed': 'Invoice reopened from bad debt',
  'invoice.batch_created': 'Invoices created in a batch',
  'invoice.delivery_print_emailed': 'Printed invoices emailed',
  'invoice.delivery_printed': 'Invoices printed',
  'invoice.delivery_queued': 'Invoices sent',
  'invoice.issued': 'Invoice sent',
  'invoiceDelivery.created': 'Invoices delivered',
  'invoicing.reminder_invoiced': 'Invoicing reminder done: invoice created',
  'item_image.requested': 'Item image upload started',
  'item_image.sealed': 'Item image added',
  'job.batch_invoiced': 'Job invoiced in a batch',
  'job.cycle_invoiced': 'Billing cycle of a job invoiced',
  'job.follow_up_answered': 'Client answered a job follow-up',
  'job.follow_up_queued': 'Job follow-up sent',
  'job.installment_invoiced': 'Installment of a job invoiced',
  'maps.drive_times': 'Drive times looked up',
  'payment.online_received': 'Online payment received',
  'payment.online_review': 'Online payment needs a look',
  'payment.online_started': 'Client started an online payment',
  'payroll.confirmed': 'Reimbursements confirmed',
  'portal.access_issued': 'Client hub link created',
  'portal.access_revoked': 'Client hub link withdrawn',
  'portal.previewed': 'Client hub viewed as the client',
  'portal.sign_in_link_requested': 'Client asked for a sign-in link',
  'portal.sign_in_link_throttled': 'Too many sign-in links asked for',
  'property.located': 'Property found on the map',
  'property.location_cleared': 'Map position of a property removed',
  'property.location_set': 'Map position of a property set',
  'quote.approve': 'Approval of a quote recorded',
  'quote.archive': 'Quote archived',
  'quote.request_changes': 'Changes to a quote asked for',
  'quote.request_reapproval': 'Quote sent for approval again',
  'quote.resend': 'Quote sent again',
  'quote.send': 'Quote sent',
  'quote.acceptance_superseded': 'Quote approval replaced by a newer version',
  'quote.converted': 'Quote turned into a job',
  'quote.portal_approved': 'Client approved a quote',
  'quote.portal_changes_requested': 'Client asked for changes to a quote',
  'quote.portal_selection_changed': 'Client changed the choices on a quote',
  'reminder.send_now_requested': 'Reminder sent now',
  'request.converted': 'Request turned into a quote or job',
  'request.portal_created': 'Client sent a request',
  'assessment.portal_confirmed': 'Client confirmed an assessment',
  'visit.portal_confirmed': 'Client confirmed a visit',
  'schedule.bulk_updated': 'Several visits changed at once',
  'settings.client_hub_sign_in_link_replaced': 'Client hub sign-in address replaced',
  'settings.logo_requested': 'Logo upload started',
  'settings.updated': 'Company settings changed',
  'time.payroll.confirmed': 'Payroll confirmed',
  'time.recorded': 'Time added by hand',
  'time.settings.updated': 'Time tracking settings changed',
  'time.started': 'Timer started',
  'time.stopped': 'Timer stopped',
  'visit.unscheduled_reordered': 'Unscheduled visits put in another order',
  'whatsapp.opened': 'WhatsApp message opened',
};

/** "Client created", "Signed in": what happened, in plain words. */
export function activityText(entry: Entry): string {
  const alert = profitAlertActivity(entry);
  if (alert) return alert.title;
  if (Object.hasOwn(words, entry.action)) return words[entry.action];
  const text = entry.action
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .toLowerCase()
    .replace(/ updated$/, ' changed')
    .trim();
  return text ? text[0].toUpperCase() + text.slice(1) : 'Something changed';
}

const pages: Record<string, string> = {
  client: 'clients',
  property: 'properties',
  request: 'requests',
  quote: 'quotes',
  job: 'jobs',
  invoice: 'invoices',
  expense: 'expenses',
};

/** The page of the record an entry is about, unless the record is gone or has no page. */
export function activityHref(entry: Entry): string | null {
  const page = pages[(entry.entityType ?? '').toLowerCase()];
  if (!page || !entry.entityId || /[._](deleted|merged)$/.test(entry.action)) return null;
  return `/${page}/${encodeURIComponent(entry.entityId)}`;
}

/** Signing in and out is for the activity log, not for the news on Home. */
export const isNews = (entry: Entry) => !entry.action.startsWith('auth.');
