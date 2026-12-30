'use client';

import { useState } from 'react';
import { Columns3, Mail } from 'lucide-react';
import { companyDateKey, date, getTimeZone, localInputToIso, save, time, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { shiftDate } from '@/lib/time-presentation';
import type { ChecklistInstance, ChecklistTemplate, ChecklistValue } from '@/lib/checklist-types';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Select, value } from '../ui';
import { ChecklistFileDownload } from './file-download';
import { ChecklistInstanceDialog } from './instance-dialog';
import { mailQueuedTo } from '@/lib/mail-delivery';
import { questionsParam, reportCsvPath, shownQuestions, toggleQuestion } from '@/lib/checklist-report';

type Report = {
  template: { id: string; name: string };
  from: string;
  to: string;
  /** One column per question under its current label; a removed one keeps its last label. */
  columns: { fieldId: string; label: string; type: string; revisionVersion: number; removed?: boolean }[];
  rows: {
    instanceId: string;
    submissionId: string;
    templateRevisionId: string;
    revisionVersion: number;
    targetType: string;
    visitId: string | null;
    assessmentId: string | null;
    jobId: string | null;
    scheduledAt: string;
    clientName: string;
    clientEmail: string | null;
    clientPhone: string | null;
    serviceAddress: string | null;
    lastEmail: { at: string; local: boolean } | null;
    sourceTitle: string;
    savedAt: string;
    savedBy: { id: string; name: string };
    progress: ChecklistInstance['progress'];
    answers: Record<string, ChecklistValue>;
  }[];
};
/** The form's last email the relay accepted or Mailpit captured, said as what happened to it. */
const lastEmailText = (email: { at: string; local: boolean }) =>
  `${email.local ? 'Captured locally' : 'Emailed'} ${date(email.at)}`;
function reportValue(value: ChecklistValue | undefined) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object')
    return 'assetIds' in value ? `${value.assetIds.length} images` : `Signed: ${value.signerName}`;
  return String(value);
}

/** The same report emailed as a CSV to the person asking. */
function EmailReportButton({ query, columns, rows }: { query: string; columns?: string; rows: number }) {
  const [busy, setBusy] = useState(false),
    [result, setResult] = useState(''),
    [error, setError] = useState('');
  return (
    <>
      <Button
        variant="secondary"
        busy={busy}
        disabled={!rows}
        onClick={async () => {
          setBusy(true);
          setError('');
          setResult('');
          try {
            const params = new URLSearchParams(query);
            const sent = await save<{ to: string; rows: number }>('checklist-reports/email', {
              templateId: params.get('templateId'),
              from: params.get('from'),
              to: params.get('to'),
              ...(columns === undefined ? {} : { columns }),
            });
            setResult(
              `Report with ${sent.rows} ${sent.rows === 1 ? 'response' : 'responses'} ${mailQueuedTo(sent.to)}.`,
            );
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'The report could not be emailed.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Mail size={15} />
        Email CSV to me
      </Button>
      {result && (
        <small className="cell-note" role="status">
          {result}
        </small>
      )}
      {error && (
        <small className="field-error" role="alert">
          {error}
        </small>
      )}
    </>
  );
}

export function ChecklistReports({ templates, user }: { templates: ChecklistTemplate[]; user: User }) {
  const [query, setQuery] = useState<string | null>(null),
    [instanceId, setInstanceId] = useState<string | null>(null);
  const report = useResource<Report>(query ? `checklist-reports?${query}` : null);
  // The questions shown and exported; a new report starts with all of them.
  const [choice, setChoice] = useState<{ query: string; ids: string[] | null }>({ query: '', ids: null }),
    [picking, setPicking] = useState(false);
  const chosen = choice.query === query ? choice.ids : null,
    all = report.data?.columns ?? [],
    columns = shownQuestions(all, chosen);
  const today = companyDateKey(new Date());
  return (
    <>
      <section className="card checklist-report-filter">
        <h2>Saved checklist responses</h2>
        <p>
          Choose appointment dates in {getTimeZone()}. The report shows each appointment’s latest saved response, one
          column per question under its current label (answers saved under an earlier label stay in it; removed
          questions are marked), with the client’s contacts, the service address and when the form was last emailed.
        </p>
        <Form
          submitLabel="Load report"
          onSubmit={async (data) => {
            const from = value(data, 'from'),
              through = value(data, 'through');
            if (through < from) throw new Error('The end date must be on or after the start date.');
            const next = new URLSearchParams({
              templateId: value(data, 'templateId'),
              from: localInputToIso(`${from}T00:00:00`),
              to: localInputToIso(`${shiftDate(through, 1)}T00:00:00`),
            }).toString();
            if (next === query) await report.reload();
            else setQuery(next);
          }}
        >
          <div className="checklist-report-filter-fields">
            <Field label="Checklist template" required>
              <Select name="templateId" required>
                <option value="">Choose a template</option>
                {templates.map((template) => (
                  <option value={template.id} key={template.id}>
                    {template.name}
                    {template.active ? '' : ' · Inactive'}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="From date" required>
              <input name="from" type="date" required defaultValue={shiftDate(today, -30)} />
            </Field>
            <Field label="Through date" required>
              <input name="through" type="date" required defaultValue={today} />
            </Field>
          </div>
          <p className="checklist-help">Maximum 366 days. The through date is included.</p>
        </Form>
      </section>
      {query && (
        <section className="card table-card checklist-report-table">
          <div className="table-toolbar">
            <h2>{report.data?.template.name || 'Checklist report'}</h2>
            {report.data && (
              <div className="action-group">
                <Button
                  type="button"
                  variant="ghost"
                  aria-expanded={picking}
                  onClick={() => setPicking((value) => !value)}
                >
                  <Columns3 size={15} />
                  Columns
                </Button>
                <ChecklistFileDownload
                  path={reportCsvPath(query, all, chosen)}
                  fileName="open-fieldwork-checklist-responses.csv"
                  label="Export CSV"
                  type="text/csv"
                />
                {chosen && (
                  <ChecklistFileDownload
                    path={reportCsvPath(query, all, null)}
                    fileName="open-fieldwork-checklist-responses.csv"
                    label="Export all columns"
                    type="text/csv"
                  />
                )}
                <EmailReportButton
                  key={query}
                  query={query}
                  columns={questionsParam(all, chosen)}
                  rows={report.data.rows.length}
                />
              </div>
            )}
          </div>
          {picking && report.data && (
            <fieldset className="report-columns">
              <legend>
                Questions <small>Ticked questions are shown, exported and emailed</small>
              </legend>
              {all.map((column) => (
                <label key={column.fieldId} className="inline-checkbox">
                  <input
                    type="checkbox"
                    checked={columns.includes(column)}
                    onChange={(event) =>
                      setChoice({ query, ids: toggleQuestion(all, chosen, column.fieldId, event.target.checked) })
                    }
                  />
                  {column.label}
                  {column.removed ? ' (removed)' : ''}
                </label>
              ))}
            </fieldset>
          )}
          {report.loading ? (
            <Loading />
          ) : report.error ? (
            <ErrorMessage message={report.error} retry={report.reload} />
          ) : !report.data?.rows.length ? (
            <Empty title="No saved responses in this period" text="Try another date range or checklist template." />
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Appointment / client</th>
                    <th scope="col">Saved</th>
                    <th scope="col">Required answers</th>
                    {columns.map((column) => (
                      <th scope="col" key={column.fieldId}>
                        {column.label}
                        {column.removed && <small className="cell-note">Removed from the template</small>}
                      </th>
                    ))}
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {report.data.rows.map((row) => (
                    <tr key={row.submissionId}>
                      <td>
                        <div className="record-link">
                          <strong>{row.sourceTitle}</strong>
                          <small>
                            {row.clientName} · {date(row.scheduledAt)}
                          </small>
                          {row.serviceAddress && <small>{row.serviceAddress}</small>}
                          {(row.clientEmail || row.clientPhone) && (
                            <small>{[row.clientEmail, row.clientPhone].filter(Boolean).join(' · ')}</small>
                          )}
                        </div>
                      </td>
                      <td>
                        {date(row.savedAt)}
                        <small className="cell-note">
                          {time(row.savedAt)} · {row.savedBy?.name}
                        </small>
                        {row.lastEmail && <small className="cell-note">{lastEmailText(row.lastEmail)}</small>}
                      </td>
                      <td>
                        {row.progress.answeredRequiredCount}/{row.progress.requiredCount}
                      </td>
                      {columns.map((column) => (
                        <td key={column.fieldId} className="checklist-report-answer">
                          {reportValue(row.answers[column.fieldId])}
                        </td>
                      ))}
                      <td>
                        <Button variant="ghost" onClick={() => setInstanceId(row.instanceId)}>
                          Open latest
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {instanceId && (
        <ChecklistInstanceDialog
          id={instanceId}
          user={user}
          onClose={() => setInstanceId(null)}
          onSaved={() => void report.reload()}
        />
      )}
    </>
  );
}
