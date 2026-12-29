// Checks the stored lasting facts before the migration `0016_facts_become_memories.sql` turns them
// into memories. The migration fails on a text that a memory may not have, and it does not look for
// secrets. No text is printed, only the id of a fact and what is wrong with it:
//   sudo -u gengar psql --no-psqlrc --quiet --tuples-only --no-align --dbname gengar \
//     --command "select json_build_object('id', id, 'text', text) from facts order by id" |
//     node scripts/check-facts.ts
import { text as wholeText } from 'node:stream/consumers';
import { secretIn } from '../server/src/memory-secrets.ts';

const LONGEST_TEXT = 300;
// As the check of the table `memories` has it.
const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;

function problemsOf(text: string): string[] {
  const problems: string[] = [];
  const length = [...text].length;
  if (length === 0) problems.push('is empty');
  if (length > LONGEST_TEXT) problems.push(`has ${length} characters, ${LONGEST_TEXT} are allowed`);
  if (LINE_BREAK.test(text)) problems.push('has a line break');
  const secret = secretIn(text);
  if (secret !== undefined) problems.push(`may hold a secret (${secret})`);
  return problems;
}

/** Undefined for a line that is no fact. */
function factIn(line: string): { id: number; text: string } | undefined {
  try {
    const { id, text } = JSON.parse(line);
    return Number.isInteger(id) && typeof text === 'string' ? { id, text } : undefined;
  } catch {
    return undefined;
  }
}

let factCount = 0;
let hasProblem = false;
// Postgres leaves some line breaks in a text as they are, so only its own ends a line here.
const lines = (await wholeText(process.stdin)).split('\n');
for (const line of lines.filter((one) => one !== '')) {
  const fact = factIn(line);
  if (fact === undefined) {
    // The line is not shown, because it can hold a part of a text.
    console.error('A line of the input is not a fact. Use the command at the top of this script.');
    process.exit(2);
  }
  factCount += 1;
  for (const problem of problemsOf(fact.text)) {
    hasProblem = true;
    console.log(`Fact ${fact.id} ${problem}.`);
  }
}
console.log(`${factCount} facts were checked.`);
// A failed command in front of the pipe gives no line either, so this must not pass for a good answer.
if (factCount === 0) console.log('That is right only when the table `facts` is empty.');
process.exitCode = hasProblem || factCount === 0 ? 1 : 0;
