// Adapter registry + the only fetch entry point the orchestrator needs.
// Per-source fault isolation lives here: a dead endpoint logs and returns [],
// so one 500 never kills the whole digest (§12).

import { fetchGreenhouse } from './greenhouse.js';
import { fetchLever } from './lever.js';
import { fetchAshby } from './ashby.js';
import { fetchSmartRecruiters } from './smartrecruiters.js';
import { fetchNextHire } from './nexthire.js';
import { fetchAdzuna } from './adzuna.js';

const ADAPTERS = {
  greenhouse: fetchGreenhouse,
  lever: fetchLever,
  ashby: fetchAshby,
  smartrecruiters: fetchSmartRecruiters,
  nexthire: fetchNextHire,
  adzuna: fetchAdzuna,
};

export function supportedAts() {
  return Object.keys(ADAPTERS);
}

/**
 * Fetch one company. Never throws — returns { ok, jobs, error } so the
 * orchestrator can keep the run alive and surface drift (§12 endpoint drift).
 */
export async function fetchCompany(company) {
  const adapter = ADAPTERS[company.ats];
  if (!adapter) {
    return {
      ok: false,
      jobs: [],
      error: `no adapter for ats="${company.ats}" (${company.name})`,
    };
  }
  try {
    const jobs = await adapter(company);
    return { ok: true, jobs, error: null };
  } catch (err) {
    return { ok: false, jobs: [], error: `${company.name}: ${err.message}` };
  }
}
