import { NextResponse } from 'next/server';
import Visitor from '@/models/Visitor';
import PageView from '@/models/PageView';
import dbConnect from '@/lib/db';
import { UAParser } from 'ua-parser-js';
import { iso2ToCountry } from '@/lib/country';
import { checkRateLimit, getClientIp } from '@/lib/security';
import { CUSTOM_TRACKING_ENABLED } from '@/lib/features';

const BOT_UA_PATTERN = /bot|crawler|spider|crawling|scraper|curl|wget|python-requests|headless|puppeteer|playwright|scrapy|facebookexternalhit|gptbot|claudebot|anthropic|bytespider|amazonbot/i;

export async function POST(request: Request) {
  try {
    if (!CUSTOM_TRACKING_ENABLED) {
      return NextResponse.json({ success: true, ignored: true, reason: 'disabled' });
    }

    // 0. Ignore Development Traffic to prevent polluting analytics
    if (process.env.NODE_ENV === 'development') {
      return NextResponse.json({ success: true, ignored: true, reason: 'development_mode' });
    }

    const ip = getClientIp(request);

    // Rate limit per IP to prevent abuse / CPU spikes
    const rl = checkRateLimit(`track:${ip}`, 60, 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
    }

    const userAgent = request.headers.get('user-agent') || 'Unknown';
    if (BOT_UA_PATTERN.test(userAgent)) {
      return NextResponse.json({ success: true, ignored: true, reason: 'bot' });
    }

    const body = await request.json().catch(() => ({}));
    const rawPath = body?.path;
    const rawReferrer = body?.referrer;
    const rawVisitorId = body?.visitorId;

    if (!rawPath || typeof rawPath !== 'string') {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
    }
    const path = rawPath.slice(0, 500);
    const referrer = typeof rawReferrer === 'string' ? rawReferrer.slice(0, 500) : '';
    const visitorId =
      typeof rawVisitorId === 'string' && /^[A-Za-z0-9_-]{6,100}$/.test(rawVisitorId)
        ? rawVisitorId
        : '';

    // 1. Validate Input & Backwards Compatibility
    const effectiveVisitorId = visitorId || ip;

    // 2. Ignore Admin Paths & API calls (except this one)
    if (path.startsWith('/admin') || path.startsWith('/api') || path.startsWith('/_next') || path.startsWith('/writers-hub')) {
      return NextResponse.json({ success: true, ignored: true });
    }

    // 3. User Agent Parsing
    const parser = new UAParser(userAgent);
    const result = parser.getResult();
    const browserName = result.browser.name || 'Unknown';
    const osName = result.os.name || 'Unknown';
    let deviceType = result.device.type || 'Desktop';
    if (deviceType) {
      deviceType = deviceType.charAt(0).toUpperCase() + deviceType.slice(1);
    }

    // 4. Zero-latency Edge Geolocation (Vercel or Cloudflare headers only — zero blocking external HTTP calls)
    let country =
      request.headers.get('x-vercel-ip-country') ||
      request.headers.get('cf-ipcountry') ||
      'Unknown';
    let city =
      request.headers.get('x-vercel-ip-city') ||
      request.headers.get('cf-ipcity') ||
      'Unknown';
    const timezone =
      request.headers.get('x-vercel-ip-timezone') ||
      request.headers.get('cf-timezone') ||
      'Unknown';
    let isp = 'Unknown';

    if (city && city !== 'Unknown') {
      try {
        city = decodeURIComponent(city);
      } catch {}
    }

    if (country && country !== 'Unknown' && country !== 'XX') {
      country = iso2ToCountry(country);
      isp = request.headers.get('cf-ray') ? 'Cloudflare Network' : 'Vercel Edge Network';
    } else {
      country = 'Unknown';
    }

    // 5. UTM Parameter Extraction
    let utmSource = '';
    let utmMedium = '';
    let utmCampaign = '';
    try {
      const urlObj = new URL(path, 'http://dummy');
      utmSource = urlObj.searchParams.get('utm_source') || '';
      utmMedium = urlObj.searchParams.get('utm_medium') || '';
      utmCampaign = urlObj.searchParams.get('utm_campaign') || '';
    } catch {}

    await dbConnect();

    const updates: any = {
      $set: {
        lastSeen: new Date(),
        path,
        browser: browserName,
        os: osName,
        device: deviceType,
        country,
        city,
        ip,
        isp,
        timezone,
      },
      $inc: { visitCount: 1 },
      $setOnInsert: {
        createdAt: new Date(),
        referrer: referrer || 'Direct',
        visitorId: effectiveVisitorId,
        utmSource,
        utmMedium,
        utmCampaign,
      },
    };

    await Promise.all([
      Visitor.findOneAndUpdate(
        { visitorId: effectiveVisitorId },
        updates,
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
      ),
      PageView.create({
        visitorId: effectiveVisitorId,
        ip,
        path,
        createdAt: new Date(),
      }),
    ]);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Tracking error', error);
    return NextResponse.json({ error: 'Track failed' }, { status: 500 });
  }
}
