import { test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { start, call, until, seatAndDeal } from './server-helpers.js';

const record = (s) => {
  s.aways = [];
  s.clears = [];
  s.on('away', (m) => s.aways.push(m));
  s.on('away:clear', (m) => s.clears.push(m));
};

test('your turn at a table you are not watching sends an away alert, cleared when the turn ends', async () => {
  const { users } = await start();
  const [a, b] = await users('Ana', 'Ben');
  [a, b].forEach(record);
  await seatAndDeal([a, b]);
  const bySeat = [a, b];
  const turn = bySeat[a.latest.turnSeat];
  const other = turn === a ? b : a;
  await call(other, 'lobby:open', {}); // looking at the lobby, not the table
  await until(() => turn.aways.length === 1);
  const m = turn.aways[0];
  assert.deepEqual([m.tableId, m.tableName, m.kind], [1, 'Main table', 'turn']);
  assert.ok(m.endsIn > 0);
  assert.equal(other.aways.length, 0);
  assert.equal((await call(turn, 'act', { type: 'chaal', seq: turn.latest.seq })).ok, true);
  await until(() => turn.clears.length === 1);
  assert.deepEqual(turn.clears[0], { tableId: 1 });
  await until(() => other.aways.length === 1); // the turn moved on to them
});

test('a side-show request aimed at you sends an away alert', async () => {
  const { users } = await start();
  const [a, b, c] = await users('Ana', 'Ben', 'Cy');
  const all = [a, b, c];
  all.forEach(record);
  await seatAndDeal(all);
  for (const s of all) await call(s, 'act', { type: 'see' });
  await until(() => all.every((s) => s.latest.seats.every((x) => !x || x.seen)));
  const from = a.latest.turnSeat;
  const to = (from + 2) % 3; // previous active seat
  await call(all[from], 'act', { type: 'sideshow', seq: all[from].latest.seq });
  await until(() => all[to].aways.some((m) => m.kind === 'sideshow'));
  const m = all[to].aways.find((x) => x.kind === 'sideshow');
  assert.equal(m.fromName, ['Ana', 'Ben', 'Cy'][from]);
  assert.equal(m.tableName, 'Main table');
  assert.ok(m.endsIn > 0 && m.endsIn <= 500);
});

test('the end of a hand, and the table closing after it, clear the alert once', async () => {
  const { users, app } = await start();
  const [a, b] = await users('Ana', 'Ben');
  [a, b].forEach(record);
  const { tableId } = await call(a, 'table:create', { name: 'Gone' });
  await call(a, 'table:open', { tableId });
  await call(b, 'table:open', { tableId });
  await seatAndDeal([a, b]);
  const turn = [a, b][a.latest.turnSeat];
  await until(() => turn.aways.length === 1);
  app.tables.requestClose(tableId); // waits for the hand to end
  await call(turn, 'act', { type: 'pack', seq: turn.latest.seq });
  await until(() => !app.tables.get(tableId));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(turn.clears, [{ tableId }]);
  assert.equal(turn.aways.length, 1);
});

test('a socket that connects while an alert is open gets it again', async () => {
  const { register, sock, base } = await start();
  const [ta, tb] = await Promise.all(['Ana', 'Ben'].map(async (n) => (await register(n)).token));
  const a = await sock(ta);
  const b = await sock(tb);
  [a, b].forEach(record);
  await seatAndDeal([a, b]);
  const [turn, token] = a.latest.turnSeat === 0 ? [a, ta] : [b, tb];
  await until(() => turn.aways.length === 1);
  // Listen before connecting: the alert comes with the connection.
  const fresh = connect(base, { auth: { token }, transports: ['websocket'], forceNew: true });
  record(fresh);
  try {
    await until(() => fresh.aways.length === 1);
    const m = fresh.aways[0];
    assert.deepEqual([m.tableId, m.tableName, m.kind], [1, 'Main table', 'turn']);
    assert.ok(m.endsIn > 0 && m.endsIn <= turn.aways[0].endsIn);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(turn.aways.length, 1); // the socket already told isn't told again
  } finally {
    fresh.close();
  }
});
