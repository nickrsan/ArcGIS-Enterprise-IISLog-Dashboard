export interface ClassifiedUri {
  normalizedStem: string;
  serviceLabel: string;
  folder: string | null;
  serviceName: string;
  serviceType: string;
  operation: string;
  isHealthProbe: boolean;
}

const ARCGIS_SERVICE_TYPES = new Set([
  'MapServer',
  'FeatureServer',
  'ImageServer',
  'GPServer',
  'GeocodeServer',
  'GeometryServer',
  'NAServer',
  'VectorTileServer',
  'SceneServer',
  'WFSServer',
  'WMSServer',
  'WMTSServer',
  'GlobeServer',
  'MobileServer',
  'StreamServer',
]);

// Matches dynamic _ags_* filenames or UUID-like filenames in arcgisoutput
const AGS_OUTPUT_FILE_REGEX = /^(_ags_[a-zA-Z0-9_-]*?)([0-9a-fA-F]{8,}|[0-9a-fA-F-]{16,})(\.[a-zA-Z0-9]+)$/;
const GENERIC_HEX_FILE_REGEX = /^([a-zA-Z0-9_-]*?)([0-9a-fA-F]{16,})(\.[a-zA-Z0-9]+)$/;

// Normalize tile paths: .../MapServer/tile/<level>/<row>/<col> -> .../MapServer/tile/*/*/*
const TILE_SUFFIX_REGEX = /(\/(?:MapServer|ImageServer|VectorTileServer)\/tile)\/\d+\/\d+\/\d+(?:\.[a-zA-Z0-9]+)?$/i;
// Normalize WMTS tile paths
const WMTS_TILE_REGEX = /(\/WMTS\/tile\/1\.0\.0\/[^/]+\/[^/]+\/[^/]+)\/\d+\/\d+\/\d+(?:\.[a-zA-Z0-9]+)?$/i;

export function classifyUri(rawStem: string): ClassifiedUri {
  if (!rawStem || rawStem === '-') {
    return {
      normalizedStem: '-',
      serviceLabel: '[System] -',
      folder: null,
      serviceName: '-',
      serviceType: 'System',
      operation: 'other',
      isHealthProbe: false,
    };
  }

  let stem = rawStem.trim();
  // Strip trailing slash unless it is just "/"
  if (stem.length > 1 && stem.endsWith('/')) {
    stem = stem.slice(0, -1);
  }

  if (stem === '/' || stem === '/index.html' || stem === '/iisstart.htm') {
    return {
      normalizedStem: stem,
      serviceLabel: `[System] ${stem}`,
      folder: null,
      serviceName: stem,
      serviceType: 'System',
      operation: 'root',
      isHealthProbe: stem === '/',
    };
  }

  const lowerStem = stem.toLowerCase();
  if (lowerStem === '/arcgis/rest/info/healthcheck' || lowerStem.endsWith('/healthcheck')) {
    return {
      normalizedStem: stem,
      serviceLabel: '[System] Health Check',
      folder: null,
      serviceName: 'healthCheck',
      serviceType: 'System',
      operation: 'healthCheck',
      isHealthProbe: true,
    };
  }

  // Check for /arcgis/rest/directories/arcgisoutput/...
  const outputPrefix = '/arcgis/rest/directories/arcgisoutput/';
  const lowerIdxOutput = lowerStem.indexOf(outputPrefix);
  if (lowerIdxOutput !== -1) {
    const afterOutput = stem.slice(lowerIdxOutput + outputPrefix.length);
    const parts = afterOutput.split('/').filter(Boolean);
    // Typical shapes:
    // 1) <Folder>/<Service>_<ServiceType>/<filename>
    // 2) <Service>_<ServiceType>/<filename>
    // 3) <filename>
    if (parts.length >= 2) {
      const filePart = parts[parts.length - 1];
      const serviceDir = parts[parts.length - 2];
      const folderPart = parts.length >= 3 ? parts.slice(0, parts.length - 2).join('/') : null;

      const normalizedFile = normalizeOutputFilename(filePart);
      const normalizedPrefix = stem.slice(0, lowerIdxOutput + outputPrefix.length);
      const rebuiltParts = folderPart ? [folderPart, serviceDir, normalizedFile] : [serviceDir, normalizedFile];
      const normalizedStem = normalizedPrefix + rebuiltParts.join('/');

      const parsedService = parseServiceDirName(serviceDir);
      const serviceLabel = folderPart
        ? `${folderPart}/${parsedService.serviceName} (${parsedService.serviceType})`
        : `${parsedService.serviceName} (${parsedService.serviceType})`;

      return {
        normalizedStem,
        serviceLabel,
        folder: folderPart,
        serviceName: parsedService.serviceName,
        serviceType: parsedService.serviceType,
        operation: 'output_image',
        isHealthProbe: false,
      };
    } else if (parts.length === 1) {
      const normalizedFile = normalizeOutputFilename(parts[0]);
      const normalizedStem = stem.slice(0, lowerIdxOutput + outputPrefix.length) + normalizedFile;
      return {
        normalizedStem,
        serviceLabel: '[System] arcgisoutput',
        folder: null,
        serviceName: 'arcgisoutput',
        serviceType: 'System',
        operation: 'output_image',
        isHealthProbe: false,
      };
    }
  }

  // Normalize tile pyramids in stem so millions of tile coordinates don't explode URI dictionary
  let normalizedStem = stem.replace(TILE_SUFFIX_REGEX, '$1/*/*/*');
  normalizedStem = normalizedStem.replace(WMTS_TILE_REGEX, '$1/*/*/*');

  // Check for /arcgis/rest/services/... or /arcgis/services/... (SOAP/WMS)
  const restServicesPrefix = '/arcgis/rest/services/';
  const soapServicesPrefix = '/arcgis/services/';
  let servicesRelPath: string | null = null;

  const restIdx = lowerStem.indexOf(restServicesPrefix);
  if (restIdx !== -1) {
    servicesRelPath = normalizedStem.slice(restIdx + restServicesPrefix.length);
  } else {
    const soapIdx = lowerStem.indexOf(soapServicesPrefix);
    if (soapIdx !== -1) {
      servicesRelPath = normalizedStem.slice(soapIdx + soapServicesPrefix.length);
    }
  }

  if (servicesRelPath !== null) {
    const segments = servicesRelPath.split('/').filter(Boolean);
    if (segments.length === 0) {
      return {
        normalizedStem,
        serviceLabel: '[System] /arcgis/rest/services',
        folder: null,
        serviceName: '/arcgis/rest/services',
        serviceType: 'System',
        operation: 'catalog',
        isHealthProbe: false,
      };
    }

    // Locate the ServiceType segment (e.g. MapServer, FeatureServer, ImageServer, GPServer)
    let typeIdx = -1;
    let matchedType = '';
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (ARCGIS_SERVICE_TYPES.has(seg)) {
        typeIdx = i;
        matchedType = seg;
        break;
      }
      // Case-insensitive fallback check
      for (const known of ARCGIS_SERVICE_TYPES) {
        if (known.toLowerCase() === seg.toLowerCase()) {
          typeIdx = i;
          matchedType = known;
          break;
        }
      }
      if (typeIdx !== -1) break;
    }

    if (typeIdx >= 1) {
      const serviceName = segments[typeIdx - 1];
      const folder = typeIdx >= 2 ? segments.slice(0, typeIdx - 1).join('/') : null;
      const tail = segments.slice(typeIdx + 1);
      const operation = classifyServiceOperation(tail);
      const serviceLabel = folder
        ? `${folder}/${serviceName} (${matchedType})`
        : `${serviceName} (${matchedType})`;

      return {
        normalizedStem,
        serviceLabel,
        folder,
        serviceName,
        serviceType: matchedType,
        operation,
        isHealthProbe: false,
      };
    } else {
      // Folder catalog browse, e.g. /arcgis/rest/services/Environment
      const folderName = segments[0];
      return {
        normalizedStem,
        serviceLabel: `[Catalog] ${folderName}`,
        folder: folderName,
        serviceName: folderName,
        serviceType: 'Catalog',
        operation: 'catalog',
        isHealthProbe: false,
      };
    }
  }

  // Group system and non-service paths cleanly in Combined Service mode
  if (lowerStem.startsWith('/arcgis/sdk/')) {
    return {
      normalizedStem,
      serviceLabel: '[System] /arcgis/sdk (Documentation)',
      folder: null,
      serviceName: '/arcgis/sdk',
      serviceType: 'System',
      operation: 'sdk',
      isHealthProbe: false,
    };
  }
  if (lowerStem.startsWith('/arcgis/rest/static/')) {
    return {
      normalizedStem,
      serviceLabel: '[System] /arcgis/rest/static',
      folder: null,
      serviceName: '/arcgis/rest/static',
      serviceType: 'System',
      operation: 'static',
      isHealthProbe: false,
    };
  }
  if (lowerStem.startsWith('/arcgis/admin')) {
    return {
      normalizedStem,
      serviceLabel: '[System] /arcgis/admin',
      folder: null,
      serviceName: '/arcgis/admin',
      serviceType: 'System',
      operation: 'admin',
      isHealthProbe: false,
    };
  }
  if (lowerStem.startsWith('/arcgis/manager')) {
    return {
      normalizedStem,
      serviceLabel: '[System] /arcgis/manager',
      folder: null,
      serviceName: '/arcgis/manager',
      serviceType: 'System',
      operation: 'manager',
      isHealthProbe: false,
    };
  }
  if (lowerStem.startsWith('/arcgis/tokens') || lowerStem.includes('generatetoken')) {
    return {
      normalizedStem,
      serviceLabel: '[System] /arcgis/tokens',
      folder: null,
      serviceName: '/arcgis/tokens',
      serviceType: 'System',
      operation: 'tokens',
      isHealthProbe: false,
    };
  }
  if (lowerStem.startsWith('/arcgis/rest/')) {
    const restParts = normalizedStem.split('/').filter(Boolean);
    const shortEndpoint = '/' + restParts.slice(0, 3).join('/').toLowerCase();
    return {
      normalizedStem,
      serviceLabel: `[System] ${shortEndpoint}`,
      folder: null,
      serviceName: shortEndpoint,
      serviceType: 'System',
      operation: 'system',
      isHealthProbe: false,
    };
  }
  if (lowerStem === '/robots.txt' || lowerStem === '/favicon.ico' || lowerStem === '/sitemap.xml') {
    return {
      normalizedStem,
      serviceLabel: `[System] ${lowerStem}`,
      folder: null,
      serviceName: lowerStem,
      serviceType: 'System',
      operation: 'static',
      isHealthProbe: false,
    };
  }

  return {
    normalizedStem,
    serviceLabel: '[System] Non-ArcGIS / Web Scanner Probes',
    folder: null,
    serviceName: 'Non-ArcGIS / Web Scanner Probes',
    serviceType: 'System',
    operation: 'probe',
    isHealthProbe: false,
  };
}

function normalizeOutputFilename(filename: string): string {
  const agsMatch = filename.match(AGS_OUTPUT_FILE_REGEX);
  if (agsMatch) {
    return `${agsMatch[1]}*${agsMatch[3]}`;
  }
  const hexMatch = filename.match(GENERIC_HEX_FILE_REGEX);
  if (hexMatch) {
    return `${hexMatch[1]}*${hexMatch[3]}`;
  }
  if (filename.startsWith('_ags_')) {
    const dotIdx = filename.lastIndexOf('.');
    if (dotIdx !== -1) {
      return `_ags_*${filename.slice(dotIdx)}`;
    }
    return '_ags_*';
  }
  return filename;
}

function parseServiceDirName(serviceDir: string): { serviceName: string; serviceType: string } {
  for (const knownType of ARCGIS_SERVICE_TYPES) {
    const suffix = `_${knownType}`;
    if (serviceDir.endsWith(suffix) && serviceDir.length > suffix.length) {
      return {
        serviceName: serviceDir.slice(0, serviceDir.length - suffix.length),
        serviceType: knownType,
      };
    }
    const lowerSuffix = suffix.toLowerCase();
    if (serviceDir.toLowerCase().endsWith(lowerSuffix) && serviceDir.length > suffix.length) {
      return {
        serviceName: serviceDir.slice(0, serviceDir.length - suffix.length),
        serviceType: knownType,
      };
    }
  }
  return {
    serviceName: serviceDir,
    serviceType: 'MapServer',
  };
}

function classifyServiceOperation(tail: string[]): string {
  if (tail.length === 0) {
    return 'service_info';
  }
  const last = tail[tail.length - 1].toLowerCase();
  const first = tail[0].toLowerCase();

  if (last === 'query' || first === 'query') return 'query';
  if (last === 'export' || first === 'export' || last === 'exportimage') return 'export';
  if (first === 'tile' || tail.includes('*')) return 'tile';
  if (last === 'identify') return 'identify';
  if (last === 'find') return 'find';
  if (last === 'legend') return 'legend';
  if (last === 'layers') return 'layers';
  if (last === 'generatekml') return 'kml';
  if (/^\d+$/.test(tail[0]) && tail.length === 1) return 'layer_info';
  if (/^\d+$/.test(tail[0]) && tail.length > 1) return `layer_${tail.slice(1).join('_').toLowerCase()}`;
  return tail.join('/');
}
