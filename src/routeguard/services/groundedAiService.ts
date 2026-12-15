import crypto from 'crypto';
import axios from 'axios';

const PROMPT_TEMPLATE_VERSION = 'v1.0-grounded';
const AI_TIMEOUT_MS = 2500;
const MAX_CRITICAL_CHECKPOINTS = 10;

export interface ExplainCheckpointInput {
  index?: number;
  name?: string;
  distanceFromStartKm: number;
  estimatedArrival?: string;
  riskScore?: number | null;
  riskLevel?: string;
  weather?: {
    temperature?: number;
    windSpeed?: number;
    windSpeedMS?: number;
    precipitationProb?: number | null;
    precipitationRateMmH?: number | null;
    visibility?: number;
    visibilityMeters?: number | null;
    condition?: string;
    description?: string;
  } | null;
}

export interface ExplainRouteInput {
  travelMode: 'car' | 'bike';
  alternativeCount: number;
  route: {
    id?: string;
    name: string;
    summary?: string;
    totalDistanceKm: number;
    totalDurationMinutes: number;
    overallRiskLevel: string;
    overallRiskScore?: number | null;
    averageRiskScore?: number | null;
    maxRiskScore?: number | null;
    weatherStatus?: 'ok' | 'partial' | 'unavailable';
    checkpoints: ExplainCheckpointInput[];
  };
  officialAlerts: string[];
  incidents: string[];
}

export interface AiExplanationPayload {
  headline: string;
  summary: string;
  advisories: string[];
  attributionNote: string;
}

export interface ExplainRouteResult extends AiExplanationPayload {
  grounded: true;
  fallbackUsed: boolean;
  fallbackReason?: string;
  promptTemplateVersion: string;
  auditId: string;
  generatedAt: string;
}

const UNVERIFIED_CLOSURE_PATTERNS: RegExp[] = [
  /\broad(?:s)?\s+(?:is|are)?\s*closed\b/i,
  /\bhighway\s+(?:is\s+)?blocked\b/i,
  /\bbridge(?:s)?\s+(?:is|are)?\s*flooded\b/i,
  /\bdetour\s+via\b/i,
  /\blane(?:s)?\s+closed\b/i,
  /\bcyclone\s+(?:landfall|warning|alert)\b/i,
];

export function parseExplainRouteInput(raw: unknown): ExplainRouteInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, any>;
  if (!obj.route || typeof obj.route !== 'object') return null;

  const r = obj.route as Record<string, any>;
  if (typeof r.totalDistanceKm !== 'number' || !Number.isFinite(r.totalDistanceKm) || r.totalDistanceKm < 0) {
    return null;
  }
  if (typeof r.totalDurationMinutes !== 'number' || !Number.isFinite(r.totalDurationMinutes) || r.totalDurationMinutes < 0) {
    return null;
  }

  const checkpointsRaw = Array.isArray(r.checkpoints) ? r.checkpoints : [];
  const checkpoints: ExplainCheckpointInput[] = checkpointsRaw
    .filter((cp: any) => cp && typeof cp === 'object' && typeof cp.distanceFromStartKm === 'number')
    .map((cp: any) => ({
      index: typeof cp.index === 'number' ? cp.index : undefined,
      name: typeof cp.name === 'string' && cp.name.trim() ? cp.name : 'Corridor point',
      distanceFromStartKm: cp.distanceFromStartKm,
      estimatedArrival: typeof cp.estimatedArrival === 'string' ? cp.estimatedArrival : undefined,
      riskScore: typeof cp.riskScore === 'number' ? cp.riskScore : null,
      riskLevel: typeof cp.riskLevel === 'string' ? cp.riskLevel : undefined,
      weather: cp.weather && typeof cp.weather === 'object' ? cp.weather : null,
    }));

  return {
    travelMode: obj.travelMode === 'bike' ? 'bike' : 'car',
    alternativeCount:
      typeof obj.alternativeCount === 'number' && obj.alternativeCount >= 1
        ? Math.min(10, Math.round(obj.alternativeCount))
        : 1,
    route: {
      id: typeof r.id === 'string' ? r.id : undefined,
      name: typeof r.name === 'string' && r.name.trim() ? r.name : 'Selected corridor',
      summary: typeof r.summary === 'string' ? r.summary : undefined,
      totalDistanceKm: r.totalDistanceKm,
      totalDurationMinutes: r.totalDurationMinutes,
      overallRiskLevel: typeof r.overallRiskLevel === 'string' && r.overallRiskLevel ? r.overallRiskLevel : 'LOW',
      overallRiskScore: typeof r.overallRiskScore === 'number' ? r.overallRiskScore : null,
      averageRiskScore: typeof r.averageRiskScore === 'number' ? r.averageRiskScore : null,
      maxRiskScore: typeof r.maxRiskScore === 'number' ? r.maxRiskScore : null,
      weatherStatus:
        r.weatherStatus === 'ok' || r.weatherStatus === 'partial' || r.weatherStatus === 'unavailable'
          ? r.weatherStatus
          : undefined,
      checkpoints,
    },
    officialAlerts: Array.isArray(obj.officialAlerts)
      ? obj.officialAlerts.filter((a: any): a is string => typeof a === 'string')
      : [],
    incidents: Array.isArray(obj.incidents)
      ? obj.incidents.filter((i: any): i is string => typeof i === 'string')
      : [],
  };
}

function validateAiExplanationPayload(raw: unknown): AiExplanationPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, any>;
  if (typeof obj.headline !== 'string' || obj.headline.trim().length < 4 || obj.headline.length > 160) {
    return null;
  }
  if (typeof obj.summary !== 'string' || obj.summary.trim().length < 10 || obj.summary.length > 600) {
    return null;
  }
  if (!Array.isArray(obj.advisories) || obj.advisories.length > 5) {
    return null;
  }
  const advisories = obj.advisories.filter(
    (a: any): a is string => typeof a === 'string' && a.trim().length >= 4 && a.length <= 200,
  );
  if (advisories.length !== obj.advisories.length) return null;
  if (typeof obj.attributionNote !== 'string' || obj.attributionNote.trim().length < 4 || obj.attributionNote.length > 240) {
    return null;
  }
  return {
    headline: obj.headline.trim(),
    summary: obj.summary.trim(),
    advisories,
    attributionNote: obj.attributionNote.trim(),
  };
}

export function containsUnverifiedClosureClaim(
  text: string,
  officialAlerts: string[],
  incidents: string[],
): boolean {
  if (officialAlerts.length > 0 || incidents.length > 0) {
    return false;
  }
  return UNVERIFIED_CLOSURE_PATTERNS.some((rx) => rx.test(text));
}

function getWindKmh(cp: ExplainCheckpointInput): number {
  const ms = cp.weather?.windSpeedMS ?? cp.weather?.windSpeed ?? 0;
  return Number.isFinite(ms) ? Math.round(ms * 3.6) : 0;
}

function getPrecipProbPct(cp: ExplainCheckpointInput): number {
  const prob = cp.weather?.precipitationProb ?? 0;
  if (!Number.isFinite(prob)) return 0;
  return prob <= 1 ? Math.round(prob * 100) : Math.round(prob);
}

function getPrecipMmH(cp: ExplainCheckpointInput): number {
  const mm = cp.weather?.precipitationRateMmH ?? 0;
  return Number.isFinite(mm) ? mm : 0;
}

function getVisibilityKm(cp: ExplainCheckpointInput): number | null {
  const m = cp.weather?.visibilityMeters ?? cp.weather?.visibility ?? null;
  if (m === null || !Number.isFinite(m)) return null;
  return Math.round((m / 1000) * 10) / 10;
}

export function buildCompactGroundContext(input: ExplainRouteInput) {
  const sorted = [...input.route.checkpoints]
    .sort((a, b) => (b.riskScore ?? -1) - (a.riskScore ?? -1))
    .slice(0, MAX_CRITICAL_CHECKPOINTS);

  return {
    travelMode: input.travelMode,
    alternativeCount: input.alternativeCount,
    routeName: input.route.name,
    distanceKm: Math.round(input.route.totalDistanceKm * 10) / 10,
    durationMin: Math.round(input.route.totalDurationMinutes),
    overallRiskLevel: input.route.overallRiskLevel,
    overallRiskScore: input.route.overallRiskScore ?? input.route.averageRiskScore ?? null,
    maxRiskScore: input.route.maxRiskScore ?? null,
    weatherStatus: input.route.weatherStatus ?? 'ok',
    officialAlerts: input.officialAlerts,
    incidents: input.incidents,
    criticalCheckpoints: sorted.map((cp) => ({
      name: cp.name || 'Corridor point',
      km: Math.round(cp.distanceFromStartKm),
      eta: cp.estimatedArrival,
      riskLevel: cp.riskLevel ?? 'UNKNOWN',
      riskScore: cp.riskScore ?? null,
      condition: cp.weather?.condition ?? cp.weather?.description ?? 'Unknown',
      tempC: cp.weather?.temperature ?? null,
      windKmh: getWindKmh(cp),
      precipProbPct: getPrecipProbPct(cp),
      precipMmH: getPrecipMmH(cp),
      visibilityKm: getVisibilityKm(cp),
    })),
  };
}

export function buildDeterministicExplanation(input: ExplainRouteInput): AiExplanationPayload {
  const { route, travelMode, officialAlerts, incidents } = input;
  const dist = Math.round(route.totalDistanceKm);
  const dur = Math.round(route.totalDurationMinutes);
  const riskTier = (route.overallRiskLevel || 'LOW').toUpperCase();
  const cps = route.checkpoints;

  const peakCp = cps.reduce<ExplainCheckpointInput | null>(
    (best, cur) => ((cur.riskScore ?? -1) > (best?.riskScore ?? -1) ? cur : best),
    null,
  );
  const maxWindKmh = cps.reduce<number>((m, c) => Math.max(m, getWindKmh(c)), 0);
  const maxPrecipProb = cps.reduce<number>((m, c) => Math.max(m, getPrecipProbPct(c)), 0);
  const maxPrecipMmH = cps.reduce<number>((m, c) => Math.max(m, getPrecipMmH(c)), 0);
  const minVisKm = cps.reduce<number | null>((min, c) => {
    const v = getVisibilityKm(c);
    if (v === null) return min;
    return min === null ? v : Math.min(min, v);
  }, null);

  const advisories: string[] = [];

  if (route.weatherStatus === 'unavailable') {
    return {
      headline: `${route.name}: ${dist} km (${dur} min) — Weather Feed Unavailable`,
      summary: `Route geometry spans ${dist} km (est. ${dur} min), but checkpoint weather data is currently unavailable. Weather safety cannot be confirmed for this corridor.`,
      advisories: [
        'Retry route assessment before departure to load live forecast data.',
        'Check official local weather and highway advisories prior to travel.',
      ],
      attributionNote:
        'Grounded deterministic summary: weather provider unavailable; no live road-closure feed connected.',
    };
  }

  const isLowRisk = riskTier === 'LOW' && (route.maxRiskScore ?? 0) < 30 && officialAlerts.length === 0;
  if (isLowRisk) {
    const cond = peakCp?.weather?.condition || 'generally clear conditions';
    advisories.push(
      travelMode === 'bike'
        ? `Two-wheeler travel looks favorable (${maxWindKmh} km/h peak wind); wear standard protective gear.`
        : `Normal highway driving conditions expected along this ${dist} km corridor.`,
    );
    if (input.alternativeCount > 1) {
      advisories.push(`${input.alternativeCount} candidate routes assessed; current selection maintains low weather exposure.`);
    }
    return {
      headline: `Favorable ${travelMode === 'bike' ? 'Ride' : 'Drive'} · ${riskTier} Risk (${dist} km, ${dur} min)`,
      summary: `Forecasts along ${route.name} indicate ${cond.toLowerCase()} with low weather risk across ${cps.length || 1} sampled checkpoints (peak wind ${maxWindKmh} km/h, rain chance ${maxPrecipProb}%).`,
      advisories,
      attributionNote:
        'Generated deterministically from verified corridor checkpoints. No live road-closure feed is connected.',
    };
  }

  const peakDesc = peakCp
    ? `Peak exposure (${peakCp.riskLevel ?? riskTier}, WRRI ${peakCp.riskScore ?? 'N/A'}) occurs near ${peakCp.name || 'Corridor point'} (~km ${Math.round(peakCp.distanceFromStartKm)}) with ${peakCp.weather?.description || peakCp.weather?.condition || 'adverse weather'}.`
    : `Elevated ${riskTier} weather exposure detected along the ${dist} km corridor.`;

  if (maxPrecipProb >= 50 || maxPrecipMmH >= 2.5) {
    advisories.push(
      `Expect up to ${maxPrecipProb}% rain probability (${maxPrecipMmH.toFixed(1)} mm/h peak rate); increase following distance.`,
    );
  }
  if (maxWindKmh >= 35) {
    advisories.push(
      travelMode === 'bike'
        ? `Strong crosswinds up to ${maxWindKmh} km/h expected; consider deferring two-wheeler travel.`
        : `Gusty winds up to ${maxWindKmh} km/h forecast; maintain firm control on open stretches.`,
    );
  }
  if (minVisKm !== null && minVisKm < 4) {
    advisories.push(`Reduced visibility (~${minVisKm} km) forecast at checkpoints; use low-beam headlights.`);
  }
  if (officialAlerts.length > 0) {
    advisories.push(`Official alert reported: ${officialAlerts[0]}`);
  } else {
    advisories.push('No live road-closure feed connected; verify official local traffic advisories before departing.');
  }

  return {
    headline: `${riskTier} Weather Risk · ${route.name} (${dist} km, ${dur} min)`,
    summary: `${peakDesc} Peak wind reaches ${maxWindKmh} km/h with ${maxPrecipProb}% precipitation probability.`,
    advisories: advisories.slice(0, 5),
    attributionNote:
      incidents.length > 0 || officialAlerts.length > 0
        ? 'Grounded in verified corridor forecasts and official alert inputs.'
        : 'Grounded in verified corridor forecasts only. Live road-closure and traffic feeds are not connected.',
  };
}

export class GroundedAiService {
  async explainRoute(rawInput: unknown): Promise<ExplainRouteResult> {
    const startedMs = Date.now();
    const parsedInput = parseExplainRouteInput(rawInput);
    if (!parsedInput) {
      throw new Error('Invalid grounded explanation input');
    }

    const context = buildCompactGroundContext(parsedInput);
    const requestId = crypto.randomUUID();
    const inputDigest = crypto
      .createHash('sha256')
      .update(JSON.stringify(context))
      .digest('hex')
      .slice(0, 16);

    const deterministic = buildDeterministicExplanation(parsedInput);
    const aiEndpoint = process.env.AI_EXPLANATION_URL?.trim();

    if (!aiEndpoint) {
      return {
        ...deterministic,
        grounded: true,
        fallbackUsed: true,
        fallbackReason: 'PROVIDER_UNCONFIGURED',
        promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
        auditId: requestId,
        generatedAt: new Date().toISOString(),
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

    try {
      const response = await axios.post(
        aiEndpoint,
        {
          promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
          rules: [
            'Use only facts in groundedContext.',
            'Never claim road closures, flooded bridges, detours, or cyclones unless listed in officialAlerts or incidents.',
          ],
          groundedContext: context,
        },
        {
          signal: controller.signal,
          timeout: AI_TIMEOUT_MS,
          headers: process.env.AI_EXPLANATION_API_KEY
            ? { Authorization: `Bearer ${process.env.AI_EXPLANATION_API_KEY}` }
            : undefined,
        },
      );

      const candidate = validateAiExplanationPayload(response.data?.data ?? response.data);
      if (!candidate) {
        console.warn('[GroundedAI] Schema validation failed; using deterministic fallback', {
          requestId,
          inputDigest,
          durationMs: Date.now() - startedMs,
        });
        return {
          ...deterministic,
          grounded: true,
          fallbackUsed: true,
          fallbackReason: 'SCHEMA_VALIDATION_FAILED',
          promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
          auditId: requestId,
          generatedAt: new Date().toISOString(),
        };
      }

      const combinedText = `${candidate.headline} ${candidate.summary} ${candidate.advisories.join(' ')}`;
      if (containsUnverifiedClosureClaim(combinedText, parsedInput.officialAlerts, parsedInput.incidents)) {
        console.warn('[GroundedAI] Hallucination guard rejected unverified closure claim', {
          requestId,
          inputDigest,
          durationMs: Date.now() - startedMs,
        });
        return {
          ...deterministic,
          grounded: true,
          fallbackUsed: true,
          fallbackReason: 'HALLUCINATION_GUARD_REJECTED',
          promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
          auditId: requestId,
          generatedAt: new Date().toISOString(),
        };
      }

      return {
        ...candidate,
        grounded: true,
        fallbackUsed: false,
        promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
        auditId: requestId,
        generatedAt: new Date().toISOString(),
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'CanceledError' || err?.name === 'AbortError' || err?.code === 'ECONNABORTED';
      return {
        ...deterministic,
        grounded: true,
        fallbackUsed: true,
        fallbackReason: isTimeout ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNAVAILABLE',
        promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
        auditId: requestId,
        generatedAt: new Date().toISOString(),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export const groundedAiService = new GroundedAiService();
