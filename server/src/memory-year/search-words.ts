// The search words an agent would give with a save: the subject, then other words for the topic, in
// English and in romanised Hindi and Bengali. They come from the pattern and the subject of a row,
// so that a row that answers a question gets them as any other row does.
import { TOPICS } from './year.ts';

const WORDS_FOR_TOPIC: Record<string, string> = {
  'likes-dish': 'favourite food pasand khana khabar',
  'cooks-dish': 'cooking recipe rasoi banana ranna',
  drink: 'beverage morning subah sokal peena',
  avoids: 'allergy health takleef shorir osubidha',
  pastime: 'hobby interest shauk shokh leisure',
  'plays-with': 'together activity saath eksathe yojana',
  'when-free': 'call timing samay shomoy available',
  'meet-day': 'meeting appointment mulakat dekha milna',
  lent: 'borrowed return udhaar dhar wapas',
  gift: 'birthday present tohfa upohar janmadin',
  learning: 'study lessons padhai shekha bhasha',
  'speak-with': 'language talk baat kotha bhasha',
  'message-how': 'contact message sandesh khobor bhejna',
  'owes-help': 'support assist madad sahajyo promise',
  handles: 'duty charge zimmedari dayitva club',
  'project-step': 'task next agla porer kaam',
  'project-tool': 'tracking list soochi talika record',
  'project-meet': 'meeting schedule baithak sobha time',
  'project-deadline': 'due date samay sesh urgent',
  'project-budget': 'purchase fund kharcha khoroch paisa',
  'project-snack': 'meetup snacks nashta jolkhabar order',
  'place-food': 'eatery famous khana khabar swad',
  'place-drink': 'cafe order peena paan usual',
  'place-activity': 'outing trip ghumna berano visit',
  'place-time': 'crowd peaceful bheed bhir shaant',
  'place-bought': 'shopping purchase kharida kena dukaan',
  'product-fault': 'broken repair kharab noshto marammat',
  'product-like': 'feature review achha bhalo pasand',
  'product-use': 'usage routine istemal byabohar daily',
  'product-buy': 'servicing booking marammat meramot appointment',
};

const TOPIC_OF_PATTERN = new Map<string, string>();
for (const { id, english, mixed } of TOPICS) {
  for (const pattern of [...english, ...mixed]) {
    TOPIC_OF_PATTERN.set(pattern, id);
  }
}

export function searchWordsFor({ pattern, subject }: { pattern: string; subject: string }): string {
  const topic = TOPIC_OF_PATTERN.get(pattern);
  if (topic === undefined) throw new Error(`No search words for the pattern "${pattern}"`);
  const topicWords = WORDS_FOR_TOPIC[topic];
  if (topicWords === undefined) throw new Error(`No search words for the topic ${topic}`);
  return `${subject} ${topicWords}`;
}
