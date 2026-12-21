// The timing check that runs before anything is translated, once per played
// file: download the subtitle files listed for the video, work out which
// timing belongs to the played file, and decide which source to translate and
// how to move it onto that timing.
//
// The plan never fails a subtitle: anything that goes wrong here leaves the
// addon doing what it did before the check existed.

import { config } from '../config.js';
import { target } from '../language/target.js';
import { findSubtitles } from '../sources/catalog.js';
import { pickExisting } from '../sources/existingTranslations.js';
import { playedFileName } from '../sources/releaseName.js';
import { logEvent } from '../util/log.js';
import { downloadFiles } from './downloadFiles.js';
import { chooseReference } from './reference.js';
import { chooseSource } from './chooseSource.js';
import { holdBack } from './holdBack.js';
import { describeFit } from './retime.js';
import { IDENTITY } from './fitTiming.js';
import { withoutGone } from './goneSource.js';

const TTL_MS = 6 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 2 * 60 * 1000; // a plan built while some files were missing for the moment
const MAX_PLANS = 300;

const plans = new Map(); // key -> { at, incomplete, promise }

const isFresh = (entry) => Date.now() - entry.at < (entry.incomplete ? RETRY_AFTER_MS : TTL_MS);

/** Plans keep every checked file's timings, so expired ones are let go rather than kept until 300 pile up. */
function sweepExpired() {
  for (const [key, entry] of plans) if (!isFresh(entry)) plans.delete(key);
}

/** Which listed files to download: hash matches, then the sources, then the rest. */
function filesToCheck(available, sources) {
  const seen = new Set();
  const ordered = [...available.filter((s) => s.m === 'h'), ...sources, ...available];
  return ordered.filter((s) => !seen.has(s.url) && seen.add(s.url)).slice(0, config.syncMaxFiles);
}

// Target-language files downloaded for judging the ones the player is
// offered: those, plus a few more as possible siblings. On the 5 titles
// measured (18.12.2026), every Hebrew file offered had a sibling once the
// first five or six Hebrew files counted; with only the three offered, one
// Spirited Away file had none.
const EXISTING_CHECKED = 6;

/**
 * The target-language files, downloaded for judging them later
 * (existingVerdict.js). They take no part in finding the reference: two
 * copies of one file on two sites would count twice.
 */
function downloadExisting(available, extra, playedName) {
  if (!config.fitExisting) return Promise.resolve([]);
  // The same order the player is offered (sources/catalog.js), so the offered files are among those checked.
  const existing = pickExisting(available, extra, { max: EXISTING_CHECKED, codes: target.codes, playedName });
  return downloadFiles(existing.map((e) => ({ url: e.url, lang: target.code })));
}

async function buildPlan(video, extra) {
  const startedAt = Date.now();
  const found = await findSubtitles({ ...video, extra });
  const { available, sources } = found;
  if (!sources.length && !available.length) return null;

  const checked = filesToCheck(available, sources);
  const [files, existingFiles] = await Promise.all([downloadFiles(checked), downloadExisting(available, found.extra, playedFileName(extra))]);
  const downloaded = files.filter((f) => f.starts.length).length;
  const missingForNow = files.filter((f) => f.missing === 'for-now').length;
  // Files missing only for the moment might have changed the decision: the
  // plan moves nothing (holdBack), is kept briefly (see timingPlan) and
  // players are not told to keep the result for a day. Files that are gone
  // for good change nothing on a retry, so they do not count.
  const incomplete = missingForNow > 0;
  // An existing subtitle missing for the moment holds back only the verdicts
  // on existing subtitles (existingVerdict.js), but the plan is built again
  // soon all the same, so that file gets its turn.
  const existingMissing = existingFiles.some((f) => f.missing === 'for-now');
  const reference = chooseReference(files);
  const reasons = [...new Set(files.filter((f) => f.missing).map((f) => `${f.missing}: ${f.reason}`))];
  const base = {
    videoId: video.videoId,
    listed: checked.length,
    downloaded,
    missingForNow,
    ...(existingFiles.length && { existing: existingFiles.length, existingMissing }),
    ...(reasons.length && { missing: reasons }),
  };
  const byUrl = new Map(files.map((f) => [f.url, f]));
  const candidates = sources.map((s) => byUrl.get(s.url) || { ...s, starts: [] });
  if (!reference) {
    const { verdicts, chosen } = withoutGone(candidates);
    logEvent('timing-plan', { ...base, reference: 'none', ...(verdicts.size && { gone: verdicts.size, source: chosen?.lang ?? '-' }), ms: Date.now() - startedAt });
    return { reference: null, chosen, fit: IDENTITY, verdicts, incomplete, existingMissing };
  }

  const decided = await chooseSource(candidates, reference, target.codes, files);
  const choice = incomplete ? holdBack(decided) : decided;

  logEvent('timing-plan', {
    ...base,
    reference: reference.kind,
    votes: reference.votes,
    decision: choice.why,
    source: choice.chosen?.lang ?? '-',
    timing: describeFit(choice.fit),
    rejected: [...choice.verdicts.values()].filter((v) => !v.ok).length,
    ...(choice !== decided && { heldBack: `${decided.why} ${decided.chosen?.lang ?? '-'} ${describeFit(decided.fit)}` }),
    ms: Date.now() - startedAt,
  });
  return {
    reference: reference.kind,
    chosen: choice.chosen,
    fit: choice.fit,
    verdicts: choice.verdicts,
    incomplete,
    existingMissing,
    // What the decision was measured against, for judging the existing
    // target-language subtitles of the same video (existingVerdict.js).
    basis: { reference, files, existingFiles },
  };
}

/**
 * The plan for one played file, computed once and shared by everyone asking.
 * @param {{type:'movie'|'series', videoId:string}} video
 * @param {string|undefined} extra Stremio's filename/videoHash/videoSize segment, still URL-encoded
 * @returns {Promise<{reference:string, chosen:{url:string,lang:string}|null, fit:object, verdicts:Map}|null>}
 */
export function timingPlan(video, extra) {
  if (!config.syncCheck || !video) return Promise.resolve(null);
  const key = `${video.type}/${video.videoId}|${extra || ''}`;
  const hit = plans.get(key);
  if (hit && isFresh(hit)) return hit.promise;

  sweepExpired();
  const entry = { at: Date.now(), incomplete: true };
  entry.promise = buildPlan(video, extra)
    .then((plan) => {
      entry.incomplete = !plan || plan.incomplete || plan.existingMissing;
      return plan;
    })
    .catch((error) => {
      logEvent('timing-plan-failed', { videoId: video.videoId, error: error.message });
      return null;
    });
  plans.set(key, entry);
  if (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value);
  return entry.promise;
}

