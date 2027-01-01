'use client';

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { save, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { ChecklistStatus } from '@/lib/checklist-types';
import { Button, ErrorMessage, Form, Loading, Modal } from '../ui';
import { ChecklistInstanceDialog } from './instance-dialog';

export function CompleteAppointmentDialog({
  kind,
  id,
  user,
  onClose,
  onCompleted,
  notify,
}: {
  kind: 'visits' | 'assessments';
  id: string;
  user: User;
  onClose: () => void;
  onCompleted: () => void;
  notify: (message: string) => void;
}) {
  const status = useResource<ChecklistStatus>(`${kind}/${id}/checklist-status`);
  const [opened, setOpened] = useState<string | null>(null);
  const [override, setOverride] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal
      title={`Complete ${kind === 'visits' ? 'visit' : 'assessment'}`}
      subtitle="Required checklist answers must be saved first."
      onClose={onClose}
    >
      {status.loading ? (
        <Loading />
      ) : status.error ? (
        <ErrorMessage message={status.error} retry={status.reload} />
      ) : (
        status.data && (
          <Form
            onCancel={onClose}
            submitLabel={status.data.complete ? 'Complete appointment' : 'Complete with missing answers'}
            onSubmit={async () => {
              if (!status.data!.complete && !override)
                throw new Error('Finish the required answers or acknowledge completion with missing answers.');
              setError('');
              try {
                await save(
                  `${kind}/${id}`,
                  { status: 'COMPLETED', ...(status.data!.complete ? {} : { completeAnyway: true }) },
                  'PATCH',
                );
                onCompleted();
              } catch (error) {
                setError(error instanceof Error ? error.message : 'Unable to complete this appointment.');
                setOverride(false);
                await status.reload();
              }
            }}
          >
            {error && <ErrorMessage message={error} />}
            {status.data.complete ? (
              <p className="checklist-notice">
                All required checklist answers are saved. Confirm that the work is complete.
              </p>
            ) : (
              <>
                <p className="checklist-notice warning">
                  <AlertTriangle size={17} />
                  Some required answers are missing. You can finish the checklist or explicitly complete this
                  appointment with an exception.
                </p>
                <div className="checklist-completion-list">
                  {status.data.checklists
                    .filter((item) => item.missingRequired.length)
                    .map((item) => (
                      <div key={item.id}>
                        <strong>{item.templateName}</strong>
                        <ul>
                          {item.missingRequired.map((field) => (
                            <li key={field.fieldId}>{field.label}</li>
                          ))}
                        </ul>
                        <Button type="button" variant="secondary" onClick={() => setOpened(item.id)}>
                          Open checklist
                        </Button>
                      </div>
                    ))}
                </div>
                <label className="inline-checkbox">
                  <input
                    type="checkbox"
                    checked={override}
                    required
                    onChange={(event) => setOverride(event.target.checked)}
                  />
                  Complete anyway and record the missing-answer exception.
                </label>
              </>
            )}
          </Form>
        )
      )}
      {opened && (
        <ChecklistInstanceDialog
          id={opened}
          user={user}
          onClose={() => {
            setOpened(null);
            setOverride(false);
            void status.reload();
          }}
          onSaved={(message) => {
            setOverride(false);
            void status.reload();
            notify(message);
          }}
        />
      )}
    </Modal>
  );
}
