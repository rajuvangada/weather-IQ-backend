/**
 * Wave 4: Grounded AI Layer (P2-2) — 5 QA Validation Scenarios
 */
import { jest } from '@jest/globals';
import axios from 'axios';
import request from 'supertest';
import app from '../src/app.js';
import { cache } from '../src/config/redis.js';
import {
  groundedAiService,
  containsUnverifiedClosureClaim,
} from '../src/routeguard/services/groundedAiService.js';
import { GeocodingService } from '../src/routeguard/services/geocodingService.js';

describe('Wave 4: Grounded AI Layer & 5 QA Scenarios', () => {
  const originalAiUrl = process.env.AI_EXPLANATION_URL;
  let postSpy: any;
  let getSpy: any;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AI_EXPLANATION_URL;
    postSpy = jest.spyOn(axios, 'post');
    getSpy = jest.spyOn(axios, 'get');
  });

  afterEach(() => {
    if (originalAiUrl !== undefined) {
      process.env.AI_EXPLANATION_URL = originalAiUrl;
    } else {
      delete process.env.AI_EXPLANATION_URL;
    }
    jest.restoreAllMocks();
  });

  it('Scenario 1: Normal weather explanation cites verified distance, ETA and checkpoint risk without inventing hazards', async () => {
    const res = await request(app)
      .post('/api/routeguard/explain')
      .send({
        travelMode: 'car',
        alternativeCount: 2,
        route: {
          name: 'NH 16',
          totalDistanceKm: 185,
          totalDurationMinutes: 190,
          overallRiskLevel: 'MODERATE',
          overallRiskScore: 34,
          maxRiskScore: 38,
          checkpoints: [
            {
              name: 'Eluru',
              distanceFromStartKm: 62,
              riskLevel: 'MODERATE',
              riskScore: 38,
              weather: {
                condition: 'Clouds',
                description: 'scattered clouds',
                temperature: 29,
                windSpeedMS: 6,
                precipitationProb: 0.25,
                precipitationRateMmH: 0.4,
                visibilityMeters: 9000,
              },
            },
          ],
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.grounded).toBe(true);
    expect(res.body.data.summary).toContain('Eluru');
    expect(res.body.data.summary).toContain('km 62');
    expect(containsUnverifiedClosureClaim(res.body.data.summary, [], [])).toBe(false);
  });

  it('Scenario 2: Severe storm warning without closure feed rejects hallucinated closure claims and uses deterministic brief', async () => {
    process.env.AI_EXPLANATION_URL = 'http://localhost:5999/explain';
    postSpy.mockResolvedValueOnce({
      data: {
        headline: 'Severe Storm Ahead',
        summary: 'NH 65 bridge is flooded and road is closed near Suryapet; take detour via Khammam.',
        advisories: ['Detour via Khammam immediately.'],
        attributionNote: 'AI generated.',
      },
    });

    const result = await groundedAiService.explainRoute({
      travelMode: 'bike',
      alternativeCount: 1,
      route: {
        name: 'NH 65',
        totalDistanceKm: 275,
        totalDurationMinutes: 260,
        overallRiskLevel: 'SEVERE',
        overallRiskScore: 78,
        maxRiskScore: 84,
        checkpoints: [
          {
            name: 'Suryapet',
            distanceFromStartKm: 140,
            riskLevel: 'SEVERE',
            riskScore: 84,
            weather: {
              condition: 'Thunderstorm',
              description: 'heavy intensity rain',
              windSpeedMS: 12,
              precipitationProb: 0.9,
              precipitationRateMmH: 14.5,
              visibilityMeters: 2200,
            },
          },
        ],
      },
      officialAlerts: [],
      incidents: [],
    });

    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('HALLUCINATION_GUARD_REJECTED');
    expect(result.summary).toContain('Suryapet');
    expect(result.attributionNote).toMatch(/road-closure.*not connected/i);
    expect(containsUnverifiedClosureClaim(`${result.headline} ${result.summary}`, [], [])).toBe(false);
  });

  it('Scenario 3: Ambiguous search selection returns ranked Nominatim candidates with state/country metadata', async () => {
    const cacheGetSpy = jest.spyOn(cache, 'get').mockResolvedValue(null);
    const cacheSetSpy = jest.spyOn(cache, 'set').mockResolvedValue(undefined);
    getSpy.mockResolvedValueOnce({
      data: [
        {
          place_id: 101,
          display_name: 'Springfield, Sangamon County, Illinois, United States',
          lat: '39.7817',
          lon: '-89.6501',
          address: { city: 'Springfield', state: 'Illinois', country: 'United States' },
        },
        {
          place_id: 102,
          display_name: 'Springfield, Greene County, Missouri, United States',
          lat: '37.2090',
          lon: '-93.2923',
          address: { city: 'Springfield', state: 'Missouri', country: 'United States' },
        },
      ],
    });

    const geo = new GeocodingService();
    const matches = await geo.searchPlace('Springfield');

    expect(matches.length).toBe(2);
    expect(matches[0].displayName).toContain('Illinois');
    expect(matches[1].displayName).toContain('Missouri');

    cacheGetSpy.mockRestore();
    cacheSetSpy.mockRestore();
  });

  it('Scenario 4: AI provider timeout (>2.5s) / offline degrades gracefully to deterministic template', async () => {
    process.env.AI_EXPLANATION_URL = 'http://localhost:5999/explain';
    const timeoutErr = Object.assign(new Error('timeout of 2500ms exceeded'), {
      name: 'CanceledError',
      code: 'ECONNABORTED',
    });
    postSpy.mockRejectedValueOnce(timeoutErr);

    const res = await request(app)
      .post('/api/routeguard/explain')
      .send({
        travelMode: 'car',
        route: {
          name: 'NH 44',
          totalDistanceKm: 120,
          totalDurationMinutes: 110,
          overallRiskLevel: 'LOW',
          overallRiskScore: 15,
          maxRiskScore: 18,
          checkpoints: [
            {
              name: 'Kurnool',
              distanceFromStartKm: 60,
              riskLevel: 'LOW',
              riskScore: 18,
              weather: { condition: 'Clear', windSpeedMS: 3, precipitationProb: 0.05 },
            },
          ],
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.data.fallbackUsed).toBe(true);
    expect(res.body.data.fallbackReason).toBe('PROVIDER_TIMEOUT');
    expect(res.body.data.headline).toMatch(/Favorable Drive/i);
  });

  it('Scenario 5: Low-risk / no-issue trip reports favorable conditions honestly without synthetic urgency', async () => {
    const result = await groundedAiService.explainRoute({
      travelMode: 'car',
      alternativeCount: 1,
      route: {
        name: 'ORR Corridor',
        totalDistanceKm: 48,
        totalDurationMinutes: 45,
        overallRiskLevel: 'LOW',
        overallRiskScore: 8,
        maxRiskScore: 12,
        checkpoints: [
          {
            name: 'Gachibowli',
            distanceFromStartKm: 24,
            riskLevel: 'LOW',
            riskScore: 12,
            weather: { condition: 'Clear', windSpeedMS: 2.5, precipitationProb: 0.0 },
          },
        ],
      },
      officialAlerts: [],
      incidents: [],
    });

    expect(result.headline).toMatch(/Favorable Drive · LOW Risk/i);
    expect(result.summary).toMatch(/low weather risk/i);
    expect(result.advisories.some((a) => /normal highway driving conditions/i.test(a))).toBe(true);
  });

  it('Scenario 6: Heavy rainfall along selected checkpoints surfaces verified precip metrics without inventing closures', async () => {
    const result = await groundedAiService.explainRoute({
      travelMode: 'car',
      alternativeCount: 1,
      route: {
        name: 'NH 16 Coastal',
        totalDistanceKm: 210,
        totalDurationMinutes: 230,
        overallRiskLevel: 'HIGH',
        overallRiskScore: 68,
        maxRiskScore: 74,
        checkpoints: [
          {
            name: 'Rajahmundry',
            distanceFromStartKm: 135,
            riskLevel: 'HIGH',
            riskScore: 74,
            weather: {
              condition: 'Rain',
              description: 'heavy rain',
              windSpeedMS: 9,
              precipitationProb: 0.9,
              precipitationRateMmH: 12.4,
              visibilityMeters: 3500,
            },
          },
        ],
      },
      officialAlerts: [],
      incidents: [],
    });

    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('PROVIDER_UNCONFIGURED');
    expect(result.summary).toContain('Rajahmundry');
    expect(result.advisories.some((a) => /90% rain probability \(12\.4 mm\/h peak rate\)/i.test(a))).toBe(true);
    expect(result.advisories.some((a) => /No live road-closure feed connected/i.test(a))).toBe(true);
    expect(containsUnverifiedClosureClaim(`${result.headline} ${result.summary}`, [], [])).toBe(false);
  });

  it('Scenario 7: Official weather alert available includes the alert and permits verified alert context', async () => {
    const result = await groundedAiService.explainRoute({
      travelMode: 'car',
      alternativeCount: 1,
      route: {
        name: 'East Coast Corridor',
        totalDistanceKm: 160,
        totalDurationMinutes: 175,
        overallRiskLevel: 'SEVERE',
        overallRiskScore: 82,
        maxRiskScore: 86,
        checkpoints: [
          {
            name: 'Kakinada',
            distanceFromStartKm: 90,
            riskLevel: 'SEVERE',
            riskScore: 86,
            weather: {
              condition: 'Thunderstorm',
              description: 'heavy thunderstorm',
              windSpeedMS: 16,
              precipitationProb: 0.95,
              precipitationRateMmH: 18.0,
              visibilityMeters: 1800,
            },
          },
        ],
      },
      officialAlerts: ['IMD Orange Alert: Heavy rainfall and squally winds expected over East Godavari.'],
      incidents: [],
    });

    expect(result.advisories.some((a) => /Official alert reported: IMD Orange Alert/i.test(a))).toBe(true);
    expect(result.attributionNote).toMatch(/official alert inputs/i);
  });

  it('Scenario 8: Missing weather data (weatherStatus: unavailable) never claims safe or clear conditions', async () => {
    const result = await groundedAiService.explainRoute({
      travelMode: 'car',
      alternativeCount: 1,
      route: {
        name: 'NH 44',
        totalDistanceKm: 145,
        totalDurationMinutes: 130,
        overallRiskLevel: 'UNAVAILABLE',
        weatherStatus: 'unavailable',
        checkpoints: [],
      },
      officialAlerts: [],
      incidents: [],
    });

    expect(result.headline).toMatch(/Weather Feed Unavailable/i);
    expect(result.summary).toMatch(/Weather safety cannot be confirmed/i);
    expect(result.summary).not.toMatch(/favorable|low risk|clear/i);
  });
});
