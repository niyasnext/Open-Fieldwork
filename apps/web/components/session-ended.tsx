'use client';
import { useEffect, useRef, useState } from 'react';
import { onSessionEnded, save, type User } from '@/lib/api';
import { isMfaChallenge } from '@/lib/mfa';
import { useSync } from './sync-queue';
import { MfaLoginStep } from './two-step';
import { Field, Form, Modal, value } from './ui';

/**
 * Asks somebody whose session has ended to sign in again, over the page they are on, so that what they typed there is
 * still there afterwards.
 */
export function SessionEnded({ user, onSignedIn }: { user: User; onSignedIn: () => void }) {
  const [open, setOpen] = useState(false),
    [challenge, setChallenge] = useState<string | null>(null);
  const closed = useRef(false);
  const { syncNow } = useSync();
  useEffect(
    () =>
      onSessionEnded((saving) => {
        // The page also asks for news by itself. Once closed, the dialog comes back only when something is to be saved.
        if (saving || !closed.current) setOpen(true);
      }),
    [],
  );
  if (!open) return null;
  const done = (signedIn: boolean) => {
    closed.current = !signedIn;
    setOpen(false);
    setChallenge(null);
    if (!signedIn) return;
    onSignedIn();
    // Changes that waited for the session go out now.
    syncNow();
  };
  return (
    <Modal
      title="Your session has ended"
      subtitle="Sign in again to go on. What you typed is still here."
      onClose={() => done(false)}
      changed={false}
    >
      {challenge ? (
        <MfaLoginStep challenge={challenge} onSignedIn={async () => done(true)} onRestart={() => setChallenge(null)} />
      ) : (
        <Form
          submitLabel="Sign in"
          onSubmit={async (data) => {
            const result = await save('auth/login', { email: user.email, password: value(data, 'password') });
            if (isMfaChallenge(result)) setChallenge(result.challenge);
            else done(true);
          }}
        >
          <Field label="Email address">
            <input type="email" name="email" autoComplete="username" value={user.email} readOnly />
          </Field>
          <Field label="Password" required>
            <input type="password" name="password" autoComplete="current-password" required minLength={8} />
          </Field>
        </Form>
      )}
    </Modal>
  );
}
