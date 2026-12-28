import { run } from '../src/run.ts';

// The whole process with a stand-in for the model, whose numbers tell the text they stand for.
await run(async () => async (text) => [text.length, text.charCodeAt(0)]);
