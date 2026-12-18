import assert from 'node:assert/strict';
import fs from 'node:fs';

const source=fs.readFileSync('parking-occupant.js','utf8');
const { escapeHtml, firstNameToken, occupiedNameLabel }=await import('data:text/javascript,'+encodeURIComponent(source));

assert.equal(firstNameToken('  Abhishek Uzagare  '),'Abhishek');
assert.equal(firstNameToken('Priya\tSharma'),'Priya');
assert.equal(firstNameToken('Mina\nPatel'),'Mina');
assert.equal(firstNameToken('   '),'');
assert.equal(firstNameToken(null),'');
assert.equal(firstNameToken({name:'Private'}),'');

assert.equal(escapeHtml(`A&B<C>D"E'F`),'A&amp;B&lt;C&gt;D&quot;E&#39;F');
assert.equal(occupiedNameLabel('<script> Employee','TAKEN'),'&lt;script&gt;');
assert.equal(occupiedNameLabel('Anne&Marie Fullname','OCCUPIED'),'Anne&amp;Marie');
assert.equal(occupiedNameLabel('', 'TAKEN'),'TAKEN');
assert.equal(occupiedNameLabel(undefined,'OCCUPIED'),'OCCUPIED');

console.log('Parking occupant name tests passed.');
