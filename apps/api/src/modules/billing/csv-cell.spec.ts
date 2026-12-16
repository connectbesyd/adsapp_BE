import { csvText } from './csv-cell';

describe('csvText', () => {
  it('leaves plain text alone', () => {
    expect(csvText('Basic + Delivery')).toBe('Basic + Delivery');
    expect(csvText('2026-12-01')).toBe('2026-12-01');
  });

  it('quotes commas, quotes and line breaks', () => {
    expect(csvText('Kochi, Ernakulam')).toBe('"Kochi, Ernakulam"');
    expect(csvText('The "best" plan')).toBe('"The ""best"" plan"');
    expect(csvText('two\nlines')).toBe('"two\nlines"');
  });

  it('stops text from running as a spreadsheet formula', () => {
    expect(csvText('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvText('+91')).toBe("'+91");
    expect(csvText('-1+1')).toBe("'-1+1");
    expect(csvText('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvText('\tcmd')).toBe("'\tcmd");
  });
});
