/** Shared soundboard quick-chat catalog (used by both server validation and client UI). */
export const SOUNDBOARD_COOLDOWN_MS = 5000; // per user
export const SOUNDBOARD_TABLE_COOLDOWN_MS = 3000; // table-wide anti-spam gap

export const SOUNDBOARD_ITEMS = [
  { id: 'aisa-mat-karo', label: 'Aisa Mat Karo', emoji: '🙏', file: '/sounds/board/aisa-mat-karo.mp3' },
  { id: 'awkward-cricket', label: 'Cricket', emoji: '🦗', file: '/sounds/board/awkward-cricket.mp3' },
  { id: 'hey-prabhu', label: 'Hey Prabhu', emoji: '😱', file: '/sounds/board/hey-prabhu.mp3' },
  { id: 'windows-error', label: 'Win Error', emoji: '💻', file: '/sounds/board/windows-error.mp3' },
  { id: 'teri-gand-mari', label: 'Teri Gand', emoji: '💀', file: '/sounds/board/teri-gand-mari.mp3' },
  { id: 'asambhav', label: 'Asambhav', emoji: '🤯', file: '/sounds/board/asambhav.mp3' },
  { id: 'le-re-lund-ke', label: 'Le Re', emoji: '😤', file: '/sounds/board/le-re-lund-ke.mp3' },
  { id: 'aaaa-haha', label: 'Aaaa Haha', emoji: '🤣', file: '/sounds/board/aaaa-haha.mp3' },
  { id: 'dhoti', label: 'Arey Baap Re', emoji: '😳', file: '/sounds/board/dhoti.mp3' },
  { id: 'ladle-meow', label: 'Ladle Meow', emoji: '😼', file: '/sounds/board/ladle-meow.mp3' },
  { id: 'woah-anime', label: 'Woah Woah', emoji: '⚡', file: '/sounds/board/woah-anime.mp3' },
  { id: 'paisa-hi-paisa', label: 'Paisa Hi Paisa', emoji: '💸', file: '/sounds/board/paisa-hi-paisa.mp3' },
  { id: 'arey-bala', label: 'Arey Bala', emoji: '🤨', file: '/sounds/board/arey-bala.mp3' },
  { id: 'yeah-boy', label: 'Yeah Boy', emoji: '😏', file: '/sounds/board/yeah-boy.mp3' },
];

export const SOUNDBOARD_BY_ID = new Map(SOUNDBOARD_ITEMS.map((item) => [item.id, item]));
