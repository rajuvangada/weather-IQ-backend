import { jest } from '@jest/globals';
import { GeocodingService } from '../../src/routeguard/services/geocodingService.js';
import axios from 'axios';

describe('Nominatim Geocoding Service Tests', () => {
  let service: GeocodingService;
  let getSpy: any;

  beforeEach(() => {
    service = new GeocodingService();
    jest.clearAllMocks();
    getSpy = jest.spyOn(axios, 'get');
  });

  afterEach(() => {
    getSpy.mockRestore();
  });

  it('Returns empty array for empty or whitespace query without network call', async () => {
    const res = await service.searchPlace('   ');
    expect(res).toEqual([]);
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('Caches query results for 24 hours and serves subsequent requests from cache', async () => {
    const uniqueCity = `Bengaluru_${Date.now()}`;
    const mockNominatimResponse = {
      data: [
        {
          place_id: 12345,
          name: uniqueCity,
          display_name: `${uniqueCity}, Karnataka, India`,
          lat: '12.9716',
          lon: '77.5946',
          type: 'city',
        },
      ],
    };

    getSpy.mockResolvedValueOnce(mockNominatimResponse);

    const firstCall = await service.searchPlace(uniqueCity);
    expect(firstCall).toHaveLength(1);
    expect(firstCall[0].lat).toBe(12.9716);
    expect(firstCall[0].lon).toBe(77.5946);
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Verify User-Agent header passed to Nominatim
    const headers = getSpy.mock.calls[0][1]?.headers;
    expect(headers?.['User-Agent']).toContain('RouteGuard-WeatherIQ/1.0');

    // Second call with case variation should hit cache
    const secondCall = await service.searchPlace(`  ${uniqueCity.toLowerCase()}  `);
    expect(secondCall).toHaveLength(1);
    expect(getSpy).toHaveBeenCalledTimes(1); // No second upstream call
  });
});
