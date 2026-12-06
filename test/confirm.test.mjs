/**
 * A change is proposed first and happens only after a yes. POST /actions/<name> answers 202 needs_confirmation;
 * the command shows what will happen and asks; a yes (or --yes) sends POST /confirmations/<id> { decision:
 * "confirm" }, a no sends { decision: "cancel" } and ends with exit code 130. Nothing is ever confirmed unasked.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { cli, fakeApi, ok, refusal, terminal, piped, actionsBody, actionAnswer, proposal } = require('./helpers');

const CONFIRMATION = 'b5a3c1d2-1111-4222-8333-444455556666';
const DECIDE = `/confirmations/${CONFIRMATION}`;
const DEPLOYED = { deployment: { id: 77, status: 'building', environment: 'dev' } };

/** A server where deploy_product and promote_to_production propose, and a decision answers as the bridge does. */
async function deployApi(t) {
  return fakeApi(t, {
    'GET /actions': ok(actionsBody()),
    'POST /actions/deploy_product': proposal('deploy_product', CONFIRMATION),
    'POST /actions/promote_to_production': proposal('promote_to_production', CONFIRMATION, {
      title: 'Release My App to production',
      summary: 'What is on the test copy goes live.',
      facts: [{ label: 'Product', value: 'My App (my-app)' }],
    }),
    [`POST ${DECIDE}`]: (call) =>
      ok({
        data: {
          decision: call.body.decision,
          confirmation: {
            id: CONFIRMATION,
            title: 'Deploy My App to dev',
            status: call.body.decision === 'confirm' ? 'confirmed' : 'cancelled',
          },
          result: call.body.decision === 'confirm' ? DEPLOYED : null,
        },
      }),
  });
}

const decisions = (api) => api.made('POST', DECIDE).map((c) => c.body);
const SHOWN = [
  'Deploy My App to dev',
  'The latest code goes to the test copy.',
  '  Product: My App (my-app)',
  '  Environment: dev',
  '  Waits for an answer until: 2026-11-18T02:00:00.000Z',
  '',
].join('\n');

test('deploy, answered yes: the proposal is shown, then the confirmation is sent and its result printed', async (t) => {
  const api = await deployApi(t);
  const out = await cli(t, ['deploy', 'my-app'], { api, stdin: terminal('y\n') });
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(
    api.seen.map((c) => `${c.method} ${c.path}`),
    ['GET /actions', 'POST /actions/deploy_product', `POST ${DECIDE}`],
  );
  assert.deepEqual(api.seen[1].body, { input: { product_slug: 'my-app', environment: 'dev' } });
  assert.deepEqual(decisions(api), [{ decision: 'confirm' }]);
  assert.equal(out.stderr, `${SHOWN}Go ahead? [y/N] `);
  assert.equal(
    out.stdout,
    'Confirmed: Deploy My App to dev\ndeployment:\n  id: 77\n  status: building\n  environment: dev\n',
  );
});

test('deploy, answered no (or just Enter): exit 130, the proposal is cancelled on the server, nothing confirmed', async (t) => {
  for (const typed of ['n\n', '\n', 'maybe\n', 'yess\n']) {
    const api = await deployApi(t);
    const out = await cli(t, ['deploy', 'my-app'], { api, stdin: terminal(typed) });
    assert.equal(out.code, 130, JSON.stringify(typed));
    assert.equal(out.stdout, '');
    assert.deepEqual(decisions(api), [{ decision: 'cancel' }]);
    assert.match(out.stderr, /Go ahead\? \[y\/N\] error: Cancelled\. Nothing changed\.\n {2}code: CANCELLED\n$/);
  }
});

test('"yes" in any case is a yes', async (t) => {
  for (const typed of ['YES\n', 'Y\n', ' yes \n']) {
    const api = await deployApi(t);
    const out = await cli(t, ['deploy', 'my-app'], { api, stdin: terminal(typed) });
    assert.equal(out.code, 0, JSON.stringify(typed));
    assert.deepEqual(decisions(api), [{ decision: 'confirm' }]);
  }
});

test('the terminal closes before an answer: exit 130 and the proposal is cancelled', async (t) => {
  const api = await deployApi(t);
  const stdin = terminal();
  stdin.end();
  const out = await cli(t, ['deploy', 'my-app'], { api, stdin });
  assert.equal(out.code, 130);
  assert.deepEqual(decisions(api), [{ decision: 'cancel' }]);
});

test('--yes: no question, the proposal is still shown (on stderr) and the confirmation is sent', async (t) => {
  const api = await deployApi(t);
  const out = await cli(t, ['deploy', 'my-app', '--env', 'production', '--yes'], { api });
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(api.seen[1].body, { input: { product_slug: 'my-app', environment: 'production' } });
  assert.deepEqual(decisions(api), [{ decision: 'confirm' }]);
  assert.equal(out.stderr, SHOWN);
  assert.ok(!out.stderr.includes('Go ahead?'));
  assert.match(out.stdout, /^Confirmed: Deploy My App to dev\n/);
  assert.equal((await cli(t, ['deploy', 'my-app', '-y'], { api })).code, 0);
});

test('no terminal and no --yes (a script, CI): exit 1 saying to pass --yes; shown, cancelled, never confirmed', async (t) => {
  const api = await deployApi(t);
  const out = await cli(t, ['promote', 'my-app'], { api, stdin: piped('y\n') });
  assert.equal(out.code, 1);
  assert.equal(out.stdout, '');
  assert.match(
    out.stderr,
    /^Release My App to production\nWhat is on the test copy goes live\.\n {2}Product: My App \(my-app\)\n/,
  );
  assert.match(
    out.stderr,
    /error: This changes something and nobody is here to confirm it\. Nothing changed\.\n {2}code: USAGE\n {2}hint: Pass --yes\.\n$/,
  );
  assert.deepEqual(decisions(api), [{ decision: 'cancel' }], 'a "y" piped in is not a person saying yes');
});

test('--yes --json: stdout is the answer of the confirmation and nothing else, stderr is empty', async (t) => {
  const api = await deployApi(t);
  const out = await cli(t, ['promote', 'my-app', '--yes', '--json'], { api });
  assert.equal(out.code, 0);
  assert.equal(out.stderr, '');
  assert.deepEqual(JSON.parse(out.stdout), {
    data: {
      decision: 'confirm',
      confirmation: { id: CONFIRMATION, title: 'Deploy My App to dev', status: 'confirmed' },
      result: DEPLOYED,
    },
  });
  assert.deepEqual(api.made('POST', '/actions/promote_to_production')[0].body, { input: { product_slug: 'my-app' } });
});

test('--json at a terminal without --yes still asks (on stderr); a no leaves stdout empty', async (t) => {
  const api = await deployApi(t);
  const no = await cli(t, ['deploy', 'my-app', '--json'], { api, stdin: terminal('n\n') });
  assert.equal(no.code, 130);
  assert.equal(no.stdout, '');
  assert.equal(JSON.parse(no.stderr.split('[y/N] ')[1]).error.code, 'CANCELLED');
  const yes = await cli(t, ['deploy', 'my-app', '--json'], { api, stdin: terminal('y\n') });
  assert.equal(yes.code, 0);
  assert.equal(JSON.parse(yes.stdout).data.decision, 'confirm');
});

test('the generic "orkosi action" goes through the same confirmation', async (t) => {
  const api = await deployApi(t);
  const input = '{"product_slug":"my-app","environment":"dev"}';
  const declined = await cli(t, ['action', 'deploy_product', '--input', input], { api, stdin: terminal('n\n') });
  assert.equal(declined.code, 130);
  assert.deepEqual(decisions(api), [{ decision: 'cancel' }]);
  const confirmed = await cli(t, ['action', 'deploy_product', '--input', input, '--yes'], { api });
  assert.equal(confirmed.code, 0);
  assert.deepEqual(decisions(api), [{ decision: 'cancel' }, { decision: 'confirm' }]);
});

test('an action that needs no confirmation runs at once and never touches /confirmations', async (t) => {
  const api = await fakeApi(t, {
    'GET /actions': ok(actionsBody()),
    'POST /actions/list_domains': actionAnswer('list_domains', { ok: true, status: 'live' }),
  });
  const out = await cli(t, ['domains', 'list', 'my-app'], { api });
  assert.equal(out.code, 0);
  assert.equal(out.stdout, 'ok: true\nstatus: live\n');
  assert.equal(out.stderr, '');
  assert.equal(api.seen.filter((c) => c.path.startsWith('/confirmations')).length, 0);
});

test('the server refuses the confirmation (it expired): exit 1 with the API code; the change did not happen', async (t) => {
  const api = await deployApi(t);
  api.routes[`POST ${DECIDE}`] = refusal(
    410,
    'CONFIRMATION_EXPIRED',
    'This confirmation has expired. Ask again.',
    'req-exp',
  );
  const out = await cli(t, ['deploy', 'my-app', '--yes'], { api });
  assert.equal(out.code, 1);
  assert.equal(out.stdout, '');
  assert.match(
    out.stderr,
    /error: This confirmation has expired\. Ask again\.\n {2}code: CONFIRMATION_EXPIRED\n {2}status: 410\n {2}request id: req-exp\n$/,
  );
  assert.equal(decisions(api).length, 1, 'a confirmation is sent once, never again');
});

test('a proposal without an id cannot be confirmed: exit 1, nothing sent to /confirmations', async (t) => {
  const api = await fakeApi(t, {
    'GET /actions': ok(actionsBody()),
    'POST /actions/deploy_product': ok(
      { data: { action: 'deploy_product', result: { needs_confirmation: true } } },
      202,
    ),
  });
  const out = await cli(t, ['deploy', 'my-app', '--yes'], { api });
  assert.equal(out.code, 1);
  assert.match(out.stderr, /code: CONFIRMATION_MISSING/);
  assert.equal(api.seen.filter((c) => c.path.startsWith('/confirmations')).length, 0);
});

test('text in a proposal cannot recolour or rewrite the terminal', async (t) => {
  const api = await deployApi(t);
  const esc = String.fromCharCode(27);
  api.routes['POST /actions/deploy_product'] = proposal('deploy_product', CONFIRMATION, {
    title: `Deploy ${esc}[2K${esc}[31mMy App`,
    summary: `Nothing${String.fromCharCode(13)} to see${String.fromCharCode(7)}`,
    facts: [{ label: `Pro${esc}[1mduct`, value: `line one\nline two` }],
  });
  const out = await cli(t, ['deploy', 'my-app'], { api, stdin: terminal('n\n') });
  assert.ok(
    out.stderr.startsWith('Deploy My App\nNothing to see\n  Product: line one line two\n'),
    JSON.stringify(out.stderr),
  );
  assert.ok(!out.stderr.includes(esc));
});
