import { inIndia, placeLabel, placeRadiusKm } from '@adsapp/shared';
import {
  columnIndex,
  officeLocality,
  parseCsvLine,
  PincodeCollector,
  tidyName,
} from './pincode-import';

const HEADER =
  'circlename,regionname,divisionname,officename,pincode,officetype,delivery,district,statename,latitude,longitude';

function collect(lines: string[]) {
  const collector = new PincodeCollector(columnIndex(parseCsvLine(HEADER)));
  for (const l of lines) collector.add(parseCsvLine(l));
  return collector;
}

describe('India Post pincode import (places by pincode)', () => {
  it('reads quoted fields', () => {
    expect(parseCsvLine('a,"b, c","say ""hi""", d ')).toEqual(['a', 'b, c', 'say "hi"', 'd']);
  });

  it('finds the columns whatever their case, and names the missing ones', () => {
    expect(columnIndex(['OfficeName', 'Pincode', 'Office Type', 'District', 'StateName'])).toEqual({
      office: 0,
      pincode: 1,
      type: 2,
      district: 3,
      state: 4,
      lat: -1,
      lng: -1,
    });
    expect(() => columnIndex(['officename', 'pincode'])).toThrow(/type, district, state/);
  });

  it('cleans office and district names', () => {
    expect(officeLocality('Edappally S.O')).toBe('Edappally');
    expect(officeLocality('THIRUVANANTHAPURAM G.P.O.')).toBe('Thiruvananthapuram');
    expect(officeLocality('Vazhakkala BO')).toBe('Vazhakkala');
    expect(tidyName('JAMMU AND KASHMIR')).toBe('Jammu and Kashmir');
    expect(tidyName('Tamil Nadu')).toBe('Tamil Nadu');
  });

  it('names a pincode after its sub office, not a branch, and averages the positions', () => {
    const rows = collect([
      'Kerala Circle,Kochi,Ernakulam,Vazhakkala B.O,682030,BO,Delivery,ERNAKULAM,KERALA,10.02,76.33',
      'Kerala Circle,Kochi,Ernakulam,Kakkanad S.O,682030,S.O,Delivery,ERNAKULAM,KERALA,10.00,76.35',
      'Kerala Circle,Kochi,Ernakulam,Edappally S.O,682024,S.O,Delivery,ERNAKULAM,KERALA,NA,NA',
    ]).rows();
    expect(rows).toEqual([
      {
        pincode: '682024',
        name: 'Edappally',
        district: 'Ernakulam',
        state: 'Kerala',
        lat: null,
        lng: null,
      },
      {
        pincode: '682030',
        name: 'Kakkanad',
        district: 'Ernakulam',
        state: 'Kerala',
        lat: expect.closeTo(10.01, 5) as number,
        lng: expect.closeTo(76.34, 5) as number,
      },
    ]);
  });

  it('skips bad pincodes and ignores positions outside India', () => {
    const c = collect([
      'x,x,x,Nowhere S.O,012345,S.O,Delivery,X,Y,10,76',
      'x,x,x,Swapped S.O,682001,S.O,Delivery,ERNAKULAM,KERALA,76.27,9.96',
    ]);
    expect(c.skipped).toBe(1);
    expect(c.rows()).toMatchObject([{ pincode: '682001', lat: null, lng: null }]);
  });
});

describe('place helpers', () => {
  it('opens a place with the smallest radius covering 90% of its shops, at most 20 km', () => {
    expect(placeRadiusKm(0)).toBe(1);
    expect(placeRadiusKm(800)).toBe(1);
    expect(placeRadiusKm(2_400)).toBe(3);
    expect(placeRadiusKm(9_000)).toBe(10);
    expect(placeRadiusKm(45_000)).toBe(20);
  });

  it('knows India from elsewhere, and labels places', () => {
    expect(inIndia({ lat: 10.0159, lng: 76.3419 })).toBe(true);
    expect(inIndia({ lat: 51.5, lng: -0.12 })).toBe(false);
    expect(placeLabel({ name: 'Edappally', district: 'Ernakulam' })).toBe('Edappally, Ernakulam');
    expect(placeLabel({ name: 'Thrissur', district: 'Thrissur' })).toBe('Thrissur');
  });
});
