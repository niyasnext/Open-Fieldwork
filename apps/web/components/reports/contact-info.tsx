'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { useResource } from '@/lib/hooks';
import { date, time } from '@/lib/api';
import { dateLabel } from '@/lib/time-presentation';
import { visibleColumns } from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE, useChosenColumns } from './shared';

type ContactRow = {
  id: string;
  name: string;
  lead: string;
  phone: string | null;
  email: string | null;
  billingAddress: string | null;
  createdDate: string;
  leadSource: string | null;
};

type PropertyRow = {
  id: string;
  clientId: string;
  clientName: string;
  propertyName: string;
  street: string;
  city: string | null;
  postalCode: string | null;
  taxName: string | null;
  taxRate: string | null;
};

type ContactInfoReport<Row> = {
  asOf?: string;
  columns: { key: string; label: string }[];
  summary: Record<string, number>;
  rows: Row[];
};

/**
 * Every active client with its contact details and lead state, or every property with its address and tax, with the
 * columns the viewer chooses.
 */
export function ContactInfoCard({ refresh }: { refresh: number }) {
  const [view, setView] = useState<'contacts' | 'properties'>('contacts');
  const contacts = useResource<ContactInfoReport<ContactRow>>(
    view === 'contacts' ? 'reports/client-contacts' : null,
    refresh,
  );
  const properties = useResource<ContactInfoReport<PropertyRow>>(
    view === 'properties' ? 'reports/properties' : null,
    refresh,
  );
  const [chosenContacts, chooseContacts] = useChosenColumns('open-fieldwork.clientContacts.columns');
  const [chosenProperties, chooseProperties] = useChosenColumns('open-fieldwork.propertyList.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [view]);
  const resource = view === 'contacts' ? contacts : properties;
  const data = resource.data as ContactInfoReport<Record<string, unknown> & { id: string }> | undefined;
  const chosen = view === 'contacts' ? chosenContacts : chosenProperties,
    choose = view === 'contacts' ? chooseContacts : chooseProperties;
  // The billing address stays hidden until it is chosen.
  const defaults = data ? data.columns.map((column) => column.key).filter((key) => key !== 'billingAddress') : [];
  const columns = data ? visibleColumns(chosen, data.columns, defaults) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const path = view === 'contacts' ? 'reports/client-contacts' : 'reports/properties';
  const fileName = view === 'contacts' ? 'client-contact-info.csv' : 'property-list.csv';
  const csv = (keys: string[] | null) => `${path}/csv${keys ? `?columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  const cell = (row: Record<string, unknown>, key: string) =>
    key === 'createdDate'
      ? dateLabel(String(row.createdDate), { year: 'numeric' })
      : key === 'taxRate' && row.taxRate !== null
        ? `${row.taxRate}%`
        : row[key] === null || row[key] === undefined
          ? '—'
          : String(row[key]);
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client contact info</h2>
          <p>
            Every active client with its contact details and whether it is still a lead, or every property with its
            address and tax.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={csv(columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!data}
          />
          <ChecklistFileDownload
            path={csv(null)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Show"
          value={view}
          onChange={(event) => setView(event.target.value as 'contacts' | 'properties')}
        >
          <option value="contacts">Contact info</option>
          <option value="properties">Properties</option>
        </Select>
        {data && (
          <span className="muted">
            {view === 'contacts'
              ? `${data.summary.clients} clients, ${data.summary.leads} ${data.summary.leads === 1 ? 'lead' : 'leads'}`
              : `${data.summary.properties} properties`}
          </span>
        )}
      </div>
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>{view === 'contacts' ? 'Contact' : 'Client name'} always shows</small>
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
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty
          title={view === 'contacts' ? 'No clients' : 'No properties'}
          text={
            view === 'contacts' ? 'Active clients will appear here.' : 'Properties of active clients will appear here.'
          }
        />
      ) : (
        <>
          <div className="table-scroll">
            <table className="invoices-report-table">
              <thead>
                <tr>
                  <th scope="col">{view === 'contacts' ? 'Contact' : 'Client name'}</th>
                  {columns.map((key) => (
                    <th scope="col" key={key} className={key === 'taxRate' ? 'numeric' : undefined}>
                      {view === 'contacts' && key === 'lead' && data.asOf
                        ? `Lead (as of ${date(data.asOf)}, ${time(data.asOf)})`
                        : label(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.slice(0, shown).map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link
                        className="subtitle-link"
                        href={`/clients/${view === 'contacts' ? row.id : String(row.clientId)}`}
                      >
                        {String(view === 'contacts' ? row.name : row.clientName)}
                      </Link>
                    </td>
                    {columns.map((key) => (
                      <td
                        key={key}
                        className={key === 'taxRate' ? 'numeric' : key === 'billingAddress' ? 'report-wrap' : undefined}
                      >
                        {cell(row, key)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
