import type { InspectBundleResponse } from "@fledge/core";

export interface OpenedReport {
  readonly inspection: InspectBundleResponse;
  readonly fileName: string;
}

// An opened file lives only in this tab's memory: bundles can be megabytes, and nothing of the
// interviewer's should be written anywhere. A reload asks for the file again.
const opened = new Map<string, OpenedReport>();

export function keepOpenedReport(report: OpenedReport): string {
  const key = crypto.randomUUID().slice(0, 8);
  opened.set(key, report);
  return key;
}

export function openedReport(key: string): OpenedReport | null {
  return opened.get(key) ?? null;
}

export const sharedReportPath = (key: string) => `/shared/${encodeURIComponent(key)}`;
