'use client';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { termDays, termLength, type PaymentTerms, type Term } from '@/lib/payment-terms';
import { Button, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select } from './ui';

/** Residential and commercial default payment terms and the company's own terms. */
export function PaymentTermsSettings({ notify }: { notify: (message: string) => void }) {
  const resource = useResource<PaymentTerms>('payment-terms');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Term | null>(null);
  const [error, setError] = useState('');
  const data = resource.data;
  async function setDefault(kind: 'residentialTermKey' | 'commercialTermKey', key: string) {
    if (!data) return;
    setError('');
    try {
      await save(
        'payment-terms/defaults',
        { residentialTermKey: data.residentialTermKey, commercialTermKey: data.commercialTermKey, [kind]: key },
        'PUT',
      );
      notify('Default payment terms saved.');
      resource.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The default could not be saved.');
    }
  }
  return (
    <section className="card payment-terms-card">
      <SectionTitle
        title="Payment terms"
        description="Set your typical payment terms for residential and commercial clients. A client can have its own. When an invoice is sent without a due date, its due date follows the client's term."
        action={
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus size={15} />
            Add term
          </Button>
        }
      />
      {error && <ErrorMessage message={error} />}
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className="form-row">
            <Field label="Default residential term">
              <Select
                value={data.residentialTermKey}
                onChange={(event) => void setDefault('residentialTermKey', event.target.value)}
              >
                {data.terms.map((term) => (
                  <option key={term.key} value={term.key}>
                    {term.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Default commercial term"
              hint="Commercial clients use their company name as the primary name."
            >
              <Select
                value={data.commercialTermKey}
                onChange={(event) => void setDefault('commercialTermKey', event.target.value)}
              >
                {data.terms.map((term) => (
                  <option key={term.key} value={term.key}>
                    {term.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <table className="terms-table">
            <thead>
              <tr>
                <th scope="col">Term name</th>
                <th scope="col">Number of days</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.terms.map((term) => (
                <tr key={term.key}>
                  <td>
                    {term.name}
                    {term.key === data.residentialTermKey || term.key === data.commercialTermKey ? (
                      <small className="muted"> · default</small>
                    ) : null}
                  </td>
                  <td>{termLength(term)}</td>
                  <td>
                    {!term.builtIn && (
                      <button
                        type="button"
                        className="method-remove"
                        aria-label={`Remove ${term.name}`}
                        onClick={() => setRemoving(term)}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {adding && (
        <Modal
          title="Add payment term"
          subtitle="A name and the number of days after an invoice is sent."
          onClose={() => setAdding(false)}
        >
          <Form
            submitLabel="Add term"
            onCancel={() => setAdding(false)}
            onSubmit={async (form) => {
              const days = termDays(String(form.get('days') || ''));
              if (days === null) throw new Error('Enter a whole number of days from 0 to 365.');
              await save('payment-terms', { name: String(form.get('name') || '').trim(), days });
              setAdding(false);
              notify('Payment term added.');
              resource.reload();
            }}
          >
            <Field label="Term name" required>
              <input name="name" required maxLength={60} placeholder="e.g. Net 10" />
            </Field>
            <Field label="Number of days" required>
              <input name="days" required inputMode="numeric" placeholder="e.g. 10" />
            </Field>
          </Form>
        </Modal>
      )}
      {removing && (
        <Modal
          title={`Remove ${removing.name}?`}
          subtitle="A term that is a default or a client's term cannot be removed."
          onClose={() => setRemoving(null)}
        >
          <Form
            submitLabel="Remove term"
            onCancel={() => setRemoving(null)}
            onSubmit={async () => {
              await save(`payment-terms/${removing.key.replace(/^custom:/, '')}`, {}, 'DELETE');
              setRemoving(null);
              notify('Payment term removed.');
              resource.reload();
            }}
          >
            <p className="confirm-copy">Invoices already sent keep their due dates and term names.</p>
          </Form>
        </Modal>
      )}
    </section>
  );
}
