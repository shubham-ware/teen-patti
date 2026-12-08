import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { buildView } from '../server/game/view.js';

// 4 seated players u0..u3; collects the vote events.
function voteSetup(n = 4) {
  const s = setup(n);
  const results = [];
  s.table.on('event', (e) => { if (e.type === 'modeVoteResult') results.push(e); });
  const persisted = [];
  s.table.on('modeId', (id) => persisted.push(id));
  return { ...s, results, persisted };
}

test('requester is yes; 3 of 4 yes passes early and sets the next mode', () => {
  const { table, results, persisted, events } = voteSetup();
  table.proposeMode('u0', 'muflis');
  assert.equal(events.find((e) => e.type === 'modeVote').modeName, 'Muflis');
  assert.equal(table.vote.yes.has('u0'), true);
  assert.equal(table.vote.eligible.length, 4);
  table.voteMode('u1', true);
  assert.equal(results.length, 0);
  table.voteMode('u2', true);
  assert.equal(results.length, 1);
  assert.equal(results[0].outcome, 'passed');
  assert.equal(results[0].yes, 3);
  assert.equal(table.modeId, 'muflis');
  assert.equal(table.hand.modeId, 'classic'); // the hand in play is untouched
  assert.equal(table.vote, null);
  assert.deepEqual(persisted, ['muflis']);
});

test('exactly half yes fails', () => {
  const { table, results } = voteSetup();
  table.proposeMode('u0', 'muflis');
  table.voteMode('u1', true);
  table.voteMode('u2', false);
  assert.equal(results.length, 0);
  table.voteMode('u3', false);
  assert.equal(results[0].outcome, 'failed');
  assert.equal(results[0].no, 2);
  assert.equal(table.modeId, 'classic');
  assert.equal(table.vote, null);
});

test('silence is no: time runs out → failed, requester in cooldown 2 minutes', () => {
  const { table, clock, results } = voteSetup();
  table.proposeMode('u0', 'ak47');
  clock.advance(9999);
  assert.equal(results.length, 0);
  clock.advance(1);
  assert.equal(results[0].outcome, 'failed');
  assert.equal(table.modeId, 'classic');
  assert.throws(() => table.proposeMode('u0', 'ak47'), /Wait 120 seconds before asking again/);
  assert.equal(buildView(table, 'u0').me.modeRequest.cooldownEndsIn, 120000);
  assert.equal(buildView(table, 'u0').me.modeRequest.allowed, false);
  clock.advance(120000);
  table.proposeMode('u0', 'ak47');
  assert.equal(table.vote.modeId, 'ak47');
  assert.equal(buildView(table, 'u1').me.modeRequest.cooldownEndsIn, null);
});

test('sitting out at the start: not eligible; sitting down mid-vote: cannot vote', () => {
  const { table } = voteSetup();
  table.setSittingOut('u3', true);
  assert.deepEqual(buildView(table, 'u3').me.modeRequest, { allowed: false, cooldownEndsIn: null });
  assert.throws(() => table.proposeMode('u3', 'muflis'), /Sit in/);
  table.proposeMode('u0', 'muflis');
  assert.equal(table.vote.eligible.length, 3);
  assert.throws(() => table.voteMode('u3', true), /cannot vote/);
  table.sit('late', 'Late', 1000, 5);
  assert.throws(() => table.voteMode('late', true), /cannot vote/);
  assert.equal(buildView(table, 'late').me.vote.canVote, false);
  table.voteMode('u1', false);
  assert.throws(() => table.voteMode('u1', true), /already voted/);
});

test('requester leaving cancels without cooldown; a voter leaving counts as no', () => {
  const { table, results } = voteSetup();
  table.proposeMode('u0', 'muflis');
  table.stand('u0');
  assert.equal(results[0].outcome, 'cancelled');
  assert.equal(table.vote, null);
  assert.equal(table.cooldownLeft('u0'), 0);

  // u0 is leaving (hand in play), so the next vote's eligible voters are u1, u2, u3
  table.proposeMode('u2', 'ak47');
  assert.deepEqual(table.vote.eligible, ['u1', 'u2', 'u3']);
  table.voteMode('u1', true); // 2 of 3 would already pass; so check the pass first
  assert.equal(results[1].outcome, 'passed');
  assert.equal(table.modeId, 'ak47');

  table.modeId = 'classic';
  table.proposeMode('u3', 'muflis'); // eligible u1, u2, u3
  table.voteMode('u2', false);
  assert.equal(table.vote.no.size, 1);
  // a voter who stands moves to no (and would leave yes if they had voted yes): re-resolved at once
  table.stand('u1');
  assert.equal(results[2].outcome, 'failed'); // no: u2 and u1 = 2 of 3 eligible
  assert.equal(results[2].no, 2);
  assert.equal(results[2].yes, 1);
  assert.equal(table.modeId, 'classic');
  assert.equal(table.cooldownLeft('u3'), 120000);
});

test('one vote at a time; disabled and current modes are refused; classic always enabled', () => {
  const { table } = voteSetup();
  assert.throws(() => table.proposeMode('u0', 'classic'), /already next/);
  table.setEnabledModes(['muflis']);
  assert.deepEqual(table.enabledModes.sort(), ['classic', 'muflis']);
  assert.throws(() => table.proposeMode('u0', 'joker'), /not available/);
  table.setEnabledModes([]);
  assert.deepEqual(table.enabledModes, ['classic']);
  table.setEnabledModes(['muflis', 'ak47']);
  table.proposeMode('u0', 'muflis');
  assert.throws(() => table.proposeMode('u1', 'ak47'), /already running/);
  assert.throws(() => table.proposeMode('spectator', 'ak47'), /Sit in/);
});

test('disabling the voted mode cancels the vote; disabling the next mode falls back to classic', () => {
  const { table, results, persisted, events } = voteSetup();
  table.proposeMode('u0', 'muflis');
  table.setEnabledModes(['ak47']);
  assert.equal(results[0].outcome, 'cancelled');
  assert.equal(table.vote, null);
  assert.equal(table.cooldownLeft('u0'), 0);

  table.modeId = 'ak47';
  table.setEnabledModes(['muflis']);
  assert.equal(table.modeId, 'classic');
  assert.deepEqual(persisted, ['classic']);
  const changed = events.find((e) => e.type === 'modeChanged');
  assert.deepEqual(changed, { type: 'modeChanged', modeId: 'classic', modeName: 'Classic', reason: 'disabled' });
});

test('view: spectators see the vote but cannot vote', () => {
  const { table } = voteSetup();
  assert.equal(buildView(table, 'u1').me.vote, null);
  assert.equal(buildView(table, 'u1').vote, null);
  table.proposeMode('u0', 'muflis');
  const spec = buildView(table, 'spectator');
  assert.deepEqual(spec.me.vote, { canVote: false, mine: null });
  assert.deepEqual(spec.me.modeRequest, { allowed: false, cooldownEndsIn: null });
  assert.deepEqual(spec.vote, { byName: 'User0', modeId: 'muflis', modeName: 'Muflis', eligible: 4, yes: 1, no: 0, endsIn: 10000 });
  assert.deepEqual(buildView(table, 'u0').me.vote, { canVote: false, mine: 'yes' });
  assert.deepEqual(buildView(table, 'u1').me.vote, { canVote: true, mine: null });
  assert.equal(buildView(table, 'u1').me.modeRequest.allowed, false); // a vote is running
  table.voteMode('u1', false);
  assert.deepEqual(buildView(table, 'u1').me.vote, { canVote: false, mine: 'no' });
});

test('view: mode is the hand\'s; nextMode shows a pending change', () => {
  const { table } = voteSetup();
  assert.equal(buildView(table, 'u0').mode.id, 'classic');
  assert.equal(buildView(table, 'u0').nextMode, null);
  assert.equal(buildView(table, 'u0').modes.length, 4);
  table.modeId = 'muflis';
  const v = buildView(table, 'u0');
  assert.equal(v.mode.id, 'classic');
  assert.equal(v.nextMode, 'muflis');
});

test('a voter who voted yes and then stands is moved to no', () => {
  const { table } = voteSetup();
  table.proposeMode('u0', 'muflis');
  table.voteMode('u1', true);
  table.stand('u1');
  assert.equal(table.vote.yes.has('u1'), false);
  assert.equal(table.vote.no.has('u1'), true);
  assert.equal(table.vote.yes.size, 1);
});

test('a leaving player cannot ask for a mode vote', () => {
  const { table } = voteSetup();
  table.stand('u0'); // hand in play: flagged as leaving, still seated
  assert.equal(buildView(table, 'u0').me.modeRequest.allowed, false);
  assert.throws(() => table.proposeMode('u0', 'muflis'), /Sit in/);
  assert.equal(table.vote, null);
});

test('result events carry stayName; modeChanged carries modeName', () => {
  const { table, results, events } = voteSetup();
  table.proposeMode('u0', 'muflis');
  table.voteMode('u1', false);
  table.voteMode('u2', false);
  assert.equal(results[0].outcome, 'failed');
  assert.equal(results[0].stayName, 'Classic');
  table.voteCooldowns.clear();
  table.proposeMode('u0', 'muflis');
  table.voteMode('u1', true);
  table.voteMode('u2', true);
  assert.equal(results[1].outcome, 'passed');
  assert.equal(results[1].stayName, 'Muflis');
  table.setEnabledModes(['ak47']);
  assert.deepEqual(events.filter((e) => e.type === 'modeChanged').map((e) => [e.modeId, e.modeName]), [['classic', 'Classic']]);
});

test('a throwing persistence listener still announces the result and clears the vote', () => {
  const { table, results } = voteSetup();
  table.on('modeId', () => { throw new Error('db down'); });
  table.proposeMode('u0', 'muflis');
  table.voteMode('u1', true);
  assert.throws(() => table.voteMode('u2', true), /db down/);
  assert.equal(results.length, 1);
  assert.equal(results[0].outcome, 'passed');
  assert.equal(table.vote, null);
  assert.equal(table.modeId, 'muflis');
});

test('a throwing listener on admin disable still emits modeChanged', () => {
  const { table, events } = voteSetup();
  table.modeId = 'muflis';
  table.on('modeId', () => { throw new Error('db down'); });
  assert.throws(() => table.setEnabledModes(['ak47']), /db down/);
  assert.equal(events.filter((e) => e.type === 'modeChanged').length, 1);
});

test('constructor falls back to classic when the stored mode is not enabled', () => {
  const { table } = setup(2, { modeId: 'muflis', enabledModes: ['ak47'] });
  assert.equal(table.modeId, 'classic');
});
