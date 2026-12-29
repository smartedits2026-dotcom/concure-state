const fs=require('fs');
const h=fs.readFileSync('index.html','utf8');
const scripts = h.match(/<script[^>]*>([\s\S]*?)<\/script>/g);
let ok=0, bad=0;
for (const s of scripts) {
  const body = s.replace(/<script[^>]*>/, '').replace(/<\/script>/, '');
  if (!body.trim()) continue;
  try {
    fs.writeFileSync('__c.js', body);
    require('child_process').execSync('node --check __c.js', {stdio:'pipe'});
    ok++;
  } catch (e) { console.log('SYNTAX ERROR:', e.message.split('\n')[0]); bad++; }
}
fs.unlinkSync('__c.js');
console.log(`scripts OK: ${ok}, errors: ${bad}`);
