// Decides whether Gemini may be called right now, and retries it politely.
// Kept apart from the request code so the "is it worth calling" rules are in
// one place.

import { config } from '../config.js';
import { sleep } from '../util/fetchWithTimeout.js';
import { logEvent } from '../util/log.js';
import { geminiConfigured, geminiTranslateBatch } from './gemini.js';

// Someone is watching: two short waits, then fall back. On the free tier
// (15 requests a minute) one quick retry was not enough: whole chunks fell
// back at once and the burst made Google Translate refuse them too (429,
// seen 29.11.2026 from a shared server address).
// Background work: wait out the rate limit to keep the better translation.
const RETRY_DELAYS_MS = { interactive: [2_000, 6_000], background: [5_000, 15_000, 30_000] };

// A bad key or blocked project fails every request the same way; pause
// Gemini for a while instead of adding a failed call to every chunk.
const PAUSE_MS = 10 * 60 * 1000;
let pausedUntil = 0;
let lastError = null;

export const geminiUsable = () => geminiConfigured() && Date.now() >= pausedUntil;

export const geminiGateStatus = () => ({ geminiPaused: Date.now() < pausedUntil, lastGeminiError: lastError });

function noteFailure(error, model) {
  lastError = { at: new Date().toISOString(), model, message: error.message };
  // Only the main model's refusal says something about the key or project.
  if ([400, 401, 403].includes(error.status) && model === config.gemini.model) pausedUntil = Date.now() + PAUSE_MS;
  logEvent('gemini-error', { model, status: error.status || 0, message: error.message });
}

/**
 * The model for an attempt. Retries go to GEMINI_FALLBACK_MODEL when one is
 * set: every free-tier model has its own quota, and when the main model is
 * overloaded (HTTP 503 "high demand", timeouts - seen 29.11.2026) another
 * one usually answers at once.
 */
const modelFor = (attempt) => (attempt > 0 && config.gemini.fallbackModel ? config.gemini.fallbackModel : config.gemini.model);

/** Same arguments and result as geminiTranslateBatch, plus the priority; throws once the retries are used up. */
export async function geminiWithRetry(texts, sourceLang, priority, context) {
  const delays = RETRY_DELAYS_MS[priority] ?? RETRY_DELAYS_MS.interactive;
  for (let attempt = 0; ; attempt++) {
    const model = modelFor(attempt);
    try {
      return await geminiTranslateBatch(texts, sourceLang, context, model);
    } catch (error) {
      noteFailure(error, model);
      if (!error.retryable || attempt >= delays.length || !geminiUsable()) throw error;
      await sleep(delays[attempt]);
    }
  }
}
