/** The meaning of one text as 384 numbers. */
export type Embed = (text: string) => Promise<number[]>;

const THREADS = 2;

export async function loadModel(directory: string): Promise<Embed> {
  // The native library sends usage data unless this is set, and it reads it when it is loaded.
  process.env.ORT_DISABLE_TELEMETRY = '1';
  const { env, LogLevel, pipeline } = await import('@huggingface/transformers');
  // When a run fails, the library would log the token numbers of the text, which lead back to it.
  env.logLevel = LogLevel.NONE;
  // Every file comes from the folder, whose hashes were checked, and nothing is written.
  env.allowRemoteModels = false;
  env.useFSCache = false;
  const extractFeatures = await pipeline('feature-extraction', directory, {
    // The kind that lies in `onnx/model_quantized.onnx`.
    dtype: 'q8',
    device: 'cpu',
    session_options: { intraOpNumThreads: THREADS, interOpNumThreads: 1 },
  });
  // One text at a time. A batch needs memory for each text at the length of its longest one, and the
  // quantised model gives a text other numbers beside other texts.
  return async (text) => {
    const features = await extractFeatures(text, { pooling: 'mean', normalize: true });
    return Array.from(features.data as Float32Array);
  };
}
