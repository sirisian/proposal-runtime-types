import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

// Controls and module probes for #sec-reactivity. This program never imports the interpreter or
// evaluates fixture source. Model local identities, execution order and state
// separately, including the prefix that survives an abrupt completion.
const cases = [];
const plain = ['disabled', 'automatic'];
const typed = ['automatic'];
function script(id, clause, modes, source, events, state, site = null, error = null) {
  cases.push({
    id, clause, modes, comparison: 'script', source,
    expected: { completion: 'normal', bodyEntered: true, diagnostic: null, errorClass: null,
      result: { events, state, site, error } },
  });
}
const prelude = 'const events = []; let site = null, error = null;\n';
const report = state => `\nJSON.stringify({events, state: ${state}, site, error});`;
const caught = body => `try { ${body} site = null; } catch (e) { error = e.name; }`;

// Both controls use the same operations as the first milestone, without a sink.
for (const checked of [false, true]) {
  const input = { left: 7, right: 7 };
  let active = 'left';
  const values = [input[active]];
  const commands = ['pull();'];
  for (const [key, value] of [['useLeft', false], ['left', 8], ['right', 9], ['right', 10]]) {
    if (key === 'useLeft') active = value ? 'left' : 'right';
    else input[key] = value;
    commands.push(key === 'useLeft' ? 'switchToRight(); pull();' : `${key} = ${value}; pull();`);
    values.push(input[active]);
  }
  const byte = checked ? ': uint8' : '';
  script(checked ? 'bindings' : 'ordinary-bindings', 'sec-typed-bindings', checked ? typed : plain,
    prelude + `let left${byte} = 7, right${byte} = 7;
let useLeft${checked ? ': boolean' : ''} = true;
const copied = left;
function pull() { events.push(Number(useLeft ? left : right)); }
function switchToRight() { useLeft = false; }
${commands.join('\n')}` + report('[Number(copied), Number(left), Number(right)]'),
    values, [7, input.left, input.right]);
}

script('alias-descriptor', 'sec-reactivity', plain, prelude + `const row = { amount: 1 };
const alias = row;
Object.defineProperty(row, "locked", { value: 4 });
alias.amount = 2;
events.push(Object.keys(row).join(","), Reflect.set(row, "locked", 5));
events.push(Object.getOwnPropertyDescriptor(alias, "locked").writable);`
  + report('[alias === row, row.amount, row.locked]'), ['amount', false, false], [true, 2, 4]);

script('presence', 'sec-reactivity', plain, prelude + `const row = {};
const list = [undefined, -0];
function observe() {
  events.push(Object.hasOwn(row, "key") ? {tag:typeof row.key} : {tag:"absent"});
  events.push(0 in list ? {tag:typeof list[0]} : {tag:"hole"});
}
observe();
row.key = undefined;
delete list[0];
observe();
delete row.key;
observe();` + report('[list.length, {tag:Object.is(list[1], -0) ? "-0" : "+0"}]'),
  ['absent', 'undefined', 'undefined', 'hole', 'absent', 'hole'].map(tag => ({ tag })), [2, { tag: '-0' }]);

script('getter-reentry', 'sec-reactivity', plain, prelude + `let saved = 0;
const row = {
  get amount() { events.push("read"); return saved; },
  set amount(n) { events.push("write"); saved = n; throw new RangeError(); }
};
${caught('site = "setter"; row.amount = row.amount + 2;')}
events.push(row.amount);` + report('saved'), ['read', 'write', 'read', 2], 2, 'setter', 'RangeError');

script('history-prefix', 'sec-reactivity', plain, prelude + `const tags = ["teal"];
const original = tags;
for (const value of ["gold", "teal"]) {
  const old = original.splice(0, 1, value);
  events.push([old[0], tags[0]]);
}` + report('tags'), [['teal', 'gold'], ['gold', 'teal']], ['teal']);

// Assign ordinals at first encounter. Placement IDs are local to this trace.
// The command explicitly tells the model which occurrence is removed. There
// is no implicit placement tracking in the baseline language.
const aliases = [0, 1, 0];
const placements = aliases.map((node, index) => ({ node, placement: index }));
const before = placements.slice();
placements.splice(0, 1, { node: aliases[0], placement: placements.length });
script('equal-reinsert', 'sec-reactivity', plain, prelude + `const shared = {};
const list = [shared, {}, shared];
const names = new Map();
function id(node) {
  if (!names.has(node)) names.set(node, names.size);
  return names.get(node);
}
const order = [0, 1, 2];
function snapshot() {
  return list.map((node, i) => ({ node:id(node), placement:order[i] }));
}
events.push(snapshot());
const removed = list.splice(0, 1, shared);
order[0] = 3;
events.push(removed[0] === list[2]);` + report('snapshot()'), [before, true], placements);


const ids = [2n ** 53n, 2n ** 53n + 1n];
script('wide-keys', 'sec-equality-and-comparison', typed, prelude + `const first: uint64 = 9007199254740992;
const second: uint64 = 9007199254740993;
events.push(first === second);` + report('[{type:"uint64",digits:String(first)},{type:"uint64",digits:String(second)}]'),
  [false], ids.map(value => ({ type: 'uint64', digits: String(value) })));

// Bounded insertion model. Complete iteration, validate the entire byte rest,
// then commit each writable destination in order. A refusal keeps the prefix.
for (const variant of ['iterator', 'admission', 'locked', 'success']) {
  const cells = [12, 28, 40, 32];
  const events = ['start', 'write-0'];
  const args = [36, variant === 'locked' || variant === 'success' ? 44 : 'bad'];
  cells[0] = 16;
  let site = null;
  let error = null;
  if (variant === 'iterator') {
    site = 'iterator';
    error = 'SyntaxError';
  } else {
    events.push('end');
    if (!args.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      site = 'admission';
      error = 'TypeError';
    } else {
      events.push('species');
      for (const [i, n] of args.entries()) {
        if (i === 1 && variant === 'locked') {
          site = 'destination';
          error = 'TypeError';
          break;
        }
        cells[1 + i] = n;
      }
    }
  }
  // The species getter witnesses the boundary independently of the error class.
  const source = prelude + `const bank: [].<uint8> = [12,28,40,32];
bank.reserve(12);
const alias: any = bank;
let ref position = bank[1];
${variant === 'locked' ? 'Object.defineProperty(bank, "2", {writable:false});' : ''}
Object.defineProperty(alias, "constructor", {value:{
  get [Symbol.species]() { events.push("species"); site = "destination"; return Array; }
}});
function* paste() {
  events.push("start");
  yield 36;
  alias[0] = 16;
  events.push("write-0");
  yield ${JSON.stringify(args[1])};
  ${variant === 'iterator' ? 'throw new SyntaxError();' : 'events.push("end"); site = "admission";'}
}
const input: any = paste();
${caught('site = "iterator"; alias.splice(1, 2, ...input);')}`
    + report('[bank.join(","), Number(position), bank === alias, bank.capacity >= 12]');
  script('splice-' + variant, variant === 'locked' ? 'sec-typed-store-continuations' : 'sec-prepare-array-insertion-arguments',
    typed, source, events, [cells.join(','), cells[1], true, true], site, error);
}

for (const pinned of [false, true]) {
  script(pinned ? 'suspended-pin' : 'released-pin', 'sec-reference-iteration', typed, prelude + `const bank: [].<uint8> = [16,36,40,32];
bank.reserve(12);
const dynamic: any = 999;
function* samples() { for (const ref n of bank) yield n; }
const cursor = samples();
events.push(Number(cursor.next().value));
${pinned ? '' : 'cursor.return();'}
${caught('site = "push"; bank.push(dynamic);')}
bank[1] = 20;
events.push(Number(bank[1]));
${pinned ? 'cursor.return();' : ''}
bank.push(48);` + report('bank.join(",")'), [16, 20], '16,20,40,32,48', 'push', pinned ? 'TypeError' : 'RangeError');
}
script('relocation', 'sec-reference-liveness', typed, prelude + `const bank: [].<uint8> = [8,24];
let ref first = bank[0];
const pair = bank.window.<2>(0);
first = 16;
events.push(Number(pair[0]));
bank.reserve(bank.capacity + 1);
${caught('site = "reference"; events.push(Number(first));')}
try { events.push(Number(pair[0])); } catch (e) { events.push(e.name); }`
  + report('Number(bank[0])'), [16, 'TypeError'], 16, 'reference', 'TypeError');

// Distinguish a failure before body entry from a run-time abrupt completion.
for (const early of [true, false]) {
  cases.push({
    id: early ? 'duplicate-binding' : 'uninitialized-binding', clause: 'sec-typed-bindings',
    modes: plain, comparison: 'script', source: early ? 'let x; let x;' : 'read(); let x; function read(){ return x; }',
    expected: { completion: 'throw', bodyEntered: !early, diagnostic: null,
      errorClass: early ? 'SyntaxError' : 'ReferenceError', result: null },
  });
}
for (const checked of [false, true]) {
  cases.push({
    id: checked ? 'typed-forwarding' : 'live-forwarding', clause: 'sec-typed-bindings', modes: checked ? typed : plain,
    comparison: 'module',
    sources: {
      main: 'import { x, update } from "owner"; const copy = x; update(); if (copy !== 7 || x !== 9) throw new Error();',
      owner: `export let x${checked ? ': uint8' : ''} = 7; export function update() { x = 9; }`,
    },
    expected: { status: 'fulfilled', loaded: ['main', 'owner'], bodyEntries: ['owner', 'main'], errorClass: null, diagnostic: null },
  });
}

// The oracle uses explicit checkpoints and ordinary host values.
// These assertions run in module bodies. No queue or graph implementation
// is shared with the interpreter.
const standard = 'import { memo, effect, Changes, isCycle, view } from "std:reactivity";\n';
function reactive(id, clause, body) {
  cases.push({ id, clause, modes: typed, comparison: 'module', sources: { main: standard + body },
    expected: { status: 'fulfilled', loaded: ['main'], bodyEntries: ['main'], errorClass: null, diagnostic: null } });
}
const observed = [7, 7, 7, 9, 10];
reactive('memo-demand', 'sec-initialize-memo', `let a = 7, b = 7, left = true;
@memo const selected = left ? a : b;
const pulls = [selected]; left = false; pulls.push(selected);
a = 8; pulls.push(selected); b = 9; pulls.push(selected); b = 10; pulls.push(selected);
if (JSON.stringify(pulls) !== '${JSON.stringify(observed)}') throw "demand";`);
reactive('cycle-repair', 'sec-reactive-collection', `let connected = true;
@memo const a = connected ? b : 4;
@memo const b = a + 1;
let failure;
try { a; } catch (e) { failure = e; }
if (!isCycle(failure)) throw "missing cycle";
connected = false;
if (b !== 5) throw "missing repair";`);
reactive('group-preview', 'sec-reactive-delivery', `let n = 1;
@memo const twice = n * 2;
const stop = effect(() => twice, () => { throw "inline delivery"; });
const preview = Changes.group(() => { n = 4; const at = twice; n = 1; return at; });
stop(); stop();
if (preview !== 8 || twice !== 2) throw "preview";`);

// The vector is an ordinary model of committed destinations. The probes
// below compare pulls inside the catch with the independently computed prefix.
const publication = 'sec-reactive-array-publication';
const data = [8, 24, 40, 32];
const sample = () => [data[0], data[1], data.length];
const steps = [sample()];
data[0] = 12;
data[1] = 28;
steps.push(sample());
data[0] = 16; // iterator edit, followed by failed admission
steps.push(sample());
for (const [index, value] of [[1, 36], [2, 44]]) {
  if (index === 2) break;
  data[index] = value;
}
steps.push(sample());
reactive('array-committed-prefix', publication, `const bank:[].<uint8>=[8,24,40,32];
bank.reserve(12);
Object.defineProperty(bank,"2",{writable:false});
const old=bank;let ref head=old[0];const pair=old.window.<2>(0);
@memo const pull=[pair[0],bank[1],bank.length];
const events=[pull];
head=12;pair[1]=28;events.push(pull);
function* input(){yield 20;old[0]=16;yield "bad";}
const dynamic:any=input();
try {old.splice(1,1,...dynamic);throw "admission";}
catch(e){if(!(e instanceof TypeError))throw e;events.push(pull);}
try {Changes.group(()=>bank.splice(1,2,36,44));throw "locked";}
catch(e){if(!(e instanceof TypeError))throw e;events.push(pull);}
const saved=pull;old.splice(1,1,36);
if (saved!==pull || JSON.stringify(events)!=='${JSON.stringify(steps)}'
  || bank.join()!=='${data.join()}') throw "wrong prefix";`);

reactive('array-position-and-borrow', publication, `const a:[].<uint8>=[1,2,3];
a.reserve(9);let ref head=a[0];let ref tail=a[2];const window=a.subarray(0,2);
@memo const logical={v:a[0]}; @memo const last=tail;
@memo const first=head; @memo const narrow=window[1];
if(last!==3||first!==1||narrow!==2)throw "initial";
a.shift();a.push(3);
if(first!==2||narrow!==3)throw "survivor";
try{last;throw "revived";}catch(e){if(!(e instanceof TypeError))throw e;}
const saved=logical;a.reserve(32);
for(const f of [()=>first,()=>narrow]){
  try{f();throw "stale";}catch(e){if(!(e instanceof TypeError))throw e;}
}
if(logical!==saved||logical.v!==2)throw "logical";`);

reactive('array-lookup-and-termination', publication, `const a=[1,,3];
@memo const keys=Object.keys(a);
@memo const found={v:a.some(n=>n===1)};
@memo const seen={v:1 in a};
@memo const end=a.at(-1);
const before=found;
if(seen.v||keys.join()!=="0,2"||end!==3)throw "hole";
a[1]=undefined;
if(!seen.v||keys.join()!=="0,1,2")throw "present";
const own=seen;a[1]=8;a.push(9);
if(found!==before||seen!==own||end!==9)throw "suffix";
a[0]=0;if(found.v)throw "prefix";`);

reactive('array-partial-shrink', publication, `const a:[].<uint8>=[1,2,3,4];
a.reserve(10);Object.defineProperty(a,1,{configurable:false});
@memo const n={v:a.length};@memo const capacity={v:a.capacity};@memo const state=[...a];
const room=capacity;
if(n.v!==4||state.length!==4)throw "initial";
if(Reflect.defineProperty(a,"length",{value:0}))throw "locked";
if(n.v!==2||state.join()!=="1,2"||capacity!==room)throw "survivors";
const size=n;Reflect.defineProperty(a,"length",{value:0});
if(n!==size)throw "provisional";`);

const cursors = 'sec-reactive-cursors';
const records = 'sec-reactive-records';
const source = [1, 2, 3, 4];
const frames = [source.slice(1, 3)];
source.unshift(0);
frames.push(source.slice(1, 3), source.slice(3, 5));
reactive('window-read', cursors, `const xs:[].<uint8>=[1,2,3,4];let start=1;
const p=view(xs).window(()=>start,2);@memo const rows=p.snapshot();
const first=rows;xs.push(5);if(first!==rows)throw "tail";
xs.unshift(0);const second=rows;start=3;
if(JSON.stringify([first,second,rows])!=='${JSON.stringify(frames)}')throw "frames";`);
reactive('window-exact', cursors, `const a:[].<uint8>=[3,1];const p=view(a);
const max:uint64=18446744073709551615;
const count:uint64=p.window(max,max).window(2,1).length;
if(count!==uint64(0)||p.at(max)!==undefined||p.at(-1)!==uint8(1))throw "range";
let errors=0;try{p[max];}catch(e){if(e instanceof RangeError)errors++;}
try{p[0]=3;}catch(e){if(e instanceof TypeError)errors++;}
if(errors!==2)throw "access";`);
reactive('window-placements', cursors, `const row={n:1};const a=[row,row];
const page=view(a).take(1);@memo const items=page.snapshot();
const first=items;a[0]=row;if(first!==items)throw "store";
a.splice(0,1,row);if(first===items||first[0]!==items[0])throw "insert";
row.n=3;if(first[0].n!==3)throw "reference";`);

const child = {};
const ink = () => !Object.hasOwn(child, 'accent') ? 'Sea' : child.accent ?? 'Off';
const colors = [ink()];
child.accent = undefined;
colors.push(ink());
child.accent = 'Ochre';
colors.push(ink());
delete child.accent;
colors.push(ink());
reactive('studio-branch', records, `const style:any={};
@memo const color=!Object.hasOwn(style,"accent")?"Sea":style.accent===undefined?"Off":style.accent;
const trace=[color];style.accent=undefined;trace.push(color);style.accent="Ochre";trace.push(color);
delete style.accent;trace.push(color);
if(trace.join()!=="${colors.join()}")throw "inherit";`);
reactive('record-order', records, `const s=Symbol();const o={a:1,b:2};
@memo const keys=Object.keys(o);@memo const all=Reflect.ownKeys(o);
const k=keys,n=all;o.a=3;if(k!==keys||n!==all)throw "value";
o[s]=4;if(k!==keys||n===all)throw "symbol";
delete o.a;o.a=1;if(keys.join()!=="b,a")throw "order";`);
reactive('class-receiver', records, `class Base {#v:uint8=2;get n(){return this.#v;} set(v:uint8){this.#v=v;}}
class Row extends Base {get shown(){return super.n;}}
const a=new Row(),b=new Row();const write=a.set.bind(a);
@memo const shown={n:a.shown};const old=shown;b.set(4);write(2);
if(shown!==old)throw "receiver";write(3);if(shown.n!==uint8(3))throw "setter";`);
reactive('record-representation', records, `const o:any={v:NaN};@memo const selected={v:o.v};
const start=selected;o.v=NaN;if(start!==selected)throw "nan";
o.v=0;const positive=selected;o.v=-0;if(positive===selected)throw "sign";
o.v=decimal64.parse("1.0");const one=selected;o.v=decimal64.parse("1.00");
if(one===selected)throw "cohort";`);

// Compute fresh expectations from ordinary sequences. The live probes use
// the module operations and edit their original arrays through old aliases.
const queries = 'sec-reactive-queries';
const a = ['A', 'B'], b = ['C', 'D'];
const segments = () => [a.concat(b).join(''), a.concat(a).join('')];
const expectedSegments = [segments()];
a.unshift('X');
b[1] = 'Z';
expectedSegments.push(segments());
reactive('live-segments', queries, `const a=["A","B"],b=["C","D"];
const pair=view(a).concat([],b),twice=view(a).concat(a);
@memo const report=[pair.snapshot().join(""),twice.snapshot().join("")];
const before=report;a.unshift("X");b[1]="Z";
if(JSON.stringify([before,report])!=='${JSON.stringify(expectedSegments)}')throw "segments";`);
// Separate membership, reference identity and the coordinates of a logical
// sequence. These checks only need synchronous demands in the language.
reactive('mapped-identities', queries, `const xs=[2,1],q=view(xs).map(n=>({n}));
const keys=q.indexBy(row=>row),p=q[0];
if(!keys.has(keys[0])||q.take(1)[0]!==p)throw "cold";
p.n=9;xs.reverse();
if(q.at(-1)!==p||q[1].n!==9)throw "move";
xs.splice(1,1,2);if(q[1]===p||q[1].n!==2)throw "new placement";`);
reactive('mapped-demand', queries, `const q=view([1,2]).map(n=>{if(n===2)throw "hidden";return n});
if(q.length!==2||q.at(0)!==1||q[0]!==1||q.at(2)!==undefined)throw "point";
let failure;try{q.snapshot()}catch(e){failure=e}
if(failure!=="hidden")throw "full";`);
reactive('mapped-wide', queries, `const a:[].<uint8>=[7];let seq=view(a);
for(let i=0;i<63;i++)seq=seq.concat(seq);
const q=seq.map(n=>Number(n)+1);
if(String(q.length)!=="${String(2n ** 63n)}"||q.at(-1)!==8||q[0]!==8)throw "wide";
let refused=false;try{q.snapshot()}catch(e){refused=e instanceof RangeError}
if(!refused)throw "array limit";`);
reactive('validated-memo', queries, `const a=[1,2],b=[3];let min=0;
const q=view(a).concat(b).filter(x=>x>=min).take(1);
@memo const xs=q.snapshot();@memo const wrapper={xs};const before=wrapper;
min=1;b.push(4);if(wrapper!==before||q.snapshot()===xs)throw "reuse";
a.splice(0,1,1);if(wrapper===before)throw "new placement";`);
reactive('query-failure-interval', queries, `let bad=false;
const q=view([1]).filter(x=>{if(bad)throw "failed";return true});
@memo const rows=q.snapshot();const before=rows;
bad=true;bad=false;if(rows!==before)throw "not demanded";
bad=true;let failed;try{q.snapshot()}catch(e){failed=e}bad=false;
if(failed!=="failed"||rows===before)throw "repair";`);
reactive('live-filter', queries, `const a=[{n:0},{n:4}];let min=1;
const page=view(a).filter(x=>x.n>=min).map(x=>x.n).take(1);
@memo const n=page.at(0);
if(n!==4)throw "initial";a[0].n=2;if(n!==2)throw "row";min=3;if(n!==4)throw "external";
let refused=false;try{page[0]=9}catch(e){refused=e instanceof TypeError}
if(!refused||a[1].n!==4)throw "write";`);
reactive('live-order', queries, `const a=[{k:1,s:"A"},{k:2,s:"B"},{k:1,s:"C"}];
let order=(x,y)=>x-y;
const q=view(a).sortBy(x=>x.k,()=>order).map(x=>x.s);
@memo const text=q.snapshot().join("");
const values=[text];a.reverse();values.push(text);order=(x,y)=>y-x;values.push(text);
order=null;values.push(text);if(values.join()!=="ACB,CAB,BCA,CBA")throw "order";`);
reactive('live-contenders', queries, `const a=[{k:1},{k:1}];
const q=view(a).distinctBy(x=>x.k);@memo const rows=q.snapshot();
if(rows.length!==1||rows[0]!==a[0])throw "initial";a[1].k=2;
if(rows.length!==2)throw "loser";a[1].k=1;a.shift();if(rows[0]!==a[0])throw "winner";`);
reactive('live-lookup', queries, `const a=[1,2,1],b=[{id:2}];
const byId=view(b).indexBy(x=>x.id),matches=view(a).lookupBy(byId,x=>x);
@memo const result=matches.map(x=>x.id).snapshot().join("");
if(result!=="2"||byId.has(1))throw "miss";b.push({id:1});if(result!=="121")throw "fill";
b[0].id=1;let failed=false;try{void result}catch(e){failed=e instanceof TypeError}
if(!failed)throw "duplicate";b[0].id=3;if(result!=="11")throw "repair";`);
reactive('live-wide-order', queries, `const keys:[].<uint64>=[9007199254740993,9007199254740992];
const q=view(keys).distinctBy(x=>x).sortBy(x=>x);
if(q.map(x=>String(x)).snapshot().join()!=="9007199254740992,9007199254740993")throw "wide";`);
reactive('captured-evaluators', 'sec-reactive-captured-views', `let n=1,clicks=0;
const field=()=>n,handler=()=>()=>{clicks++};
@memo const instance={value:field(),fire:handler()};
const old=instance;n=2;
if(old.value!==1||instance.value!==2||clicks!==0)throw "capture";
instance.fire();if(clicks!==1)throw "event";`);

const history = 'sec-reactive-history';
const coverage = 'sec-reactive-coverage';
reactive('history-presence', history, `const o:any={};const j=Changes.open(o);
o.v=undefined;delete o.v;delete o.v;
const a=j.next().edits[0],b=j.next().edits[0];
if(!a.isNew||a.before.present||!Object.hasOwn(a.after,"value")||a.after.value!==undefined||
   !b.before.present||b.after.present||b.kind!=="UnsetOperation"||j.next()!==undefined)throw "presence";
j.close();j.close();if(j.next().kind!=="closed")throw "close";`);
reactive('history-cut', history, `const o={n:0};let j:any;
try{Changes.group(()=>{o.n=1;j=Changes.open(o);o.n=2;o.n=3;throw 4})}catch(e){if(e!==4)throw e}
const g=j.next();
if(j.baseline.definitions[0].fields[0].value!==1||g.base!==0||g.revision!==1||
   g.edits.length!==2||g.edits[0].before.value!==1||g.edits[1].after.value!==3)throw "cut";j.close();`);
reactive('history-detach', history, `const child={n:1};const root:any={a:child,b:child};
const j=Changes.open(root,{paths:true});child.n=2;delete root.a;delete root.b;child.n=3;
const e=j.next().edits[0];j.next();const last=j.next().edits[0];
if(e.paths.length!==2||e.before.value!==1||e.after.value!==2||e.owner!==last.before.ref||
   e.nextVersion!==last.before.version||j.next()!==undefined)throw "alias";j.close();`);
reactive('history-placement', history, `const a:[].<uint8>=[2,2];const j=Changes.open(a);
a.splice(0,1,2);const e=j.next().edits[0];
if(e.kind!=="SpliceOperation"||e.start!==0||e.removed[0].placement===e.inserted[0].placement)throw "identity";
a.length=4;const g=j.next().edits[0];if(g.inserted.length!==2||g.inserted[1].value!==0)throw "growth";j.close();`);
reactive('history-shrink', history, `const a=[1,2,3];Object.defineProperty(a,"1",{configurable:false});
const j=Changes.open(a);if(Reflect.defineProperty(a,"length",{value:0}))throw "locked";
const e=j.next().edits[0];if(e.start!==2||e.removed[0].value!==3||a.length!==2)throw "tail";j.close();`);
reactive('history-overflow', history, `const o={x:1};const j=Changes.open(o,{maxGroups:1});const k=Changes.open(o);
o.x=2;o.x=3;if(j.next().reason!=="overflow"||j.next().kind!=="closed"||k.next().revision!==1||
   k.next().revision!==2)throw "overrun";k.close();`);
reactive('history-path-siblings', history, `const parent:any={},leaf={n:0};
let shared:any=parent;
for(let i=0;i<18;i++)shared={a:shared,b:shared};
parent.back=shared;parent.first=leaf;parent.second=leaf;
const j=Changes.open({parent},{paths:true,maxBytes:65536});
leaf.n=1;const g=j.next();
if(g.kind!=="group"||JSON.stringify(g.edits[0].paths)!=='[["parent","first"],["parent","second"]]')throw "paths";
j.close();`);
reactive('history-path-overflow', history, `const leaf={n:0};let root:any=leaf;
for(let i=0;i<18;i++)root={a:root,b:root};
const j=Changes.open(root,{paths:true,maxBytes:65536}),other=Changes.open(root,{maxBytes:65536});
leaf.n=1;const g=j.next();
if(g.kind!=="gap"||g.reason!=="overflow"||j.next().kind!=="closed"||
   other.next().edits[0].after.value!==1||leaf.n!==1)throw "budget";
other.close();`);
reactive('history-version-cuts', history, `const item={v:0},rows=[item,item];
const j=Changes.open(rows);
Changes.group(()=>{item.v=1;rows.reverse();item.v=2;rows.pop()});
const b=j.baseline.definitions,e=j.next().edits;
if(b[0].fields[0].version!==0||b[1].version!==0||b[1].fields[0].value!==0||
   e.length!==4||e[1].removed[0].version!==1||e[1].inserted[1].version!==1||
   e[3].removed[0].version!==2||e[0].after.value!==1)throw "version";
j.close();`);
reactive('history-discovery-order', history, `const a:any=[];
a[1]={n:1};a[0]={n:0};
const j=Changes.open(a),d=j.baseline.definitions;
if(d[0].fields[0].ref!==2||d[1].fields[0].value!==0||d[2].fields[0].value!==1)throw "order";
const b:any=[];b[1]=a[0];b[0]={n:2};a.push(b);
const e=j.next().edits[0],f=e.definitions;
if(f.length!==2||f[0].id!==4||f[0].fields[0].ref!==5||f[0].fields[1].ref!==2||
   f[1].fields[0].value!==2)throw "new array";
j.close();`);
reactive('history-shift-attributes', history, `const a=[10,20,30,40,50];
Object.defineProperty(a,"1",{enumerable:false});
const j=Changes.open(a),base=j.baseline.definitions[0].fields;
a.shift();const g=j.next(),e=g.edits[0];
if(g.kind!=="group"||e.start!==0||e.removed.length!==3||e.inserted.length!==2||
   e.inserted[0].placement!==base[1].placement||!e.inserted[0].enumerable||
   e.inserted[1].placement!==base[2].placement||e.inserted[1].enumerable)throw "suffix";
a.reverse();const p=j.next().edits[0].inserted;
if(p[1].placement!==base[3].placement||p[1].enumerable||p[1].value!==40||
   !p[2].enumerable||base[1].enumerable)throw "destination";
j.close();`);
reactive('history-last-route', history, `const a:any={v:0},b:any={a};a.b=b;
const rows=[a,b],pins=[b],j=Changes.open({rows,pins},{paths:true}),k=Changes.open(rows);
Changes.group(()=>{rows.splice(0,2);a.v=1;pins.pop();a.v=2;rows.push(b);a.v=3});
const e=j.next().edits,r=k.next().edits;
if(e.length!==5||r.length!==3||e[0].physical!==r[0].physical||e[4].physical!==r[2].physical||
   JSON.stringify(e[1].paths)!=='[["pins","0","a"]]'||e[3].definitions.length!==2||
   e[3].definitions[1].fields[0].value!==2||e[4].before.value!==2||
   e[4].version!==2||r[2].version!==1)throw "cycle";
j.close();k.close();`);
reactive('history-reroute', history, `const leaf={v:0},array=[{leaf}];
const j=Changes.open(array,{paths:true});
leaf.v=1;array.splice(0,1,{other:leaf});leaf.v=2;
const first=j.next().edits[0],move=j.next().edits[0],last=j.next().edits[0];
if(first.owner!==last.owner||last.version!==first.nextVersion||move.definitions.length!==1||
   move.definitions[0].fields[0].ref!==first.owner||move.definitions[0].fields[0].version!==1||
   JSON.stringify(last.paths)!=='[["0","other"]]')throw "continuous";
j.close();`);
reactive('history-window-sort', history, `const a:[].<uint8>=[9,3,1,1,2,8];
const w=a.window.<4>(1),j=Changes.open(a),b=j.baseline.definitions[0].fields;
w.sort((x,y)=>Number(x)-Number(y));
const e=j.next().edits[0];
if(e.kind!=="SpliceOperation"||e.start!==1||e.removed.length!==4||e.inserted.length!==4||
   !e.inserted.every((s,i)=>s.key===String(i+1)&&s.placement===b[[2,3,4,1][i]].placement)||
   Number(a[0])!==9||Number(a[5])!==8)throw "offset";
w.sort((x,y)=>Number(x)-Number(y));
if(j.next()!==undefined)throw "identity";
j.close();`);
reactive('history-ref-retirement', history, `const bank:[].<uint8>=[1,2];let ref live=bank[0];
const j=Changes.open({bank},{paths:true});live=3;bank.reserve(bank.capacity+1);
let failed=false;try{live=4}catch(e){failed=e instanceof TypeError}
bank[0]=5;const a=j.next().edits[0],b=j.next().edits[0];
if(!failed||a.paths[0][0]!=="bank"||a.after.value!==3||b.before.value!==3||
   b.after.value!==5||b.owner!==a.owner||j.next()!==undefined)throw "lifetime";
j.close();`);
reactive('coverage-inline', coverage, `value class Pixel {tone:uint8=3}
const a:[].<Pixel>=[new Pixel()];let ref live=a[0];const copy=a[0];const j=Changes.open(a);
live.tone=5;copy.tone=6;const e=j.next().edits[0];
if(e.key!=="0"||e.before.inline.fields[0].value!==3||e.after.inline.fields[0].value!==5||
   j.next()!==undefined)throw "owner";j.close();`);
reactive('coverage-backing', coverage, `const a:[2].<uint8>=[1,2];const j=Changes.open(a);
const v=new Uint8Array(a.buffer);v[0]=7;
if(j.next().kind!=="gap"||a[0]!==7)throw "storage";
let rejected=0;try{Changes.open(a)}catch(e){if(e instanceof TypeError)rejected++}
if(rejected!==1)throw "admission";`);

const spec = readFileSync(new URL('../spec.emu', import.meta.url), 'utf8');
assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
for (const c of cases) {
  assert(spec.includes(`id="${c.clause}"`), c.id);
  assert(c.modes.length && c.expected && (c.source || c.sources), c.id);
}
const corpus = JSON.stringify({ version: 1, cases }, null, 2) + '\n';
const [flag, path] = process.argv.slice(2);
if (flag === '--check') {
  if (path) assert(readFileSync(path, 'utf8') === corpus, 'Regenerate the reactive corpus');
  console.log(`Validated ${cases.length} reactive scenarios`);
} else if (flag) {
  writeFileSync(flag, corpus);
} else {
  process.stdout.write(corpus);
}
