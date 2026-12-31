'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey, date, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  communicationHref,
  communicationTitle,
  type Communication,
  type CommunicationReference,
} from '@/lib/client-communications';
import {
  communicationPresets,
  communicationRange,
  communicationsPath,
  customProblem,
  visibleColumns,
  type CommunicationPreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE, useChosenColumns } from './shared';

type CommunicationReportRow = {
  id: string;
  clientId: string;
  clientName: string;
  via: string;
  outboxType: string;
  type: string;
  status: string;
  requestedAt: string;
  sentAt: string | null;
  sentDate: string | null;
  to: string[];
  subject: string | null;
  reference: CommunicationReference;
};

type CommunicationsReport = {
  truncated: boolean;
  columns: { key: string; label: string }[];
  summary: { messages: number; sent: number; notSent: number; failed: number };
  rows: CommunicationReportRow[];
};

const communicationDefaultColumns = ['sentDate', 'to', 'subject', 'status', 'type'];

/**
 * Every email Open Fieldwork queued for a client in the period, with its recipients, subject, status and type. Open
 * Fieldwork sends email only and does not track opens.
 */
export function ClientCommunicationsCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<CommunicationPreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [chosen, choose] = useChosenColumns('open-fieldwork.clientCommunications.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const problem = preset === 'custom' ? customProblem('custom', custom) : null;
  const range = communicationRange(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const path = communicationsPath('reports/client-communications', range);
  const resource = useResource<CommunicationsReport>(problem ? null : path, refresh);
  useEffect(() => setShown(PAGE), [path]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, communicationDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `client-communications-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const cell = (row: CommunicationReportRow, key: string) => {
    if (key === 'sentDate') return row.sentDate ? dateLabel(row.sentDate, { year: 'numeric' }) : '—';
    if (key === 'requestedAt') return `${date(row.requestedAt)}, ${time(row.requestedAt)}`;
    if (key === 'to') return row.to.join(', ') || '—';
    if (key === 'subject') {
      const item = { type: row.outboxType, reference: row.reference } as unknown as Communication;
      const href = communicationHref(item);
      const text = row.subject ?? communicationTitle(item);
      return href ? (
        <Link className="subtitle-link" href={href}>
          {text}
        </Link>
      ) : (
        text
      );
    }
    return String((row as unknown as Record<string, unknown>)[key] ?? '—');
  };
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client communications</h2>
          <p>
            Every email queued for a client in the period, with its recipients, subject and status. Opens are not
            tracked.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={communicationsPath('reports/client-communications/csv', range, columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
          <ChecklistFileDownload
            path={communicationsPath('reports/client-communications/csv', range)}
            fileName={fileName}
            label="Export all columns"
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
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Client name always shows</small>
          </legend>
          {data.columns.map((column) => (
            <label key={column.key} className="inline-checkbox">
              <input
                type="checkbox"
                checked={columns.includes(column.key)}
                onChange={(event) =>
                  choose(event.target.checked ? [...columns, column.key] : columns.filter((key) => key !== column.key))
                }
              />
              {column.label}
            </label>
          ))}
        </fieldset>
      )}
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className="report-summary" role="group" aria-label="Communication totals">
            <div>
              <small>Emails</small>
              <strong>{data.summary.messages}</strong>
              <small>{data.truncated ? 'Latest 5,000 shown' : 'In the period'}</small>
            </div>
            <div>
              <small>Sent</small>
              <strong>{data.summary.sent}</strong>
              <small>Handed to the mail server</small>
            </div>
            <div>
              <small>Not sent</small>
              <strong>{data.summary.notSent}</strong>
              <small>Waiting, or email not set up</small>
            </div>
            <div>
              <small>Failed</small>
              <strong>{data.summary.failed}</strong>
              <small>Gave up after retrying</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No emails" text="No client emails were queued in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Client name</th>
                    {columns.map((key) => (
                      <th scope="col" key={key}>
                        {label(key)}
                      </th>
                    ))}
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
                      {columns.map((key) => (
                        <td key={key} className={key === 'to' || key === 'subject' ? 'report-wrap' : undefined}>
                          {cell(row, key)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.rows.length > shown && (
            <div className="report-more">
              <Button type="button" variant="secondary" onClick={() => setShown((count) => count + PAGE)}>
                Show more ({data.rows.length - shown} more)
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
