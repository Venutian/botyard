/** The bars a markdown table is drawn as (src/tableChart.ts). */
import assert from 'node:assert/strict';
import { cellNumber, tableChart } from '../src/tableChart.ts';

assert.equal(cellNumber('1,234'), 1234);
assert.equal(cellNumber('**12.5%**'), 12.5);
assert.equal(cellNumber('$3.20'), 3.2);
assert.equal(cellNumber('3.1k'), 3100);
assert.equal(cellNumber('12 h'), 12);
assert.equal(cellNumber('NGE-42'), null);
assert.equal(cellNumber('done'), null);
assert.equal(cellNumber(''), null);

const chart = tableChart([['Bot', 'Job', 'Runs', 'Tokens'], ['Fred', 'NGE-1', '4', '1,200'], ['Freya', 'NGE-2', '9', '3.1k']]);
assert.deepEqual(chart, { label: 'Bot', value: 'Runs', items: [{ label: 'Fred', value: 4, shown: '4' }, { label: 'Freya', value: 9, shown: '9' }] });
assert.equal(tableChart([['Bot', 'State'], ['Fred', 'working'], ['Freya', 'idle']]), null, 'no numbers, no bars');
assert.equal(tableChart([['Bot', 'Runs'], ['Fred', '4']]), null, 'one row is not a comparison');
assert.equal(tableChart([['Bot', 'Change'], ['Fred', '-4'], ['Freya', '3']]), null, 'bars do not go below nothing');
assert.equal(tableChart([['Bot', 'Runs'], ['Fred', '4'], ['Freya', '4']]), null, 'all the same says nothing');
console.log('table chart: ok');
