'use client';
import { useState } from 'react';
import { Mail } from 'lucide-react';
import { companyDateKey, date, money, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { ranges, statementFilename, statementQuery, type Statement, type StatementRange } from '@/lib/statements';
import { PdfFileDownload } from './pdf-download';
import { Button, ErrorMessage, Field, Loading, Modal, Select } from './ui';
import { mailQueued } from '@/lib/mail-delivery';

// Client statement: preview the account for a period, download it as a PDF, or email it to the
// client (where it goes follows the mail mode). Statements are for reference; clients pay individual invoices.
export function StatementDialog({
  clientId,
  clientName,
  canEmail,
  onClose,
  notify,
}: {
  clientId: string;
  clientName: string;
  canEmail: boolean;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const [range, setRange] = useState<StatementRange>('LIFETIME');
  const [from, setFrom] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const query = statementQuery(range, from);
  const statement = useResource<Statement>(query ? `clients/${clientId}/statement?${query}` : null);
  const data = statement.data;
  async function email() {
    if (!query) return;
    setSending(true);
    setError('');
    try {
      await save(`clients/${clientId}/statement/email`, range === 'FROM' ? { range, from } : { range });
      notify(`Statement ${mailQueued()} with the PDF attached.`);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to email this statement.');
    } finally {
      setSending(false);
    }
  }
  return (
    <Modal
      title="Account statement"
      subtitle={`${clientName} · invoices, payments and deposits with a running balance. For reference only; clients pay individual invoices.`}
      onClose={onClose}
      wide
    >
      <div className="form-row">
        <Field label="Period">
          <Select value={range} onChange={(event) => setRange(event.target.value as StatementRange)}>
            {ranges.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {range === 'FROM' && (
          <Field label="Starting">
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </Field>
        )}
      </div>
      {!query ? (
        <p className="reminder-help">Choose the first day of the statement.</p>
      ) : statement.loading && !data ? (
        <Loading />
      ) : statement.error ? (
        <ErrorMessage message={statement.error} retry={statement.reload} />
      ) : (
        data && (
          <>
            <div className="deposit-summary statement-summary">
              <div>
                <small>Opening balance</small>
                <strong>{money(data.openingCents)}</strong>
              </div>
              <div>
                <small>Charges</small>
                <strong>{money(data.totals.chargeCents)}</strong>
              </div>
              <div>
                <small>Payments and credits</small>
                <strong>{money(data.totals.creditCents)}</strong>
              </div>
              <div>
                <small>{data.closingLabel}</small>
                <strong className={data.closingCents > 0 ? 'statement-due' : undefined}>
                  {money(Math.abs(data.closingCents))}
                </strong>
              </div>
            </div>
            <div className="table-scroll">
              <table className="statement-table">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Description</th>
                    <th scope="col" className="numeric">
                      Charges
                    </th>
                    <th scope="col" className="numeric">
                      Payments
                    </th>
                    <th scope="col" className="numeric">
                      Balance
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {/* Work Settings: the opening row sits before the oldest line, at the top or, newest first, the bottom. */}
                  {data.range !== 'LIFETIME' && data.order !== 'NEWEST_FIRST' && (
                    <tr className="statement-opening">
                      <td />
                      <td>{data.range === 'FROM' ? 'Balance brought forward' : 'Opening balance'}</td>
                      <td />
                      <td />
                      <td className="numeric">{money(data.openingCents)}</td>
                    </tr>
                  )}
                  {data.lines.length ? (
                    data.lines.map((line, index) => (
                      <tr key={index}>
                        <td>{date(line.date)}</td>
                        <td>{line.description}</td>
                        <td className="numeric">{line.chargeCents ? money(line.chargeCents) : ''}</td>
                        <td className="numeric">{line.creditCents ? money(line.creditCents) : ''}</td>
                        <td className="numeric strong">{money(line.balanceCents)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} className="muted">
                        No activity in this period.
                      </td>
                    </tr>
                  )}
                  {data.range !== 'LIFETIME' && data.order === 'NEWEST_FIRST' && (
                    <tr className="statement-opening">
                      <td />
                      <td>{data.range === 'FROM' ? 'Balance brought forward' : 'Opening balance'}</td>
                      <td />
                      <td />
                      <td className="numeric">{money(data.openingCents)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {data.disclaimer && <p className="statement-disclaimer preserve-lines">{data.disclaimer}</p>}
            {error && <ErrorMessage message={error} />}
            <div className="form-footer">
              <PdfFileDownload
                path={`clients/${encodeURIComponent(clientId)}/statement/pdf?${query}`}
                filename={statementFilename(clientName, companyDateKey(new Date()))}
                label="Download PDF"
              />
              {canEmail && (
                <Button busy={sending} onClick={() => void email()}>
                  <Mail size={15} />
                  Email to client
                </Button>
              )}
            </div>
          </>
        )
      )}
    </Modal>
  );
}
