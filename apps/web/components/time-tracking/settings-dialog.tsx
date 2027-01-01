'use client';

import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { TimeCategory, TimeSettings } from '@/lib/time-types';
import { Badge, Button, ErrorMessage, Field, Form, Loading, Modal, Select, value } from '../ui';
import { categoryIcons, MAX_CATEGORY_DESCRIPTION } from '@/lib/time-category-icons';
import { CategoryIcon } from './category-icon';

export function TimeSettingsDialog({
  refresh,
  isAdmin,
  onClose,
  onChanged,
}: {
  refresh: number;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const settings = useResource<TimeSettings>('time-settings', refresh);
  const categories = useResource<TimeCategory[]>('time-categories', refresh);
  const [tab, setTab] = useState<'display' | 'activities'>('display');
  const [editing, setEditing] = useState<TimeCategory | 'new' | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const customCount = categories.data?.filter((category) => !category.builtIn).length || 0;
  return (
    <Modal
      title="Time tracking settings"
      subtitle="Choose how time is displayed and which activities your team can use."
      onClose={onClose}
      wide
    >
      <div className="time-settings-tabs segmented" role="group" aria-label="Time settings sections">
        <button className={tab === 'display' ? 'selected' : ''} onClick={() => setTab('display')}>
          Display
        </button>
        <button className={tab === 'activities' ? 'selected' : ''} onClick={() => setTab('activities')}>
          Activities
        </button>
      </div>
      {tab === 'display' ? (
        settings.loading ? (
          <Loading />
        ) : settings.error ? (
          <ErrorMessage message={settings.error} retry={settings.reload} />
        ) : (
          settings.data && (
            <Form
              key={settings.data.version}
              submitLabel="Save settings"
              onSubmit={async (data) => {
                await save(
                  'time-settings',
                  {
                    version: settings.data!.version,
                    weekStartsOn: Number(value(data, 'weekStartsOn')),
                    displayFormat: value(data, 'displayFormat'),
                    ...(isAdmin ? { recordTimerLocation: data.get('recordTimerLocation') === 'on' } : {}),
                  },
                  'PATCH',
                );
                onChanged('Time display settings updated.');
              }}
            >
              <Field label="Total hours format">
                <Select name="displayFormat" defaultValue={settings.data.displayFormat}>
                  <option value="HOURS_MINUTES">Hours and minutes · 8h 15m</option>
                  <option value="DECIMAL">Decimal hours · 8.25 hrs</option>
                </Select>
              </Field>
              <Field label="Week starts on">
                <Select name="weekStartsOn" defaultValue={settings.data.weekStartsOn}>
                  {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => (
                    <option key={day} value={index}>
                      {day}
                    </option>
                  ))}
                </Select>
              </Field>
              <p className="time-help">
                Display settings do not change recorded time. Date boundaries use your company time zone:{' '}
                {settings.data.timeZone}.
              </p>
              {/* An administrator's choice; each person's browser still asks them before sharing a location. */}
              <section className="time-location-setting">
                <h3>Timer locations</h3>
                {isAdmin ? (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      name="recordTimerLocation"
                      defaultChecked={!!settings.data.recordTimerLocation}
                    />
                    Record where people start and stop their own timers
                  </label>
                ) : (
                  <p className="time-help">
                    {settings.data.recordTimerLocation ? 'On' : 'Off'}. Only an administrator can change this.
                  </p>
                )}
                <p className="time-help">
                  When on, starting, switching or stopping your own timer asks the browser for its location once and
                  saves it with the entry. The browser asks each person first; if they decline, or no location comes
                  within a few seconds, the timer works without one. Nothing is tracked in between, and timers started
                  for someone else carry no location. People see their own locations; office users who see everyone’s
                  timesheets see theirs too.
                </p>
              </section>
            </Form>
          )
        )
      ) : (
        <>
          {categories.loading ? (
            <Loading />
          ) : categories.error ? (
            <ErrorMessage message={categories.error} retry={categories.reload} />
          ) : (
            <>
              <div className="time-category-heading">
                <p>{customCount} of 6 custom activities</p>
                <Button variant="secondary" disabled={customCount >= 6 || !!editing} onClick={() => setEditing('new')}>
                  <Plus size={15} />
                  Add activity
                </Button>
              </div>
              <div className="time-categories">
                {categories.data?.map((category) => {
                  const renameable = !category.builtIn || ['OFFICE', 'SUPPLIES'].includes(category.code);
                  const toggleable = !['JOB', 'VISIT', 'ASSESSMENT', 'GENERAL'].includes(category.code);
                  return (
                    <div key={category.id}>
                      <span className="square-icon">
                        <CategoryIcon icon={category.icon} />
                      </span>
                      <div>
                        <strong>{category.name}</strong>
                        <small>
                          {category.payable ? 'Payable' : 'Unpaid'}
                          {category.builtIn ? ' · Built in' : ' · Custom'}
                        </small>
                        {category.description && (
                          <small className="time-category-description">{category.description}</small>
                        )}
                      </div>
                      <Badge status={category.active ? 'ACTIVE' : 'INACTIVE'} />
                      {renameable && (
                        <button
                          className="icon-button"
                          aria-label={`${category.builtIn ? 'Rename' : 'Edit'} ${category.name}`}
                          disabled={!!editing}
                          onClick={() => setEditing(category)}
                        >
                          <Pencil size={15} />
                        </button>
                      )}
                      {toggleable && (
                        <Button
                          variant="ghost"
                          busy={busy === category.id}
                          disabled={!!busy}
                          onClick={async () => {
                            setBusy(category.id);
                            setError('');
                            try {
                              await save(
                                `time-categories/${category.id}`,
                                { version: category.version, active: !category.active },
                                'PATCH',
                              );
                              onChanged(`${category.name} ${category.active ? 'disabled' : 'enabled'}.`);
                            } catch (error) {
                              setError(error instanceof Error ? error.message : 'Cannot update activity.');
                            } finally {
                              setBusy('');
                            }
                          }}
                        >
                          {category.active ? 'Disable' : 'Enable'}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
              {error && (
                <ErrorMessage
                  message={error}
                  retry={() => {
                    setError('');
                    void categories.reload();
                  }}
                />
              )}
              {editing && (
                <section className="time-category-editor">
                  <h3>
                    {editing === 'new'
                      ? 'New custom activity'
                      : editing.builtIn
                        ? `Rename ${editing.name}`
                        : `Edit ${editing.name}`}
                  </h3>
                  <Form
                    key={typeof editing === 'string' ? editing : editing.id}
                    onCancel={() => setEditing(null)}
                    submitLabel={
                      editing === 'new' ? 'Create activity' : editing.builtIn ? 'Save name' : 'Save activity'
                    }
                    onSubmit={async (data) => {
                      const name = value(data, 'name');
                      // Custom activities also have a description and an icon; built-in ones only a name.
                      const details =
                        editing === 'new' || !editing.builtIn
                          ? { description: value(data, 'description'), icon: value(data, 'icon') || null }
                          : {};
                      if (editing === 'new') await save('time-categories', { name, ...details });
                      else
                        await save(
                          `time-categories/${editing.id}`,
                          { version: editing.version, name, ...details },
                          'PATCH',
                        );
                      setEditing(null);
                      onChanged('Time activity saved.');
                    }}
                  >
                    <Field label="Activity name" required hint="Existing entries keep the old name.">
                      <input name="name" required maxLength={80} defaultValue={editing === 'new' ? '' : editing.name} />
                    </Field>
                    {(editing === 'new' || !editing.builtIn) && (
                      <>
                        <Field label="Description" hint="Shown to your team when they choose this activity.">
                          <textarea
                            name="description"
                            rows={2}
                            maxLength={MAX_CATEGORY_DESCRIPTION}
                            defaultValue={editing === 'new' ? '' : (editing.description ?? '')}
                          />
                        </Field>
                        <fieldset className="category-icon-picker">
                          <legend>Icon</legend>
                          <label className="category-icon-none">
                            <input
                              type="radio"
                              name="icon"
                              value=""
                              aria-label="No icon"
                              defaultChecked={editing === 'new' || !editing.icon}
                            />
                            <span>None</span>
                          </label>
                          {categoryIcons.map(([key, label]) => (
                            <label key={key} title={label}>
                              <input
                                type="radio"
                                name="icon"
                                value={key}
                                aria-label={label}
                                defaultChecked={editing !== 'new' && editing.icon === key}
                              />
                              <span className="category-icon-choice">
                                <CategoryIcon icon={key} size={18} />
                              </span>
                              <span className="sr-only">{label}</span>
                            </label>
                          ))}
                        </fieldset>
                      </>
                    )}
                  </Form>
                </section>
              )}
              <p className="time-help">
                Disabled activities remain on historical entries. Custom activities are payable. Break time is unpaid.
              </p>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
