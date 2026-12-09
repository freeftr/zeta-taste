// 취향 통계 Lambda 의 진입점. DynamoDB 로 저장소를 만들어 stats-handler.js 에 넘긴다.
//
// 표 하나에 네 가지 항목을 둔다. 키는 pk 와 sk 다.
//   client#{설치 ID} / profile     그 설치의 프로필 { tags, plots, updatedAt }
//   total / total                  참여자 수 { n }
//   tag#{태그} / count             그 태그를 즐겨 보는 사람 수 { n }
//   tag#{태그} / plot#{작품 ID}    그 가운데 이 작품을 오래 본 사람 수와 본 정도 { n, score }
//   quota#{날짜}#{이름} / count    하루 요청 수. expiresAt 이 지나면 DynamoDB 가 지운다
// 태그 하나의 사람 수와 작품들이 같은 pk 에 있어서 질의 한 번으로 함께 읽는다.

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { makeHandler } from './stats-handler.js';

const TABLE = process.env.TABLE_NAME;
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const profileKey = (clientId) => ({ pk: `client#${clientId.toLowerCase()}`, sk: 'profile' });

// 여러 쪽에 걸친 결과를 끝까지 읽는다.
async function all(Command, input) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await client.send(new Command({ ...input, ExclusiveStartKey }));
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

const db = {
  async getProfile(clientId) {
    const { Item } = await client.send(new GetCommand({ TableName: TABLE, Key: profileKey(clientId) }));
    return Item ? { tags: Item.tags, plots: Item.plots, updatedAt: Item.updatedAt } : null;
  },

  // 프로필 쓰기와 집계 더하기를 한 트랜잭션으로 묶는다. 도중에 실패해 집계만 어긋나는 일이 없다.
  // 프로필은 읽었을 때와 같을 때만 바꾼다. 같은 설치의 요청이 겹쳐 집계에 두 번 더해지지 않게 한다.
  async apply({ clientId, prev, next, changes }) {
    const unchanged = prev
      ? { ConditionExpression: 'updatedAt = :read', ExpressionAttributeValues: { ':read': prev.updatedAt } }
      : { ConditionExpression: 'attribute_not_exists(pk)' };
    const profile = next
      ? { Put: { TableName: TABLE, Item: { ...profileKey(clientId), ...next }, ...unchanged } }
      : { Delete: { TableName: TABLE, Key: profileKey(clientId), ...unchanged } };
    const counters = changes.map(({ pk, sk, n, score }) => ({
      Update: {
        TableName: TABLE,
        Key: { pk, sk },
        UpdateExpression: 'ADD #n :n, #score :score',
        ExpressionAttributeNames: { '#n': 'n', '#score': 'score' },
        ExpressionAttributeValues: { ':n': n, ':score': score },
      },
    }));
    try {
      await client.send(new TransactWriteCommand({ TransactItems: [profile, ...counters] }));
    } catch (error) {
      if (error.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed') {
        throw Object.assign(new Error('profile changed'), { name: 'Conflict' });
      }
      throw error;
    }
  },

  async read(tags) {
    const [total, ...rows] = await Promise.all([
      client.send(new GetCommand({ TableName: TABLE, Key: { pk: 'total', sk: 'total' } })),
      ...tags.map((t) =>
        all(QueryCommand, { TableName: TABLE, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `tag#${t}` } }),
      ),
    ]);
    const perTag = {};
    tags.forEach((t, i) => {
      perTag[t] = {
        count: rows[i].find((item) => item.sk === 'count')?.n ?? 0,
        plots: rows[i].filter((item) => item.sk.startsWith('plot#')).map((item) => ({ id: item.sk.slice(5), n: item.n ?? 0, score: item.score ?? 0 })),
      };
    });
    return { total: total.Item?.n ?? 0, perTag };
  },

  // 하루 요청 수를 하나 올린다. 한도를 넘으면 false.
  async take(counter, limit) {
    const day = new Date().toISOString().slice(0, 10);
    try {
      await client.send(
        new UpdateCommand({
          TableName: TABLE,
          Key: { pk: `quota#${day}#${counter}`, sk: 'count' },
          UpdateExpression: 'ADD #n :one SET expiresAt = if_not_exists(expiresAt, :ttl)',
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          ExpressionAttributeNames: { '#n': 'n' },
          ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': Math.floor(Date.now() / 1000) + 2 * 86400 },
        }),
      );
      return true;
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  },

  // 표 전체를 훑는다. 하루 한 번만 돌고, 참여자가 아주 많아지면 갱신 시각으로 찾는 색인을 따로 둬야 한다.
  async staleProfiles(before) {
    const items = await all(ScanCommand, {
      TableName: TABLE,
      FilterExpression: 'sk = :profile AND updatedAt < :before',
      ExpressionAttributeValues: { ':profile': 'profile', ':before': before },
    });
    return items.map((item) => ({ clientId: item.pk.slice('client#'.length), tags: item.tags, plots: item.plots, updatedAt: item.updatedAt }));
  },
};

export const handler = makeHandler(db);
