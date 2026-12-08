// Lambda 함수 URL 진입점. POST 는 문구 만들기, GET 은 카카오톡 공유 페이지다.
//
// 문구 만들기:
// 1. 입력을 검사한다. 정해진 칸 밖의 값이나 너무 긴 값은 거절한다.
// 2. 같은 내용으로 만든 결과가 있으면 그대로 돌려준다.
// 3. 없으면 하루 한도를 확인하고 Claude 로 만든다.
// 4. 출력을 한 번 더 걸러 저장하고 돌려준다.
// 어느 단계에서든 실패하면 확장은 템플릿 문구로 보낸다.

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import {
  OutputSchema,
  RequestSchema,
  FOLLOW_SYSTEM_PROMPT,
  FollowOutputSchema,
  MAX_FOLLOW_LENGTH,
  SYSTEM_PROMPT,
  buildFollowMessage,
  buildUserMessage,
  cacheKey,
  checkLines,
} from './voice.js';
import { sharePage } from './share-page.js';

const TABLE = process.env.TABLE_NAME;
const KEY_PARAM = process.env.ANTHROPIC_KEY_PARAM;
const MODEL = process.env.MODEL ?? 'claude-haiku-5-5';
const DAILY_GLOBAL_LIMIT = Number(process.env.DAILY_GLOBAL_LIMIT ?? 500);
const DAILY_CLIENT_LIMIT = Number(process.env.DAILY_CLIENT_LIMIT ?? 20);
const DAILY_IP_LIMIT = Number(process.env.DAILY_IP_LIMIT ?? 40);
const CACHE_DAYS = 30;
// 생성에 실패한 내용은 하루 동안 다시 만들지 않는다. 같은 요청이 계속 돈을 쓰지 않게 한다.
const FAILURE_CACHE_DAYS = 1;
const FOLLOW_CACHE_DAYS = 1;

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ssm = new SSMClient({});
let client;

async function claude() {
  if (client) return client;
  const { Parameter } = await ssm.send(new GetParameterCommand({ Name: KEY_PARAM, WithDecryption: true }));
  // 확장은 15초에 끊고 Lambda 는 30초에 끝난다. 재시도 없이 12초 안에 끝내 그 안에 들어오게 한다.
  client = new Anthropic({ apiKey: Parameter.Value, maxRetries: 0, timeout: 12_000 });
  return client;
}

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const now = () => Math.floor(Date.now() / 1000);
const today = () => new Date().toISOString().slice(0, 10);

// 하루 요청 수를 하나 올린다. 한도를 넘으면 false.
async function take(counter, limit) {
  try {
    await db.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { pk: `quota#${today()}#${counter}` },
        UpdateExpression: 'ADD #n :one SET expiresAt = if_not_exists(expiresAt, :ttl)',
        ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
        ExpressionAttributeNames: { '#n': 'count' },
        ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': now() + 2 * 86400 },
      }),
    );
    return true;
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') return false;
    throw error;
  }
}

async function generate(plot) {
  const api = await claude();
  const response = await api.messages.parse({
    model: MODEL,
    max_tokens: 2000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildUserMessage(plot) }],
    output_config: { effort: 'low', format: zodOutputFormat(OutputSchema) },
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) return null;
  const { gender, speech, lines } = response.parsed_output;
  const passed = checkLines(lines);
  // 걸러서 두 개도 안 남으면 문구가 단조로워지니 템플릿을 쓰게 한다.
  if (passed.length < 2) return null;
  return { gender, speech, lines: passed, model: MODEL };
}

// 마지막 대사에서 이어지는 알림 한 줄을 만든다.
async function generateFollow(plot, follow) {
  const api = await claude();
  const response = await api.messages.parse({
    model: MODEL,
    max_tokens: 1000,
    system: FOLLOW_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildFollowMessage(plot, follow) }],
    output_config: { effort: 'low', format: zodOutputFormat(FollowOutputSchema) },
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) return null;
  const [line] = checkLines([response.parsed_output.line], MAX_FOLLOW_LENGTH);
  return line ? { line, model: MODEL } : null;
}

export async function handler(event) {
  const method = event.requestContext?.http?.method;
  if (method === 'GET') {
    return {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      body: sharePage(process.env.KAKAO_JS_KEY),
    };
  }
  if (method !== 'POST') return json(405, { error: 'method' });

  let input;
  try {
    input = RequestSchema.parse(JSON.parse(event.body ?? ''));
  } catch {
    return json(400, { error: 'invalid' });
  }

  const pk = `voice#${cacheKey(input.plot, input.follow)}`;
  const cached = await db.send(new GetCommand({ TableName: TABLE, Key: { pk } }));
  if (cached.Item) {
    return cached.Item.voice ? json(200, cached.Item.voice) : json(422, { error: 'unavailable' });
  }

  // 설치 ID, IP, 전체 순서로 본다. 앞 한도에 걸린 요청이 전체 한도를 깎지 않게 전체를 마지막에 둔다.
  const ip = event.requestContext.http.sourceIp ?? 'unknown';
  const allowed =
    (await take(`client#${input.clientId}`, DAILY_CLIENT_LIMIT)) &&
    (await take(`ip#${ip}`, DAILY_IP_LIMIT)) &&
    (await take('global', DAILY_GLOBAL_LIMIT));
  if (!allowed) return json(429, { error: 'limit' });

  let voice = null;
  try {
    voice = input.follow ? await generateFollow(input.plot, input.follow) : await generate(input.plot);
  } catch (error) {
    console.error('generate failed', error?.status ?? '', error?.message ?? error);
    return json(502, { error: 'upstream' });
  }

  // 이어 쓴 한 줄은 마지막 대사와 쉰 일수가 같을 때만 다시 쓰인다. 대화에서 나온 문장이라 오래 두지 않는다.
  const days = !voice ? FAILURE_CACHE_DAYS : input.follow ? FOLLOW_CACHE_DAYS : CACHE_DAYS;
  await db.send(new PutCommand({ TableName: TABLE, Item: { pk, voice, expiresAt: now() + days * 86400 } }));
  return voice ? json(200, voice) : json(422, { error: 'unavailable' });
}
