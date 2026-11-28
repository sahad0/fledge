import type { Metric } from "@fledge/core";

import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { formatMetricValue } from "../../lib/report.ts";

export function MetricsCard({ metrics }: { metrics: ReadonlyArray<Metric> }) {
  return (
    <Card aria-labelledby="metrics-heading">
      <CardHeader id="metrics-heading" title="Measurements" />
      <dl className="m-0 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-px bg-line">
        {metrics.map((metric) => (
          <div key={metric.key} className="bg-surface px-3.5 py-3">
            <dt className="text-[12px] text-muted">{metric.label}</dt>
            <dd className="m-0 mt-0.5 text-[19px] font-semibold tracking-[-0.01em] tabular-nums">{formatMetricValue(metric)}</dd>
            <dd className="m-0 mt-0.5 text-[12px] leading-snug text-muted">{metric.detail}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
