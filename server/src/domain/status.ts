import type { PauseReason, ResumeTrigger, Status } from "./types.js";

/** What a person can do to an item, and the status each action leads to. */
export type StatusAction =
  | { action: "start" }
  | { action: "done"; rating?: "loved" | "fine" | "not_for_me"; note?: string; /** The day it was done for, when that isn't today: closing 30 Dec on the morning of the 31st. */ day?: string }
  | { action: "pause"; reason: PauseReason; note?: string; resume?: ResumeTrigger }
  | { action: "resume" }
  | { action: "drop"; note?: string }
  | { action: "reopen"; day?: string };

const ALLOWED: Record<StatusAction["action"], Status[]> = {
  start: ["active", "paused"],
  done: ["active", "doing", "paused"],
  pause: ["active", "doing"],
  resume: ["paused"],
  drop: ["active", "doing", "paused"],
  reopen: ["done", "dropped"],
};

export class StatusError extends Error {}

export function nextStatus(current: Status, change: StatusAction, hadProgress: boolean): Status {
  if (!ALLOWED[change.action].includes(current)) {
    throw new StatusError(`Can't ${change.action} an item that is ${current}.`);
  }
  switch (change.action) {
    case "start": return "doing";
    case "done": return "done";
    case "pause": return "paused";
    case "resume": return hadProgress ? "doing" : "active";
    case "drop": return "dropped";
    case "reopen": return "active";
  }
}

/** A paused item never counts as overdue or missed. */
export function isOverdue(item: { status: Status; due_date: string | null; someday: boolean }, today: string): boolean {
  if (item.status !== "active" && item.status !== "doing") return false;
  if (item.someday || !item.due_date) return false;
  return item.due_date < today;
}
