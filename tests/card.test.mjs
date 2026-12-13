import assert from 'node:assert/strict';
import test from 'node:test';
import { getWeatherCard } from '../app/api/image/card.ts';

const location = { latitude: '39.90', longitude: '116.40', timezone: 'Asia/Shanghai', country: 'CN' };
const forecast = { daily: { weather_code: [2], temperature_2m_min: [-9.9], temperature_2m_max: [-2.7] } };
const webp = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-13T16:15:00Z') });
  const fetchWeather = t.mock.method(globalThis, 'fetch', async () => Response.json(forecast));
  const run = t.mock.fn(async () => Response.json({ data: [{ b64_json: webp }] }));
  const bucket = { head: t.mock.fn(async () => null), put: t.mock.fn() };
  const env = {
    WEATHER_CARDS_R2_BUCKET: bucket,
    'ai-gallery': { gateway: () => ({ run }) },
  };
  return { env, fetchWeather, run, bucket };
}

test('uses local date and weather for Sunburst, then stores the decoded WebP', async (t) => {
  const { env, fetchWeather, run, bucket } = setup(t);
  const url = await getWeatherCard('Beijing', location, env);
  assert.equal(url, 'https://card-r2.undownding.dev/2026-12/14/beijing.webp');
  const weatherUrl = new URL(fetchWeather.mock.calls[0].arguments[0]);
  assert.equal(weatherUrl.hostname, 'api.open-meteo.com');
  assert.equal(weatherUrl.searchParams.get('timezone'), location.timezone);
  assert.equal(weatherUrl.searchParams.get('start_date'), '2026-12-14');
  assert.equal(weatherUrl.searchParams.get('end_date'), '2026-12-14');
  const [{ provider, endpoint, query, headers }] = run.mock.calls[0].arguments;
  assert.equal(headers.Authorization, undefined);
  assert.equal(provider, 'openai');
  assert.equal(endpoint, 'images/generations');
  assert.equal(query.model, 'gpt-image-2.6-sunburst');
  assert.equal(query.output_format, 'webp');
  assert.match(query.prompt, /Beijing, CN/);
  assert.match(query.prompt, /2026-12-14/);
  assert.match(query.prompt, /partly cloudy, -10°C to -3°C/);
  assert.deepEqual(bucket.put.mock.calls[0].arguments, [
    '2026-12/14/beijing.webp', Buffer.from(webp, 'base64'), { httpMetadata: { contentType: 'image/webp' } },
  ]);
});

test('uses the Worker key when provided and accepts zero temperatures and clear skies', async (t) => {
  const { env, fetchWeather, run } = setup(t);
  env.OPENAI_API_KEY = 'test-only';
  fetchWeather.mock.mockImplementation(async () => Response.json({
    daily: { weather_code: [0], temperature_2m_min: [0], temperature_2m_max: [0] },
  }));
  await getWeatherCard('Beijing', location, env);
  const [{ headers, query }] = run.mock.calls[0].arguments;
  assert.equal(headers.Authorization, 'Bearer test-only');
  assert.match(query.prompt, /clear sky, 0°C to 0°C/);
});

test('serves a cached card without coordinates, weather lookup or generation', async (t) => {
  const { env, fetchWeather, run, bucket } = setup(t);
  bucket.head.mock.mockImplementation(async () => ({}));
  const url = await getWeatherCard('北京', { timezone: location.timezone }, env);
  assert.equal(url, `https://card-r2.undownding.dev/2026-12/14/${encodeURIComponent('北京')}.webp`);
  assert.equal(fetchWeather.mock.callCount(), 0);
  assert.equal(run.mock.callCount(), 0);
  assert.equal(bucket.put.mock.callCount(), 0);
});

test('skips generation if weather data is incomplete', async (t) => {
  const { env, fetchWeather, run, bucket } = setup(t);
  fetchWeather.mock.mockImplementation(async () => Response.json({ daily: {} }));
  await assert.rejects(getWeatherCard('Beijing', location, env), /Incomplete weather/);
  assert.equal(run.mock.callCount(), 0);
  assert.equal(bucket.put.mock.callCount(), 0);
});

test('never caches failed, empty or non-WebP responses', async (t) => {
  const { env, run, bucket } = setup(t);
  for (const response of [
    new Response(null, { status: 429 }),
    Response.json({ data: [] }),
    Response.json({ data: [{ b64_json: 'bm90LWFuLWltYWdl' }] }),
  ]) {
    run.mock.mockImplementation(async () => response);
    await assert.rejects(getWeatherCard('Beijing', location, env));
  }
  assert.equal(bucket.put.mock.callCount(), 0);
});

test('reports the regional rejection and gateway log ID without exposing the response body', async (t) => {
  const { env, run, bucket } = setup(t);
  run.mock.mockImplementation(async () => Response.json({
    error: { code: 'unsupported_country_region_territory', message: 'sensitive details' },
  }, { status: 403, headers: { 'cf-aig-log-id': 'test-log-id' } }));

  await assert.rejects(getWeatherCard('Beijing', location, env), {
    message: 'Image generation failed: HTTP 403 code=unsupported_country_region_territory gatewayLogId=test-log-id',
  });
  assert.equal(run.mock.callCount(), 1);
  assert.equal(bucket.put.mock.callCount(), 0);
});

test('retains HTTP status for non-JSON errors and numeric Cloudflare error codes', async (t) => {
  const { env, run } = setup(t);
  run.mock.mockImplementationOnce(async () => new Response('Bad Gateway', { status: 502 }));
  await assert.rejects(getWeatherCard('Beijing', location, env), /HTTP 502 code=unknown/);
  run.mock.mockImplementationOnce(async () => Response.json({ errors: [{ code: 7003 }] }, { status: 400 }));
  await assert.rejects(getWeatherCard('Beijing', location, env), /HTTP 400 code=7003/);
});
