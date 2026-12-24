import type { Model, ModelCall, ModelEnd } from './model.ts';

/** The whole answer to a call beside the replies, such as a title. */
export async function readAnswer(
  model: Model,
  call: ModelCall,
): Promise<{ text: string; end: ModelEnd }> {
  const pieces = model.reply(call);
  let text = '';
  while (true) {
    const next = await pieces.next();
    if (next.done) return { text, end: next.value };
    if (typeof next.value === 'string') text += next.value;
  }
}
