import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadModel } from '../src/model.ts';
import { run } from '../src/run.ts';

// The whole process with the real library, on a stand-in for the native model whose every run fails.
const library = fileURLToPath(import.meta.resolve('@huggingface/transformers'));
const { InferenceSession } = createRequire(library)('onnxruntime-node');
InferenceSession.create = async () => ({
  inputNames: ['input_ids', 'attention_mask'],
  outputNames: ['last_hidden_state'],
  run: async () => {
    throw new Error('the run failed');
  },
});

await run(loadModel);
