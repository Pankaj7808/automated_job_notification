// Build a large, verified companies.json from public YC company data.
//
// The script:
//   1. reads YC's public Algolia config from https://www.ycombinator.com/companies
//   2. downloads company names/slugs
//   3. probes supported ATS endpoints with common token variants
//   4. writes only boards that respond with at least one posting
//
// Run:
//   node scripts/build-companies.js --limit=500

import { readFile, writeFile } from 'node:fs/promises';

const DEFAULT_LIMIT = 500;
const CONCURRENCY = 16;
const TIMEOUT_MS = 7000;
const YC_PAGE = 'https://www.ycombinator.com/companies';
const EXISTING = new URL('../companies.json', import.meta.url);
const INDIA =
  /(india|bengaluru|bangalore|mumbai|pune|hyderabad|delhi|gurgaon|gurugram|noida|chennai|kolkata|ahmedabad|jaipur|indore|kochi|cochin|coimbatore|remote.*india|india.*remote)/i;

const limit = Number(arg('limit') ?? DEFAULT_LIMIT);

const ats = {
  greenhouse: {
    url: (token) =>
      `https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=false`,
    count: (data) => data.jobs?.length ?? 0,
    locations: (data) => (data.jobs ?? []).map((j) => j.location?.name ?? ''),
  },
  lever: {
    url: (token) => `https://api.lever.co/v0/postings/${token}?mode=json`,
    count: (data) => (Array.isArray(data) ? data.length : 0),
    locations: (data) =>
      Array.isArray(data) ? data.map((p) => p.categories?.location ?? '') : [],
  },
  ashby: {
    url: (token) =>
      `https://api.ashbyhq.com/posting-api/job-board/${token}`,
    count: (data) => data.jobs?.length ?? 0,
    locations: (data) =>
      (data.jobs ?? []).map((j) => j.location ?? j.locationName ?? ''),
  },
  smartrecruiters: {
    url: (token) =>
      `https://api.smartrecruiters.com/v1/companies/${token}/postings?limit=100`,
    count: (data) => data.content?.length ?? 0,
    locations: (data) =>
      (data.content ?? []).map((p) =>
        [p.location?.city, p.location?.region, p.location?.country]
          .filter(Boolean)
          .join(', '),
      ),
  },
};

// All-tier India seed list. tokenVariants() expands each name into likely ATS
// slugs, so a bare name is enough for most; tricky tokens get an explicit slug.
const indiaSeeds = [
  // ── fintech ──
  { name: 'Razorpay', slug: 'razorpaysoftwareprivatelimited' },
  { name: 'PhonePe', slug: 'phonepe' }, { name: 'Paytm', slug: 'paytm' },
  { name: 'CRED', slug: 'cred' }, { name: 'Groww', slug: 'groww' },
  { name: 'Cashfree' }, { name: 'Juspay' }, { name: 'Pine Labs', slug: 'pinelabs' },
  { name: 'BharatPe', slug: 'bharatpe' }, { name: 'slice', slug: 'slice' },
  { name: 'Jupiter', slug: 'jupitermoney' }, { name: 'Navi' }, { name: 'KreditBee' },
  { name: 'Fi', slug: 'epifi' }, { name: 'Setu' }, { name: 'Zeta', slug: 'zeta' },
  { name: 'Open', slug: 'openfinancialtechnologies' }, { name: 'M2P', slug: 'm2pfintech' },
  { name: 'CoinDCX' }, { name: 'CoinSwitch' }, { name: 'WazirX' }, { name: 'MobiKwik' },
  { name: 'Lendingkart' }, { name: 'Khatabook' }, { name: 'OkCredit' }, { name: 'Refyne' },
  { name: 'Jar' }, { name: 'Fampay', slug: 'fampay' }, { name: 'OneCard', slug: 'onecard' },
  { name: 'Onsurity' }, { name: 'Uni', slug: 'unicards' }, { name: 'Decentro' },
  { name: 'Perfios' }, { name: 'Signzy' }, { name: 'Yubi', slug: 'yubi' },
  // ── consumer / commerce ──
  { name: 'Swiggy' }, { name: 'Zomato' }, { name: 'Meesho', slug: 'meesho' },
  { name: 'Flipkart' }, { name: 'Nykaa' }, { name: 'Myntra' }, { name: 'BigBasket' },
  { name: 'Blinkit' }, { name: 'Zepto', slug: 'zepto' }, { name: 'Dunzo' },
  { name: 'Udaan' }, { name: 'Lenskart' }, { name: 'Cars24' }, { name: 'Spinny' },
  { name: 'CarDekho' }, { name: 'Urban Company', slug: 'urbancompany' },
  { name: 'OYO', slug: 'oyorooms' }, { name: 'MakeMyTrip' }, { name: 'ixigo' },
  { name: 'Cleartrip' }, { name: 'Rebel Foods', slug: 'rebelfoods' }, { name: 'Licious' },
  { name: 'Country Delight', slug: 'countrydelight' }, { name: 'Mamaearth' },
  { name: 'boAt', slug: 'boat' }, { name: 'Purplle' }, { name: 'Pepperfry' },
  { name: 'The Souled Store', slug: 'thesouledstore' }, { name: 'Wakefit' },
  { name: 'GIVA' }, { name: 'Sugar Cosmetics', slug: 'sugarcosmetics' },
  // ── SaaS / B2B ──
  { name: 'Freshworks', slug: 'freshworks' }, { name: 'Zoho' }, { name: 'Postman', slug: 'postman' },
  { name: 'BrowserStack' }, { name: 'Chargebee' }, { name: 'Hasura' }, { name: 'Atlan', slug: 'atlan' },
  { name: 'Whatfix' }, { name: 'MoEngage' }, { name: 'CleverTap' }, { name: 'Gupshup' },
  { name: 'Yellow.ai', slug: 'yellowmessenger' }, { name: 'Mindtickle', slug: 'mindtickle' },
  { name: 'Innovaccer' }, { name: 'Darwinbox' }, { name: 'LeadSquared' }, { name: 'Capillary' },
  { name: 'Sprinklr' }, { name: 'Eightfold' }, { name: 'HighRadius', slug: 'highradius' },
  { name: 'Druva', slug: 'druva' }, { name: 'Icertis' }, { name: 'Rubrik' }, { name: 'Nutanix' },
  { name: 'Rocketlane' }, { name: 'Locobuzz' }, { name: 'Uniphore' }, { name: 'Observe.ai', slug: 'observeai' },
  { name: 'Sarvam', slug: 'sarvamai' }, { name: 'Zluri' }, { name: 'Multiplier' },
  { name: 'Turing' }, { name: 'Fold' }, { name: 'Hippo Video', slug: 'hippovideo' },
  { name: 'Toplyne' }, { name: 'Plum', slug: 'plumhq' }, { name: 'SuperOps' },
  { name: 'Devrev' }, { name: 'Hasura' }, { name: 'Boldsign' }, { name: 'Facets', slug: 'facetscloud' },
  // ── edtech ──
  { name: "BYJU'S", slug: 'byjus' }, { name: 'Unacademy', slug: 'unacademy' },
  { name: 'Vedantu' }, { name: 'PhysicsWallah', slug: 'physicswallah' }, { name: 'upGrad', slug: 'upgrad' },
  { name: 'Scaler', slug: 'scaler' }, { name: 'Newton School', slug: 'newtonschool' },
  { name: 'Masai', slug: 'masaischool' }, { name: 'Emeritus' }, { name: 'Great Learning', slug: 'greatlearning' },
  // ── healthtech ──
  { name: 'Practo' }, { name: 'Tata 1mg', slug: 'tata1mg' }, { name: 'PharmEasy' },
  { name: 'MediBuddy' }, { name: 'HealthifyMe' }, { name: 'Pristyn Care', slug: 'pristyncare' },
  { name: 'Cult.fit', slug: 'curefit' }, { name: 'Alyf' }, { name: 'PharmEasy' },
  // ── logistics / mobility ──
  { name: 'Delhivery' }, { name: 'Shadowfax' }, { name: 'Porter', slug: 'porter' },
  { name: 'Locus', slug: 'locus' }, { name: 'FarEye' }, { name: 'Loadshare' },
  { name: 'Xpressbees' }, { name: 'Ola', slug: 'olacabs' }, { name: 'Yulu' }, { name: 'Bounce' },
  { name: 'Vahan' }, { name: 'Rivigo' },
  // ── gaming ──
  { name: 'Dream11', slug: 'dreamsports' }, { name: 'MPL', slug: 'mpl' },
  { name: 'Games24x7', slug: 'games24x7' }, { name: 'Gameskraft' }, { name: 'WinZO', slug: 'winzo' },
  { name: 'Zupee' }, { name: 'Nazara' },
  // ── media / social / deeptech ──
  { name: 'ShareChat', slug: 'mohalla' }, { name: 'Dailyhunt', slug: 'dailyhunt' },
  { name: 'InMobi' }, { name: 'Glance' }, { name: 'Pocket FM', slug: 'pocketfm' },
  { name: 'Kuku FM', slug: 'kukufm' }, { name: 'Stage', slug: 'stage' }, { name: 'Hike' },
  { name: 'Koo', slug: 'kooapp' }, { name: 'Pixxel', slug: 'pixxel' }, { name: 'Skyroot' },
  { name: 'Agnikul' }, { name: 'Digantara' }, { name: 'GalaxEye' }, { name: 'Ather Energy', slug: 'atherenergy' },
  { name: 'Zluri' }, { name: 'Sprig' },
  // ── big-tech India offices (global boards, India roles) ──
  { name: 'Stripe', slug: 'stripe' }, { name: 'Coinbase', slug: 'coinbase' },
  { name: 'Airbnb', slug: 'airbnb' }, { name: 'Atlassian' }, { name: 'Uber' },
  { name: 'Databricks', slug: 'databricks' }, { name: 'Snowflake' }, { name: 'Confluent' },
  { name: 'MongoDB', slug: 'mongodb' }, { name: 'Elastic' }, { name: 'HashiCorp', slug: 'hashicorp' },
  { name: 'Twilio' }, { name: 'GitLab', slug: 'gitlab' }, { name: 'Notion', slug: 'notion' },
  { name: 'Figma' }, { name: 'Canva' }, { name: 'Plaid', slug: 'plaid' }, { name: 'Wise', slug: 'transferwise' },
  { name: 'Airwallex' }, { name: 'Rippling' }, { name: 'Adyen' }, { name: 'Checkout.com', slug: 'checkout' },
  { name: 'ServiceNow' }, { name: 'HackerRank', slug: 'hackerrank' }, { name: 'Spotify', slug: 'spotify' },
];

const extraSeeds = indiaSeeds;
const SEEDS_ONLY = process.argv.includes('--seeds-only');

const existing = await readExisting();
const yc = SEEDS_ONLY ? [] : await ycCompanies();
const seeds = uniqueSeeds([...existing.map(toSeed), ...extraSeeds, ...yc]);
const tasks = seeds.flatMap((company) =>
  Object.keys(ats).map((name) => ({ company, ats: name })),
);

console.log(`Loaded ${seeds.length} candidate companies; probing ${tasks.length} boards...`);

const seen = new Set();
const verified = [];
await pool(tasks, CONCURRENCY, async (task, index) => {
  if (verified.length >= limit) return;
  const hit = await probe(task);
  if (!hit) return;

  const key = `${hit.ats}:${hit.token}`;
  if (seen.has(key)) return;
  seen.add(key);
  verified.push(hit);
  console.log(
    `[${String(verified.length).padStart(3)}/${limit}] ` +
      `${hit.name} (${hit.ats}/${hit.token}) ${hit.indiaJobs}/${hit.jobs} India jobs`,
  );

  if ((index + 1) % 500 === 0) {
    console.log(`...checked ${index + 1}/${tasks.length}`);
  }
});

verified.sort((a, b) => a.name.localeCompare(b.name));

await writeFile(
  EXISTING,
  JSON.stringify(
    verified.map(({ name, ats, token }) => ({ name, ats, token })),
    null,
    2,
  ) + '\n',
);

console.log(`\nWrote ${verified.length} verified companies to ${EXISTING.pathname}`);

async function ycCompanies() {
  const html = await text(YC_PAGE);
  const raw = html.match(/window\.AlgoliaOpts = (\{[^<]+?\});/)?.[1];
  if (!raw) throw new Error('Could not find YC Algolia options');

  const { app, key } = JSON.parse(raw);
  const index = 'YCCompany_production';
  const pageSize = 1000;
  const facets = await algolia(app, key, index, 0, 0, { facets: '*', maxValuesPerFacet: '1000' });
  const batches = Object.keys(facets.facets?.batch ?? {});
  const hits = [];

  console.log(`Loading YC candidates across ${batches.length} batches...`);
  for (const batch of batches) {
    const first = await algoliaWithRetry(app, key, index, 0, pageSize, batch);
    const pages = Math.ceil(first.nbHits / pageSize);
    hits.push(...first.hits);
    console.log(`  ${batch}: ${first.nbHits} companies`);

    for (let page = 1; page < pages; page++) {
      const data = await algoliaWithRetry(app, key, index, page, pageSize, batch);
      hits.push(...data.hits);
    }
  }

  return hits
    .map((h) => ({ name: h.name, slug: h.slug }))
    .filter((h) => h.name && h.slug);
}

async function algoliaWithRetry(app, key, index, page, hitsPerPage, batch) {
  return retry(() =>
    algolia(app, key, index, page, hitsPerPage, {
      facetFilters: JSON.stringify([`batch:${batch}`]),
    }),
  );
}

async function algolia(app, key, index, page, hitsPerPage, extra = {}) {
  const params = new URLSearchParams({
    query: '',
    page: String(page),
    hitsPerPage: String(hitsPerPage),
    ...extra,
  });
  return json(`https://${app}-dsn.algolia.net/1/indexes/${index}/query`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-algolia-api-key': key,
      'x-algolia-application-id': app,
    },
    body: JSON.stringify({ params: params.toString() }),
  });
}

async function probe({ company, ats: atsName }) {
  for (const token of tokenVariants(company)) {
    const data = await json(ats[atsName].url(token)).catch(() => null);
    if (!data) continue;
    const jobs = ats[atsName].count(data);
    const indiaJobs = ats[atsName].locations(data).filter((loc) => INDIA.test(loc)).length;
    if (jobs > 0 && indiaJobs > 0) {
      return { name: company.name, ats: atsName, token, jobs, indiaJobs };
    }
  }
  return null;
}

function tokenVariants({ name, slug }) {
  const base = new Set([slug, name]);
  for (const value of [...base]) {
    const lower = String(value).toLowerCase().trim();
    base.add(lower);
    base.add(lower.replace(/&/g, 'and'));
    base.add(lower.replace(/[^a-z0-9]+/g, ''));
    base.add(lower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
    base.add(lower.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  }
  return [...base].filter(Boolean);
}

async function json(url, opts = {}) {
  const res = await fetchWithTimeout(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function text(url) {
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchWithTimeout(url, opts = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...opts,
      signal: ac.signal,
      headers: {
        'user-agent': 'job-radar-company-builder/1.0',
        accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
        ...(opts.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function retry(fn, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      await sleep(600 * 2 ** i);
    }
  }
  throw last;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readExisting() {
  try {
    return JSON.parse(await readFile(EXISTING, 'utf8'));
  } catch {
    return [];
  }
}

function uniqueSeeds(items) {
  const byName = new Map();
  for (const item of items) {
    if (!item.name) continue;
    const key = item.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, item);
  }
  return [...byName.values()];
}

function toSeed(c) {
  return { name: c.name, slug: c.token ?? c.name };
}

async function pool(items, concurrency, worker) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < items.length && verified.length < limit) {
        const index = cursor++;
        await worker(items[index], index);
      }
    }),
  );
}

function arg(name) {
  const found = process.argv.find((v) => v.startsWith(`--${name}=`));
  return found?.slice(name.length + 3);
}
