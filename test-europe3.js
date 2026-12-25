const em = require('./server/europe-map');
const set = em.EUROPE_SETS[60];
em.EUROPE_KEY_CITIES.forEach((kc) => {
  const idx = set.regions.findIndex((c) => c.name === kc || c.keyCity === kc);
  console.log(kc, '->', idx, idx >= 0 ? set.regions[idx].name : 'NOT FOUND');
});
const set40 = em.EUROPE_SETS[40];
console.log('--- 40 count ---');
em.EUROPE_KEY_CITIES.forEach((kc) => {
  const idx = set40.regions.findIndex((c) => c.name === kc || c.keyCity === kc);
  console.log(kc, '->', idx, idx >= 0 ? set40.regions[idx].name : 'NOT FOUND');
});
