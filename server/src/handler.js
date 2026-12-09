// Lambda 함수 URL 진입점. POST 로 문구를 만든다.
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
// 이 모델은 생각을 기본으로 하고, 생각에 쓴 토큰도 이 상한에 들어간다. 문구는 짧지만 생각이 상한을 먼저 채워
// JSON 이 잘리지 않게 넉넉히 둔다. 길어지는 응답은 이 상한이 아니라 12초 시간 제한이 끊는다(502, 캐시하지 않음).
const MAX_TOKENS = 8000;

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

// 모델 출력이 스키마에 맞지 않으면 SDK 는 상태 코드가 없는 AnthropicError 를 던진다.
// 이것은 "이 작품으로는 못 만들었다"로 보고 null(422, 실패 캐시)로 돌린다. 연결 오류나 API 오류(APIError)는 502 로 둔다.
async function parse(request) {
  try {
    return await (await claude()).messages.parse(request);
  } catch (error) {
    if (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)) {
      console.warn('structured output parse failed', error.message);
      return null;
    }
    throw error;
  }
}

// 출력이 토큰 상한에서 잘렸으면 "못 만드는 작품"이 아니라 잠깐의 실패다. 던져서 502 로 내보내고 실패 캐시에 남기지 않는다.
function assertComplete(response) {
  if (response?.stop_reason === 'max_tokens') throw new Error('output truncated at max_tokens');
}

async function generate(plot) {
  const response = await parse({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildUserMessage(plot) }],
    output_config: { effort: 'low', format: zodOutputFormat(OutputSchema) },
  });
  assertComplete(response);
  if (!response || response.stop_reason === 'refusal' || !response.parsed_output) return null;
  const { gender, speech, lines } = response.parsed_output;
  const passed = checkLines(lines);
  // 걸러서 두 개도 안 남으면 문구가 단조로워지니 템플릿을 쓰게 한다.
  if (passed.length < 2) return null;
  return { gender, speech, lines: passed, model: MODEL };
}

// 마지막 대사에서 이어지는 알림 한 줄을 만든다.
async function generateFollow(plot, follow) {
  const response = await parse({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: FOLLOW_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: buildFollowMessage(plot, follow) }],
    output_config: { effort: 'low', format: zodOutputFormat(FollowOutputSchema) },
  });
  assertComplete(response);
  if (!response || response.stop_reason === 'refusal' || !response.parsed_output) return null;
  const [line] = checkLines([response.parsed_output.line], MAX_FOLLOW_LENGTH);
  return line ? { line, model: MODEL } : null;
}

// 문구가 있으면 200, 만들지 못했으면(null) 422 로 답한다.
const reply = (voice) => (voice ? json(200, voice) : json(422, { error: 'unavailable' }));

export async function handler(event) {
  const method = event.requestContext?.http?.method;
  if (method !== 'POST') return json(405, { error: 'method' });

  let input;
  try {
    input = RequestSchema.parse(JSON.parse(event.body ?? ''));
  } catch {
    return json(400, { error: 'invalid' });
  }

  const pk = `voice#${cacheKey(input.plot, input.follow)}`;
  const cached = await db.send(new GetCommand({ TableName: TABLE, Key: { pk } }));
  // 캐시의 voice: null 은 생성 실패를 FAILURE_CACHE_DAYS 동안 기억해 둔 것이다.
  // DynamoDB 는 만료된 항목을 며칠 늦게 지울 수 있다. 만료 시각을 직접 보고, 지났으면 없는 것으로 친다.
  if (cached.Item && (cached.Item.expiresAt ?? Infinity) > now()) return reply(cached.Item.voice);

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
  // 저장에 실패해도 이미 한도와 생성 비용을 쓴 결과라 버리지 않고 돌려준다. 다음 요청이 다시 만들 뿐이다.
  try {
    await db.send(new PutCommand({ TableName: TABLE, Item: { pk, voice, expiresAt: now() + days * 86400 } }));
  } catch (error) {
    console.error('cache put failed', error?.name ?? '', error?.message ?? error);
  }
  return reply(voice);
}
