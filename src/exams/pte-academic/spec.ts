/**
 * PTE Academic item-type rules used by the runtime.
 *
 * Values are taken from Pearson's public test-format pages (see PRD §15 [2]–[5]).
 * Every number here must be re-verified in M0 before a public release; the
 * runtime freezes `OFFICIAL_SPEC_VERSION` into each exam session so later edits
 * never change how a past session is interpreted.
 */
export const OFFICIAL_SPEC_VERSION = 'pte-academic-2025-08@sprint-0.1';

export type ItemType = 'RA' | 'RS' | 'WFD';
export type Section = 'speaking_writing' | 'listening';

export interface ItemTypeSpec {
  type: ItemType;
  name: string;
  nameZh: string;
  section: Section;
  /** Preparation time before recording (ms). */
  prepareMs?: number;
  /** Countdown before the audio stimulus plays (ms). */
  preAudioMs?: number;
  /** Maximum recording window (ms). */
  maxRecordMs?: number;
  /** Recording stops automatically after this much silence once speech has begun (ms). */
  silenceStopMs?: number;
  /** Stimulus audio is played exactly once in strict mode. */
  audioPlaysOnce: boolean;
  /** Skills this item type provides evidence for. */
  skills: SkillId[];
  rulesZh: string[];
}

export type SkillId =
  | 'speaking.content'
  | 'speaking.fluency'
  | 'listening.recall'
  | 'writing.spelling'
  | 'exam.time_management';

export const SKILL_LABELS: Record<SkillId, string> = {
  'speaking.content': '口语 · 内容完整度',
  'speaking.fluency': '口语 · 流利度',
  'listening.recall': '听力 · 短句记忆',
  'writing.spelling': '写作 · 拼写准确',
  'exam.time_management': '考试 · 时间管理',
};

export const ITEM_SPECS: Record<ItemType, ItemTypeSpec> = {
  RA: {
    type: 'RA',
    name: 'Read Aloud',
    nameZh: '朗读',
    section: 'speaking_writing',
    prepareMs: 35_000,
    maxRecordMs: 40_000,
    silenceStopMs: 3_000,
    audioPlaysOnce: true,
    skills: ['speaking.content', 'speaking.fluency', 'exam.time_management'],
    rulesZh: [
      '屏幕显示一段英文，先有约 30–40 秒准备时间（本版本使用 35 秒）。',
      '准备结束后自动开始录音，最长约 40 秒。',
      '录音开始后若持续约 3 秒无声，录音会自动结束。',
      '录音只有一次机会，不能重录。',
    ],
  },
  RS: {
    type: 'RS',
    name: 'Repeat Sentence',
    nameZh: '复述句子',
    section: 'speaking_writing',
    preAudioMs: 3_000,
    maxRecordMs: 15_000,
    silenceStopMs: 3_000,
    audioPlaysOnce: true,
    skills: ['listening.recall', 'speaking.content', 'speaking.fluency'],
    rulesZh: [
      '短暂倒计时后播放一句英文，只播放一次。',
      '音频结束后立即开始录音，最长约 15 秒。',
      '尽量逐字复述原句；持续约 3 秒无声将自动结束录音。',
    ],
  },
  WFD: {
    type: 'WFD',
    name: 'Write From Dictation',
    nameZh: '听写句子',
    section: 'listening',
    preAudioMs: 7_000,
    audioPlaysOnce: true,
    skills: ['listening.recall', 'writing.spelling'],
    rulesZh: [
      '约 7 秒倒计时后播放一句英文，只播放一次。',
      '在输入框中准确写出听到的句子。',
      '每个拼写正确的词计分；该题没有单独计时，计入听力分区时间。',
    ],
  },
};

/** Assumed per-item time budget for WFD inside the listening block (design assumption, not official). */
export const WFD_BLOCK_MS_PER_ITEM = 60_000;
