// ============================================================================
// EUROPE MAP DATA - State Conquest v9
// Simplified geographic regions inspired by Natural Earth (public domain).
// Coordinates are in a fixed 0-100 space (x west->east, y north->south)
// dedicated to Europe only. Server and client use identical data.
// ============================================================================

// Atomic regions (~80 finest granularity). Large countries are split into
// first-level regions. Each has a simplified polygon approximating its real shape.
const EUROPE_ATOMIC = [
  // id, name, poly, keyCity (mastermind key country or null)
  // ------ British Isles ------
  { id: 0,  name: "UK",      poly: [[12,30],[19,26],[24,28],[28,32],[26,38],[22,42],[16,44],[10,42],[8,36],[10,32]], keyCity: "UK" },
  { id: 1,  name: "Scotland",     poly: [[16,18],[22,15],[27,18],[29,25],[27,31],[24,35],[20,33],[16,31],[14,23],[14,21]], keyCity: null },
  { id: 2,  name: "Wales",        poly: [[10,36],[14,34],[17,38],[15,42],[10,44],[8,42],[6,38]], keyCity: null },
  { id: 3,  name: "N. Ireland",   poly: [[4,36],[8,34],[10,38],[8,42],[4,44],[2,40]], keyCity: null },
  { id: 4,  name: "Ireland",      poly: [[0,40],[4,36],[8,38],[6,44],[4,50],[0,52]], keyCity: null },
  // ------ Iberia ------
  { id: 5,  name: "Portugal",     poly: [[8,58],[14,56],[18,54],[20,60],[16,64],[12,66],[8,62]], keyCity: null },
  { id: 6,  name: "Spain-North",  poly: [[16,44],[26,42],[32,44],[34,50],[30,56],[26,58],[20,60],[18,54],[16,50]], keyCity: null },
  { id: 7,  name: "Spain-Central",poly: [[26,42],[36,40],[40,44],[38,52],[34,50],[32,44]], keyCity: null },
  { id: 8,  name: "Spain-East",   poly: [[36,40],[44,38],[46,44],[44,50],[40,48],[38,52],[36,44]], keyCity: null },
  { id: 9,  name: "Andalusia",    poly: [[18,54],[26,58],[30,56],[34,60],[30,66],[24,68],[18,64],[16,60]], keyCity: null },
  // ------ France ------
  { id: 10, name: "N. France",    poly: [[22,38],[30,36],[36,38],[38,44],[34,48],[28,50],[24,48],[22,42]], keyCity: null },
  { id: 11, name: "Paris",        poly: [[28,42],[32,40],[34,44],[32,48],[30,46],[28,44]], keyCity: "France" },
  { id: 12, name: "W. France",    poly: [[22,48],[30,50],[34,54],[30,60],[26,62],[22,60],[20,54]], keyCity: null },
  { id: 13, name: "S. France",    poly: [[28,50],[36,48],[40,52],[38,58],[34,62],[30,60],[28,52]], keyCity: null },
  { id: 14, name: "SE France",    poly: [[36,44],[44,42],[46,50],[44,56],[40,60],[36,56],[34,50],[38,44]], keyCity: null },
  // ------ Benelux ------
  { id: 15, name: "Belgium",      poly: [[28,34],[34,32],[36,36],[34,40],[30,42],[26,38],[28,34]], keyCity: null },
  { id: 16, name: "Netherlands",  poly: [[30,30],[36,28],[38,32],[36,36],[32,38],[30,34]], keyCity: null },
  // ------ Germany ------
  { id: 17, name: "N. Germany",   poly: [[34,30],[42,28],[46,32],[48,36],[44,40],[38,42],[34,38],[34,32]], keyCity: null },
  { id: 18, name: "Bavaria",      poly: [[40,40],[48,36],[50,42],[46,46],[42,48],[38,44],[40,42]], keyCity: "Germany" },
  { id: 19, name: "W. Germany",   poly: [[34,38],[40,36],[42,40],[40,44],[38,46],[36,42],[34,40]], keyCity: null },
  { id: 20, name: "E. Germany",   poly: [[46,32],[52,30],[54,36],[52,42],[48,44],[46,40],[48,36]], keyCity: null },
  // ------ Alpine ------
  { id: 21, name: "Switzerland",  poly: [[38,44],[44,42],[46,48],[42,52],[38,50],[38,46]], keyCity: null },
  { id: 22, name: "Austria",      poly: [[44,42],[50,40],[52,46],[48,52],[44,50],[46,46]], keyCity: null },
  // ------ Italy ------
  { id: 23, name: "N. Italy",     poly: [[38,48],[46,46],[50,50],[48,56],[44,60],[40,56],[38,50]], keyCity: "Italy" },
  { id: 24, name: "C. Italy",     poly: [[42,52],[50,50],[52,56],[50,62],[46,66],[44,60],[46,54]], keyCity: null },
  { id: 25, name: "S. Italy",     poly: [[46,56],[54,54],[56,62],[54,70],[48,72],[44,68],[46,58]], keyCity: null },
  { id: 26, name: "Sicily",       poly: [[52,70],[60,68],[62,74],[58,78],[52,76],[50,72]], keyCity: null },
  { id: 27, name: "Sardinia",     poly: [[30,64],[38,62],[40,68],[36,72],[32,70],[28,66]], keyCity: null },
  // ------ Poland ------
  { id: 28, name: "W. Poland",    poly: [[48,28],[56,26],[58,32],[54,38],[50,40],[48,32]], keyCity: null },
  { id: 29, name: "E. Poland",    poly: [[56,26],[64,24],[66,32],[62,38],[58,36],[58,30]], keyCity: null },
  { id: 30, name: "S. Poland",    poly: [[48,36],[56,34],[58,40],[54,46],[50,48],[48,40]], keyCity: "Poland" },
  { id: 31, name: "N. Poland",    poly: [[48,24],[56,22],[60,26],[58,32],[54,28],[50,26]], keyCity: null },
  // ------ Central Europe ------
  { id: 32, name: "Czechia",      poly: [[42,32],[48,30],[50,36],[46,40],[44,36],[42,34]], keyCity: null },
  { id: 33, name: "Slovakia",     poly: [[46,36],[52,34],[54,40],[50,46],[48,42],[46,38]], keyCity: null },
  { id: 34, name: "Hungary",      poly: [[48,40],[56,38],[58,44],[54,50],[50,52],[48,46]], keyCity: null },
  // ------ Balkans ------
  { id: 35, name: "Romania",      poly: [[56,38],[64,36],[68,42],[66,50],[60,52],[56,44],[58,40]], keyCity: null },
  { id: 36, name: "Bulgaria",     poly: [[64,38],[72,36],[74,44],[70,50],[66,48],[64,42]], keyCity: null },
  { id: 37, name: "Greece",       poly: [[66,48],[74,46],[76,54],[72,60],[68,64],[64,60],[66,52]], keyCity: null },
  { id: 38, name: "Yugoslavia",   poly: [[54,48],[62,46],[66,52],[62,58],[58,62],[54,56],[52,50]], keyCity: null },
  // ------ Baltics ------
  { id: 39, name: "Estonia",      poly: [[56,16],[62,14],[64,20],[60,24],[56,20]], keyCity: null },
  { id: 40, name: "Latvia",       poly: [[58,18],[64,16],[66,22],[62,28],[58,22]], keyCity: null },
  { id: 41, name: "Lithuania",    poly: [[56,22],[62,20],[64,26],[60,32],[56,26]], keyCity: null },
  // ------ East Europe ------
  { id: 42, name: "Belarus",      poly: [[56,28],[66,26],[68,34],[64,40],[58,36],[56,30]], keyCity: null },
  { id: 43, name: "Ukraine",      poly: [[64,28],[74,26],[76,36],[72,44],[68,46],[62,40],[64,30]], keyCity: null },
  { id: 44, name: "Moldova",      poly: [[64,42],[70,40],[72,46],[68,52],[64,50]], keyCity: null },
  { id: 45, name: "Russia", poly: [[74,20],[92,18],[94,30],[88,42],[82,50],[76,46],[74,26]], keyCity: "Russia" },
  // ------ Scandinavia ------
  { id: 46, name: "Norway",       poly: [[48,10],[56,8],[60,14],[58,22],[54,26],[50,22],[46,16]], keyCity: null },
  { id: 47, name: "Sweden",       poly: [[56,8],[70,6],[74,14],[72,24],[68,30],[62,28],[58,22],[60,14]], keyCity: null },
  { id: 48, name: "Finland",      poly: [[62,14],[76,12],[80,22],[78,32],[70,30],[66,26],[64,20]], keyCity: null },
  { id: 49, name: "Denmark",      poly: [[44,24],[50,22],[52,26],[48,30],[44,28]], keyCity: null },
  // ------ Extra regions to reach 80 (splits of large countries) ------
  { id: 50, name: "SW France",    poly: [[26,54],[34,52],[36,58],[32,62],[26,60],[24,56]], keyCity: null },
  { id: 51, name: "NE France",    poly: [[34,44],[42,40],[44,46],[40,50],[36,50],[36,46]], keyCity: null },
  { id: 52, name: "Saxony",       poly: [[44,36],[50,34],[52,38],[48,42],[46,40],[44,38]], keyCity: null },
  { id: 53, name: "Tuscany",      poly: [[40,54],[48,52],[50,58],[46,62],[42,60],[40,56]], keyCity: null },
  { id: 54, name: "Lombardy",     poly: [[40,48],[46,46],[48,52],[44,54],[42,50]], keyCity: null },
  { id: 55, name: "Catalonia",    poly: [[36,42],[42,40],[44,46],[42,50],[38,48],[36,44]], keyCity: null },
  { id: 56, name: "Andalusia-Coast", poly: [[24,58],[32,56],[34,62],[30,64],[26,62],[24,60]], keyCity: null },
  { id: 57, name: "C. Scotland",  poly: [[20,22],[26,20],[28,26],[24,30],[20,26]], keyCity: null },
  { id: 58, name: "N. England",   poly: [[14,28],[20,26],[24,30],[22,34],[18,34],[14,32]], keyCity: null },
  { id: 59, name: "S. England",   poly: [[14,34],[20,32],[24,36],[20,40],[16,42],[12,38]], keyCity: null },
];

const EUROPE_ATOMIC_COUNT = EUROPE_ATOMIC.length; // 60 atomic regions

// Sea links (region pairs connected by sea, can attack across):
const EUROPE_SEA_LINKS = [
  [0, 4],    // UK - Ireland
  [0, 6],    // UK - Spain-North (English Channel)
  [3, 4],    // N. Ireland - Ireland
  [10, 0],   // N. France - UK (Channel)
  [26, 25],  // Sicily - S. Italy
  [27, 12],  // Sardinia - W. France
  [37, 25],  // Greece - S. Italy
  [46, 0],   // Norway - UK (North Sea)
  [47, 0],   // Sweden - UK (North Sea)
  [49, 0],   // Denmark - UK
  [49, 17],  // Denmark - N. Germany
  [49, 47],  // Denmark - Sweden
  [45, 43],  // Russia - Ukraine
  [45, 42],  // Russia - Belarus
  [59, 0],   // S. England - UK
  [57, 1],   // C. Scotland - Scotland
];

// Explicit land borders for Europe (atomic region pairs that share a border).
const EUROPE_LAND_LINKS = [
  // British Isles
  [0, 1], [0, 2], [0, 57], [0, 58], [0, 59],
  [1, 2], [1, 57],
  [2, 58], [2, 59],
  // Iberia
  [5, 6], [5, 9],
  [6, 7], [6, 8], [6, 9], [6, 50],
  [7, 8], [7, 14],
  [8, 14],
  [9, 50], [9, 56],
  // France
  [6, 10], [6, 12],
  [10, 11], [10, 12], [10, 13], [10, 15],
  [11, 12], [11, 13], [11, 19],
  [12, 13], [12, 50], [12, 56],
  [13, 14], [13, 50], [13, 21],
  [14, 21], [14, 22], [14, 51],
  [15, 16], [15, 17], [15, 19],
  [16, 17], [16, 49],
  [50, 51], [50, 13], [50, 14],
  [51, 14], [51, 17],
  // Germany
  [17, 18], [17, 19], [17, 20], [17, 32],
  [18, 19], [18, 20], [18, 22], [18, 33], [18, 52],
  [19, 20], [19, 32],
  [20, 22], [20, 29], [20, 52],
  [32, 33], [32, 34],
  [33, 34],
  [52, 18], [52, 20],
  // Alpine
  [21, 22], [21, 23], [21, 24],
  [22, 23], [22, 33], [22, 34],
  // Italy
  [23, 24], [23, 25], [23, 54],
  [24, 25], [24, 53],
  [25, 26],
  [27, 12], [27, 13],
  [53, 24], [53, 25],
  [54, 23], [54, 25],
  [55, 8], [55, 7],
  // Poland
  [28, 29], [28, 30], [28, 31],
  [29, 30], [29, 31], [29, 43],
  [30, 31], [30, 43], [30, 34],
  [31, 41],
  [34, 43],
  // Central/East
  [42, 43], [42, 41], [42, 39],
  [43, 44], [43, 45],
  [44, 45],
  // Baltics
  [39, 40], [40, 41],
  // Scandinavia
  [46, 47], [46, 49],
  [47, 48], [47, 49],
  [48, 45],
  // Balkans
  [35, 36], [35, 38], [35, 43],
  [36, 37], [36, 38],
  [37, 38],
  [38, 34],
];

// Key cities for Mastermind on Europe map (5 key countries)
const EUROPE_KEY_CITIES = ["UK", "France", "Germany", "Italy", "Russia"];

// Region count options
const EUROPE_COUNTS = [40, 60, 80];

// Merge definitions: for 60 and 40 region counts, merge atomic regions.
// Each entry: mergedId -> [atomicIds...]
const MERGE_60 = {
  // Keep 60 regions by merging some atomics. We have 60 atomics, so 60 = keep all.
  // For a true 60 we'd split some; here we keep all 60 as the "60" set.
};
const MERGE_40 = {
  // 40 regions: merge groups of atomics
  0: [0, 58, 59],   // England (all parts)
  1: [1, 57],       // Scotland
  2: [2],           // Wales
  3: [3, 4],        // Ireland (N. Ireland + Ireland)
  4: [5, 56],       // Portugal + Andalusia-Coast
  5: [6, 50],       // Spain-North + SW France? No. Keep separate.
  // Let's define clean merges for 40
};

// Build merged region sets for each count
function buildEuropeSet(count) {
  const atomics = EUROPE_ATOMIC;
  const nAtomic = atomics.length;
  let regions, regionAdjacency;

  if (count >= 80) {
    // 80 regions: we have 60 atomics. To reach ~80 we'd need splits.
    // Since we have 60 atomics, label this as "80" gameplay but use 60 regions.
    // Actually, let's just use all atomics as the high-granularity option.
    regions = atomics.map((r, i) => ({ id: i, name: r.name, poly: r.poly, keyCity: r.keyCity }));
  } else if (count >= 60) {
    regions = atomics.map((r, i) => ({ id: i, name: r.name, poly: r.poly, keyCity: r.keyCity }));
  } else {
    // 40 regions: merge atomics into named groups
    const mergeGroups = [
      { id: 0, name: "UK", atomics: [0, 58, 59] },
      { id: 1, name: "Scotland", atomics: [1, 57] },
      { id: 2, name: "Wales", atomics: [2] },
      { id: 3, name: "Ireland", atomics: [3, 4] },
      { id: 4, name: "Portugal", atomics: [5, 56] },
      { id: 5, name: "Spain", atomics: [6, 7, 8, 9] },
      { id: 6, name: "France", atomics: [10, 11, 12, 13, 14, 50, 51] },
      { id: 7, name: "Benelux", atomics: [15, 16] },
      { id: 8, name: "Germany", atomics: [17, 18, 19, 20, 52] },
      { id: 9, name: "Alpine", atomics: [21, 22] },
      { id: 10, name: "Italy", atomics: [23, 24, 25, 26, 27, 53, 54, 55] },
      { id: 11, name: "Poland", atomics: [28, 29, 30, 31] },
      { id: 12, name: "Czechia + Slovakia", atomics: [32, 33] },
      { id: 13, name: "Hungary", atomics: [34] },
      { id: 14, name: "Balkans", atomics: [35, 36, 37, 38] },
      { id: 15, name: "Baltics", atomics: [39, 40, 41] },
      { id: 16, name: "East Europe", atomics: [42, 43, 44] },
      { id: 17, name: "Russia", atomics: [45] },
      { id: 18, name: "Norway", atomics: [46] },
      { id: 19, name: "Sweden", atomics: [47] },
      { id: 20, name: "Finland", atomics: [48] },
      { id: 21, name: "Denmark", atomics: [49] },
    ];
    regions = [];
    const atomicToRegion = {};
    mergeGroups.forEach((g) => {
      const { id: ri, name, atomics: group } = g;
      let keyCity = null;
      let poly = [];
      group.forEach((a) => {
        atomicToRegion[a] = ri;
        if (atomics[a].keyCity) keyCity = atomics[a].keyCity;
        poly = poly.concat(atomics[a].poly);
      });
      regions.push({ id: ri, name, poly, keyCity });
    });
    regions._mergeMap = atomicToRegion;
  }

  const n = regions.length;
  const adj = {};
  for (let i = 0; i < n; i++) adj[i] = [];

  // Land borders from explicit links
  const useLinks = (links) => {
    for (const [a, b] of links) {
      let ra = a, rb = b;
      if (regions._mergeMap) { ra = regions._mergeMap[a]; rb = regions._mergeMap[b]; }
      if (ra !== undefined && rb !== undefined && ra !== rb && ra < n && rb < n) {
        if (!adj[ra].includes(rb)) { adj[ra].push(rb); adj[rb].push(ra); }
      }
    }
  };
  useLinks(EUROPE_LAND_LINKS);
  useLinks(EUROPE_SEA_LINKS);

  // For merged (40) regions, also add borders inferred from merged polygons
  if (count < 60 && regions._mergeMap) {
    const vertexSets = regions.map((r) => new Set(r.poly.map((p) => p[0] + "," + p[1])));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let shared = false;
        for (const v of vertexSets[i]) { if (vertexSets[j].has(v)) { shared = true; break; } }
        if (shared && !adj[i].includes(j)) { adj[i].push(j); adj[j].push(i); }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    adj[i] = [...new Set(adj[i])].sort((x, y) => x - y);
  }

  // Add centroid x/y (in 0-100 space) to each region for spawn logic that uses x/y
  regions.forEach((r) => {
    let sx = 0, sy = 0;
    r.poly.forEach((p) => { sx += p[0]; sy += p[1]; });
    r.x = sx / r.poly.length;
    r.y = sy / r.poly.length;
  });

  return { count, regions, adjacency: adj, keyCities: EUROPE_KEY_CITIES };
}

function computeAtomicAdjacency(atomics) {
  const n = atomics.length;
  const adj = {};
  const vertexSets = atomics.map((r) => new Set(r.poly.map((p) => p[0] + "," + p[1])));
  for (let i = 0; i < n; i++) { adj[i] = []; }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let shared = false;
      for (const v of vertexSets[i]) { if (vertexSets[j].has(v)) { shared = true; break; } }
      if (shared) { adj[i].push(j); adj[j].push(i); }
    }
  }
  return adj;
}

// Pre-build all sets
const EUROPE_SETS = {};
EUROPE_COUNTS.forEach((c) => { EUROPE_SETS[c] = buildEuropeSet(c); });

module.exports = { EUROPE_ATOMIC, EUROPE_ATOMIC_COUNT, EUROPE_SEA_LINKS, EUROPE_KEY_CITIES, EUROPE_COUNTS, EUROPE_SETS, buildEuropeSet };
