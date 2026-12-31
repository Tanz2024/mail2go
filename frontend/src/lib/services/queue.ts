import type { ID, ParcelStatus } from "@/lib/types";
import { request } from "./queue-client";

export type QueueCategory = "match" | "hold" | "processing" | "verify" | "ready" | "overdue";

export interface QueueTask {
  id: ID;
  trackingNumber: string;
  recipient: string | null;
  labelName: string;
  status: ParcelStatus;
  category: QueueCategory;
  location: string | null;
  receivedAt: string;
  readyAt: string | null;
  updatedAt: string;
  action: string;
}

export interface QueueSummary {
  counts: {
    matching: number;
    hold: number;
    processing: number;
    verify: number;
    ready: number;
    overdue: number;
    attention: number;
    active: number;
  };
  centreId: string;
}

export interface QueuePage {
  items: QueueTask[];
  nextCursor: string | null;
  category: QueueCategory;
}

export const fetchQueueSummary = () => request<QueueSummary>("/staff/queue/summary");
export const fetchQueuePage = (category: QueueCategory, limit = 20, cursor?: string) =>
  request<QueuePage>(`/staff/queue/tasks?category=${category}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
