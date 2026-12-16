import { reachesIndia, ServiceAreas } from './service-areas';

describe('ServiceAreas (audit P1/N3: empty answer where no shop can be)', () => {
  it('Kochi, Delhi and the Andamans reach India', async () => {
    const areas = new ServiceAreas();
    await expect(areas.reaches({ lat: 10.0159, lng: 76.3419 }, 1000)).resolves.toBe(true);
    expect(reachesIndia({ lat: 28.6, lng: 77.2 }, 5000)).toBe(true);
    expect(reachesIndia({ lat: 11.62, lng: 92.72 }, 1000)).toBe(true);
  });

  it('London, New York and the open sea do not', () => {
    expect(reachesIndia({ lat: 51.5, lng: -0.12 }, 30_000)).toBe(false);
    expect(reachesIndia({ lat: 40.7, lng: -74 }, 30_000)).toBe(false);
    expect(reachesIndia({ lat: 2, lng: 76 }, 30_000)).toBe(false);
  });

  it('a big radius from just outside the bounds still reaches in', () => {
    // 0.2° (~22 km) south of the southern edge.
    expect(reachesIndia({ lat: 6.3, lng: 77 }, 30_000)).toBe(true);
    expect(reachesIndia({ lat: 6.3, lng: 77 }, 1000)).toBe(false);
  });
});
