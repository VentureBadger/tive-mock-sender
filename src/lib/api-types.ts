export type IngestStatus = "accepted" | "partial" | "duplicate" | "conflict" | "rejected";
export type Outcome = "inserted" | "duplicate" | "conflict" | "dropped" | "updated" | "unchanged";

export function countBy(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  return counts;
}

export interface Issue {
  code: string;
  severity: "error" | "warning";
  scope: "payload" | "sensor" | "location";
  field?: string;
  message: string;
  value?: unknown;
  reading_index?: number;
}

export interface RecordResult {
  stored: boolean;
  outcome: Outcome;
  data: Record<string, unknown> | null;
}

export interface IngestResponse {
  request_id: string;
  event_id: string;
  provider: string;
  status: IngestStatus;
  duplicate_of?: string;
  readings: { index: number; timestamp: number; sensor: RecordResult; location: RecordResult }[];
  issues: Issue[];
}

export interface BatchResponse {
  request_id: string;
  count: number;
  summary: Partial<Record<IngestStatus | "error", number>>;
  results: (IngestResponse | { request_id: string; status: "error"; error: string; retry: true })[];
}

export interface ErrorResponse {
  request_id?: string;
  error: string;
  message: string;
  event_id?: string;
}

export interface EventRow {
  id: string;
  received_at: string;
  cursor: string;
  provider: string;
  status: IngestStatus;
  device_imei: string | null;
  device_name: string | null;
  reading_at: string | null;
  issues: Issue[];
  processing_ms: number | null;
}

export interface EventsPage {
  events: EventRow[];
  next_cursor: string | null;
}

export type WebhookResponse = IngestResponse | BatchResponse | ErrorResponse;
