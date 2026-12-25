const em = require('./server/europe-map');
console.log('Europe counts:', em.EUROPE_COUNTS);
console.log('Europe 60 regions:', em.EUROPE_SETS[60].regions.length);
console.log('Europe 40 regions:', em.EUROPE_SETS[40].regions.length);
console.log('Key cities:', em.EUROPE_KEY_CITIES);
const adj = em.EUROPE_SETS[60].adjacency;
console.log('England (0) neighbors:', adj[0]);
console.log('Sicily (26) neighbors:', adj[26]);
