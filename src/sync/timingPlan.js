// The timing check that runs before anything is translated, once per played
// file: download the subtitle files listed for the video, work out which
// timing belongs to the played file, and decide which source to translate and
// how to move it onto that timing.
//
// The plan never fails a subtitle: anything that goes wrong here leaves the
// addon doing what it did before the check existed.

import { config } from '../config.js';
import { target } from '../language/target.js';
import { listOpenSubtitles } from '../sources/opensubtitlesV3.js';
import { pickSources } from '../sources/pickSources.js';
import { logEvent } from '../util/log.js';
import { downloadFiles } from './downloadFiles.js';
import { chooseReference } from './reference.js';
import { chooseSource } from './chooseSource.js';
import { holdBack } from './holdBack.js';
import { describeFit } from './retime.js';

const TTL_MS = 6 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 2 * 60 * 1000; // a plan built while some files were missing for the moment
const MAX_PLANS = 300;

const plans = new Map(); // key -> { at, incomplete, promise }

/** Which listed files to download: hash matches, then the sources, then the rest. */
function filesToCheck(available, sources) {
  const seen = new Set();
  const ordered = [...available.filter((s) => s.m === 'h'), ...sources, ...available];
  return ordered.filter((s) => !seen.has(s.url) && seen.add(s.url)).slice(0, config.syncMaxFiles);
}

async function buildPlan(video, extra) {
  const startedAt = Date.now();
  const available = await listOpenSubtitles({ ...video, extra });
  const sources = pickSources(available, config.maxVariants, target.codes);
  if (!sources.length && !available.length) return null;

  const checked = filesToCheck(available, sources);
  const files = await downloadFiles(checked);
  const downloaded = files.filter((f) => f.starts.length).length;
  const missingForNow = files.filter((f) => f.missing === 'for-now').length;
  // Files missing only for the moment might have changed the decision: the
  // plan moves nothing (holdBack), is kept briefly (see timingPlan) and
  // players are not told to keep the result for a day. Files that are gone
  // for good change nothing on a retry, so they do not count.
  const incomplete = missingForNow > 0;
  const reference = chooseReference(files);
  const reasons = [...new Set(files.filter((f) => f.missing).map((f) => `${f.missing}: ${f.reason}`))];
  const base = { videoId: video.videoId, listed: checked.length, downloaded, missingForNow, ...(reasons.length && { missing: reasons }) };
  if (!reference) {
    logEvent('timing-plan', { ...base, reference: 'none', ms: Date.now() - startedAt });
    return { reference: null, chosen: null, verdicts: new Map(), incomplete };
  }

  const byUrl = new Map(files.map((f) => [f.url, f]));
  const candidates = sources.map((s) => byUrl.get(s.url) || { ...s, starts: [] });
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
  return { reference: reference.kind, chosen: choice.chosen, fit: choice.fit, verdicts: choice.verdicts, incomplete };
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
  if (hit && Date.now() - hit.at < (hit.incomplete ? RETRY_AFTER_MS : TTL_MS)) return hit.promise;

  const entry = { at: Date.now(), incomplete: true };
  entry.promise = buildPlan(video, extra)
    .then((plan) => {
      entry.incomplete = !plan || plan.incomplete;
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

