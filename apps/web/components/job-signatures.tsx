'use client';

import { useState } from 'react';
import { CheckCircle2, PenLine } from 'lucide-react';
import { date, money, save, time, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { isJobUpdated, signatureFileProblem } from '@/lib/job-signatures';
import { SignaturePad } from './checklists/signature-pad';
import { PdfFileDownload } from './pdf-download';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle } from './ui';
import { mailOnly, mailQueued } from '@/lib/mail-delivery';

type Signature = { id: string; signerName: string; signedAt: string; recordedBy: { id: string; name: string } | null };

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Unable to read the signature.'));
    reader.readAsDataURL(file);
  });

/** The job PDF, collecting the client's signature, and the signed PDFs kept with the job. */
export function JobSignatures({
  job,
  reload,
  refresh,
  notify,
  canSign,
  canSend,
}: {
  job: Work;
  reload: () => Promise<void>;
  refresh: number;
  notify: (message: string) => void;
  canSign: boolean;
  canSend: boolean;
}) {
  const signatures = useResource<Signature[]>(`jobs/${job.id}/signatures`, refresh);
  const [collecting, setCollecting] = useState(false);
  const number = String(job.number ?? job.id).replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <section className="card job-signatures">
      <SectionTitle
        title="Client signatures"
        description="Have the client sign the job on this screen. Each signature keeps the job as it was signed."
        action={
          <div className="action-group">
            <PdfFileDownload
              path={`jobs/${encodeURIComponent(job.id)}/pdf`}
              filename={`job-${number}.pdf`}
              label="Download PDF"
            />
            {canSign && (
              <Button onClick={() => setCollecting(true)}>
                <PenLine size={15} />
                Collect signature
              </Button>
            )}
          </div>
        }
      />
      {signatures.loading ? (
        <Loading />
      ) : signatures.error ? (
        <ErrorMessage message={signatures.error} retry={signatures.reload} />
      ) : signatures.data?.length ? (
        <div className="signature-list">
          {signatures.data.map((signature) => (
            <div className="signature-row" key={signature.id}>
              <span className="square-icon">
                <CheckCircle2 size={17} />
              </span>
              <div>
                <strong>Signed by {signature.signerName}</strong>
                <small>
                  {date(signature.signedAt)} at {time(signature.signedAt)}
                  {signature.recordedBy ? ` · recorded by ${signature.recordedBy.name}` : ''}
                </small>
              </div>
              <PdfFileDownload
                path={`jobs/${encodeURIComponent(job.id)}/signatures/${encodeURIComponent(signature.id)}/pdf`}
                filename={`job-${number}-signed.pdf`}
                label="Signed PDF"
              />
            </div>
          ))}
        </div>
      ) : (
        <Empty
          title="Not signed yet"
          text="A signed job PDF appears here, and in the internal notes, once the client signs."
        />
      )}
      {collecting && (
        <CollectSignatureDialog
          job={job}
          reload={reload}
          canSend={canSend}
          onClose={() => setCollecting(false)}
          onSigned={(sent) => {
            setCollecting(false);
            notify(sent ? `Signature saved. A copy was ${mailQueued()}.` : 'Signature saved.');
          }}
        />
      )}
    </section>
  );
}

function CollectSignatureDialog({
  job,
  reload,
  canSend,
  onClose,
  onSigned,
}: {
  job: Work;
  reload: () => Promise<void>;
  canSend: boolean;
  onClose: () => void;
  onSigned: (sent: boolean) => void;
}) {
  const [signerName, setSignerName] = useState(job.client?.name ?? '');
  const [key] = useState(() => crypto.randomUUID());
  // The signature, with the version of the job that was on the screen when the client signed.
  const [drawn, setDrawn] = useState<{ image: string; updatedAt?: string } | null>(null);
  const [sendCopy, setSendCopy] = useState(false);
  const email = job.client?.email;
  return (
    <Modal
      title="Collect signature"
      subtitle={`Job #${job.number} · ${money(job.totalCents)} · ${job.lineItems?.length ?? 0} ${job.lineItems?.length === 1 ? 'item' : 'items'}`}
      onClose={onClose}
      wide
    >
      <Form
        submitLabel="Save signature"
        onCancel={onClose}
        onSubmit={async () => {
          if (!signerName.trim()) throw new Error('Enter the signer’s name.');
          if (!drawn) throw new Error('Draw the signature and choose Use drawing, or upload a PNG.');
          try {
            await save(`jobs/${job.id}/signatures`, {
              signerName: signerName.trim(),
              image: drawn.image,
              sendCopy,
              expectedUpdatedAt: drawn.updatedAt,
              idempotencyKey: key,
            });
          } catch (failure) {
            // The job changed since: this dialog shows the current version, and the client signs that one.
            if (isJobUpdated(failure)) {
              setDrawn(null);
              await reload();
            }
            throw failure;
          }
          onSigned(sendCopy);
        }}
      >
        <p className="confirm-copy">
          The client signs to accept the work and prices on this job ({money(job.totalCents)}). The signed PDF keeps the
          job as it is now; later changes do not alter it.
        </p>
        <Field label="Signer name" required>
          <input value={signerName} maxLength={120} onChange={(event) => setSignerName(event.target.value)} />
        </Field>
        {drawn ? (
          <div className="signature-preview">
            <img src={drawn.image} alt={`Signature of ${signerName || 'the signer'}`} />
            <Button type="button" variant="ghost" onClick={() => setDrawn(null)}>
              Sign again
            </Button>
          </div>
        ) : (
          <SignaturePad
            onUpload={async (file) => {
              const problem = signatureFileProblem(file);
              if (problem) throw new Error(problem);
              setDrawn({ image: await readDataUrl(file), updatedAt: job.updatedAt });
            }}
          />
        )}
        {canSend && (
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={sendCopy}
              disabled={!email}
              onChange={(event) => setSendCopy(event.target.checked)}
            />
            {email ? `Send the client a copy at ${email}${mailOnly()}` : 'The client has no email address for a copy'}
          </label>
        )}
      </Form>
    </Modal>
  );
}
