import { getCloudflareContext } from '@opennextjs/cloudflare';
import { getWeatherCard } from './card';

export async function GET(request: Request) {
  try {
    const { cf, env } = await getCloudflareContext({ async: true });
    if (!cf?.city) {
      return Response.json({ error: 'City information not available from Cloudflare' }, { status: 400 });
    }

    const imageUrl = await getWeatherCard(cf.city, cf, env);
    return Response.json({ imageUrl, city: cf.city });
  } catch (error) {
    const placement = request.headers.get('cf-placement') ?? 'unknown';
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`Error generating image: ${message} placement=${placement}`);
    return Response.json({ error: 'Failed to generate image' }, { status: 500 });
  }
}
