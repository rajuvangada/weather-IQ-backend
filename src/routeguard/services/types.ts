import {
  RiskTier,
  Checkpoint,
  RouteOption,
  RoutePlanRequest as SharedRoutePlanRequest,
  RoutePlanResponse as SharedRoutePlanResponse,
  AvailableCheckpointWeather,
  UnavailableCheckpointWeather,
  CheckpointWeather as SharedCheckpointWeather,
  HazardBreakdown as SharedHazardBreakdown,
  Coordinate,
} from '@weatheriq/shared';

export type RiskLevel = RiskTier;
export type GeoPoint = Coordinate;

export type CheckpointWeather = SharedCheckpointWeather | {
  temperature?: number;
  feelsLike?: number;
  humidity?: number;
  windSpeed?: number;
  visibility?: number;
  condition?: string;
  description?: string;
  icon?: string;
  precipitationRate?: number;
  precipitationProb?: number;
  source?: string;
  forecastTime?: string;
  isUnavailable?: boolean;
  status?: 'available' | 'unavailable';
  code?: string;
  reason?: string;
};

export type HazardBreakdown = SharedHazardBreakdown;

export type RouteCheckpoint = Partial<Checkpoint> & {
  index: number;
  lat: number;
  lon: number;
  name?: string;
  distanceFromStartKm?: number;
  segmentDistanceKm?: number;
  estimatedArrival?: string;
  estimatedArrivalTime?: string;
  weather?: CheckpointWeather | null;
  riskScore?: number | null;
  riskLevel?: RiskTier;
  riskColor?: string;
  hazardBreakdown?: any;
  advisories?: string[];
};

export type CandidateRoute = RouteOption & {
  averageRiskScore?: number | null;
  maxRiskScore?: number | null;
  overallRiskLevel?: RiskTier;
  rank?: number;
  recommendationReason?: string;
};

export type RoutePlanRequest = SharedRoutePlanRequest;
export type RoutePlanResponse = SharedRoutePlanResponse;
