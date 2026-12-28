import { env, pipeline } from '@huggingface/transformers';
import { expect, test, vi } from 'vitest';
import { loadModel } from './model.ts';

const extractFeatures = vi.hoisted(() =>
  vi.fn(async () => ({ data: new Float32Array([0.5, 0.25]) })),
);
vi.mock('@huggingface/transformers', () => ({
  env: { allowRemoteModels: true, useFSCache: true },
  pipeline: vi.fn(async () => extractFeatures),
}));

test('loads the quantised model from its folder alone, with 2 threads', async () => {
  const embed = await loadModel('/models/meaning');

  expect(env).toEqual({ allowRemoteModels: false, useFSCache: false });
  expect(pipeline).toHaveBeenCalledExactlyOnceWith('feature-extraction', '/models/meaning', {
    dtype: 'q8',
    device: 'cpu',
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  });
  expect(await embed('query: tea')).toEqual([0.5, 0.25]);
  expect(extractFeatures).toHaveBeenCalledExactlyOnceWith('query: tea', {
    pooling: 'mean',
    normalize: true,
  });
});
