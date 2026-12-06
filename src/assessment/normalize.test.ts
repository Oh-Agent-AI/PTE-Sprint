import { describe, expect, it } from 'vitest';
import { normalizeForSpeech, numberToWords, ukToUs } from './normalize';

describe('normalizeForSpeech', () => {
  it('numbers and words become identical', () => {
    expect(normalizeForSpeech('A brisk 30 minute walk')).toEqual(normalizeForSpeech('a brisk thirty minute walk'));
    expect(normalizeForSpeech('10 minutes')).toEqual(['ten', 'minutes']);
    expect(normalizeForSpeech('25% of')).toEqual(['twenty', 'five', 'percent', 'of']);
    expect(normalizeForSpeech('the 1st and 21st')).toEqual(['the', 'first', 'and', 'twenty', 'first']);
    expect(numberToWords(1990)).toEqual(['nineteen', 'ninety']);
    expect(numberToWords(2005)).toEqual(['two', 'thousand', 'five']);
    expect(normalizeForSpeech('1,500 people')).toEqual(['one', 'thousand', 'five', 'hundred', 'people']);
  });
  it('British and American spellings match', () => {
    expect(normalizeForSpeech('neighbours colour organise centre travelled')).toEqual(normalizeForSpeech('neighbors color organize center traveled'));
    for (const w of ['our', 'hour', 'your', 'four', 'exercise', 'advise', 'promise', 'surprise']) expect(ukToUs(w)).toBe(w);
    expect(ukToUs('behaviour')).toBe('behavior');
    expect(ukToUs('analyse')).toBe('analyze');
  });
  it('contractions expand', () => {
    expect(normalizeForSpeech("It's what we don't know")).toEqual(['it', 'is', 'what', 'we', 'do', 'not', 'know']);
  });
});

describe('percent forms', () => {
  it('"1%", "one%", "one percent" are the same', () => {
    expect(normalizeForSpeech('less than one% of')).toEqual(normalizeForSpeech('less than one percent of'));
    expect(normalizeForSpeech('less than 1% of')).toEqual(normalizeForSpeech('less than one percent of'));
  });
});
