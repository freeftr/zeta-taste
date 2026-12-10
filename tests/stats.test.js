import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohortStale, profileKey, statsProfile, tagsKey, uploadDue, watchLevel } from '../src/core/stats.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const id = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('본 시간은 세 구간으로만 올린다', () => {
  assert.equal(watchLevel(60), 1);
  assert.equal(watchLevel(599), 1);
  assert.equal(watchLevel(600), 2);
  assert.equal(watchLevel(3599), 2);
  assert.equal(watchLevel(3600), 3);
});

test('프로필은 즐겨 보는 태그 순서와 오래 본 작품만 담는다', () => {
  const plays = {
    [id(1)]: { seconds: 4000 },
    [id(2)]: { seconds: 700 },
    // 눌러만 본 작품, 지워진 작품, 아직 작품을 모르는 대화방은 올리지 않는다.
    [id(3)]: { seconds: 30 },
    [id(4)]: { seconds: 5000 },
    'room:abc': { seconds: 9000 },
  };
  const plots = {
    [id(1)]: { tags: ['늑대', '인외'] },
    [id(2)]: { tags: ['학원'] },
    [id(3)]: { tags: ['늑대'] },
    [id(4)]: { tags: ['늑대'], gone: true },
  };
  const profile = statsProfile(plays, plots);
  assert.deepEqual(profile.plots, [{ id: id(1), level: 3 }, { id: id(2), level: 2 }]);
  assert.equal(profile.tags[0], '늑대');
  assert.deepEqual(Object.keys(profile), ['tags', 'plots']);
});

test('태그와 작품은 다섯 개까지만 올리고, 서버가 받지 않는 모양의 태그는 뺀다', () => {
  const plays = {};
  const plots = {};
  for (let n = 1; n <= 8; n++) {
    plays[id(n)] = { seconds: 100 * n };
    plots[id(n)] = { tags: [`태그${n}`] };
  }
  plots[id(8)].tags = ['띄어 쓴 태그'];
  const profile = statsProfile(plays, plots);
  assert.equal(profile.tags.length, 5);
  assert.ok(!profile.tags.includes('띄어 쓴 태그'));
  assert.equal(profile.plots.length, 5);
  assert.equal(profile.plots[0].id, id(8));
});

test('취향을 아직 모르면 프로필이 없다', () => {
  assert.equal(statsProfile({}, {}), null);
  assert.equal(statsProfile({ [id(1)]: { seconds: 500 } }, {}), null);
});

test('프로필이 바뀌어도 하루에 한 번만 올리고, 그대로여도 한 달에 한 번은 올린다', () => {
  const key = profileKey({ tags: ['늑대'], plots: [] });
  const other = profileKey({ tags: ['학원'], plots: [] });
  assert.equal(uploadDue(null, key, 0), true);
  assert.equal(uploadDue({ key, at: 0 }, other, DAY - 1), false);
  assert.equal(uploadDue({ key, at: 0 }, other, DAY), true);
  assert.equal(uploadDue({ key, at: 0 }, key, 29 * DAY), false);
  assert.equal(uploadDue({ key, at: 0 }, key, 30 * DAY), true);
});

test('받아 둔 집계는 여섯 시간 쓰고, 실패했거나 태그가 바뀌면 십 분 뒤 다시 읽는다', () => {
  const tags = tagsKey({ tags: ['늑대', '인외'] });
  assert.equal(cohortStale(null, tags, DAY), true);
  const fresh = { cohortFor: tags, checkedAt: 0, failed: false };
  assert.equal(cohortStale(fresh, tags, 6 * HOUR - 1), false);
  assert.equal(cohortStale(fresh, tags, 6 * HOUR), true);
  assert.equal(cohortStale(fresh, '학원', 9 * MIN), false);
  assert.equal(cohortStale(fresh, '학원', 10 * MIN), true);
  assert.equal(cohortStale({ ...fresh, failed: true }, tags, 10 * MIN), true);
});
