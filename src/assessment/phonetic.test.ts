import { describe, expect, it } from 'vitest';
import { soundsAlike } from './phonetic';

describe('soundsAlike', () => {
  it('flags typical ASR confusions', () => {
    for (const [a, b] of [['heart', 'hard'], ['staff', 'stuff'], ['cost', 'course'], ['neighbours', 'neighbors'], ['reduce', 'reduced'], ['temperature', 'temperatures'], ['their', 'there'], ['week', 'weak']]) {
      expect(soundsAlike(a, b), `${a}/${b}`).toBe(true);
    }
  });
  it('does not excuse real word choices', () => {
    for (const [a, b] of [['submit', 'send'], ['popular', 'common'], ['library', 'building'], ['students', 'people'], ['activity', 'exercise'], ['moved', 'changed'], ['the', 'a'], ['ideas', 'readers']]) {
      expect(soundsAlike(a, b), `${a}/${b}`).toBe(false);
    }
  });
});
