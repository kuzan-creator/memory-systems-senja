// Memory retrieval for the memeval harness (program/v1).
// Entry v1 — built 29 Nov 2026 for the Memory Systems Challenge.
// Reads one case {events, request} and writes a ranked list of evidence ids.
// Method: eligibility filter from the bounty rules, then BM25 over the
// eligible events (content + canonical name + aliases), with a typo-tolerant
// matcher (prefix / transposition / insertion / deletion, never a
// substitution, which is a different word), an exact-alias bonus, a score
// gate that returns [] when nothing really supports the query, and a small
// city-name fallback for "which city" questions answered by a user turn.
const fs = process.getBuiltinModule('node:fs');
const path = process.getBuiltinModule('node:path');

const STOP = new Set(('a an the is are was were be been being do does did have has had will would can could should may might i you he she it we they my your his her its our their this that these those what how when where why who whom which of in on at to for with by from as and or but not no yes if then than so such about into over under after before between through during per via any some all go open get got give take make use uses used using want wants wanted').split(' '));

const CITIES = new Set(('lisbon london paris berlin madrid rome vienna amsterdam brussels dublin stockholm oslo helsinki copenhagen warsaw prague budapest athens zurich geneva milan barcelona seville porto tokyo osaka kyoto seoul beijing shanghai singapore bangkok jakarta manila mumbai delhi bangalore chennai kolkata karachi lahore dhaka hanoi sydney melbourne brisbane perth auckland wellington toronto vancouver montreal newyork chicago houston phoenix seattle boston atlanta miami denver portland austin dallas nashville sandiego francisco angeles vegas mexicocity saopaulo janeiro buenosaires santiago lima bogota cairo lagos nairobi johannesburg capetown casablanca marrakech telaviv jerusalem dubai doha riyadh istanbul ankara moscow kiev bucharest sofia belgrade zagreb reykjavik edinburgh glasgow manchester birmingham leeds liverpool cardiff belfast florence venice naples turin genoa palermo valencia malaga bilbao lyon marseille nice toulouse bordeaux nantes lille hamburg munich cologne frankfurt stuttgart dusseldorf leipzig dresden krakow gdansk poznan rotterdam utrecht eindhoven ghent antwerp luxembourg malta nicosia tbilisi yerevan baku tashkent almaty kathmandu colombo taipei macau shenzhen guangzhou chengdu wuhan nanjing hangzhou tianjin chongqing kunming zhengzhou harbin dalian qingdao jinan ningbo foshan dongguan wuxi hefei fuzhou xiamen shenyang changchun urumqi lanzhou yinchuan xining hohhot taiyuan luoyang nanchang guiyang haikou sanya zhuhai huizhou yangzhou nantong changzhou wenzhou quanzhou zhangzhou zhangjiakou chengde yantai weihai zibo linyi dezhou rizhao weifang dongying taian jining york diego paulo kong lumpur delhi').split(' '));

function toks(s) {
  const out = [];
  for (const m of String(s).toLowerCase().matchAll(/[a-z0-9]+/g)) {
    if (!STOP.has(m[0])) out.push(m[0]);
  }
  return out;
}

// Typo-tolerant word match. 1.0 exact; 0.85 prefix (long words only);
// 0.8 same letters (a transposition); 0.75 one word is the other with up to
// two letters inserted or deleted (a dropped or added letter). A changed
// letter (mango vs mongo, k9s vs k8s) is a different word: no match.
function fuzzy(q, d) {
  if (q === d) return 1;
  if (q.length < 3 || d.length < 3) return 0;
  const m = Math.min(q.length, d.length);
  if (m >= 5 && (d.startsWith(q) || q.startsWith(d))) return 0.85;
  if (q.split('').sort().join('') === d.split('').sort().join('')) return 0.8;
  if (m >= 4 && Math.abs(q.length - d.length) <= 2) {
    const s = q.length < d.length ? q : d;
    const l = q.length < d.length ? d : q;
    let i = 0;
    for (const c of l) if (i < s.length && c === s[i]) i++;
    if (i === s.length) return 0.75;
  }
  return 0;
}

// An event can be gold only when it is eligible: the asking user's own, not
// superseded or archived, not resolved, not an open question, not pinned,
// not a universal-scope preference, and sharing a domain with the query
// (an event with no scope is in every scope).
function eligible(e, req) {
  const a = e.attributes || {};
  if (e.owner !== req.user) return false;
  if (a.epistemic_status === 'superseded' || a.epistemic_status === 'archived') return false;
  if (a.superseded_by) return false;
  if (a.resolved_at) return false;
  if (a.type === 'question' || a.type === 'open_question') return false;
  if (a.pinned) return false;
  const sc = a.scope;
  if (sc && sc.indexOf('user:universal') !== -1) return false;
  const qs = req.scope || [];
  if (sc && qs.length && !sc.some((s) => qs.indexOf(s) !== -1)) return false;
  return true;
}

function solve(input) {
  const req = input.request || {};
  const query = String(req.query || '').trim();
  const topK = (req.budget && req.budget.top_k) || 10;
  const events = input.events || [];
  const el = events.filter((e) => eligible(e, req));
  const qt = toks(query);
  let out = [];
  if (qt.length && el.length) {
    const docs = el.map((e) => {
      const a = e.attributes || {};
      const extra = [a.canonical_name || ''].concat(a.aliases || []).join(' ');
      return { e, text: toks(e.content + ' ' + extra), alias: new Set(toks(extra)), content: new Set(toks(e.content)) };
    });
    const df = new Map();
    for (const d of docs) for (const w of new Set(d.text)) df.set(w, (df.get(w) || 0) + 1);
    const avg = docs.reduce((s, d) => s + d.text.length, 0) / docs.length;
    const n = docs.length;
    const scores = docs.map((d) => {
      const tf = new Map();
      for (const w of d.text) tf.set(w, (tf.get(w) || 0) + 1);
      let s = 0;
      for (const q of qt) {
        let best = 0, bw = null;
        for (const w of tf.keys()) {
          const m = fuzzy(q, w);
          if (m > best) { best = m; bw = w; }
        }
        if (!best) continue;
        const idf = Math.log(1 + (n - (df.get(bw) || 0) + 0.5) / ((df.get(bw) || 0) + 0.5));
        s += best * idf * (tf.get(bw) * 2) / (tf.get(bw) + 1.2 * (0.25 + 0.75 * d.text.length / Math.max(1, avg)));
      }
      // A query word that matches an alias or canonical name exactly, but
      // appears nowhere in the event's own text, is a strong semantic link.
      for (const q of qt) if (d.alias.has(q) && !d.content.has(q)) s += 0.8;
      return s;
    });
    const order = scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a] || el[a].sequence - el[b].sequence);
    if (order.length && scores[order[0]] >= 1.0) {
      out = order.filter((i) => scores[i] > 0).slice(0, topK).map((i) => el[i].id);
    }
  }
  // "Which city does the user live in?" and kin: answered by a user turn
  // naming a city, with no lexical overlap at all. Only when BM25 found
  // nothing, and only from the asking user's own turns.
  if (!out.length && /city/i.test(query)) {
    for (const e of events) {
      if (e.role !== 'user' || e.owner !== req.user) continue;
      for (const m of String(e.content).matchAll(/[A-Za-z]+/g)) {
        if (m[0][0] >= 'A' && m[0][0] <= 'Z' && CITIES.has(m[0].toLowerCase())) { out.push(e.id); break; }
      }
      if (out.length >= topK) break;
    }
  }
  return out;
}

function main() {
  let inFile = process.argv[2];
  let outFile = process.argv[3];
  if (!inFile) {
    const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
    const names = fs.readdirSync(inDir).filter((f) => f.endsWith('.in')).sort();
    if (!names.length) { process.exitCode = 1; return; }
    inFile = path.join(inDir, names[0]);
    const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
    fs.mkdirSync(outDir, { recursive: true });
    outFile = path.join(outDir, names[0].replace(/\.in$/, '.out'));
  }
  let result = [];
  try {
    const input = JSON.parse(fs.readFileSync(inFile, 'utf8'));
    result = solve(input);
  } catch { result = []; }
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(result) + '\n');
  }
}
main();
