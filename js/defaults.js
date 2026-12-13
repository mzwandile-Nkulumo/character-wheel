// Default categories = the 8 areas of the Life OS Wheel of Life.
// Default quests carry over the XP rules from the vault's character sheet:
//   habit +1 · catch-up +3 · dev task +5 · assignment +10 · book +20 · essay +25
// `daily: true` quests appear in Today's checklist and count toward the streak.

export const DEFAULT_CATEGORIES = [
  { id: 'faith', name: 'Faith', color: '#e2c275', archetype: 'Monk', icon: '†' },
  { id: 'studies', name: 'Studies', color: '#7aa7e6', archetype: 'Scholar', icon: '§' },
  { id: 'building', name: 'Building', color: '#67c2b4', archetype: 'Artificer', icon: '#' },
  { id: 'relationships', name: 'Relationships', color: '#e88aa0', archetype: 'Bard', icon: '∞' },
  { id: 'health', name: 'Health', color: '#8bd17c', archetype: 'Warrior', icon: '+' },
  { id: 'money', name: 'Money', color: '#f0a35e', archetype: 'Merchant', icon: '$' },
  { id: 'creativity', name: 'Creativity', color: '#b394e8', archetype: 'Artist', icon: '~' },
  { id: 'rest', name: 'Rest', color: '#8fa3b8', archetype: 'Wanderer', icon: '◐' },
];

const q = (catId, id, name, xp, daily = false) => ({ id, catId, name, xp, daily });

export const DEFAULT_ACTIONS = [
  q('faith', 'word', 'Read the Word', 1, true),
  q('faith', 'journal', 'Journaled', 1, true),
  q('faith', 'prayer', 'Prayer time', 2),
  q('faith', 'fellowship', 'Church / fellowship', 5),

  q('studies', 'study', 'Study block', 1, true),
  q('studies', 'lecture', 'Lecture attended', 2),
  q('studies', 'assignment', 'Assignment submitted', 10),
  q('studies', 'test', 'Test / exam written', 15),
  q('studies', 'book', 'Book finished', 20),

  q('building', 'devtask', 'Dev task done', 5),
  q('building', 'learned', 'Learned a new tool', 3),
  q('building', 'shipped', 'Project shipped', 30),

  q('relationships', 'reach_out', 'Reached out', 1, true),
  q('relationships', 'catchup', 'Caught up with someone', 3),
  q('relationships', 'helped', 'Helped someone', 5),

  q('health', 'exercise', 'Exercised', 1, true),
  q('health', 'sleep', 'Slept 7h+', 1),
  q('health', 'meal', 'Cooked a real meal', 2),
  q('health', 'pr', 'Workout PR', 5),

  q('money', 'spending', 'Logged spending', 1),
  q('money', 'budget', 'Stayed in budget this week', 5),
  q('money', 'saved', 'Put money in savings', 5),

  q('creativity', 'writing', 'Writing session', 3),
  q('creativity', 'made', 'Made something', 5),
  q('creativity', 'essay', 'Essay published', 25),

  q('rest', 'screenfree', 'Screen-free evening', 2),
  q('rest', 'nature', 'Time in nature', 3),
  q('rest', 'sabbath', 'Sabbath / rest day', 5),
];

export const SPARE_COLORS = ['#5fb3d9', '#d97a5f', '#a3c95a', '#d9a35f', '#c77fc9', '#5fd9a3', '#9a9ae8', '#d9d95f'];
