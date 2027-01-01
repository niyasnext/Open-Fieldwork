'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Leaf, MailCheck, Send } from 'lucide-react';
import { api, companyDateKey, date, save } from '@/lib/api';
import {
  communicationPresets,
  communicationRange,
  communicationsPath,
  customProblem,
  type CommunicationPreset,
} from '@/lib/invoices-report';
import { dateLabel } from '@/lib/time-presentation';
import { ChecklistFileDownload } from './checklists/file-download';
import { useResource } from '@/lib/hooks';
import {
  answeredLabel,
  answerProblem,
  averageLabel,
  COMMENT_MAX,
  lastSurvey,
  SCORES,
  sentLabel,
  surveyLabel,
  type FollowUpReport,
  type FollowUpReportRow,
  type FollowUpSettings,
  type JobFollowUps,
  type PublicFollowUp,
} from '@/lib/job-follow-ups';
import { changedMessage, messageProblem } from '@/lib/email-templates';
import { EmailMessageEditor, emptyMessageState, type MessageState } from './email-templates';
import { SendCopyCheckbox } from './email-copy';
import { SentEmailDialog } from './sent-email';
import { EmailAttachmentsPicker, noAttachments, type AttachmentChoice } from './email-attachments';
import { EmailRecipientsPicker } from './email-recipients';
import type { RecipientResult } from '@/lib/email-recipients';
import {
  Button,
  CancelButton,
  Empty,
  ErrorMessage,
  Field,
  Loading,
  Modal,
  SectionTitle,
  Select,
  useUnsaved,
} from './ui';
import { mailNotDelivered, mailQueued } from '@/lib/mail-delivery';

/**
 * The job's follow-up emails, the last survey answer, and Send job follow-up for people who
 * may send client communications. Where it goes follows the mail mode.
 */
export function JobFollowUpsCard({
  jobId,
  refresh,
  notify,
  canSend,
}: {
  jobId: string;
  refresh: number;
  notify: (message: string) => void;
  canSend: boolean;
}) {
  const [sent, setSent] = useState(0),
    [sending, setSending] = useState(false);
  const resource = useResource<JobFollowUps>(`jobs/${encodeURIComponent(jobId)}/follow-ups`, refresh + sent);
  const data = resource.data;
  const survey = data ? lastSurvey(data.items) : null;
  return (
    <section className="card job-follow-ups">
      <SectionTitle
        title="Job follow-ups"
        description="An email to the client after the work, with an optional survey question."
        action={
          canSend &&
          data && (
            <Button variant="secondary" onClick={() => setSending(true)}>
              <Send size={15} />
              Send job follow-up
            </Button>
          )
        }
      />
      {resource.loading && !data ? (
        <Loading />
      ) : resource.error || !data ? (
        <ErrorMessage message={resource.error || 'Follow-ups could not load.'} retry={resource.reload} />
      ) : (
        <>
          {survey && (
            <p className="follow-up-last">
              <strong>Last follow-up survey:</strong> {surveyLabel(survey)}
              {survey.respondedAt ? ` · answered ${date(survey.respondedAt)}` : ''}
            </p>
          )}
          {data.items.length ? (
            <ul className="follow-up-list">
              {data.items.map((item) => (
                <li key={item.id}>
                  <span>
                    <MailCheck size={14} />
                    {date(item.createdAt)} · {sentLabel(item)}
                  </span>
                  <small>
                    {item.status} · {item.survey ? surveyLabel(item) : 'No survey'}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <Empty
              title="No follow-ups yet"
              text={
                data.blocked ??
                'Send one when the work is done, or turn on automatic follow-ups in Settings → Job follow-ups.'
              }
            />
          )}
        </>
      )}
      {sending && data && (
        <SendFollowUpDialog
          jobId={jobId}
          data={data}
          onClose={() => setSending(false)}
          onSent={() => {
            setSending(false);
            setSent((value) => value + 1);
            notify(`Job follow-up ${mailQueued()}.`);
          }}
        />
      )}
    </section>
  );
}

/** "Send Job Follow-up Email": the message from the template, changeable for this email, and the survey choice. */
function SendFollowUpDialog({
  jobId,
  data,
  onClose,
  onSent,
}: {
  jobId: string;
  data: JobFollowUps;
  onClose: () => void;
  onSent: () => void;
}) {
  const [message, setMessage] = useState<MessageState>(emptyMessageState);
  const [survey, setSurvey] = useState(data.survey);
  // A blind copy to the person sending it.
  const [copy, setCopy] = useState(false);
  // People left out of this email and other addresses added.
  const [recipients, setRecipients] = useState<RecipientResult>({ choice: null, problem: null });
  // Files from the job's notes, or from the computer onto a job note.
  const [files, setFiles] = useState<AttachmentChoice>(noAttachments),
    [filesReady, setFilesReady] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const ready =
    !data.blocked && !!message.filled && !messageProblem(message.edited) && !recipients.problem && filesReady;
  async function send() {
    setBusy(true);
    setError('');
    const changed = changedMessage(message.filled, message.edited);
    try {
      await save(`jobs/${encodeURIComponent(jobId)}/follow-ups`, {
        survey,
        ...(changed ? { message: changed } : {}),
        ...(copy ? { copyToSender: true } : {}),
        ...(recipients.choice ? { recipients: recipients.choice } : {}),
        ...(files.attachmentIds.length ? { attachmentIds: files.attachmentIds } : {}),
      });
      onSent();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The follow-up could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Send job follow-up"
      onClose={() => {
        if (!busy) onClose();
      }}
      changed={!!changedMessage(message.filled, message.edited)}
      wide
    >
      <p className="confirm-copy">{`The email is ${mailQueued()}.${mailNotDelivered('client')}`}</p>
      {data.blocked ? (
        <ErrorMessage message={data.blocked} />
      ) : (
        <EmailRecipientsPicker kind="JOB_FOLLOW_UP" id={jobId} onChange={setRecipients} disabled={busy} />
      )}
      <EmailMessageEditor
        kind="JOB_FOLLOW_UP"
        documentId={jobId}
        value={message}
        onChange={setMessage}
        disabled={busy}
      />
      <label className="inline-checkbox">
        <input type="checkbox" checked={survey} disabled={busy} onChange={(event) => setSurvey(event.target.checked)} />
        Include the feedback survey
      </label>
      {survey && (
        <p className="muted follow-up-question">
          The client is asked “{data.question}” and answers from 0 to 10 on a page linked from the email.
        </p>
      )}
      {!data.blocked && (
        <EmailAttachmentsPicker
          kind="JOB"
          id={jobId}
          value={files}
          onChange={setFiles}
          onReady={setFilesReady}
          disabled={busy}
        />
      )}
      <SendCopyCheckbox checked={copy} onChange={setCopy} disabled={busy} />
      {error && <ErrorMessage message={error} />}
      <div className="form-footer">
        <CancelButton disabled={busy} onCancel={onClose} />
        <Button busy={busy} disabled={!ready} onClick={() => void send()}>
          <Send size={15} />
          Send follow-up
        </Button>
      </div>
    </Modal>
  );
}

/** Settings (administrators): the switch that enables follow-ups after a job is closed, the survey and its question. */
export function JobFollowUpSettings({ notify }: { notify: (message: string) => void }) {
  const resource = useResource<FollowUpSettings>('job-follow-up-settings');
  const [draft, setDraft] = useState<FollowUpSettings | null>(null);
  const [stored, setStored] = useState<FollowUpSettings | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (!resource.data) return;
    setDraft(resource.data);
    setStored(resource.data);
  }, [resource.data]);
  useUnsaved(!!draft && JSON.stringify(draft) !== JSON.stringify(stored));
  async function submit() {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const result = await save<FollowUpSettings>(
        'job-follow-up-settings',
        { auto: draft.auto, survey: draft.survey, question: draft.question.trim() },
        'PUT',
      );
      setDraft(result);
      setStored(result);
      notify('Job follow-up settings saved.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The settings could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card job-follow-up-settings">
      <SectionTitle
        title="Job follow-ups"
        description="An email to the client after the work, with an optional survey question. Edit its message in Email templates."
      />
      {resource.loading && !draft ? (
        <Loading />
      ) : resource.error || !draft ? (
        <ErrorMessage message={resource.error || 'The settings could not load.'} retry={resource.reload} />
      ) : (
        <fieldset className="form-fields" disabled={busy || !draft.canManage}>
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={draft.auto}
              onChange={(event) => setDraft({ ...draft, auto: event.target.checked })}
            />
            Send a follow-up when a job is closed
          </label>
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={draft.survey}
              onChange={(event) => setDraft({ ...draft, survey: event.target.checked })}
            />
            Include the survey question in automatic follow-ups
          </label>
          <Field label="Survey question" hint="Clients answer from 0 to 10 and may add a comment.">
            <input
              value={draft.question}
              maxLength={200}
              onChange={(event) => setDraft({ ...draft, question: event.target.value.replace(/[\r\n]/g, ' ') })}
            />
          </Field>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button busy={busy} disabled={!draft.question.trim()} onClick={() => void submit()}>
              Save follow-up settings
            </Button>
          </div>
        </fieldset>
      )}
    </section>
  );
}

/** "What the client sees": the survey page the email links to, without signing in. */
export function PublicFeedback({ token }: { token: string }) {
  const [page, setPage] = useState<PublicFollowUp | null>(null),
    [loadError, setLoadError] = useState('');
  const [score, setScore] = useState<number | null>(null),
    [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    // A link from the email may carry the score the client picked there.
    const picked = Number(new URLSearchParams(window.location.search).get('score'));
    if (Number.isInteger(picked) && picked >= 0 && picked <= 10 && window.location.search.includes('score='))
      setScore(picked);
    api<PublicFollowUp>(`public/job-follow-ups/${encodeURIComponent(token)}`)
      .then(setPage)
      .catch((failure) => setLoadError(failure instanceof Error ? failure.message : 'This link is not valid.'));
  }, [token]);
  async function submit() {
    const problem = answerProblem(score, comment);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setPage(
        await save<PublicFollowUp>(`public/job-follow-ups/${encodeURIComponent(token)}`, {
          score,
          ...(comment.trim() ? { comment: comment.trim() } : {}),
        }),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your answer could not be sent. Try again.');
    } finally {
      setBusy(false);
    }
  }
  if (loadError)
    return (
      <div className="public-form-shell">
        <div className="card public-form">
          <Empty title="This link is not available" text={loadError} />
        </div>
      </div>
    );
  if (!page)
    return (
      <div className="public-form-shell">
        <Loading />
      </div>
    );
  if (page.answered)
    return (
      <div className="public-form-shell">
        <div className="card public-form public-confirmation" role="status">
          <span className="banner-icon">
            <Leaf size={20} />
          </span>
          <h1>Thank you</h1>
          <p>
            {page.company} received your answer: {page.answered.score}/10.
          </p>
          {page.answered.comment && <p className="muted">“{page.answered.comment}”</p>}
        </div>
      </div>
    );
  return (
    <div className="public-form-shell">
      <form
        className="card public-form public-feedback"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header>
          <small>{page.company}</small>
          <h1>{page.question}</h1>
        </header>
        <fieldset className="feedback-scale" disabled={busy}>
          <legend>Choose a score from 0 (lowest) to 10 (highest)</legend>
          <div role="radiogroup" aria-label="Score">
            {SCORES.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={score === value}
                className={score === value ? 'selected' : ''}
                onClick={() => {
                  setScore(value);
                  setError('');
                }}
              >
                {value}
              </button>
            ))}
          </div>
        </fieldset>
        <Field label="Anything you would like to add? (optional)">
          <textarea
            rows={4}
            maxLength={COMMENT_MAX}
            value={comment}
            disabled={busy}
            onChange={(event) => setComment(event.target.value)}
          />
        </Field>
        {error && <ErrorMessage message={error} />}
        <div className="form-footer">
          <Button type="submit" busy={busy}>
            Send answer
          </Button>
        </div>
      </form>
    </div>
  );
}

const REPORT_PAGE = 50;
/**
 * Who received the survey in the period, their scores and written feedback, newest first. Only follow-ups that asked
 * the question appear. Open Fieldwork keeps no copy of each email, so there is no View Email.
 */
export function JobFollowUpReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<CommunicationPreset>('last_90_days');
  const [custom, setCustom] = useState({ from: '', to: '' });
  // "View Email": the follow-up opened from the report, as it was sent.
  const [viewing, setViewing] = useState<FollowUpReportRow | null>(null);
  const [shown, setShown] = useState(REPORT_PAGE);
  const problem = preset === 'custom' ? customProblem('custom', custom) : null;
  const range = communicationRange(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const path = communicationsPath('reports/job-follow-ups', range);
  const resource = useResource<FollowUpReport>(problem ? null : path, refresh);
  useEffect(() => setShown(REPORT_PAGE), [path]);
  const data = resource.data;
  const fileName = `job-follow-up-emails-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Job follow-up emails</h2>
          <p>Follow-ups that asked the survey question, with the scores and written feedback clients gave.</p>
        </div>
        <div className="action-group">
          <ChecklistFileDownload
            path={communicationsPath('reports/job-follow-ups/csv', range)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Sent within"
          value={preset}
          onChange={(event) => setPreset(event.target.value as CommunicationPreset)}
        >
          {communicationPresets.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </Select>
        {preset === 'custom' ? (
          <>
            <label>
              <span>From</span>
              <input
                type="date"
                value={custom.from}
                onChange={(event) => setCustom((current) => ({ ...current, from: event.target.value }))}
              />
            </label>
            <label>
              <span>To</span>
              <input
                type="date"
                value={custom.to}
                onChange={(event) => setCustom((current) => ({ ...current, to: event.target.value }))}
              />
            </label>
          </>
        ) : (
          <span className="muted">
            {range.from && range.to
              ? `${dateLabel(range.from, { year: 'numeric' })} – ${dateLabel(range.to, { year: 'numeric' })}`
              : 'All time'}
          </span>
        )}
      </div>
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className="report-summary" role="group" aria-label="Survey totals">
            <div>
              <small>Surveys sent</small>
              <strong>{data.summary.sent}</strong>
              <small>{data.truncated ? 'Latest 5,000 shown' : 'In the period'}</small>
            </div>
            <div>
              <small>Answered</small>
              <strong>{data.summary.answered}</strong>
              <small>{answeredLabel(data.summary)}</small>
            </div>
            <div>
              <small>Average score</small>
              <strong>{averageLabel(data.summary.averageScore)}</strong>
              <small>Of the answers</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No surveys" text="No job follow-up asked the survey question in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Client name</th>
                    <th scope="col">Sent</th>
                    <th scope="col">Job</th>
                    <th scope="col">Score</th>
                    <th scope="col">Feedback</th>
                    <th scope="col">Answered</th>
                    <th scope="col">Sent by</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/clients/${row.clientId}`}>
                          {row.clientName}
                        </Link>
                      </td>
                      <td>{dateLabel(row.sentDate, { year: 'numeric' })}</td>
                      <td className="report-wrap">
                        <Link className="subtitle-link" href={`/jobs/${row.jobId}`}>
                          #{row.jobNumber} {row.jobTitle}
                        </Link>
                      </td>
                      <td>{row.score === null ? '—' : `${row.score}/10`}</td>
                      <td className="report-wrap">{row.comment ?? '—'}</td>
                      <td>{row.respondedDate ? dateLabel(row.respondedDate, { year: 'numeric' }) : 'Not yet'}</td>
                      <td className="report-wrap">{row.sentBy}</td>
                      <td>
                        {row.status}
                        {row.hasCopy && row.outboxId && (
                          <button type="button" className="text-button cell-action" onClick={() => setViewing(row)}>
                            View email
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {viewing?.outboxId && (
            <SentEmailDialog clientId={viewing.clientId} eventId={viewing.outboxId} onClose={() => setViewing(null)} />
          )}
          {data.rows.length > shown && (
            <div className="report-more">
              <Button type="button" variant="secondary" onClick={() => setShown((count) => count + REPORT_PAGE)}>
                Show more ({data.rows.length - shown} more)
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
