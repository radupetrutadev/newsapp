"use client";

import { useSyncExternalStore } from "react";
import { HISTORY_SIZE } from "@/lib/ranking";
import { createPersistentStore } from "./persistent-store";

/*
 * Demo mode: the stories opened in this browser, newest first, which "For you"
 * ranks by. Signed-in readers' history is kept on their account
 * (public.reading_history).
 */

const local = createPersistentStore<{ read: string[] }>("pulse:history:v1", { read: [] });

export function rememberRead(articleId: string) {
  local.setState(({ read }) => ({ read: [articleId, ...read.filter((id) => id !== articleId)].slice(0, HISTORY_SIZE) }));
}

export function readHistory(): string[] {
  return local.getSnapshot().read;
}

export function clearLocalHistory() {
  local.setState(() => ({ read: [] }));
  invalidateRecommendations();
}

// Next keeps earlier routes mounted. Discard old recommendations after a
// privacy change, while preserving scroll position on normal article visits.
let revision = 0;
const listeners = new Set<() => void>();

export function invalidateRecommendations() {
  revision++;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useRecommendationRevision() {
  return useSyncExternalStore(subscribe, () => revision, () => 0);
}
