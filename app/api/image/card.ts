import { Buffer } from 'node:buffer';

function slugifyCity(city: string) {
  const trimmed = city.trim();

  // Prefer readable letters/numbers across scripts; collapse other chars to dashes
  const compact = trimmed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .toLowerCase();

  if (compact) return compact;

  // Deterministic ASCII fallback so we never save as unknown-city
  const hex = Array.from(trimmed)
    .map((ch) => ch.codePointAt(0)?.toString(16).padStart(4, '0'))
    .join('');

  return hex ? `u-${hex}` : 'unknown-city';
}

// Open-Meteo daily WMO weather codes, grouped by the scene to illustrate.
const conditions: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast',
  45: 'fog', 48: 'rime fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'dense drizzle',
  56: 'freezing drizzle', 57: 'dense freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain',
  66: 'freezing rain', 67: 'heavy freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'light rain showers', 81: 'rain showers', 82: 'violent rain showers',
  85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with heavy hail',
};

type ForecastResponse = {
  daily?: {
    weather_code: number[];
    temperature_2m_min: number[];
    temperature_2m_max: number[];
  };
};

type CardEnv = Pick<CloudflareEnv, 'ai-gallery' | 'WEATHER_CARDS_R2_BUCKET'> & {
  OPENAI_API_KEY?: string;
};

async function imageGatewayError(response: Response) {
  // Only keep error identifiers. Provider messages can include credentials or prompt text.
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown };
    errors?: { code?: unknown }[];
  } | null;
  const code = body?.error?.code ?? body?.errors?.[0]?.code;
  const errorCode = typeof code === 'number' || (typeof code === 'string' && /^[a-z0-9_]{1,80}$/i.test(code))
    ? code
    : 'unknown';
  const logId = response.headers.get('cf-aig-log-id') ?? 'unknown';
  return new Error(`Image generation failed: HTTP ${response.status} code=${errorCode} gatewayLogId=${logId}`);
}

async function getForecast(latitude: string, longitude: string, timezone: string, date: string) {
  const params = new URLSearchParams({
    latitude, longitude, timezone,
    start_date: date,
    end_date: date,
    daily: 'weather_code,temperature_2m_min,temperature_2m_max',
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Weather request failed: ${response.status}`);

  const { daily } = (await response.json()) as ForecastResponse;
  const low = daily?.temperature_2m_min?.[0];
  const high = daily?.temperature_2m_max?.[0];
  const code = daily?.weather_code?.[0];
  const condition = typeof code === 'number' ? conditions[code] : undefined;
  if (!condition || typeof low !== 'number' || typeof high !== 'number' || low > high) {
    throw new Error('Incomplete weather forecast');
  }

  return `${condition}, ${Math.round(low)}°C to ${Math.round(high)}°C`;
}

export async function getWeatherCard(
  city: string,
  location: IncomingRequestCfPropertiesGeographicInformation,
  env: CardEnv,
) {
  const { latitude, longitude, timezone = 'UTC', country, region } = location;
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  const objectKey = `${date.slice(0, 7)}/${date.slice(8)}/${slugifyCity(city)}.webp`;
  const encodedKey = objectKey.split('/').map(encodeURIComponent).join('/');
  const imageUrl = `https://card-r2.undownding.dev/${encodedKey}`;
  const bucket = env.WEATHER_CARDS_R2_BUCKET;
  if (await bucket.head(objectKey)) return imageUrl;

  if (!latitude || !longitude) throw new Error('Cloudflare coordinates unavailable');
  const forecast = await getForecast(latitude, longitude, timezone, date);
  const place = [city, region, country].filter(Boolean).join(', ');
  const prompt = `Create a weather card for ${place}. Use the following local date and forecast exactly.
Date: ${date}
Forecast: ${forecast}
Show only the city name, temperature range and date as text. Match the emoji and scene to the forecast.

Image style:
Present a clear, 45° top-down view of a square (1:1) isometric miniature 3D scene, highlighting iconic landmarks centered in the composition to showcase precise and delicate modeling.
The scene features soft, refined textures with realistic PBR materials and gentle, lifelike lighting and shadow effects.
Weather elements are creatively integrated into the urban architecture, establishing a dynamic interaction between the city's landscape and atmospheric conditions, creating an immersive but restrained weather ambiance.
Use a clean, unified composition with minimalistic aesthetics and a soft, solid-colored background that highlights the main content.
The overall visual style should feel modern, calm, and semi-realistic, avoiding exaggerated cartoon proportions or playful styling.

Text header layout:
Text and weather information should be placed near the top center of the canvas, forming a clearly separated, well-balanced header area with sufficient vertical spacing from the 3D city scene below to prevent visual overlap.
The header is divided horizontally into two parts:
- Left part: a weather emoji. Slightly larger than a single text line, its total height matches the full height of the three-line text group on the right. Prominent but not overpowering.
- Right part: a vertically stacked three-line text group:
  - Top line: city name (largest text size).
  - Middle line: daily temperature range (medium text size, lowest to highest, in ℃).
  - Bottom line: date (smallest text size).
A very subtle, extremely light and thin vertical divider line may be placed between the emoji and the text group, serving only as a gentle visual separator.
Maintain comfortable horizontal spacing between the emoji, divider, and text group. The entire header block should appear centered, aligned, and floating cleanly above the scene, with no background panel.
All text must be in the city's native language.`;

  const gateway = env['ai-gallery'].gateway('ai-gallery');
  const apiKey = env.OPENAI_API_KEY;
  const response = await gateway.run({
    provider: 'openai',
    endpoint: 'images/generations',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
    },
    query: {
      model: 'gpt-image-2.6-sunburst',
      prompt,
      size: '1024x1024',
      output_format: 'webp',
    },
  });
  if (!response.ok) throw await imageGatewayError(response);

  const result = (await response.json()) as { data?: { b64_json?: string }[] };
  const encoded = result.data?.[0]?.b64_json;
  if (!encoded) throw new Error('No image returned by OpenAI');
  const image = Buffer.from(encoded, 'base64');
  if (image.toString('ascii', 0, 4) !== 'RIFF' || image.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('Expected a WebP image from OpenAI');
  }
  await bucket.put(objectKey, image, { httpMetadata: { contentType: 'image/webp' } });
  return imageUrl;
}
