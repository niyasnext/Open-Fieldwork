'use client';

import { useState } from 'react';
import { money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { heatPoints, shareText, type Heatmap } from '@/lib/insights-heatmap';
import { dateLabel } from '@/lib/time-presentation';
import { ErrorMessage, Loading, SectionTitle } from './ui';
import { MapCanvas, useMapsConfig } from './maps';

const periods = [
  ['LAST_MONTH', 'Last month'],
  ['MONTH_TO_DATE', 'Month to date'],
  ['LAST_30_DAYS', 'Last 30 days'],
  ['YEAR_TO_DATE', 'Year to date'],
] as const;
type HeatPeriod = (typeof periods)[number][0];

/**
 * Sent invoice value by the service address's postal area, last month by default. With maps set up, each area is a
 * circle at the middle of its properties' pins, sized by value; the table lists every area either way, with what has
 * no postal area apart. Pointing at a row picks out its circle.
 */
export function RevenueHeatmapWidget({ refresh }: { refresh: number }) {
  const [period, setPeriod] = useState<HeatPeriod>('LAST_MONTH');
  const [picked, setPicked] = useState<string | null>(null);
  const config = useMapsConfig();
  const resource = useResource<Heatmap>(`insights/revenue-heatmap?period=${period}`, refresh);
  const data = resource.data;
  const points = data ? heatPoints(data) : [];
  return (
    <section className="card insight-card">
      <SectionTitle
        title="Revenue heatmap"
        description="Sent invoice value by the postal area of the service address."
        action={
          <div className="segmented" role="group" aria-label="Heatmap period">
            {periods.map(([key, text]) => (
              <button
                key={key}
                type="button"
                className={key === period ? 'selected' : ''}
                aria-pressed={key === period}
                onClick={() => setPeriod(key)}
              >
                {text}
              </button>
            ))}
          </div>
        }
      />
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <p className="muted">
            {dateLabel(data.from, { year: 'numeric' })} – {dateLabel(data.to, { year: 'numeric' })} ·{' '}
            {money(data.totalCents)} in all
          </p>
          {!config?.configured ? (
            <p className="muted">Maps are not set up, so the areas are listed without a map.</p>
          ) : points.length ? (
            <MapCanvas
              config={config}
              label="Revenue by postal area"
              highlighted={picked}
              points={points.map((point) => ({
                id: point.id,
                latitude: point.latitude,
                longitude: point.longitude,
                weight: point.weight,
                label: `${point.area}: ${money(point.totalCents)}`,
              }))}
            />
          ) : data.areas.length ? (
            <p className="muted">No area has a property pin yet, so nothing can be drawn.</p>
          ) : null}
          {data.areas.length ? (
            <table className="heatmap-areas">
              <thead>
                <tr>
                  <th scope="col">Postal area</th>
                  <th scope="col" className="num">
                    Invoices
                  </th>
                  <th scope="col" className="num">
                    Value
                  </th>
                  <th scope="col" className="num">
                    Share
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.areas.map((row) => (
                  <tr
                    key={row.area}
                    className={picked === row.area ? 'picked' : undefined}
                    onMouseEnter={() => setPicked(row.area)}
                    onMouseLeave={() => setPicked((current) => (current === row.area ? null : current))}
                  >
                    <td>
                      {row.area}
                      {config?.configured && row.latitude === null ? <small className="muted"> · no pin</small> : null}
                    </td>
                    <td className="num">{row.invoices}</td>
                    <td className="num">{money(row.totalCents)}</td>
                    <td className="num">{shareText(row.totalCents, data.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No sent invoices with a service address in this period.</p>
          )}
          {data.unplaced.invoices > 0 && (
            <p className="field-note">
              {data.unplaced.invoices} {data.unplaced.invoices === 1 ? 'invoice' : 'invoices'} (
              {money(data.unplaced.totalCents)}) without a single service address or postal code{' '}
              {data.unplaced.invoices === 1 ? 'is' : 'are'} not on the map.
            </p>
          )}
        </>
      )}
    </section>
  );
}
