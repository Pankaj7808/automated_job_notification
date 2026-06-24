// NextHire careers API.
//
// Example:
//   https://swiggy.mynexthire.com/employer/careers/reqlist/get
// with a JSON body that filters to a career-page category.

import { getJSON, stripHtml } from '../util/http.js';
import { makeJob, looksRemote } from '../normalize.js';

const DEFAULT_PAYLOAD = {
  source: 'careers',
  code: '',
  filterByBuId: -1,
};

export async function fetchNextHire({ name, token, payload = {}, careerUrl }) {
  const endpoint = endpointFor(token);
  const data = await getJSON(endpoint, {
    method: 'POST',
    body: { ...DEFAULT_PAYLOAD, ...payload },
  });

  const jobs = data.reqDetailsBOList ?? [];
  return jobs.map((j) => {
    const location = locationFor(j);
    const description = [
      j.jdDisplay,
      j.mandatorySkillList?.join?.(' '),
      j.nonMandatorySkillList?.join?.(' '),
      j.expMin != null && j.expMax != null
        ? `${j.expMin} to ${j.expMax} years`
        : null,
    ]
      .filter(Boolean)
      .join('\n\n');

    return makeJob({
      source: 'nexthire',
      company: name,
      externalId: String(j.reqId ?? ''),
      title: j.reqTitle ?? j.designation ?? '',
      location,
      remote: looksRemote(location),
      department: j.buName ?? j.careerStream ?? '',
      url: careerUrl ?? endpoint,
      postedAt: parseNextHireDate(j.approvedOn),
      description: stripHtml(description),
      raw: j,
    });
  });
}

function endpointFor(token) {
  if (/^https?:\/\//i.test(token)) return token;
  return `https://${token}.mynexthire.com/employer/careers/reqlist/get`;
}

function locationFor(job) {
  const list = job.locationList ?? [];
  const fromList = list
    .map((l) => l.address ?? l.office)
    .filter(Boolean)
    .join('; ');
  return fromList || job.locationAddress || job.location || '';
}

function parseNextHireDate(value) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
