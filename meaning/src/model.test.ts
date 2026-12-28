import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadModel } from './model.ts';

const extractFeatures = vi.hoisted(() =>
  vi.fn(async () => ({ data: new Float32Array([0.5, 0.25]) })),
);
const loadedWith = vi.hoisted(() => ({ telemetryDisabled: '' }));
vi.mock('@huggingface/transformers', () => {
  loadedWith.telemetryDisabled = process.env.ORT_DISABLE_TELEMETRY ?? '';
  return {
    env: { allowRemoteModels: true, useFSCache: true, logLevel: 30 },
    LogLevel: { NONE: 50 },
    pipeline: vi.fn(async () => extractFeatures),
  };
});

beforeEach(() => vi.stubEnv('ORT_DISABLE_TELEMETRY', undefined));
afterEach(() => vi.unstubAllEnvs());

test('loads the quantised model from its folder alone, with 2 threads', async () => {
  const embed = await loadModel('/models/meaning');
  const { env, pipeline } = await import('@huggingface/transformers');

  expect(env).toEqual({ allowRemoteModels: false, useFSCache: false, logLevel: 50 });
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

test('turns the telemetry of the native library off before it is loaded', async () => {
  await loadModel('/models/meaning');
  expect(loadedWith.telemetryDisabled).toBe('1');
});
