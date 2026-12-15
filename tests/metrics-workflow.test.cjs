const test = require('node:test');
const assert = require('node:assert/strict');
const {nodes, connections} = require('../workflows/metrics-workflow.json');
const render = new Function('$', '$input', nodes.find(n => n.name === 'Dashboard').parameters.jsCode);
function visit(runs, rows = [], issues = []) {
  const sources = {
    'Read Runner Dispatches': {all: () => rows.map(json => ({json}))},
    'Runner History': {first: () => ({json: {runs}})}
  };
  return render(name => sources[name], {all: () => issues.map(issue => ({json:{body:[issue]}}))})[0].json.html;
}
const run = (issue_id,status,seconds,questions=0) => ({issue_id,status,seconds,questions,run_id:String(issue_id)+status});

test('each GET reads all sources and returns uncached HTML', () => {
  assert.equal(nodes[0].parameters.httpMethod,'GET');
  for (const [i,node] of nodes.slice(1).entries())
    assert.equal(connections[nodes[i].name].main[0][0].node,node.name);
  assert.ok(nodes.at(-1).parameters.options.responseHeaders.entries.some(h => h.name==='Cache-Control' && h.value==='no-store'));
  const runs = [];
  assert.match(visit(runs), /Ingen opgaver endnu/);
  runs.push(run(1,'Done',120),run(2,'Question',60,2),run(2,'Done',120),run(3,'Stuck',60),run(4,'Question',30,1));
  const html = visit(runs);
  assert.equal(html.match(/<article>/g).length,4);
  assert.match(html,/Første forsøg<strong>1<\/strong><small>33 % af 3/);
  assert.match(html,/Spørgsmål<strong>3/);
  assert.match(html,/Stuck<strong>1/);
  assert.match(html,/Gennemsnitstid<strong>2 min/);
  assert.match(html,/#2 <\/td><td>Done<\/td><td>2<\/td>\s*<td><i style="width:100%"><\/i>3 min/);
});

test('processed dispatches, GitHub overrides, escaped titles and incomplete timing', () => {
  const html = visit([run(1,'Done',null),run(2,'Done',null)], [
    {id:1,issue_number:1,run_id:'1Done',result_processed:true,status:'Stuck',
     createdAt:'2026-01-01T10:00:00Z',updatedAt:'2026-01-01T10:04:00Z'}
  ], [{number:2,title:'<script>',labels:[{name:'Stuck'}]}]);
  assert.match(html,/Stuck<strong>2/);
  assert.match(html,/≈ 4 min/);
  assert.match(html,/Gennemsnitstid<strong>4 min/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/<td>—<\/td>/);
});
