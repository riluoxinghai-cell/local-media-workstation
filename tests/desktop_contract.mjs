import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createWorkstationBridge } from '../frontend/src/services/bridge.js';
import { validateDirectoryPair } from '../frontend/src/data/contract.js';

const read = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url)));
const { cases } = read('desktop.json');
const { jobs } = read('jobs.json');
const snapshot = scenario => structuredClone(cases.find(
  c => c.method === 'getSnapshot' && c.scenario === scenario
).result);

function setup(t, api) {
  const previous = globalThis.window;
  globalThis.window = {workstationBridge: api};
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  return createWorkstationBridge();
}

test('synthetic calls reference registered jobs, types and error fields', () => {
  for (const {method, args, result} of cases) {
    if (method === 'getSnapshot') assert.deepEqual(args, []);
    const id = ['resolveReview', 'retryJob'].includes(method) ? args[0] : args[0]?.job_id;
    if (id) {
      const job = jobs.find(j => j.job_id === id);
      assert.ok(job, method);
      if (args[0]?.kind && args[0].kind !== 'source')
        assert.ok(job.artifacts.some(a => a.type === args[0].kind));
    }
    if (result.error) {
      assert.ok(result.error.error_code && result.error.message);
      assert.equal(typeof result.error.retryable, 'boolean');
    }
  }
});

test('B0-1 resolve dot segments before comparing both directory orders', () => {
  for (const [a,b,valid] of [
    ['C:/demo/in','C:/demo/out/../in',false],
    ['C:/demo/in','C:/demo/out/../IN/previews',false],
    ['C:/demo/in','C:/demo/in/../inbox',true],
    ['C:/demo/in','C:/demo/inbox',true]
  ]) {
    assert.equal(validateDirectoryPair(a,b).valid,valid);
    assert.equal(validateDirectoryPair(b,a).valid,valid);
  }
});

test('B0-2 preserve unavailable history and block opening expired outputs', async t => {
  let calls = 0;
  const bridge = setup(t, {
    getSnapshot: async () => snapshot('expiredPreview'),
    openOutput: async () => { calls++; return {opened:true}; }
  });
  const [job] = (await bridge.getSnapshot()).snapshot.jobs;
  assert.equal(job.artifact_state,'unavailable');
  assert.equal(job.status,'completed');
  await assert.rejects(bridge.openOutput(job,job.artifacts[0]));
  assert.equal(calls,0);
});

for (const scenario of ['emptyCapabilities','missingCapabilities','invalidCapabilities','snapshotError']) {
  test('B0-3 revoke old watcher access on ' + scenario, async t => {
    let calls = 0, raw = snapshot();
    const bridge = setup(t, {
      getSnapshot: async () => raw,
      toggleWatcher: async () => { calls++; return {running:true,state:'running'}; }
    });
    assert.equal((await bridge.getSnapshot()).capabilities.canControlWatcher,true);
    raw = snapshot(scenario);
    if (raw.error) {
      try {
        const answer = await bridge.getSnapshot();
        assert.equal(answer.snapshot.error?.error_code,raw.error.error_code);
      } catch (err) {
        assert.match(err.message,/读取任务失败|unavailable/);
      }
    } else {
      await bridge.getSnapshot();
    }
    assert.equal(bridge.getCapabilities().canControlWatcher,false);
    await assert.rejects(bridge.toggleWatcher(true));
    assert.equal(calls,0);
  });
}

test('B0-3 declaration alone cannot enable a missing method', async t => {
  const bridge = setup(t,{getSnapshot:async () => snapshot()});
  assert.equal((await bridge.getSnapshot()).capabilities.canControlWatcher,false);
  await assert.rejects(bridge.toggleWatcher(true));
});

test('B0-4 getSnapshot receives no directory argument', async t => {
  const calls = [];
  const bridge = setup(t,{getSnapshot: async (...args) => { calls.push(args); return snapshot(); }});
  await bridge.getSnapshot();
  await bridge.getSnapshot();
  assert.deepEqual(calls,[[],[]]);
});

test('start, stop and worker_busy use real confirmation fields', async t => {
  const commands = cases.filter(c => c.method === 'toggleWatcher');
  const bridge = setup(t,{
    getSnapshot: async () => snapshot(),
    toggleWatcher: async (...args) => {
      const request = commands.shift();
      assert.deepEqual(args,request.args);
      return request.result;
    }
  });
  assert.equal((await bridge.getSnapshot()).watcherRunning,false);
  assert.equal((await bridge.toggleWatcher(true)).watcherRunning,true);
  assert.equal((await bridge.toggleWatcher(false)).watcherRunning,false);
  await assert.rejects(bridge.toggleWatcher(true), /输出目录已被占用/);
  assert.equal(commands.length,0);
});

test('an old desktop request cannot grant control after a mode switch', async t => {
  let finish;
  const bridge = setup(t,{getSnapshot:() => new Promise(resolve => { finish = resolve; })});
  const pending = bridge.getSnapshot();
  bridge.setMode('http');
  finish(snapshot());
  await assert.rejects(pending,/连接已切换/);
  assert.equal(bridge.getCapabilities().canControlWatcher,false);
  assert.equal((await bridge.getWatcherInfo()).watcherRunning,null);
});

test('open requests carry only registration keys and require opened=true', async t => {
  const job = jobs.find(j => j.input_ref === 'photo_ok.png');
  const requests = [];
  let response = {path:'C:/Synthetic/path'};
  const open = async payload => { requests.push(payload); return response; };
  const bridge = setup(t,{
    getSnapshot:async () => ({...snapshot(),jobs:[job]}), openOutput:open, openSource:open
  });
  const [row] = (await bridge.getSnapshot()).snapshot.jobs;
  await assert.rejects(bridge.openOutput(row,row.artifacts[0]));
  await assert.rejects(bridge.openSource(row));
  response = {opened:true};
  await bridge.openOutput(row,row.artifacts[0]);
  await bridge.openSource(row);
  const args = [{job_id:row.job_id,kind:'image_preview'},{job_id:row.job_id,kind:'source'}];
  assert.deepEqual(requests,[...args,...args]);
});

test('expired history hides cached media and disables both output buttons only', async t => {
  const { mountInspectorPanel } = await import('../frontend/src/components/inspectorPanel.js');
  const { normalizeJob } = await import('../frontend/src/data/contract.js');
  const row = normalizeJob(snapshot('expiredPreview').jobs[0]);
  row.artifacts[0].preview_url = 'data:image/png;base64,AA==';
  const nodes = [];
  const previous = globalThis.document;
  globalThis.document = {createElement(tag) {
    const node = {tag,style:{},classList:{add(){}},append(){},appendChild(){},addEventListener(){}};
    nodes.push(node);
    return node;
  }};
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  mountInspectorPanel(document.createElement('section'),{})({
    getState:() => ({selectedArtifactIndex:0,capabilities:{canOpenSource:true,canOpenOutput:true}}),
    getSelectedJob:() => row
  });
  assert.equal(nodes.some(n => n.tag === 'img'),false);
  assert.ok(nodes.some(n => n.textContent?.includes('预览已失效')));
  const buttons = nodes.filter(n => n.tag === 'button');
  for (const label of ['打开只读原件','打开已登记输出','打开产物'])
    assert.equal(buttons.find(n => n.textContent === label)?.disabled,label !== '打开只读原件');
});
