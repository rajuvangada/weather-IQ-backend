import {
  assessCheckpointRisk,
  calculateRainHazard,
  calculateWindHazard,
  calculateVisibilityHazard,
  calculateTempHazard,
  calculateStormHazard,
} from '../../src/routeguard/services/riskScoringService.js';
import { FREEZING_ADVISORY } from '@weatheriq/shared';

describe('WRRI Calculation & Validation Test Vectors (TV-01 through TV-13)', () => {
  it('TV-01: Zero Hazard Baseline returns 0.0000 and LOW tier', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: 0.0,
      windSpeedMS: 4.0,
      visibilityMeters: 10000,
      airTemperature2mC: 22.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBe(0.0000);
    expect(res.tier).toBe('LOW');
    expect(res.completeness).toBe('complete');
    expect(res.coverageRatio).toBe(1.0);
    expect(res.missingFactors).toHaveLength(0);
    expect(res.invalidFactors).toHaveLength(0);
  });

  it('TV-02: Wind Lower Boundary at 8.0 m/s returns H_wind = 0.0 and LOW tier', () => {
    expect(calculateWindHazard(8.0)).toBe(0.0);
    const res = assessCheckpointRisk({
      precipitationRateMmH: 0.0,
      windSpeedMS: 8.0,
      visibilityMeters: 10000,
      airTemperature2mC: 25.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBe(0.0000);
    expect(res.tier).toBe('LOW');
  });

  it('TV-03: Wind Upper Boundary at 25.0 m/s applies floor of 0.8000 and SEVERE tier', () => {
    expect(calculateWindHazard(25.0)).toBe(1.0);
    const res = assessCheckpointRisk({
      precipitationRateMmH: 0.0,
      windSpeedMS: 25.0,
      visibilityMeters: 10000,
      airTemperature2mC: 25.0,
      pressureDelta3hHpa: 0.0,
    });
    // Weighted = 0.20 * 1.0 = 0.20. Floor = 0.80 * 1.0 = 0.80
    expect(res.score).toBe(0.8000);
    expect(res.tier).toBe('SEVERE');
    expect(res.hazardBreakdown?.floorApplied).toBe(true);
    expect(res.hazardBreakdown?.worstFactor).toBe('wind');
  });

  it('TV-04: Vis Lower Boundary at 10000 m returns H_vis = 0.0 and LOW tier', () => {
    expect(calculateVisibilityHazard(10000)).toBe(0.0);
    const res = assessCheckpointRisk({
      precipitationRateMmH: 0.0,
      windSpeedMS: 4.0,
      visibilityMeters: 10000,
      airTemperature2mC: 20.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBe(0.0000);
    expect(res.tier).toBe('LOW');
  });

  it('TV-05: Vis Dense Fog Boundary at 500 m applies floor of 0.8000 and SEVERE tier', () => {
    expect(calculateVisibilityHazard(500)).toBe(1.0);
    const res = assessCheckpointRisk({
      precipitationRateMmH: 0.0,
      windSpeedMS: 4.0,
      visibilityMeters: 500,
      airTemperature2mC: 20.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBe(0.8000);
    expect(res.tier).toBe('SEVERE');
    expect(res.hazardBreakdown?.worstFactor).toBe('visibility');
  });

  it('TV-06: Temp Freezing Boundary at -2.0°C returns floor of 0.8000, SEVERE tier, and advisory', () => {
    expect(calculateTempHazard(-2.0)).toBe(1.0);
    const res = assessCheckpointRisk({
      precipitationRateMmH: 0.0,
      windSpeedMS: 4.0,
      visibilityMeters: 10000,
      airTemperature2mC: -2.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBe(0.8000);
    expect(res.tier).toBe('SEVERE');
    expect(res.advisories).toContain(FREEZING_ADVISORY);
  });

  it('TV-07: Saturated Upper Limits clamp all sub-factors to 1.0 and return 1.0000 SEVERE', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: 50.0,
      windSpeedMS: 35.0,
      visibilityMeters: 200,
      airTemperature2mC: 52.0,
      pressureDelta3hHpa: -12.0,
    });
    expect(res.score).toBe(1.0000);
    expect(res.tier).toBe('SEVERE');
  });

  it('TV-08: Negative Mandatory Rain is INVALID and returns UNAVAILABLE (never clamped to safe)', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: -5.0,
      windSpeedMS: 4.0,
      visibilityMeters: 10000,
      airTemperature2mC: 20.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBeNull();
    expect(res.tier).toBe('UNAVAILABLE');
    expect(res.color).toBe('#94A3B8');
    expect(res.completeness).toBe('invalid');
    expect(res.reason).toBe('INVALID_MANDATORY_FACTOR');
    expect(res.invalidFactors).toContain('precipitationRateMmH');
  });

  it('TV-09: Missing Mandatory Rain returns UNAVAILABLE', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: null,
      windSpeedMS: 10.0,
      visibilityMeters: 5000,
      airTemperature2mC: 20.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBeNull();
    expect(res.tier).toBe('UNAVAILABLE');
    expect(res.color).toBe('#94A3B8');
    expect(res.completeness).toBe('unavailable');
    expect(res.missingFactors).toContain('precipitationRateMmH');
  });

  it('TV-10: Missing Mandatory Wind returns UNAVAILABLE', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: 5.0,
      windSpeedMS: null,
      visibilityMeters: 5000,
      airTemperature2mC: 20.0,
      pressureDelta3hHpa: 0.0,
    });
    expect(res.score).toBeNull();
    expect(res.tier).toBe('UNAVAILABLE');
    expect(res.color).toBe('#94A3B8');
    expect(res.missingFactors).toContain('windSpeedMS');
  });

  it('TV-11: Rain + Wind Only renormalises weights (0.55 coverage) and returns 0.4043 MODERATE', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: 10.0,
      windSpeedMS: 15.0,
      visibilityMeters: null,
      airTemperature2mC: null,
      pressureDelta3hHpa: null,
    });
    expect(res.completeness).toBe('partial');
    expect(res.coverageRatio).toBe(0.55);
    expect(res.score).toBeCloseTo(0.4043, 3);
    expect(res.tier).toBe('MODERATE');
  });

  it('TV-12: Rain + Wind + Temp applies floor of 0.4800 and MODERATE tier', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: 10.0,
      windSpeedMS: 15.0,
      visibilityMeters: null,
      airTemperature2mC: 0.0,
      pressureDelta3hHpa: null,
    });
    expect(res.completeness).toBe('partial');
    expect(res.coverageRatio).toBe(0.65);
    expect(res.score).toBe(0.4800);
    expect(res.tier).toBe('MODERATE');
    expect(res.hazardBreakdown?.floorApplied).toBe(true);
    expect(res.advisories).toContain(FREEZING_ADVISORY);
  });

  it('TV-13: Invalid Optional Temp drops temp factor, marks partial, and recalculates with remaining valid factors', () => {
    const res = assessCheckpointRisk({
      precipitationRateMmH: 10.0,
      windSpeedMS: 15.0,
      visibilityMeters: 8000,
      airTemperature2mC: 85.0, // Invalid physical temp (> 60C)
      pressureDelta3hHpa: 0.0,
    });
    expect(res.completeness).toBe('partial');
    expect(res.coverageRatio).toBe(0.90); // 0.35 + 0.20 + 0.25 + 0.10
    expect(res.invalidFactors).toContain('airTemperature2mC');
    expect(res.score).not.toBeNull();
  });
});
