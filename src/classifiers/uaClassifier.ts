import { UACategory } from '../types';

export interface ClassifiedUA {
  raw: string;
  display: string;
  category: UACategory;
  family: string;
  isHealthProbe: boolean;
}

export function classifyUserAgent(rawUa: string): ClassifiedUA {
  const token = !rawUa || rawUa.trim() === '' ? '-' : rawUa.trim();
  const display = token === '-' ? '(Empty / Missing User-Agent)' : decodeW3CToken(token);
  const lower = display.toLowerCase();

  // 1. Monitoring / Health Checks
  if (
    lower.includes('elb-healthchecker') ||
    lower.includes('uptimerobot') ||
    lower.includes('pingdom') ||
    lower.includes('statuscake') ||
    lower.includes('datadog') ||
    lower.includes('newrelicpinger') ||
    lower.includes('site24x7') ||
    lower.includes('nagios') ||
    lower.includes('zabbix') ||
    lower.includes('healthcheck')
  ) {
    let family = 'Health Monitor';
    if (lower.includes('elb-healthchecker')) family = 'ELB-HealthChecker';
    else if (lower.includes('uptimerobot')) family = 'UptimeRobot';
    else if (lower.includes('pingdom')) family = 'Pingdom';
    else if (lower.includes('datadog')) family = 'Datadog';
    else if (lower.includes('site24x7')) family = 'Site24x7';

    return {
      raw: token,
      display,
      category: 'monitoring',
      family,
      isHealthProbe: true,
    };
  }

  // 2. Empty / Missing UA -> Bots / Scripts
  if (token === '-') {
    return {
      raw: token,
      display,
      category: 'bot_script',
      family: '(Missing UA)',
      isHealthProbe: false,
    };
  }

  // 3. GIS Clients (Desktop, Mobile SDKs, GIS libraries)
  if (
    lower.includes('arcgis') ||
    lower.includes('arcmap') ||
    lower.includes('arccatalog') ||
    lower.includes('esri') ||
    lower.includes('qgis') ||
    lower.includes('gdal') ||
    lower.includes('ogr') ||
    lower.includes('fme/') ||
    lower.includes('safe software') ||
    lower.includes('geoserver') ||
    lower.includes('mapinfo') ||
    lower.includes('globalmapper')
  ) {
    let family = 'GIS Client';
    if (lower.includes('arcgis pro') || lower.includes('arcgispro')) family = 'ArcGIS Pro';
    else if (lower.includes('arcmap')) family = 'ArcMap';
    else if (lower.includes('arcgis python') || lower.includes('arcpy')) family = 'ArcGIS Python / ArcPy';
    else if (lower.includes('arcgis runtime') || lower.includes('arcgisruntime')) family = 'ArcGIS Runtime';
    else if (lower.includes('arcgis')) family = 'ArcGIS Client';
    else if (lower.includes('qgis')) family = 'QGIS';
    else if (lower.includes('gdal') || lower.includes('ogr')) family = 'GDAL/OGR';
    else if (lower.includes('fme')) family = 'FME';
    else if (lower.includes('esri')) family = 'Esri Client';

    return {
      raw: token,
      display,
      category: 'gis',
      family,
      isHealthProbe: false,
    };
  }

  // 4. Bots, Crawlers, Automated Scripts & HTTP Libraries
  if (
    lower.includes('trove/') ||
    lower.includes('deedlorereports') ||
    lower.includes('python-requests') ||
    lower.includes('python-urllib') ||
    lower.includes('aiohttp') ||
    lower.includes('httpx') ||
    lower.includes('urllib') ||
    lower.includes('curl/') ||
    lower.includes('wget/') ||
    lower.includes('axios/') ||
    lower.includes('node-fetch') ||
    lower.includes('undici') ||
    lower.includes('go-http-client') ||
    lower.includes('java/') ||
    lower.includes('apache-httpclient') ||
    lower.includes('okhttp') ||
    lower.includes('libwww-perl') ||
    lower.includes('postmanruntime') ||
    lower.includes('insomnia') ||
    lower.includes(' headlesschrome') ||
    lower.includes('headlesschrome/') ||
    lower.includes('phantomjs') ||
    lower.includes('playwright') ||
    lower.includes('puppeteer') ||
    lower.includes('selenium') ||
    lower.includes('bot') ||
    lower.includes('crawler') ||
    lower.includes('spider') ||
    lower.includes('scraper') ||
    lower.includes('slurp') ||
    lower.includes('bingpreview') ||
    lower.includes('facebookexternalhit') ||
    lower.includes('compatible;')
  ) {
    let family = 'Bot / Script';
    if (lower.includes('trove/')) family = 'Trove';
    else if (lower.includes('deedlorereports')) family = 'DeedloreReports';
    else if (lower.includes('python-requests')) family = 'python-requests';
    else if (lower.includes('python')) family = 'Python Script';
    else if (lower.includes('curl/')) family = 'curl';
    else if (lower.includes('wget/')) family = 'Wget';
    else if (lower.includes('axios')) family = 'axios';
    else if (lower.includes('go-http-client')) family = 'Go-http-client';
    else if (lower.includes('java/') || lower.includes('apache-httpclient')) family = 'Java HTTP Client';
    else if (lower.includes('node-fetch') || lower.includes('undici')) family = 'Node.js HTTP';
    else if (lower.includes('headlesschrome')) family = 'Headless Chrome';
    else if (lower.includes('googlebot')) family = 'Googlebot';
    else if (lower.includes('bingbot') || lower.includes('bingpreview')) family = 'Bingbot';
    else if (lower.includes('applebot')) family = 'Applebot';
    else if (lower.includes('ahrefsbot')) family = 'AhrefsBot';
    else if (lower.includes('semrushbot')) family = 'SemrushBot';

    return {
      raw: token,
      display,
      category: 'bot_script',
      family,
      isHealthProbe: false,
    };
  }

  // 5. Typical Web Browsers
  const hasMozillaPrefix = lower.startsWith('mozilla/5.0') || lower.startsWith('mozilla/4.0') || lower.startsWith('opera/');
  const hasBrowserEngine =
    lower.includes('applewebkit') ||
    lower.includes('gecko/') ||
    lower.includes('trident/') ||
    lower.includes('chrome/') ||
    lower.includes('firefox/') ||
    lower.includes('safari/') ||
    lower.includes('edg/') ||
    lower.includes('msie ');

  if (hasMozillaPrefix && hasBrowserEngine) {
    let family = 'Browser';
    if (lower.includes('edg/') || lower.includes('edge/') || lower.includes('edgios/') || lower.includes('edga/')) {
      family = 'Edge';
    } else if (lower.includes('opr/') || lower.includes('opera')) {
      family = 'Opera';
    } else if (lower.includes(' SamsungBrowser/'.toLowerCase())) {
      family = 'Samsung Internet';
    } else if (lower.includes('chrome/') || lower.includes('crios/')) {
      family = 'Chrome';
    } else if (lower.includes('firefox/') || lower.includes('fxios/')) {
      family = 'Firefox';
    } else if (lower.includes('safari/') && (lower.includes('version/') || lower.includes('mobile/'))) {
      family = 'Safari';
    } else if (lower.includes('trident/') || lower.includes('msie ')) {
      family = 'Internet Explorer';
    }

    return {
      raw: token,
      display,
      category: 'browser',
      family,
      isHealthProbe: false,
    };
  }

  // 6. Anything else (custom scripts/tools without Mozilla browser signature)
  const firstSlash = display.indexOf('/');
  const fallbackFamily = firstSlash > 0 ? display.slice(0, Math.min(firstSlash, 32)) : display.slice(0, 32);
  return {
    raw: token,
    display,
    category: 'bot_script',
    family: fallbackFamily || 'Other Script',
    isHealthProbe: false,
  };
}

export function decodeW3CToken(token: string): string {
  // IIS W3C logs replace spaces with '+' in User-Agent
  const plusDecoded = token.replace(/\+/g, ' ');
  if (plusDecoded.includes('%')) {
    try {
      return decodeURIComponent(plusDecoded);
    } catch {
      return plusDecoded;
    }
  }
  return plusDecoded;
}
