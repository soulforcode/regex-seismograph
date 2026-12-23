/// <reference lib="webworker" />

/** Runs the browser's own regex engine, in a thread that can be killed when it freezes. */
export interface TimingRequest {
  source: string;
  flags: string;
  input: string;
}

/** Browsers round their clocks, so very short matches are repeated until this has passed. */
const MIN_SAMPLE_MS = 2;

addEventListener('message', ({ data }: MessageEvent<TimingRequest>) => {
  const pattern = new RegExp(data.source, data.flags);
  let runs = 0;
  let elapsed = 0;
  const start = performance.now();
  do {
    pattern.lastIndex = 0;
    pattern.test(data.input);
    runs++;
    elapsed = performance.now() - start;
  } while (elapsed < MIN_SAMPLE_MS);
  postMessage(elapsed / runs);
});
