const em = require('./server/europe-map');
for (const c of [40, 60]) {
  const set = em.EUROPE_SETS[c];
  console.log(`\n=== ${c} regions ===`);
  console.log('Region count:', set.regions.length);
  const keyCityNames = em.EUROPE_KEY_CITIES;
  keyCityNames.forEach((kc) => {
    const idx = set.regions.findIndex((r) => r.name === kc);
    console.log(`  Key city "${kc}" -> region index ${idx}`);
  });
  // Check a few adjacencies
  console.log('UK (region 0) neighbors:', set.adjacency[0]);
  console.log('France region index:', set.regions.findIndex(r => r.name === 'France'), 'neighbors:', set.adjacency[set.regions.findIndex(r => r.name === 'France')]);
  // Check connectivity: every region should have at least 1 neighbor
  const isolated = set.regions.filter((r, i) => set.adjacency[i].length === 0);
  console.log('Isolated regions:', isolated.map(r => r.name));
}
