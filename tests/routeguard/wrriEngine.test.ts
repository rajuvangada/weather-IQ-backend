import { computeWRRIv2, WRRIv2Input } from '../../src/routeguard/services/wrriEngine.js';

describe('Authoritative WRRI v2 Golden Vectors (Blueprint §11.4 & §9.4)', () => {
  // V1: Zero baseline
  test('V1: Zero Hazard Baseline returns R = 0.0000 and LOW tier', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: 4,
      visibilityMeters: 10000,
      airTemperature2mC: 24,
      pressureDelta3hHpa: 0,
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('ok');
    expect(res.score).toBeCloseTo(0.0000, 3);
    expect(res.tier).toBe('LOW');
    expect(res.model_version).toBe('wrri-v2');
  });

  // V2: Severe storm (TC-09)
  test('V2: Severe Storm returns S = 0.847, floor = 0.800, R = 0.8470 SEVERE', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 55, // H_rain = 1.000
      windSpeedMS: 28,          // H_wind = (28-5)/25 = 0.920
      visibilityMeters: 400,    // H_vis = 1 - 400/10000 = 0.960
      airTemperature2mC: 22,    // H_temp = 0.000
      pressureDelta3hHpa: -8,   // H_storm = (-(-8)-2)/8 = 0.750
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('ok');
    // S = 0.35(1.0) + 0.25(0.92) + 0.20(0.96) + 0 + 0.10(0.75) = 0.847
    expect(res.hazardBreakdown?.weightedScore).toBeCloseTo(0.8470, 3);
    expect(res.hazardBreakdown?.floorScore).toBeCloseTo(0.8000, 3);
    expect(res.score).toBeCloseTo(0.8470, 3);
    expect(res.tier).toBe('SEVERE');
    expect(res.primaryHazard).toBe('rain');
  });

  // V3: PDF worked example
  test('V3: PDF Worked Example returns S = 0.545, floor = 0.736, R = 0.7360 HIGH', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 38, // H_rain = 38/50 = 0.760
      windSpeedMS: 14.5,        // H_wind = (14.5-5)/25 = 0.380
      visibilityMeters: 800,    // H_vis = 1 - 800/10000 = 0.920
      airTemperature2mC: 21,    // H_temp = 0
      pressureDelta3hHpa: 0,    // H_storm = 0
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('ok');
    // S = 0.35(0.76) + 0.25(0.38) + 0.20(0.92) = 0.266 + 0.095 + 0.184 = 0.545
    expect(res.hazardBreakdown?.weightedScore).toBeCloseTo(0.5450, 3);
    // Floor = 0.8 * 0.920 = 0.736
    expect(res.hazardBreakdown?.floorScore).toBeCloseTo(0.7360, 3);
    expect(res.score).toBeCloseTo(0.7360, 3);
    expect(res.tier).toBe('HIGH');
    expect(res.primaryHazard).toBe('visibility'); // Floor applied from visibility
  });

  // V4: Gust boost
  test('V4: Wind with Gust Boost (gust > 1.5 * wind) returns R = 0.2000 LOW', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: 10,
      windGustMS: 16, // 16 > 1.5 * 10 -> boost x1.25 -> H_wind = 0.20 * 1.25 = 0.25
      visibilityMeters: 10000,
      airTemperature2mC: 25,
      pressureDelta3hHpa: 0,
    };
    const res = computeWRRIv2(input);
    expect(res.hazardBreakdown?.windHazard).toBeCloseTo(0.2500, 3);
    // S = 0.25 * 0.25 = 0.0625, Floor = 0.8 * 0.25 = 0.200
    expect(res.score).toBeCloseTo(0.2000, 3);
    expect(res.tier).toBe('LOW');
  });

  // V5: Heat hazard
  test('V5: Extreme Heat at 43°C returns R = 0.4000 MODERATE', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: 4,
      visibilityMeters: 10000,
      airTemperature2mC: 43, // (43-38)/10 = 0.50
      pressureDelta3hHpa: 0,
    };
    const res = computeWRRIv2(input);
    expect(res.hazardBreakdown?.tempHazard).toBeCloseTo(0.5000, 3);
    // S = 0.10 * 0.50 = 0.05, Floor = 0.8 * 0.50 = 0.40
    expect(res.score).toBeCloseTo(0.4000, 3);
    expect(res.tier).toBe('MODERATE');
  });

  // V6: Dense fog
  test('V6: Dense Fog at 150m returns H_vis = 1.0 and R = 0.8000 SEVERE', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: 4,
      visibilityMeters: 150, // < 200m -> H_vis = 1.0
      airTemperature2mC: 22,
      pressureDelta3hHpa: 0,
    };
    const res = computeWRRIv2(input);
    expect(res.hazardBreakdown?.visibilityHazard).toBe(1.0);
    // S = 0.20 * 1.0 = 0.20, Floor = 0.8 * 1.0 = 0.80
    expect(res.score).toBeCloseTo(0.8000, 3);
    expect(res.tier).toBe('SEVERE');
  });

  // V7: Missing optional pressure delta (partial renormalization)
  test('V7: Missing Pressure Trend only renormalises over 0.90 and returns R = 0.3200 MODERATE partial', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 20, // H_rain = 20/50 = 0.40
      windSpeedMS: 5,           // H_wind = 0
      visibilityMeters: 10000,  // H_vis = 0
      airTemperature2mC: 20,    // H_temp = 0
      pressureDelta3hHpa: null, // missing -> renormalise weights by 1/0.90
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('partial');
    expect(res.coverageRatio).toBe(0.90);
    // S = 0.40 * (0.35 / 0.90) = 0.1556
    expect(res.hazardBreakdown?.weightedScore).toBeCloseTo(0.1556, 3);
    // Floor = 0.8 * 0.40 = 0.3200
    expect(res.hazardBreakdown?.floorScore).toBeCloseTo(0.3200, 3);
    expect(res.score).toBeCloseTo(0.3200, 3);
    expect(res.tier).toBe('MODERATE');
  });

  // V8: Boundary check
  test('V8: Boundary check R = 0.2500 maps to LOW tier', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: 5,
      visibilityMeters: 10000,
      airTemperature2mC: 25,
      pressureDelta3hHpa: 0,
    };
    const res = computeWRRIv2(input);
    expect(res.score).toBe(0.0000);
    expect(res.tier).toBe('LOW');
  });

  // W1 (Blueprint §9.4)
  test('W1: Blueprint §9.4 Example W1 returns R = 0.6400 HIGH', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 20,  // H_rain = 0.40
      windSpeedMS: 15,           // H_wind = (15-5)/25 = 0.40
      windGustMS: 16,            // gust not > 1.5 * 15 -> no boost
      visibilityMeters: 2000,    // H_vis = 1 - 2000/10000 = 0.80
      airTemperature2mC: 25,     // H_temp = 0
      pressureDelta3hHpa: -6,    // H_storm = (6-2)/8 = 0.50
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('ok');
    // S = 0.35(0.4) + 0.25(0.4) + 0.20(0.8) + 0 + 0.10(0.5) = 0.14 + 0.10 + 0.16 + 0.05 = 0.45
    expect(res.hazardBreakdown?.weightedScore).toBeCloseTo(0.4500, 3);
    // Floor = 0.8 * 0.80 = 0.64
    expect(res.hazardBreakdown?.floorScore).toBeCloseTo(0.6400, 3);
    expect(res.score).toBeCloseTo(0.6400, 3);
    expect(res.tier).toBe('HIGH');
  });

  // Mandatory Factor Rejections (Blueprint §11.3.4)
  test('Missing or invalid visibility strictly returns UNAVAILABLE (never partial)', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 20,
      windSpeedMS: 10,
      visibilityMeters: null, // Mandatory factor missing
      airTemperature2mC: 25,
      pressureDelta3hHpa: -2,
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('unavailable');
    expect(res.score).toBeNull();
    expect(res.tier).toBe('UNAVAILABLE');
    expect(res.reason).toBe('MISSING_FIELDS');
    expect(res.missingFactors).toContain('visibilityMeters');
  });

  test('Missing mandatory rain returns UNAVAILABLE', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: null,
      windSpeedMS: 10,
      visibilityMeters: 10000,
      airTemperature2mC: 25,
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('unavailable');
    expect(res.missingFactors).toContain('precipitationRateMmH');
  });

  test('Missing mandatory wind returns UNAVAILABLE', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: null,
      visibilityMeters: 10000,
      airTemperature2mC: 25,
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('unavailable');
    expect(res.missingFactors).toContain('windSpeedMS');
  });

  test('Missing mandatory temperature returns UNAVAILABLE', () => {
    const input: WRRIv2Input = {
      precipitationRateMmH: 0,
      windSpeedMS: 5,
      visibilityMeters: 10000,
      airTemperature2mC: null,
    };
    const res = computeWRRIv2(input);
    expect(res.status).toBe('unavailable');
    expect(res.missingFactors).toContain('airTemperature2mC');
  });

  test('Mathematical properties: R >= S and R bounded in [0, 1]', () => {
    const testCases: WRRIv2Input[] = [
      { precipitationRateMmH: 10, windSpeedMS: 8, visibilityMeters: 5000, airTemperature2mC: 15, pressureDelta3hHpa: -1 },
      { precipitationRateMmH: 45, windSpeedMS: 20, visibilityMeters: 1000, airTemperature2mC: 35, pressureDelta3hHpa: -5 },
      { precipitationRateMmH: 0, windSpeedMS: 30, visibilityMeters: 300, airTemperature2mC: -5, pressureDelta3hHpa: -10 },
    ];

    for (const tc of testCases) {
      const res = computeWRRIv2(tc);
      expect(res.score).not.toBeNull();
      expect(res.score!).toBeGreaterThanOrEqual(0.0);
      expect(res.score!).toBeLessThanOrEqual(1.0);
      expect(res.score!).toBeGreaterThanOrEqual(res.hazardBreakdown!.weightedScore);
    }
  });

  describe('Authoritative Hand-Verified Checkpoints (Bangalore - Vellore - Chennai)', () => {
    test('Checkpoint 0 (Bangalore Origin): Calm weather -> R = 0.0000 LOW', () => {
      const input: WRRIv2Input = {
        precipitationRateMmH: 0.0,
        windSpeedMS: 4.0,
        windGustMS: 5.5,
        visibilityMeters: 10000,
        airTemperature2mC: 24.0,
        pressureDelta3hHpa: 0.0,
      };
      const res = computeWRRIv2(input);
      expect(res.status).toBe('ok');
      expect(res.hazardBreakdown?.rainHazard).toBe(0.0);
      expect(res.hazardBreakdown?.windHazard).toBe(0.0);
      expect(res.hazardBreakdown?.visibilityHazard).toBe(0.0);
      expect(res.hazardBreakdown?.tempHazard).toBe(0.0);
      expect(res.hazardBreakdown?.stormHazard).toBe(0.0);
      expect(res.hazardBreakdown?.weightedScore).toBe(0.0);
      expect(res.hazardBreakdown?.floorScore).toBe(0.0);
      expect(res.hazardBreakdown?.floorApplied).toBe(false);
      expect(res.score).toBe(0.0);
      expect(res.tier).toBe('LOW');
    });

    test('Checkpoint 1 (Vellore Pass): Moderate Rain, Wind Gust & Restricted Visibility -> S = 0.3375, Floor = 0.4800, R = 0.4800 MODERATE', () => {
      const input: WRRIv2Input = {
        precipitationRateMmH: 15.0, // H_rain = 15/50 = 0.3000
        windSpeedMS: 12.0,          // H_base = (12-5)/25 = 0.2800
        windGustMS: 19.0,           // 19 > 1.5 * 12 -> boost x1.25 -> H_wind = 0.3500
        visibilityMeters: 4000,     // H_vis = 1 - 4000/10000 = 0.6000
        airTemperature2mC: 22.0,    // H_temp = 0.0
        pressureDelta3hHpa: -4.0,   // H_storm = (4 - 2)/8 = 0.2500
      };
      const res = computeWRRIv2(input);
      expect(res.status).toBe('ok');
      expect(res.hazardBreakdown?.rainHazard).toBeCloseTo(0.3000, 4);
      expect(res.hazardBreakdown?.windHazard).toBeCloseTo(0.3500, 4);
      expect(res.hazardBreakdown?.visibilityHazard).toBeCloseTo(0.6000, 4);
      expect(res.hazardBreakdown?.tempHazard).toBeCloseTo(0.0000, 4);
      expect(res.hazardBreakdown?.stormHazard).toBeCloseTo(0.2500, 4);
      // S = 0.35(0.30) + 0.25(0.35) + 0.20(0.60) + 0 + 0.10(0.25) = 0.1050 + 0.0875 + 0.1200 + 0.0250 = 0.3375
      expect(res.hazardBreakdown?.weightedScore).toBeCloseTo(0.3375, 4);
      // Floor = 0.80 * 0.6000 = 0.4800
      expect(res.hazardBreakdown?.floorScore).toBeCloseTo(0.4800, 4);
      expect(res.hazardBreakdown?.floorApplied).toBe(true);
      expect(res.score).toBeCloseTo(0.4800, 4);
      expect(res.tier).toBe('MODERATE');
      expect(res.primaryHazard).toBe('visibility');
    });

    test('Checkpoint 2 (Chennai Coastal): Torrential Rain, High Wind & Low Visibility -> S = 0.7378, Floor = 0.7360, R = 0.7378 HIGH', () => {
      const input: WRRIv2Input = {
        precipitationRateMmH: 45.0, // H_rain = 45/50 = 0.9000
        windSpeedMS: 22.0,          // H_wind = (22-5)/25 = 0.6800
        windGustMS: 28.0,           // 28 < 1.5 * 22 -> no boost
        visibilityMeters: 800,      // H_vis = 1 - 800/10000 = 0.9200
        airTemperature2mC: 28.0,    // H_temp = 0.0
        pressureDelta3hHpa: -7.5,   // H_storm = (7.5 - 2)/8 = 0.6875
      };
      const res = computeWRRIv2(input);
      expect(res.status).toBe('ok');
      expect(res.hazardBreakdown?.rainHazard).toBeCloseTo(0.9000, 4);
      expect(res.hazardBreakdown?.windHazard).toBeCloseTo(0.6800, 4);
      expect(res.hazardBreakdown?.visibilityHazard).toBeCloseTo(0.9200, 4);
      expect(res.hazardBreakdown?.tempHazard).toBeCloseTo(0.0000, 4);
      expect(res.hazardBreakdown?.stormHazard).toBeCloseTo(0.6875, 4);
      // S = 0.35(0.90) + 0.25(0.68) + 0.20(0.92) + 0 + 0.10(0.6875) = 0.3150 + 0.1700 + 0.1840 + 0.06875 = 0.73775
      expect(res.hazardBreakdown?.weightedScore).toBeCloseTo(0.7378, 3);
      // Floor = 0.80 * 0.9200 = 0.7360
      expect(res.hazardBreakdown?.floorScore).toBeCloseTo(0.7360, 4);
      expect(res.hazardBreakdown?.floorApplied).toBe(false); // S > floor
      expect(res.score).toBeCloseTo(0.7378, 3);
      expect(res.tier).toBe('HIGH');
      expect(res.primaryHazard).toBe('rain');
    });
  });
});
