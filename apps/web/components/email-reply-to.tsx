'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  choiceFrom,
  choiceValue,
  replyItemLabels,
  replyNoticeHints,
  replyOptions,
  replySummary,
  type ReplyChoice,
  type ReplyItemType,
  type ReplyToSettings,
} from '@/lib/email-reply-to';
import { ErrorMessage, Field, Loading, SectionTitle, Select } from './ui';

/**
 * For requests, quotes, jobs and invoices, where replies to client emails go (the person who sends each email, the
 * company email or a team member) and who gets that type's notices. Administrators change it; others see it.
 */
export function EmailReplyToSettings({ notify }: { notify: (message: string) => void }) {
  const resource = useResource<ReplyToSettings>('email-reply-to');
  const [data, setData] = useState<ReplyToSettings | null>(null);
  const [busy, setBusy] = useState<ReplyItemType | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    if (resource.data) setData(resource.data);
  }, [resource.data]);
  async function choose(itemType: ReplyItemType, value: string) {
    setBusy(itemType);
    setError('');
    try {
      setData(await save<ReplyToSettings>(`email-reply-to/${itemType}`, choiceFrom(value), 'PUT'));
      notify(`${replyItemLabels[itemType]} replies saved.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The choice could not be saved.');
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="card email-reply-to">
      <SectionTitle
        title="Email replies and notifications"
        description="Where clients' replies to each kind of email go. The person chosen also gets that kind's notices."
      />
      {resource.loading && !data ? (
        <Loading />
      ) : resource.error || !data ? (
        <ErrorMessage message={resource.error || 'The settings could not load.'} retry={resource.reload} />
      ) : (
        <div className="form-fields">
          {data.items.map((item) => (
            <Field key={item.itemType} label={replyItemLabels[item.itemType]} hint={replyNoticeHints[item.itemType]}>
              {data.canManage ? (
                <Select
                  aria-label={`${replyItemLabels[item.itemType]} replies go to`}
                  value={choiceValue(item)}
                  disabled={!!busy}
                  onChange={(event) => void choose(item.itemType, event.target.value)}
                >
                  {replyOptions(item, data.companyEmail).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                  {item.target === 'USER' && !item.choices.some((person) => person.id === item.userId) && (
                    <option value={choiceValue(item)}>
                      {item.userName ?? 'A former team member'} (no longer eligible: replies return to the sender)
                    </option>
                  )}
                </Select>
              ) : (
                <p className="muted">{replySummary(item, data.companyEmail)}</p>
              )}
            </Field>
          ))}
          {!data.companyEmail && data.canManage && (
            <p className="muted email-reply-note">
              <Link href="/settings/company">Add a company email</Link> to send replies there.
            </p>
          )}
          {error && <ErrorMessage message={error} />}
        </div>
      )}
    </section>
  );
}

/** The reply-to of one email: the type's setting unless changed for this email. */
export function ReplyToPicker({
  itemType,
  value,
  onChange,
  disabled = false,
}: {
  itemType: 'QUOTES' | 'INVOICES';
  value: ReplyChoice | null;
  onChange: (value: ReplyChoice | null) => void;
  disabled?: boolean;
}) {
  const resource = useResource<ReplyToSettings>('email-reply-to');
  const item = resource.data?.items.find((row) => row.itemType === itemType);
  if (!resource.data || !item) return null;
  return (
    <Field
      label="Replies go to"
      hint="For this email only. Administrators set the default in Settings → Email replies and delivery."
    >
      <Select
        aria-label="Replies to this email go to"
        value={value ? choiceValue(value) : 'DEFAULT'}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value === 'DEFAULT' ? null : choiceFrom(event.target.value))}
      >
        <option value="DEFAULT">
          As set for {replyItemLabels[itemType].toLowerCase()}:{' '}
          {replySummary(item, resource.data.companyEmail).replace(/^Replies go to /, '')}
        </option>
        {replyOptions(item, resource.data.companyEmail, 'Me (the person sending it)').map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}
