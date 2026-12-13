import { getCloudflareContext } from '@opennextjs/cloudflare';
import { getWeatherCard } from './card';

export async function GET() {
  try {
    const { cf, env } = await getCloudflareContext({ async: true });
    if (!cf?.city) {
      return Response.json({ error: 'City information not available from Cloudflare' }, { status: 400 });
    }

    const imageUrl = await getWeatherCard(cf.city, cf, env);
    return Response.json({ imageUrl, city: cf.city });
  } catch (error) {
    console.error('Error generating image:', error);
    return Response.json({ error: 'Failed to generate image' }, { status: 500 });
  }
}
